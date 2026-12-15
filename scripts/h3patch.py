#!/usr/bin/env python3
"""Replace one reviewed CFR window, without stretching time or claiming visual acceptance."""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from fractions import Fraction


class PatchError(Exception):
    pass


def run(args: list[str]) -> str:
    result = subprocess.run(args, capture_output=True, text=True, encoding="utf-8",
                            errors="replace")
    if result.returncode:
        raise PatchError(f"{Path(args[0]).name} 失败：{result.stderr[-4000:]}")
    return result.stdout


def fraction(value: str) -> Fraction:
    try:
        return Fraction(value)
    except (ValueError, ZeroDivisionError) as exc:
        raise argparse.ArgumentTypeError("需要有限秒数或分数，例如 9.566667 或 574/60") from exc


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def probe(path: Path, ffprobe: str) -> dict:
    meta = json.loads(run([ffprobe, "-v", "error", "-show_streams",
                           "-show_format", "-of", "json", str(path)]))
    videos = [s for s in meta["streams"] if s["codec_type"] == "video"]
    if len(videos) != 1:
        raise PatchError(f"{path.name} 必须恰有一个视频流")
    video = videos[0]
    try:
        fps = Fraction(video["r_frame_rate"])
        timebase = Fraction(video["time_base"])
    except (KeyError, ValueError, ZeroDivisionError) as exc:
        raise PatchError(f"{path.name} 无有效帧率/时间基") from exc
    if fps <= 0:
        raise PatchError(f"{path.name} 帧率无效")
    raw = json.loads(run([ffprobe, "-v", "error", "-select_streams", "v:0",
                          "-show_frames", "-show_entries",
                          "frame=best_effort_timestamp", "-of", "json", str(path)]))
    frames = raw.get("frames", [])
    if not frames:
        raise PatchError(f"{path.name} 无视频帧")
    tolerance = max(timebase, Fraction(1, 1_000_000))
    previous = None
    for index, frame in enumerate(frames):
        if "best_effort_timestamp" not in frame:
            raise PatchError(f"{path.name} 第 {index} 帧缺少显示 PTS")
        pts = int(frame["best_effort_timestamp"]) * timebase
        if abs(pts - Fraction(index, 1) / fps) > tolerance:
            raise PatchError(f"{path.name} 非从零开始的 CFR；需先规范时间轴并复核映射")
        if previous is not None and pts <= previous:
            raise PatchError(f"{path.name} 显示 PTS 未严格递增")
        previous = pts
    if int(frames[0]["best_effort_timestamp"]) != 0:
        raise PatchError(f"{path.name} 首帧 PTS 非零；需先规范时间轴")
    return {
        "path": path, "fps": fps, "timebase": timebase, "frames": len(frames),
        "duration": Fraction(len(frames), 1) / fps,
        "width": int(video["width"]), "height": int(video["height"]),
        "audio": [s for s in meta["streams"] if s["codec_type"] == "audio"],
    }


def boundary(seconds: Fraction, fps: Fraction, name: str) -> int:
    scaled = seconds * fps
    nearest = (scaled.numerator * 2 + scaled.denominator) // (2 * scaled.denominator)
    if abs(Fraction(nearest, 1) / fps - seconds) > Fraction(1, 10_000):
        raise PatchError(f"{name} 不在母段帧边界；请用实际 PTS 或 frame/fps，不能任意取整")
    return nearest


def audio_packets(path: Path, ffprobe: str) -> list[dict]:
    raw = json.loads(run([ffprobe, "-v", "error", "-select_streams", "a",
                          "-show_packets", "-show_data_hash", "sha256",
                          "-show_entries",
                          "packet=stream_index,pts_time,dts_time,duration_time,data_hash",
                          "-of", "json", str(path)]))
    # Stream indexes can change when unrelated streams are intentionally omitted.
    indexes = sorted({p["stream_index"] for p in raw.get("packets", [])})
    return [{**p, "stream_index": indexes.index(p["stream_index"])}
            for p in raw.get("packets", [])]


def check_audio(before: list[dict], after: list[dict]) -> None:
    if len(before) != len(after):
        raise PatchError("输出音频包数变化，未发布候选")
    for a, b in zip(before, after):
        if a["stream_index"] != b["stream_index"] or a.get("data_hash") != b.get("data_hash"):
            raise PatchError("输出音频载荷变化，未发布候选")
        for key in ("pts_time", "dts_time", "duration_time"):
            if (key in a) != (key in b):
                raise PatchError(f"输出音频 {key} 缺失，未发布候选")
            if key in a and abs(Fraction(a[key]) - Fraction(b[key])) > Fraction(1, 100_000):
                raise PatchError(f"输出音频 {key} 变化，未发布候选")


def read_frame(handle, size: int) -> bytes:
    result = bytearray()
    while len(result) < size:
        block = handle.read(size - len(result))
        if not block:
            break
        result.extend(block)
    return bytes(result)


def patch_raw(patch: dict, mother: dict, selection: list[int], target: Path,
              ffmpeg: str, fit: str) -> None:
    width, height = mother["width"], mother["height"]
    if fit == "cover":
        scale = (f"scale={width}:{height}:force_original_aspect_ratio=increase,"
                 f"crop={width}:{height}")
    elif fit == "contain":
        scale = (f"scale={width}:{height}:force_original_aspect_ratio=decrease,"
                 f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2")
    else:
        scale = f"scale={width}:{height}"
    command = [ffmpeg, "-v", "error", "-xerror", "-i", str(patch["path"]),
               "-map", "0:v:0", "-vf", scale + ",setsar=1", "-an", "-sn",
               "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    frame_size = width * height * 3
    cursor = 0
    with tempfile.TemporaryFile() as errors, target.open("xb") as output:
        proc = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=errors)
        try:
            assert proc.stdout is not None
            for index in range(patch["frames"]):
                frame = read_frame(proc.stdout, frame_size)
                if len(frame) != frame_size:
                    raise PatchError(f"补片在第 {index} 帧解码不完整")
                while cursor < len(selection) and selection[cursor] == index:
                    output.write(frame)
                    cursor += 1
            if proc.stdout.read(1):
                raise PatchError("补片解码帧数超过 ffprobe 结果")
            code = proc.wait()
            if code:
                errors.seek(0)
                raise PatchError("补片解码失败：" + errors.read().decode("utf-8", "replace")[-4000:])
            if cursor != len(selection):
                raise PatchError("补片没有覆盖全部待替换帧")
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
            if proc.stdout:
                proc.stdout.close()


def render(mother: dict, raw: Path, first: int, last: int, target: Path,
           ffmpeg: str) -> None:
    fps = str(mother["fps"])
    filters = []
    labels = []
    if first:
        filters.append(f"[0:v:0]trim=start_frame=0:end_frame={first},"
                       f"setpts=N/({fps}*TB),setsar=1[before]")
        labels.append("[before]")
    filters.append(f"[1:v:0]setpts=N/({fps}*TB),setsar=1[patch]")
    labels.append("[patch]")
    if last < mother["frames"]:
        filters.append(f"[0:v:0]trim=start_frame={last}:end_frame={mother['frames']},"
                       f"setpts=N/({fps}*TB),setsar=1[after]")
        labels.append("[after]")
    if len(labels) == 1:
        filters.append("[patch]null[outv]")
    else:
        filters.append("".join(labels) + f"concat=n={len(labels)}:v=1:a=0[outv]")
    run([ffmpeg, "-v", "error", "-xerror", "-n", "-i", str(mother["path"]),
         "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size",
         f"{mother['width']}x{mother['height']}", "-framerate", fps, "-i", str(raw),
         "-filter_complex", ";".join(filters), "-map", "[outv]", "-map", "0:a?",
         "-c:v", "libx264", "-preset", "fast", "-crf", "16", "-pix_fmt", "yuv420p",
         "-r", fps, "-fps_mode", "cfr", "-c:a", "copy",
         "-map_metadata", "0", "-movflags", "+faststart",
         "-avoid_negative_ts", "disabled", str(target)])


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mother", required=True, type=Path)
    parser.add_argument("--patch", required=True, type=Path)
    parser.add_argument("--start", required=True, type=fraction, help="母段坏窗起点，含")
    parser.add_argument("--end", required=True, type=fraction, help="母段坏窗终点，不含")
    parser.add_argument("--source-start", required=True, type=fraction,
                        help="补片第零帧实际对应的母段时间")
    parser.add_argument("--attempt", required=True, type=int, choices=(1, 2),
                        help="此失败窗当前补片是第几次重新生成")
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--fit", choices=("cover", "contain", "stretch"), default="cover",
                        help="空间尺寸适配；默认等比例居中裁切，不改变时间")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    ffmpeg = os.environ.get("FFMPEG_PATH", "ffmpeg")
    ffprobe = os.environ.get("FFPROBE_PATH", "ffprobe")
    mother_path, patch_path, output = (p.expanduser().resolve()
                                       for p in (args.mother, args.patch, args.out))
    manifest = Path(str(output) + ".sources.csv")
    report = Path(str(output) + ".patch.json")
    for path in (mother_path, patch_path):
        if not path.is_file():
            raise PatchError(f"输入不存在：{path}")
    if output.suffix.lower() != ".mp4":
        raise PatchError("--out 只支持 .mp4")
    for path in (output, manifest, report):
        if path.exists():
            raise PatchError(f"拒绝覆盖现有文件：{path}")
    if args.start < 0 or args.end <= args.start or args.source_start < 0:
        raise PatchError("时间区间无效；要求 0 <= start < end，source-start >= 0")
    mother, patch = probe(mother_path, ffprobe), probe(patch_path, ffprobe)
    if mother["width"] % 2 or mother["height"] % 2:
        raise PatchError("母段宽高必须为偶数，以保留尺寸输出 yuv420p")
    first = boundary(args.start, mother["fps"], "--start")
    last = boundary(args.end, mother["fps"], "--end")
    anchor_frame = boundary(args.source_start, mother["fps"], "--source-start")
    anchor = Fraction(anchor_frame, 1) / mother["fps"]
    start, end = Fraction(first, 1) / mother["fps"], Fraction(last, 1) / mother["fps"]
    if not (0 <= first < last <= mother["frames"]):
        raise PatchError("坏窗超出母段")
    if start < anchor or end > anchor + patch["duration"]:
        raise PatchError("坏窗超出补片实际覆盖时间，禁止拉伸或补尾帧")
    selection = []
    for index in range(first, last):
        scaled = (Fraction(index, 1) / mother["fps"] - anchor) * patch["fps"]
        patch_index = scaled.numerator // scaled.denominator
        if not (0 <= patch_index < patch["frames"]):
            raise PatchError("补片显示帧映射越界")
        selection.append(patch_index)
    summary = {
        "schema": "h3patch/v1", "visualStatus": "NOT_REVIEWED",
        "visualWarning": "技术回填不代表视觉改善或整片验收通过；未改善应回退母段。",
        "attempt": args.attempt, "maxAttempts": 2,
        "mother": str(mother_path), "patch": str(patch_path), "output": str(output),
        "motherFps": str(mother["fps"]), "patchFps": str(patch["fps"]),
        "motherFrames": mother["frames"], "patchFrames": patch["frames"],
        "outputFrames": mother["frames"], "replacedFrames": last - first,
        "outputFrameInterval": [first, last], "windowSeconds": [float(start), float(end)],
        "patchSourceStart": float(anchor), "patchFrameRange": [selection[0], selection[-1] + 1],
        "mapping": "floor((output_frame/mother_fps - patch_source_start) * patch_fps)",
        "temporalStretch": False, "fit": args.fit,
        "width": mother["width"], "height": mother["height"],
        "manifest": str(manifest), "report": str(report),
    }
    if args.dry_run:
        print(json.dumps({**summary, "dryRun": True}, ensure_ascii=False, indent=2))
        return 0
    output.parent.mkdir(parents=True, exist_ok=True)
    source_audio = audio_packets(mother_path, ffprobe)
    # Stage inside the output directory so publishing can use atomic, no-clobber hard links.
    with tempfile.TemporaryDirectory(prefix=".h3patch-", dir=output.parent) as temporary:
        staging = Path(temporary)
        raw = staging / "patch.rgb"
        staged_video = staging / "candidate.mp4"
        staged_csv = staging / "sources.csv"
        staged_json = staging / "patch.json"
        patch_raw(patch, mother, selection, raw, ffmpeg, args.fit)
        render(mother, raw, first, last, staged_video, ffmpeg)
        result = probe(staged_video, ffprobe)
        if ((result["width"], result["height"], result["fps"], result["frames"])
                != (mother["width"], mother["height"], mother["fps"], mother["frames"])):
            raise PatchError("输出规格/帧数/显示时间未保持，未发布候选")
        run([ffmpeg, "-v", "error", "-xerror", "-i", str(staged_video),
             "-map", "0:v:0", "-map", "0:a?", "-f", "null", "-"])
        check_audio(source_audio, audio_packets(staged_video, ffprobe))
        with staged_csv.open("x", encoding="utf-8-sig", newline="") as handle:
            writer = csv.writer(handle)
            writer.writerow(["output_frame", "output_pts", "source_kind", "source_file",
                             "source_frame", "source_pts", "mapped_mother_time"])
            for index in range(mother["frames"]):
                is_patch = first <= index < last
                source_index = selection[index - first] if is_patch else index
                source_fps = patch["fps"] if is_patch else mother["fps"]
                source_pts = Fraction(source_index, 1) / source_fps
                mother_pts = anchor + source_pts if is_patch else source_pts
                writer.writerow([index, f"{float(Fraction(index, 1) / mother['fps']):.9f}",
                                 "patch" if is_patch else "mother",
                                 str(patch_path if is_patch else mother_path),
                                 source_index, f"{float(source_pts):.9f}",
                                 f"{float(mother_pts):.9f}"])
        summary.update({
            "technicalStatus": "PASSED", "fullDecode": True,
            "audioPayloadAndTimestampsPreserved": True,
            "audioStreams": len(mother["audio"]),
            "motherSha256": sha256(mother_path), "patchSha256": sha256(patch_path),
            "outputSha256": sha256(staged_video),
            "sourceManifestSha256": sha256(staged_csv),
            "outputDuration": float(result["duration"]),
        })
        staged_json.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n",
                               encoding="utf-8")
        published = []
        try:
            for source, destination in ((staged_video, output), (staged_csv, manifest),
                                        (staged_json, report)):
                os.link(source, destination)  # fails if another process created the target
                published.append(destination)
        except OSError as exc:
            for destination in published:
                destination.unlink()
            raise PatchError(f"发布失败，未覆盖任何已有文件：{exc}") from exc
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    try:
        raise SystemExit(main())
    except (PatchError, OSError, ValueError, KeyError) as exc:
        print(f"h3patch: {exc}", file=sys.stderr)
        raise SystemExit(2)

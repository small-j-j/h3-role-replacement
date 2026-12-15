#!/usr/bin/env python3
"""Verify file-bound manual static-frame coverage; never certifies 1x playback."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import subprocess
import sys

SCHEMA = "h3-coverage-v1"
GATES = ["身份与主要造型", "全部可见区覆盖", "保护者", "边缘与遮挡"]
STATUSES = {"未见明确硬伤", "待复核", "拒收", "不适用"}


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def text(value):
    return isinstance(value, str) and bool(value.strip())


def no_protected(info):
    return info["protect"].strip().casefold() in ("无", "none")


def media_path(raw, qc_path):
    path = Path(raw)
    return path if path.is_absolute() else qc_path.parent / path


def checked_media(info, qc_path):
    """Decode/count the current output and compare both files with the QC."""
    paths = {}
    before = {}
    for key in ("source", "output"):
        asset = info[key]
        path = media_path(asset["path"], qc_path)
        stat = path.stat()
        before[key] = (stat.st_size, stat.st_mtime_ns)
        if digest(path) != asset["fileSHA256"]:
            raise ValueError(f"{key} 文件已变化")
        paths[key] = path
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-count_frames",
         "-show_entries", "stream=nb_read_frames", "-of", "json",
         str(paths["output"])],
        capture_output=True, check=False,
    )
    if result.returncode or result.stderr.strip():
        raise ValueError("输出逐帧解码计数失败")
    streams = json.loads(result.stdout)["streams"]
    if len(streams) != 1:
        raise ValueError("输出视频流计数异常")
    count = int(streams[0]["nb_read_frames"])
    declared = info["output"]["video"]["frameCount"]
    if type(declared) is not int or declared <= 0 or count != declared:
        raise ValueError("输出实际帧数与 QC 不符")
    for key, path in paths.items():
        stat = path.stat()
        if before[key] != (stat.st_size, stat.st_mtime_ns):
            raise ValueError(f"{key} 在核验中被修改")
    return count


def gaps(ranges, total):
    result = []
    cursor = 0
    for start, end in ranges:
        if start > cursor:
            result.append([cursor, start])
        cursor = end
    if cursor < total:
        result.append([cursor, total])
    return result


def evaluate(info, record, total):
    """Validate manual ranges. Metadata cannot prove a person actually looked."""
    for key in ("target", "protect"):
        if record.get(key) != info[key]:
            raise ValueError("目标或保护者与 QC 不符")
    if record.get("schema") != SCHEMA or record.get("mode") != "static-frame-review":
        raise ValueError("记录格式或检查方式不符")
    if any(not text(record.get(k)) for k in ("reviewer", "date", "limitations")):
        raise ValueError("须填写复核人、日期和检查限制")
    rows = record.get("ranges")
    if not isinstance(rows, list):
        raise ValueError("ranges 必须为数组")
    ranges = []
    decisive = {item: [] for item in GATES}
    rejected = []
    previous_end = 0
    for index, row in enumerate(rows):
        if not isinstance(row, dict):
            raise ValueError("区间必须为对象")
        start, end = row.get("start"), row.get("end")
        if (type(start) is not int or type(end) is not int
                or start < 0 or start >= end or end > total):
            raise ValueError("区间须为有效的半开输出帧范围")
        if start < previous_end:
            raise ValueError("区间须排序且不得重叠；补充原尺寸证据写入 evidence")
        previous_end = end
        if any(not text(row.get(k)) for k in ("scale", "evidence")):
            raise ValueError("每段须填写实际检查尺度与证据")
        gates = row.get("gates")
        if (not isinstance(gates, list)
                or not all(isinstance(g, dict) for g in gates)
                or [g.get("item") for g in gates] != GATES):
            raise ValueError("每段须按顺序填写四项角色检查")
        ranges.append((start, end))
        for gate in gates:
            status = gate.get("status")
            if status not in STATUSES or not text(gate.get("evidence")):
                raise ValueError("每个检查项须有有效状态和证据，待复核也须说明")
            if status == "不适用" and not (
                    gate["item"] == "保护者" and no_protected(info)):
                raise ValueError("仅无保护对象时保护者可记不适用")
            if status == "拒收":
                rejected.append({"range": [start, end], "item": gate["item"],
                                 "evidence": gate["evidence"]})
            if status in ("未见明确硬伤", "不适用"):
                decisive[gate["item"]].append((start, end))
    covered = sum(end - start for start, end in ranges)
    unresolved = {
        item: {"checkedFramesWithoutConfirmedDefect":
               sum(end - start for start, end in good),
               "unresolvedRanges": gaps(good, total)}
        for item, good in decisive.items()
    }
    complete = covered == total and all(
        not entry["unresolvedRanges"] for entry in unresolved.values())
    conclusion = ("拒收" if rejected else
                  "逐帧初查未见明确漏换" if complete else "待复核")
    return {
        "schema": "h3-coverage-result-v1",
        "conclusion": conclusion,
        "actualOutputFrameCount": total,
        "viewedFrameCount": covered,
        "viewedCoverageFraction": covered / total,
        "unviewedRanges": gaps(ranges, total),
        "gates": unresolved,
        "confirmedDefects": rejected,
        "automaticVisualAcceptance": False,
        "continuous1xPlaybackCertified": False,
        "limitations": record["limitations"],
        "notice": "仅核验人工静帧记录覆盖及文件对应关系，不能证明真实观看，不能代替正常速度全片验收。",
    }


def verify(qc_path, record_path):
    info = load(qc_path)
    record = load(record_path)
    if info.get("technical") != "passed":
        raise ValueError("QC 技术检查未通过")
    if record.get("qcSHA256") != digest(qc_path):
        raise ValueError("QC 哈希不符")
    for key in ("source", "output"):
        if record.get(key + "SHA256") != info[key]["fileSHA256"]:
            raise ValueError(f"{key} 记录哈希不符")
    total = checked_media(info, qc_path)
    result = evaluate(info, record, total)
    result.update({
        "recordedUTC": datetime.now(timezone.utc).isoformat(),
        "qcSHA256": digest(qc_path),
        "recordSHA256": digest(record_path),
        "sourceSHA256": record["sourceSHA256"],
        "outputSHA256": record["outputSHA256"],
        "target": info["target"], "protect": info["protect"],
        "recheckedFileHashes": True,
    })
    return result


def template(qc_path):
    info = load(qc_path)
    return {
        "schema": SCHEMA, "mode": "static-frame-review",
        "qcSHA256": digest(qc_path),
        "sourceSHA256": info["source"]["fileSHA256"],
        "outputSHA256": info["output"]["fileSHA256"],
        "target": info["target"], "protect": info["protect"],
        "reviewer": "", "date": "", "limitations": "",
        "ranges": [],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["template", "verify"])
    parser.add_argument("--qc", required=True, type=Path)
    parser.add_argument("--record", type=Path)
    parser.add_argument("--out", required=True, type=Path,
                        help="New JSON file; an existing file is never overwritten")
    args = parser.parse_args()
    try:
        if args.out.exists():
            raise ValueError("请使用新的输出文件，避免覆盖既有证据")
        if args.action == "verify" and args.record is None:
            raise ValueError("verify 需要 --record")
        result = template(args.qc) if args.action == "template" else verify(
            args.qc, args.record)
        args.out.parent.mkdir(parents=True, exist_ok=True)
        with args.out.open("x", encoding="utf8") as stream:
            json.dump(result, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
        if args.action == "template":
            print("已创建空白人工静帧记录")
            return 0
        print(json.dumps({k: result[k] for k in (
            "conclusion", "viewedFrameCount", "actualOutputFrameCount",
            "continuous1xPlaybackCertified")}, ensure_ascii=False))
        return {"逐帧初查未见明确漏换": 0, "待复核": 2, "拒收": 3}[result["conclusion"]]
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as exc:
        print(f"记录错误：{exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

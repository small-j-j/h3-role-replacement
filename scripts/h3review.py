"""H3 local audit: CFR source and candidate; never submits a job or signs off automatically."""
from html import escape
from urllib.parse import quote
import argparse
from bisect import bisect_left
from datetime import datetime, timezone
from fractions import Fraction
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import statistics
import subprocess
import sys


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def find_tool(name, override):
    override = override or os.environ.get(name.upper() + '_PATH')
    choices = [shutil.which(override or name)]
    for choice in choices:
        if choice and Path(choice).is_file():
            return str(Path(choice).resolve())
    raise FileNotFoundError(f"{name} was not found; set {name.upper()}_PATH to its executable")


def run(argv, *, timeout=600):
    proc = subprocess.run(argv, capture_output=True, timeout=timeout)
    if proc.returncode:
        raise RuntimeError(
            f"{Path(argv[0]).name} exited {proc.returncode}: "
            f"{proc.stderr.decode('utf-8', errors='replace')[:12000]}"
        )
    return proc.stdout


def json_probe(ffprobe, path, *flags):
    return json.loads(run([ffprobe, "-v", "error", *flags, "-of", "json", str(path)]))


def sha256_file(path):
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(2**20), b""):
            digest.update(block)
    return digest.hexdigest()


def stamp(path):
    value = path.stat()
    return {"sizeBytes": value.st_size, "modifiedTimeNs": value.st_mtime_ns}


def optional_fraction(value):
    try:
        return Fraction(str(value))
    except (ValueError, TypeError, ZeroDivisionError):
        return None


def finite_seconds(value):
    result = optional_fraction(value)
    return float(result) if result is not None else None


def pts_value(frame, time_base):
    for field in ("best_effort_timestamp", "pts"):
        raw = frame.get(field)
        if raw is not None:
            return int(raw) * time_base
    for field in ("best_effort_timestamp_time", "pts_time"):
        raw = optional_fraction(frame.get(field))
        if raw is not None:
            return raw
    return None


def inspect_audio(ffmpeg, ffprobe, path, stream):
    index = stream["index"]
    records = json_probe(
        ffprobe, path, "-select_streams", str(index), "-show_packets",
        "-show_entries", "packet=pts,dts,pts_time,dts_time,duration,duration_time,size,data_hash",
        "-show_data_hash", "sha256",
    ).get("packets", [])
    payload_hashes = [packet.get("data_hash") for packet in records]
    # The hash muxer receives stream-copied compressed audio packets. It hashes
    # their payload in order, without depending on MP4 container bytes.
    stream_hash_text = run([
        ffmpeg, "-hide_banner", "-v", "error", "-nostdin", "-i", str(path),
        "-map", f"0:{index}", "-c", "copy", "-f", "hash", "-hash", "sha256", "-",
    ]).decode("ascii", errors="replace").strip()
    match = re.search(r"^SHA256=([a-fA-F0-9]{64})$", stream_hash_text, re.MULTILINE)
    if not match:
        raise ValueError("FFmpeg did not return a stream-copy SHA256")
    sequence_digest = hashlib.sha256(
        "\n".join(value or "<missing>" for value in payload_hashes).encode("ascii")
    ).hexdigest()
    return {
        "streamIndex": index,
        "codecName": stream.get("codec_name"),
        "profile": stream.get("profile"),
        "sampleRate": stream.get("sample_rate"),
        "channels": stream.get("channels"),
        "timeBase": stream.get("time_base"),
        "packetCount": len(records),
        "allPacketPayloadHashesPresent": all(payload_hashes) and bool(records),
        "streamCopyPayloadSHA256": match.group(1).lower(),
        "orderedPacketHashListSHA256": sequence_digest,
        "hashMethod": "FFmpeg -map 0:<audio stream index> -c copy -f hash -hash sha256",
        "packets": records,
    }


def inspect_asset(ffmpeg, ffprobe, path):
    result = {
        "path": str(path), "exists": path.is_file(), "checkedAtUTC": utc_now(),
    }
    if not result["exists"]:
        result["status"] = "missing"
        return result
    before = stamp(path)
    result["fileBefore"] = before
    try:
        result["fileSHA256"] = sha256_file(path)
        metadata = json_probe(ffprobe, path, "-show_streams", "-show_format")
        result["probe"] = metadata
        streams = metadata.get("streams", [])
        video_streams = [s for s in streams if s.get("codec_type") == "video"]
        if not video_streams:
            raise ValueError("No video stream")
        stream = video_streams[0]
        time_base = Fraction(stream["time_base"])
        records = json_probe(
            ffprobe, path, "-select_streams", "v:0", "-show_frames",
            "-show_entries",
            "frame=pts,pts_time,best_effort_timestamp,best_effort_timestamp_time,duration,duration_time,pkt_duration,pkt_duration_time",
        ).get("frames", [])
        frames = []
        points = []
        for index, frame in enumerate(records):
            point = pts_value(frame, time_base)
            points.append(point)
            frames.append({
                "frame": index,
                "pts": frame.get("best_effort_timestamp", frame.get("pts")),
                "timeSeconds": float(point) if point is not None else None,
                "durationSeconds": finite_seconds(
                    frame.get("duration_time", frame.get("pkt_duration_time"))
                ),
            })
        valid = all(point is not None for point in points) and bool(points)
        monotonic = valid and all(b > a for a, b in zip(points, points[1:]))
        positive_deltas = [b - a for a, b in zip(points, points[1:])
                           if a is not None and b is not None and b > a]
        median_delta = statistics.median(positive_deltas) if positive_deltas else None
        advertised_count = stream.get("nb_frames")
        frame_count_consistent = (
            advertised_count in (None, "N/A") or int(advertised_count) == len(frames)
        )
        result["video"] = {
            "width": stream.get("width"), "height": stream.get("height"),
            "timeBase": str(time_base), "averageFrameRate": stream.get("avg_frame_rate"),
            "nominalFrameRate": stream.get("r_frame_rate"),
            "frameCount": len(frames),
            "allFramePTSPresent": valid,
            "strictlyIncreasingPTS": monotonic,
            "frameCountMatchesStreamMetadata": frame_count_consistent,
            "firstPTSSeconds": float(points[0]) if valid else None,
            "lastPTSSeconds": float(points[-1]) if valid else None,
            "medianFrameIntervalSeconds": float(median_delta) if median_delta else None,
            "minimumFrameIntervalSeconds": float(min(positive_deltas)) if positive_deltas else None,
            "maximumFrameIntervalSeconds": float(max(positive_deltas)) if positive_deltas else None,
            "streamDurationSeconds": finite_seconds(stream.get("duration")),
            "frames": frames,
        }
        decode = subprocess.run([
            ffmpeg, "-hide_banner", "-v", "error", "-nostdin", "-xerror",
            "-err_detect", "explode", "-i", str(path),
            "-map", "0:v?", "-map", "0:a?", "-f", "null", "-",
        ], capture_output=True, timeout=600)
        decode_errors = decode.stderr.decode("utf-8", errors="replace")
        result["fullDecode"] = {
            "exitCode": decode.returncode,
            "errorLog": decode_errors,
            "passed": decode.returncode == 0 and not decode_errors.strip(),
            "method": "ffmpeg -xerror -err_detect explode; all video and audio streams; full duration",
        }
        result["audio"] = [
            inspect_audio(ffmpeg, ffprobe, path, s)
            for s in streams if s.get("codec_type") == "audio"
        ]
        after = stamp(path)
        result["fileAfter"] = after
        result["fileUnchangedDuringQC"] = before == after
        result["status"] = "passed" if all([
            valid, monotonic, frame_count_consistent,
            result["fullDecode"]["passed"], before == after,
        ]) else "failed"
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as exc:
        result["status"] = "failed"
        result["error"] = f"{type(exc).__name__}: {exc}"
        result["fileAfter"] = stamp(path) if path.exists() else None
        result["fileUnchangedDuringQC"] = result["fileAfter"] == before
    return result


def frame_times(asset):
    time_base = Fraction(asset["video"]["timeBase"])
    return [
        int(row["pts"]) * time_base if row["pts"] is not None
        else Fraction(str(row["timeSeconds"]))
        for row in asset["video"]["frames"]
    ]


def frame_alignment(source, output):
    source_times = frame_times(source)
    output_times = frame_times(output)
    if not source_times or not output_times:
        raise ValueError("No video PTS to align")
    if not all(b > a for a, b in zip(source_times, source_times[1:])):
        raise ValueError("Source PTS are not strictly increasing")
    intervals = [b-a for a, b in zip(source_times, source_times[1:])]
    source_interval = statistics.median(intervals) if intervals else Fraction(0)
    output_intervals = [b-a for a, b in zip(output_times, output_times[1:])]
    output_interval = statistics.median(output_intervals) if output_intervals else Fraction(0)
    source_tick = Fraction(source["video"]["timeBase"])
    output_tick = Fraction(output["video"]["timeBase"])
    tick_tolerance = max(source_tick, output_tick) + Fraction(1, 10**9)
    nearest_tolerance = source_interval / 2 + tick_tolerance
    rows = []
    for output_index, time in enumerate(output_times):
        insertion = bisect_left(source_times, time)
        candidates = [i for i in (insertion-1, insertion) if 0 <= i < len(source_times)]
        # Earlier source frame wins an exact half-frame tie.
        source_index = min(candidates, key=lambda i: (abs(source_times[i]-time), i))
        difference = time-source_times[source_index]
        rows.append({
            "outputFrame": output_index, "outputPTSSeconds": float(time),
            "nearestSourceFrame": source_index,
            "nearestSourcePTSSeconds": float(source_times[source_index]),
            "outputMinusSourceSeconds": float(difference),
            "withinHalfSourceFramePlusTick": abs(difference) <= nearest_tolerance,
        })
    same_count = len(source_times) == len(output_times)
    indexed_errors = ([abs(a-b) for a, b in zip(source_times, output_times)]
                      if same_count else None)
    # Use the actual selected video stream even when stream 0 is audio.
    source_video_stream = next(s for s in source["probe"]["streams"] if s.get("codec_type") == "video")
    output_video_stream = next(s for s in output["probe"]["streams"] if s.get("codec_type") == "video")
    source_nominal_rate = optional_fraction(source_video_stream.get("r_frame_rate"))
    output_nominal_rate = optional_fraction(output_video_stream.get("r_frame_rate"))
    same_nominal_rate = (
        source_nominal_rate is not None and source_nominal_rate > 0
        and source_nominal_rate == output_nominal_rate
    )
    # This tool requires a fixed frame rate. A nearest-source
    # match alone would miss a frame removed from the middle of a file.
    cadence_errors = [
        abs((time-output_times[0])-index/output_nominal_rate)
        for index, time in enumerate(output_times)
    ] if output_nominal_rate is not None and output_nominal_rate > 0 else []
    cadence_pass = bool(cadence_errors) and max(cadence_errors) <= tick_tolerance
    source_duration = optional_fraction(source_video_stream.get("duration"))
    output_duration = optional_fraction(output_video_stream.get("duration"))
    if source_duration is None:
        source_duration = source_times[-1]-source_times[0]+source_interval
    if output_duration is None:
        output_duration = output_times[-1]-output_times[0]+output_interval
    if len(source_times) < 2 or len(output_times) < 2 or not source_nominal_rate or source_nominal_rate <= 0:
        raise ValueError('Need at least two frames and a valid source rate')
    if source_times[0] != 0 or output_times[0] != 0:
        raise ValueError('Normalize nonzero starts and preserve their source map first')
    if any(abs(t - i/source_nominal_rate) > source_tick for i,t in enumerate(source_times)):
        raise ValueError('VFR or source frame gap: manual PTS review required')
    start_error = output_times[0]-source_times[0]
    end_error = output_times[0]+output_duration-source_times[0]-source_duration
    # Declared durations are often rounded to six decimals. One tick covers
    # that metadata quantization; frame mapping has a separate half-frame bound.
    full_span = (abs(start_error) <= tick_tolerance and abs(end_error) <= tick_tolerance
                 and abs((output_times[-1]+output_interval)-(source_times[-1]+source_interval)) <= tick_tolerance)
    all_rows = all(row["withinHalfSourceFramePlusTick"] for row in rows)
    monotonic_mapping = all(
        b["nearestSourceFrame"] >= a["nearestSourceFrame"]
        for a, b in zip(rows, rows[1:])
    )
    # When rates/counts match, demand indexed frame times, not only a nearest map.
    indexed_pass = (
        max(indexed_errors, default=Fraction(0)) <= tick_tolerance
        if indexed_errors is not None else None
    )
    if same_nominal_rate and not same_count:
        indexed_pass = False
    passed = (
        full_span and all_rows and monotonic_mapping
        and indexed_pass is not False and cadence_pass
    )
    return {
        "passed": passed,
        "method": "absolute ffprobe display PTS; nearest-source mapping for every output frame; indexed comparison when counts match",
        "scopeLimit": "Timestamp alignment proves temporal coverage only; it does not prove visual scene, subject, or motion correspondence.",
        "sourceFrameCount": len(source_times), "outputFrameCount": len(output_times),
        "sameFrameCount": same_count,
        "sameDeclaredNominalFrameRate": same_nominal_rate,
        "sameIndexPTSWithinOneTick": indexed_pass,
        "sameIndexMaximumErrorSeconds": float(max(indexed_errors)) if indexed_errors else None,
        "sourceMedianFrameIntervalSeconds": float(source_interval),
        "outputMedianFrameIntervalSeconds": float(output_interval),
        "outputFixedCadenceMatchesDeclaredNominalRate": cadence_pass,
        "outputFixedCadenceMaximumErrorSeconds": float(max(cadence_errors)) if cadence_errors else None,
        "fixedCadenceScope": "Required for fixed-frame-rate deliveries; not a general VFR validator",
        "nearestSourceToleranceSeconds": float(nearest_tolerance),
        "nearestSourceMaximumErrorSeconds": max(abs(r["outputMinusSourceSeconds"]) for r in rows),
        "allOutputFramesWithinNearestSourceTolerance": all_rows,
        "nearestSourceIndicesNondecreasing": monotonic_mapping,
        "startDifferenceSeconds": float(start_error),
        "endDifferenceSeconds": float(end_error),
        "spanToleranceSeconds": float(tick_tolerance),
        "coversFullSourceVideoSpanWithinOneTick": full_span,
        "framePairs": rows,
    }


def compare_audio(source, output):
    left, right = source.get("audio", []), output.get("audio", [])
    results = []
    for index in range(max(len(left), len(right))):
        if index >= len(left) or index >= len(right):
            results.append({"audioStreamOrdinal": index, "passed": False,
                            "reason": "Audio stream counts differ"})
            continue
        a, b = left[index], right[index]
        a_hashes = [p.get("data_hash") for p in a["packets"]]
        b_hashes = [p.get("data_hash") for p in b["packets"]]
        complete_hashes = a["allPacketPayloadHashesPresent"] and b["allPacketPayloadHashesPresent"]
        payload_equal = complete_hashes and a_hashes == b_hashes
        stream_equal = a["streamCopyPayloadSHA256"] == b["streamCopyPayloadSHA256"]
        parameters_equal = all(a[k] == b[k] for k in ("codecName", "profile", "sampleRate", "channels"))
        mismatches = [
            i for i in range(max(len(a_hashes), len(b_hashes)))
            if i >= len(a_hashes) or i >= len(b_hashes) or a_hashes[i] != b_hashes[i]
        ]
        results.append({
            "audioStreamOrdinal": index,
            "passed": payload_equal and stream_equal and parameters_equal,
            "sourcePacketCount": len(a_hashes), "outputPacketCount": len(b_hashes),
            "orderedPacketPayloadHashesIdentical": payload_equal,
            "sourceStreamCopyPayloadSHA256": a["streamCopyPayloadSHA256"],
            "outputStreamCopyPayloadSHA256": b["streamCopyPayloadSHA256"],
            "streamCopyPayloadSHA256Identical": stream_equal,
            "codecProfileRateChannelsIdentical": parameters_equal,
            "firstMismatchingPacketIndices": mismatches[:20],
            "totalMismatchingPacketPositions": len(mismatches),
        })
    return {
        "passed": len(left) == len(right) and all(r["passed"] for r in results),
        "sourceAudioStreamCount": len(left), "outputAudioStreamCount": len(right),
        "streams": results,
        "method": "Match ordered compressed-audio packet SHA256 lists and FFmpeg stream-copy payload SHA256",
    }


GATES = ['身份与主要造型', '全部可见区覆盖', '保护者', '边缘与遮挡']


def no_protected_subject(report):
    return report['protect'].strip().casefold() in ('无', 'none')


def verdict(record):
    gates = record['gates']
    if any(g['status'] == '拒收' for g in gates):
        return '拒收'
    complete = (record.get('sourceSeen') is True and record.get('outputSeen') is True
                and type(record.get('speed')) in (int,float) and record['speed']==1
                and all(isinstance(record.get(k), str) and record[k].strip()
                        for k in ('reviewer','player','date','coverage'))
                and all(g['status'] in (['通过','不适用'] if g['item']=='保护者' and no_protected_subject(record) else ['通过'])
                        and isinstance(g.get('evidence'), str) and g['evidence'].strip() for g in gates))
    return '通过' if complete else '待复核'


def verify(folder, draft):
    report_path = folder/'qc.json'
    info = json.loads(report_path.read_text(encoding='utf8'))
    record = json.loads(draft.read_text(encoding='utf-8-sig'))
    if record['qcSHA256'] != sha256_file(report_path) or info['technical'] != 'passed':
        raise ValueError('报告不符或技术未通过')
    if any(record.get(k)!=info[k] for k in ('target','protect')):
        raise ValueError('目标或保护者与报告不符')
    for key in ('source','output'):
        asset = info[key]
        if record[key+'SHA256'] != asset['fileSHA256'] or sha256_file(Path(asset['path'])) != asset['fileSHA256']:
            raise ValueError('源片或候选已变更，重新核验')
    if [g['item'] for g in record['gates']] != GATES:
        raise ValueError('角色检查项缺失或顺序错误')
    for gate in record['gates']:
        if gate['status'] not in ('拒收','待复核','通过','不适用'):
            raise ValueError('未知状态')
    if any(g['status']=='拒收' and not (isinstance(g.get('evidence'),str) and g['evidence'].strip()) for g in record['gates']):
        raise ValueError('拒收项须填写可核对的缺陷证据')
    result = verdict(record)
    print(json.dumps({'manualRecord':result, 'recheckedFileHashes':True, 'automaticVisualAcceptance':False},ensure_ascii=False))
    return 0 if result == '通过' else 3 if result == '拒收' else 2


def local_url(path, folder):
    try:
        return quote(Path(os.path.relpath(path,folder)).as_posix(),safe='/')
    except ValueError:
        return Path(path).as_uri()


def page(report, folder):
    fields = {k+'SHA256':report[k]['fileSHA256'] for k in ('source','output')}
    fields['qcSHA256'] = sha256_file(folder/'qc.json')
    fields['target'] = report['target']
    fields['protect'] = report['protect']
    videos = ''.join(f'<figure><figcaption>{label}</figcaption><video controls muted playsinline preload="metadata" src="{local_url(report[k]["path"],folder)}"></video><button onclick="watch({i})">从头以 1× 播放{label}</button></figure>' for i,(k,label) in enumerate([('source','原片'),('output','候选')]))
    rows = ''.join(f'<div class="gate"><strong>{item}</strong><select><option>待复核</option><option>通过</option><option>拒收</option>'+ ('<option>不适用</option>' if item=='保护者' and no_protected_subject(report) else '') +'</select><input placeholder="覆盖区间、问题 PTS、证据或不适用原因"></div>' for item in GATES)
    anchors = ''.join(f'<button onclick="jump({t})">{t:.3f}s · {escape(label)}</button>' for t,label in report['markers'])
    header = f'''<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>H3 角色验收</title>
<style>body{{background:#141c26;color:#edf4ff;font:16px/1.65 system-ui;margin:auto;padding:24px;max-width:1250px}}section{{display:flex;gap:12px;flex-wrap:wrap}}figure{{margin:0;flex:1 1 300px}}video{{width:100%;height:53vh;background:black}}button,select,input{{padding:8px;background:#263649;color:inherit;border:1px solid #667994;border-radius:6px;font:inherit;margin:4px}}button{{cursor:pointer}}.gate{{display:flex;align-items:center;flex-wrap:wrap}}.gate strong{{min-width:10em}}.gate input,#coverage{{flex:1;min-width:50%}}code{{overflow-wrap:anywhere}}a{{color:#9eddff}}</style><h1>H3 角色验收 · 待人工复核</h1>
<p>替换：{escape(report['target'])}　保护：{escape(report['protect'])}</p><p>技术检查通过 · 原声包：{'一致' if report['audioStreamCopy']['passed'] else '不一致'} · <a href="qc.json">逐帧时间对照</a><br>候选 SHA-256：<code>{fields['outputSHA256']}</code></p>
<section>{videos}</section><p>{anchors}</p><input type="number" id="time" step="0.001" min="0" value="0"><button onclick="jump(Number(el('time').value))">两片定位</button><button onclick="el('time').value=videos[1].currentTime.toFixed(6)">读候选秒数</button>
<p>定位仅供复查。文字、孤立美甲、约 10% 构图偏差不单独判失败。确认一处角色硬伤即可拒收；通过须看完两片并逐项记录。播放结束不会自动签核。</p>{rows}
<p><input id="reviewer" placeholder="复核人"><input id="player" placeholder="实际播放器"><input id="date" type="date"><input id="coverage" placeholder="两片观看范围、目标出镜区间与来源表"></p>
<label><input type="checkbox" id="sourceSeen">实际连续 1× 看完整原片</label> <label><input type="checkbox" id="outputSeen">实际连续 1× 看完整候选</label><p><button onclick="save()">导出人工记录</button><span id="msg"></span></p><script>
const base={json.dumps(fields,ensure_ascii=False).replace('<',chr(92)+'u003c')};'''
    return header + '''
const el=id=>document.getElementById(id), videos=[...document.querySelectorAll('video')];
function jump(t){if(!Number.isFinite(t)||t<0)return;for(const v of videos){v.pause();v.currentTime=t}el('time').value=t}
async function watch(i){jump(0);videos[i].playbackRate=1;try{await videos[i].play()}catch{el('msg').textContent='请用本地播放器检查媒体'}}
function save(){const r={...base,createdUTC:new Date().toISOString(),speed:1,gates:[...document.querySelectorAll('.gate')].map(d=>({item:d.querySelector('strong').textContent,status:d.querySelector('select').value,evidence:d.querySelector('input').value.trim()}))};
for(const k of ['reviewer','player','date','coverage'])r[k]=el(k).value.trim();for(const k of ['sourceSeen','outputSeen'])r[k]=el(k).checked;
const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(r,null,2)],{type:'application/json'}));a.download='H3-'+base.outputSHA256.slice(0,12)+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);el('msg').textContent='已导出。用 verify 核对文件和逐项结论。'}
</script></html>'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='action',required=True)
    make = sub.add_parser('build')
    for key in ('source','output','out'):
        make.add_argument('--'+key,type=Path,required=True)
    make.add_argument('--target',required=True)
    make.add_argument('--protect',required=True)
    make.add_argument('--mark',action='append',default=[],metavar='SECONDS=LABEL')
    check = sub.add_parser('verify')
    check.add_argument('--out',type=Path,required=True)
    check.add_argument('--record',type=Path,required=True)
    args = parser.parse_args()
    folder = args.out.resolve()
    if args.action == 'verify':
        return verify(folder,args.record)
    if not args.target.strip() or not args.protect.strip():
        raise ValueError('须明确目标和保护者，无保护者写无')
    markers=[]
    for mark in args.mark:
        stamp_value,_,label = mark.partition('=')
        time = float(stamp_value)
        if not label.strip() or not 0 <= time < float('inf'):
            raise ValueError('定位格式：秒数=标签')
        markers.append((time,label))
    if folder.exists():
        raise ValueError('请指定新目录，防止覆盖既有验收')
    ffmpeg, ffprobe = [find_tool(k,None) for k in ('ffmpeg','ffprobe')]
    report = dict(schema=1,technical='failed',visual='待复核',markers=markers,target=args.target,protect=args.protect)
    for key in ('source','output'):
        report[key] = inspect_asset(ffmpeg,ffprobe,getattr(args,key).resolve())
    src,dst = report['source'],report['output']
    if src['status']==dst['status']=='passed':
        report['audioStreamCopy'] = compare_audio(src,dst)
        try:
            alignment = report['videoPTSAlignment'] = frame_alignment(src,dst)
            if alignment['passed']:
                report['technical']='passed'
            if any(t > dst['video']['lastPTSSeconds']+1e-6 for t,_ in markers):
                raise ValueError('定位超出视频最后一帧')
        except ValueError as exc:
            report.update(technical='failed',reason=str(exc))
    folder.mkdir(parents=True,exist_ok=False)
    (folder/'qc.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')
    if report['technical']!='passed':
        print('技术未通过，见 qc.json')
        return 1
    (folder/'review.html').write_text(page(report,folder),encoding='utf8')
    print('技术通过，视觉待复核：',folder/'review.html')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError,ValueError,KeyError,TypeError,IndexError,AttributeError) as exc:
        sys.exit('H3 review: '+str(exc))

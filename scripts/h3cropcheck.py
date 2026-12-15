"""Draw tracked crops on the uncropped source and test supplied visible-body bounds.
No network, detector or automatic visual sign-off. Coordinates are [x0,y0,x1,y1).
"""
import argparse
import json
from pathlib import Path
import sys
from h3review import find_tool, json_probe, sha256_file, run


def read_rows(path):
    rows = json.loads(path.read_text(encoding='utf-8-sig'))
    if not isinstance(rows, list) or not rows:
        raise ValueError('需要非空 JSON 数组')
    result = {}
    for row in rows:
        f, rect = row['f'], row['rect']
        if type(f) is not int or f < 0 or f in result:
            raise ValueError('非法或重复源帧号')
        if not isinstance(rect, list) or len(rect) != 4 or any(type(x) is not int for x in rect):
            raise ValueError('rect 须为四个整数像素坐标')
        result[f] = rect
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ('source', 'track', 'out', 'visible'):
        parser.add_argument('--'+key, type=Path, required=key != 'visible')
    parser.add_argument('--video', type=Path, help='绑定即将上传的物理裁片，供 submit/run 核对')
    args = parser.parse_args()
    video_hash = sha256_file(args.video) if args.video else None
    if args.out.exists():
        raise ValueError('请指定新目录，保留已有证据')
    track = read_rows(args.track)
    visible = read_rows(args.visible) if args.visible else {}
    if not visible.keys() <= track.keys():
        raise ValueError('身体标注有不在轨迹内的帧号')
    indices = list(track)
    if len(indices)>1 and (abs(indices[1]-indices[0]) != 1 or any(b-a != indices[1]-indices[0] for a,b in zip(indices,indices[1:]))):
        raise ValueError('每份文件只能含一条连续正序或倒序轨迹')
    ffmpeg, ffprobe = [find_tool(k,None) for k in ('ffmpeg','ffprobe')]
    info = json_probe(ffprobe,args.source,'-select_streams','v:0','-count_frames','-show_streams')['streams'][0]
    w,h,n = int(info['width']),int(info['height']),int(info['nb_read_frames'])
    if any(int(row.get('rotation',0))%360 for row in info.get('side_data_list',[])) or int(info.get('tags',{}).get('rotate',0))%360:
        raise ValueError('先校正旋转信息，再在同一坐标系标注')
    for table in (track, visible):
        for f,(l,t,r,b) in table.items():
            if not (f<n and 0<=l<r<=w and 0<=t<b<=h):
                raise ValueError(f'f{f} 超出源片帧数或画幅')
    args.out.mkdir(parents=True)
    def box(rect,color):
        x,y,r,b=rect
        return f'drawbox=x={x}:y={y}:w={r-x}:h={b-y}:color={color}:t=4'
    # Commands are evaluated on the original display frame, before any downscaling.
    # Chunk long expressions to keep them below Windows command line limits.
    ordered=sorted(indices)
    results=[]
    for start in range(0,len(ordered),48):
        batch=ordered[start:start+48]
        filters=[f'trim=start_frame={batch[0]}:end_frame={batch[-1]+1}', 'setpts=PTS-STARTPTS']
        for j,f in enumerate(batch):
            crop=track[f]; bounds=visible.get(f); out=[]
            filters.append(box(crop,'yellow')+f":enable='eq(n,{j})'")
            if bounds:
                out=[side for side,x in zip(['left','top','right','bottom'],[crop[0]-bounds[0],crop[1]-bounds[1],bounds[2]-crop[2],bounds[3]-crop[3]]) if x>0]
                filters.append(box(bounds,'red' if out else 'lime')+f":enable='eq(n,{j})'")
            results.append(dict(f=f,rect=crop,visible=bounds,outside=out,image=f'f{f:06d}.jpg'))
        filters.append("scale='min(1280,iw)':-2")
        run([ffmpeg,'-v','error','-nostdin','-xerror','-noautorotate','-i',str(args.source),'-map','0:v:0','-vf',','.join(filters),'-an','-fps_mode','passthrough','-q:v','3','-start_number',str(batch[0]),'-frames:v',str(len(batch)),str(args.out/'f%06d.jpg')])
    if any(not (args.out/row['image']).is_file() for row in results):
        raise ValueError('叠框图输出数量不完整')
    bad=[r['f'] for r in results if r['outside']]
    missing=sorted(track.keys()-visible.keys())
    status='超出裁框' if bad else '待核活动范围' if missing else '已标注矩形均在框内'
    report=dict(status=status,automaticVisualAcceptance=False,sourceSHA256=sha256_file(args.source),trackSHA256=sha256_file(args.track),visibleSHA256=sha256_file(args.visible) if args.visible else None,width=w,height=h,unmarked=missing,overflow=bad,frames=results)
    report['videoSHA256'] = video_hash
    (args.out/'crop.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')
    print(status,'| 帧数',len(track),'| 越界',len(bad),'| 未标注',len(missing))
    return 3 if bad else 2 if missing else 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (ValueError,OSError,RuntimeError,KeyError,TypeError,IndexError) as exc:
        sys.exit('H3 crop check: '+str(exc))

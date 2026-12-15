#!/usr/bin/env node
/**
 * h3swap.mjs — H3 角色替换 · 本地处理脚本（零依赖 Node >= 18）
 *
 * 已实现（不依赖 RunningHub）：
 *   doctor              检查 ffmpeg / ffprobe
 *   preflight           开工前检查：密钥是否设置（不回显值）+ 显存/分辨率提醒
 *   probe  <video>      读视频元信息（时长/分辨率/fps）
 *   plan   <video>      按镜头切段 → 段表 JSON（起点/时长/切段理由）
 *   tail   <video> <out> 抽最后一帧 → 尾帧图（接力锚点）
 *   concat <out> <in...> 按参数顺序拼接（规格一致走流拷贝，否则重编码）
 *   checksheet <segments.json> --prompts <dir|json> [--out f.json] [--strict]
 *          生成「检查模式」逐段注入清单：#202=false / #76=最终提示词全文
 *
 * RunningHub 调用层（国内 .cn / 国际 .ai · AI 应用 API，openapi/v2）：
 *   upload   <file>                    上传素材 → 返回 fileName（1 天有效，带本地缓存）
 *   submit   --sheet f.json --seg N [--app ID] [素材参数] [--dry-run]
 *                                      提交一段 → taskId（POST /run/ai-app/{appId}）
 *   status   <taskId>                  查询一次状态（POST /query）
 *   cancel   <taskId>                  取消任务（注意路径是 /task/openapi/cancel，不在 /openapi/v2 下）
 *   wait     <taskId> [--timeout 1800] 轮询到终态（SUCCESS/FAILED）
 *   download <taskId> --out-dir d [--prefix seg01]
 *                                      下载结果（按 outputType 分视频/图片）
 *   run      --sheet f.json --seg N [--app ID] [素材参数]
 *                                      一步：上传(缓存)→提交→轮询→下载
 *
 * 字段格式按国内/国际站《调用 AI 应用》最新文档（2026-12-07 更新）：
 *   nodeInfoList 的 fieldValue 一律为字符串；未启用的图像槽显式填 "None"；
 *   #7 用 fieldName=file；#139.aspect_ratio 带 fieldData。
 * 默认规格（2026-12-07 用户修正）：megapixels 0.7 × 二采放大 1.5；
 *   宽高比未指定时自动跟随参考视频（ffprobe 探测 → 最接近的 COMBO 档）；
 *   提示词默认手写（#202=false），不走 Qwen；
 *   OOM 时把 #128=4 / #129=2（--oom-safe）后重跑该段。
 *   ★ 官方示例的 nodeInfoList 只含 #7/#198/#183/#185/#187/#58/#63/#202/#76/#139/#146/#128/#129，
 *     **不含 #173/#163**（无锚点版）。本脚本默认照此注入；只有显式 --anchor / --anchor-nodes
 *     才补 #173/#163（旧带锚点 app 用），避免 node_not_found。
 *   顶层可选：instanceType(default|plus|ultra)、usePersonalQueue、retainSeconds(10~180)、webhookUrl。
 *
 * 环境变量：
 *   RUNNINGHUB_API_KEY   必填，只从环境变量读取，不回显、不落盘
 *   RUNNINGHUB_BASE      可选，默认 https://www.runninghub.cn
 *   RUNNINGHUB_APP_ID    可选，AI 应用 ID（也可用 --app 传），默认示例 ID
 *   RUNNINGHUB_ANCHOR_NODES 可选，true=兼容旧带锚点 app（注入 #173/#163）
 *
 * 用法示例：
 *   node h3swap.mjs doctor
 *   node h3swap.mjs probe  "参考视频.mp4"
 *   node h3swap.mjs plan   "参考视频.mp4" --out ./segments.json --threshold 0.3
 *   node h3swap.mjs tail   "seg01.mp4" ./seg01_tail.png
 *   node h3swap.mjs concat ./成片.mp4 ./seg01.mp4 ./seg02.mp4
 *   node h3swap.mjs checksheet ./segments.json --prompts ./final_prompts --out ./check-sheet.json
 */

import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { rmdirSync, createReadStream, renameSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';

/* ------------------------------ 基础工具 ------------------------------ */

function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { opts._.push(a); continue; }
    const k = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) opts[k] = true;
    else { opts[k] = next; i++; }
  }
  return opts;
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`${cmd} 启动失败：${r.error.message}`);
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}

function which(bin) {
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [bin], { encoding: 'utf8' });
  return r.status === 0 && (r.stdout || '').trim().length > 0;
}

let FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
let FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

function ensureFF() {
  const miss = [];
  if (!which(FFMPEG)) miss.push('ffmpeg');
  if (!which(FFPROBE)) miss.push('ffprobe');
  if (miss.length) {
    throw new Error(`缺少 ${miss.join(' / ')}。安装方案：\n` +
      '  winget:  winget install --id Gyan.FFmpeg -e\n' +
      '  scoop:   scoop install ffmpeg\n' +
      '  免提权:  下载 gyan.dev 便携版，解压后设 FFMPEG_PATH / FFPROBE_PATH');
  }
}

function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }
function round2(n) { return Math.round(n * 100) / 100; }
function die(msg) { console.error(`[错误] ${msg}`); process.exit(1); }
function log(msg) { console.log(msg); }

const MIN_SEG = 3;   // 仅用于长镜头内部找停顿，绝不合并检测到的短镜头
const MAX_SEG = 10;  // 长镜头的初始规划上限，不是最佳时长

/* ------------------------------ doctor ------------------------------ */

function cmdDoctor() {
  log('== H3 角色替换 · 环境体检 ==');
  log(`ffmpeg  ${which(FFMPEG) ? 'OK' : '缺失'}`);
  log(`ffprobe ${which(FFPROBE) ? 'OK' : '缺失'}`);
  log(`node    ${process.version}`);
  const hasKey = Boolean(process.env.RUNNINGHUB_API_KEY && String(process.env.RUNNINGHUB_API_KEY).trim());
  log(`RunningHub 端点：${RH_BASE}（openapi/v2）`);
  log(`密钥 ${hasKey ? '已设置（值不显示）' : '未设置'}`);
  const hasFetch = typeof fetch === 'function';
  const hasForm = typeof FormData === 'function';
  log(`fetch ${hasFetch ? 'OK' : '缺失（需 Node >= 18）'} / FormData ${hasForm ? 'OK' : '缺失'}`);
  return which(FFMPEG) && which(FFPROBE) ? 0 : 1;
}

/* ------------------------------ preflight ------------------------------ */

/**
 * 开工前检查：只报告密钥「已设置/未设置」，绝不打印密钥值。
 * 同时按工作流 #143 Note 的硬规则，提醒所选分辨率与显存档位是否匹配。
 * 用法：preflight [--key-name RUNNINGHUB_API_KEY] [--mp 0.7] [--upscale 1.5] [--vram 24|48]
 */
function cmdPreflight(opts) {
  const keyName = typeof opts['key-name'] === 'string' ? opts['key-name'] : 'RUNNINGHUB_API_KEY';
  const hasKey = Boolean(process.env[keyName] && String(process.env[keyName]).trim());

  log('== H3 角色替换 · 开工前检查 ==');
  log(`密钥 ${keyName}：${hasKey ? '已设置（值不显示）' : '未设置'}`);
  log(`ffmpeg ${which(FFMPEG) ? 'OK' : '缺失'} / ffprobe ${which(FFPROBE) ? 'OK' : '缺失'}`);

  const mp = num(opts.mp, 0.7);
  const up = num(opts.upscale, 1.5);
  const vram = num(opts.vram, 24);
  // 24G 真正瓶颈是一采 megapixels（× 段帧数）：默认 0.7×1.5 在 ≤226 帧可跑，
  // 实测 243 帧会 OOM；更长段用 --attn-group 4 --ffn-chunk 2 或换 Plus。
  // 旧 #143 Note 的「0.4×1.4」是 340 帧/14s 的口径，别拿它卡短段默认。
  const over24 = mp > 0.7 + 1e-9;
  log(`\n分辨率规格：megapixels ${mp} × 放大 ${up} → 约 ${round2(mp * up)} MP（按 64 对齐）`);
  log('默认规格：megapixels 0.7 × 二采 1.5（用户 2026-12-07 修正）；提示词默认手写 #202=false；画幅默认跟随参考视频。');
  log('显存经验：24G 上 0.7×1.5 在 ≤226 帧（约 9.4s）可跑，实测 243 帧会 OOM；Plus/48G 可把 megapixels 提到 1.5。');
  if (vram <= 24 && over24) {
    log(`[提醒] 当前按 24G 检查：megapixels ${mp} > 0.7，长段大概率 OOM。请改用 Plus/48G（可提到 1.5），或降回 0.7，或 OOM 时用 --attn-group 4 --ffn-chunk 2 重试。`);
  } else if (vram <= 24) {
    log('[显存] 24G 默认 0.7×1.5 可用；单段 ≤226 帧安全，接近/超过 243 帧请先切短段或备好 4/2 显存策略。');
  } else {
    log('[显存] 按 48G/Plus 检查：可把 megapixels 提到 1.5（放大 1.5）——这是用户目标规格，先用单段最低成本验证；会员权益以官网当期为准。');
  }
  log('[OOM 处理] 若提交后报 out of memory：同一段加 --attn-group 4 --ffn-chunk 2 重跑；仍不行再降 megapixels。');
  log('\n会员等级/价格/显存权益以平台官网当期页面为准，按已授权范围执行。');

  const ok = hasKey && which(FFMPEG) && which(FFPROBE);
  return ok ? 0 : 1;
}

/* ------------------------------ probe ------------------------------ */

function probeVideo(file) {
  if (!existsSync(file)) throw new Error(`文件不存在：${file}`);
  const r = run(FFPROBE, ['-v', 'error', '-show_entries',
    'format=duration:stream=index,codec_type,width,height,r_frame_rate,avg_frame_rate,duration',
    '-of', 'json', file]);
  if (r.code !== 0) throw new Error(`ffprobe 失败：${r.err.slice(0, 400)}`);
  const j = JSON.parse(r.out);
  const v = (j.streams || []).find((s) => s.codec_type === 'video');
  if (!v) throw new Error('未找到视频流');
  const [num0, den0] = String(v.avg_frame_rate || v.r_frame_rate || '24/1').split('/').map(Number);
  const fps = den0 ? num0 / den0 : 24;
  return {
    file,
    duration: num(v.duration, num(j.format?.duration, 0)),
    width: v.width || 0,
    height: v.height || 0,
    fps: round2(fps),
  };
}

/**
 * 按源视频宽高推 COMBO 画幅档（默认跟随参考视频，用户 2026-12-07 要求）。
 * 取最接近的长宽比；奇偶数/轻微非标准尺寸也能落到最近的档。
 */
const ASPECT_PRESETS = [
  { key: '1:1 (Square)', w: 1, h: 1 },
  { key: '2:3 (Portrait Photo)', w: 2, h: 3 },
  { key: '3:2 (Photo)', w: 3, h: 2 },
  { key: '3:4 (Portrait Standard)', w: 3, h: 4 },
  { key: '4:3 (Standard)', w: 4, h: 3 },
  { key: '9:16 (Portrait Widescreen)', w: 9, h: 16 },
  { key: '16:9 (Widescreen)', w: 16, h: 9 },
  { key: '21:9 (Ultrawide)', w: 21, h: 9 },
];
function aspectFromVideo(file) {
  if (!file || !existsSync(file)) return null;
  try {
    const { width, height } = probeVideo(file);
    if (!width || !height) return null;
    const ratio = width / height;
    let best = null;
    let bestErr = Infinity;
    for (const p of ASPECT_PRESETS) {
      const err = Math.abs(Math.log(ratio / (p.w / p.h)));
      if (err < bestErr) { bestErr = err; best = p.key; }
    }
    return best;
  } catch { return null; }
}

function cmdProbe(opts) {
  const file = opts._[1];
  if (!file) die('用法：h3swap.mjs probe <video>');
  const info = probeVideo(file);
  const guess = aspectFromVideo(file);
  log(JSON.stringify({ ...info, aspect_guess: guess }, null, 2));
  return 0;
}

/* ------------------------------ plan ------------------------------ */

/** 用 ffmpeg scene detection 找镜头切换点（秒） */
function detectScenes(file, threshold) {
  const r = run(FFMPEG, ['-hide_banner', '-nostats', '-i', file,
    '-vf', `select='gt(scene,${threshold})',showinfo`, '-f', 'null', '-']);
  // showinfo 写到 stderr；解析 pts_time
  const times = [];
  const re = /pts_time:([0-9]+(?:\.[0-9]+)?)/g;
  let m;
  while ((m = re.exec(r.err)) !== null) {
    const t = Number(m[1]);
    if (Number.isFinite(t) && t > 0) times.push(t);
  }
  return [...new Set(times)].sort((a, b) => a - b);
}

/** 用静音检测找长镜头内部的可切点（说话停顿处） */
function detectSilences(file) {
  const r = run(FFMPEG, ['-hide_banner', '-nostats', '-i', file,
    '-af', 'silencedetect=noise=-35dB:d=0.35', '-f', 'null', '-']);
  const starts = [];
  const re = /silence_start:\s*([0-9]+(?:\.[0-9]+)?)/g;
  let m;
  while ((m = re.exec(r.err)) !== null) {
    const t = Number(m[1]);
    if (Number.isFinite(t) && t > 0) starts.push(round2(t));
  }
  return starts;
}

/** 先保留所有切镜候选，再在单镜头内部切长段。需人工核对闪光/漏切。 */
function buildSegments(info, scenes, silences) {
  const dur = info.duration;
  if (dur <= 0) throw new Error('视频时长为 0，无法切段');
  const merged = [0, ...scenes.filter((t) => t > 0 && t < dur), dur];

  // 3) 长镜头（相邻边界 > MAX_SEG）按静音点再切；没有静音点就等分
  const final = [merged[0]];
  for (let i = 1; i < merged.length; i++) {
    const s = final[final.length - 1];
    const e = merged[i];
    if (e - s <= MAX_SEG) { final.push(e); continue; }
    const cand = silences.filter((t) => t > s + MIN_SEG && t < e - MIN_SEG);
    let cursor = s;
    while (e - cursor > MAX_SEG) {
      const target = Math.min(cursor + MAX_SEG, e - MIN_SEG);
      const pick = cand.filter((t) => t > cursor + MIN_SEG && t <= target)
        .sort((a, b) => b - a)[0];
      const cut = pick || target;
      final.push(cut);
      cursor = cut;
    }
    final.push(e);
  }

  // 4) 生成段表
  const segments = [];
  for (let i = 0; i < final.length - 1; i++) {
    const start = final[i];
    const end = final[i + 1];
    const d = Number((end - start).toFixed(9));
    if (d <= 0) throw new Error('切点未严格递增，请核实显示时间。');
    segments.push({
      index: segments.length + 1,
      start,
      duration: d,
      cut_reason: start === 0 ? 'start' : scenes.includes(start) ? 'shot' : 'split_long',
    });
  }
  return segments;
}

function cmdPlan(opts) {
  const file = opts._[1];
  if (!file) die('用法：h3swap.mjs plan <video> [--out segments.json] [--threshold 0.3]');
  ensureFF();
  const threshold = num(opts.threshold, 0.3);
  const info = probeVideo(file);
  log(`[plan] 视频：${info.duration}s  ${info.width}x${info.height}  ${info.fps}fps`);
  const scenes = detectScenes(file, threshold);
  log(`[plan] 镜头切点（阈值 ${threshold}）：${scenes.length ? scenes.join(', ') : '无'}`);
  const silences = detectSilences(file);
  log(`[plan] 静音点：${silences.length ? silences.length + ' 个' : '无'}`);
  const segments = buildSegments(info, scenes, silences);
  const table = { source: path.resolve(file), fps: info.fps,
    total_duration: info.duration, review_required: true, detected_cuts: scenes, segments };
  log(`[plan] 切成 ${segments.length} 段：`);
  for (const s of segments) {
    log(`  #${s.index}  ${s.start}s → ${round2(s.start + s.duration)}s  (${s.duration}s, ${s.cut_reason})`);
  }
  const out = typeof opts.out === 'string' ? opts.out : './segments.json';
  writeFileSync(out, JSON.stringify(table, null, 2), 'utf8');
  log(`[plan] 段表已写入 ${path.resolve(out)}`);
  return 0;
}

/* ------------------------------ tail ------------------------------ */

function cmdTail(opts) {
  const file = opts._[1];
  const out = opts._[2];
  if (!file || !out) die('用法：h3swap.mjs tail <video> <out.png>');
  ensureFF();
  // -sseof -0.15 从末尾回退取最后一帧；部分编码回退不足会取到倒数几帧，用 -update 1 单帧输出
  const r = run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y',
    '-sseof', '-0.5', '-i', file, '-frames:v', '1', '-update', '1', out]);
  if (r.code !== 0) die(`抽尾帧失败：${r.err.slice(0, 400)}`);
  log(`[tail] 尾帧图已写入 ${path.resolve(out)}`);
  return 0;
}

/* ------------------------------ concat ------------------------------ */

function cmdConcat(opts) {
  const args = opts._.slice(1);
  if (args.length < 2) die('用法：h3swap.mjs concat <out.mp4> <seg1.mp4> <seg2.mp4> ...');
  ensureFF();
  const out = path.resolve(args[0]);
  const ins = args.slice(1).map((f) => path.resolve(f));
  for (const f of ins) if (!existsSync(f)) die(`段文件不存在：${f}`);

  // 读第一段规格，检查一致性
  const first = probeVideo(ins[0]);
  let consistent = true;
  for (const f of ins.slice(1)) {
    const p = probeVideo(f);
    if (p.width !== first.width || p.height !== first.height || Math.abs(p.fps - first.fps) > 0.1) {
      consistent = false;
      break;
    }
  }
  log(`[concat] 基准规格 ${first.width}x${first.height} @${first.fps}fps；` +
    (consistent ? '各段一致 → 流拷贝' : '各段不一致 → 重编码'));

  // ffmpeg concat 用文件名清单；Windows 路径需转义单引号并把反斜杠转正斜杠
  const listFile = path.join(path.dirname(out), '.h3swap_concat.txt');
  const lines = ins.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`);
  writeFileSync(listFile, lines.join('\n') + '\n', 'utf8');

  const base = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile];
  const tail = consistent
    ? ['-c', 'copy', '-movflags', '+faststart', out]
    : ['-vf', `scale=${first.width}:${first.height}:force_original_aspect_ratio=decrease,pad=${first.width}:${first.height}:(ow-iw)/2:(oh-ih)/2`,
       '-r', String(first.fps), '-c:v', 'libx264', '-crf', '19', '-pix_fmt', 'yuv420p',
       '-c:a', 'aac', '-movflags', '+faststart', out];
  const r = run(FFMPEG, [...base, ...tail]);
  if (r.code !== 0) die(`拼接失败：${r.err.slice(0, 600)}`);
  const result = probeVideo(out);
  log(`[concat] 成片已写入 ${out}（${result.duration}s，${result.width}x${result.height}）`);
  if (!consistent) log('[concat] 各段规格不同，已统一到第一段规格并重编码。');
  return 0;
}

/* ------------------------------ checksheet ------------------------------ */

/**
 * 生成「检查模式」逐段注入清单。
 * 检查模式：#202=false，#76=该段完整最终提示词全文；其余参数与生成模式一致。
 *
 * --prompts 支持两种形式：
 *   1) 目录：里面放 final_prompt_01.txt / final_prompt_02.txt ...（按段号两位补零）
 *   2) JSON：形如 { "1": "提示词全文", "2": "..." } 或 [ "第1段", "第2段" ]
 */
function loadPrompts(promptsArg, count) {
  if (!promptsArg || typeof promptsArg !== 'string') {
    throw new Error('checksheet 需要 --prompts <目录|json文件> 提供每段最终提示词');
  }
  if (!existsSync(promptsArg)) throw new Error(`提示词路径不存在：${promptsArg}`);

  const byIndex = {};
  if (statSync(promptsArg).isDirectory()) {
    const files = readdirSync(promptsArg).filter((f) => /\.(txt|md|json)$/i.test(f)).sort();
    for (let i = 1; i <= count; i++) {
      const tag = String(i).padStart(2, '0');
      const name = files.find((f) =>
        f === `final_prompt_${tag}.txt` || f === `final_prompt_${i}.txt` ||
        f === `final_prompt_${tag}.md` || f === `${tag}.txt` || f === `${i}.txt`);
      if (name) byIndex[i] = readFileSync(path.join(promptsArg, name), 'utf8').trim();
    }
  } else {
    const raw = readFileSync(promptsArg, 'utf8').trim();
    let obj;
    try { obj = JSON.parse(raw); }
    catch { throw new Error(`--prompts 指向的 JSON 无法解析：${promptsArg}`); }
    if (Array.isArray(obj)) obj.forEach((v, i) => { byIndex[i + 1] = String(v).trim(); });
    else Object.entries(obj).forEach(([k, v]) => { byIndex[Number(k)] = String(v).trim(); });
  }
  return byIndex;
}

function cmdChecksheet(opts) {
  const segFile = opts._[1];
  if (!segFile) die('用法：h3swap.mjs checksheet <segments.json> --prompts <目录|json> [--out f.json] [--strict]');
  if (!existsSync(segFile)) die(`段表不存在：${segFile}`);
  const table = JSON.parse(readFileSync(segFile, 'utf8'));
  const segs = table.segments || [];
  if (!segs.length) die('段表里没有 segments');

  const prompts = loadPrompts(opts.prompts, segs.length);
  const strict = opts.strict === true;
  const missing = [];
  const sheet = [];

  for (const s of segs) {
    const prompt = prompts[s.index] || '';
    if (!prompt) missing.push(s.index);
    // 检查模式只改 #202 与 #76；锚点字段只留给旧带锚点 app（--anchor-nodes），默认不写
    const withAnchor = opts['anchor-nodes'] === true;
    sheet.push({
      segment: s.index,
      start: s.start,
      duration: s.duration,
      mode: 'check',
      inject: {
        '#202': false,
        '#76': prompt,
        '#58': s.start,
        '#63': s.duration,
        '#13.duration': s.duration,
        ...(withAnchor ? {
          '#173': false,
          '#163': null,
        } : {}),
      },
      qc: [
        '只换指定角色，其他人保留原样',
        '所有出镜区间维持目标脸、发型和整身造型，遮挡后复现仍正确',
        '检查交叉、衣领、手臂和轮廓，文字不验，约10%构图偏差可接受',
        '无闪烁、无身份跳变、无崩坏帧',
        '时长 ≈ ' + s.duration + 's',
      ],
    });
  }

  if (missing.length) {
    const msg = `这些段缺最终提示词：${missing.join(', ')}。` +
      '检查模式 #76 必须是完整提示词全文，不能是大白话或留空。';
    if (strict) die(msg);
    console.error(`[checksheet 警告] ${msg}`);
  }

  const out = typeof opts.out === 'string' ? opts.out : './check-sheet.json';
  writeFileSync(out, JSON.stringify({
    source: table.source || '',
    note: '检查模式：#202=false，#76=最终提示词全文。默认无锚点（#173/#163 不注入）；'
      + '仅在有效图像链路中启用锚点，#163 使用本段同刻已替换的首帧。',
    segments: sheet,
  }, null, 2), 'utf8');

  log(`[checksheet] 已生成 ${segs.length} 段检查清单 → ${path.resolve(out)}`);
  for (const row of sheet) {
    const len = row.inject['#76'].length;
    log(`  #${row.segment}  ${row.start}s→${round2(row.start + row.duration)}s  ` +
      `#202=false  #76=${len}字${len === 0 ? '  [缺提示词]' : ''}` +
      (row.inject['#173'] !== undefined ? `  #173=${row.inject['#173']}` : '  [无锚点]'));
  }
  return 0;
}

/* ------------------------------ RunningHub 调用层（openapi/v2） ------------------------------ */

// 国内站与国际站接口路径完全一致；差异仅在域名与 AI 应用 ID（两站应用 ID 不同，不能串用）。
const RH_REGIONS = {
  cn: { base: 'https://www.runninghub.cn', appId: '2128050210202013698' },
  ai: { base: 'https://www.runninghub.ai', appId: '2128050541065486338' },
};
let RH_REGION = 'cn';
let RH_BASE = (process.env.RUNNINGHUB_BASE || RH_REGIONS.cn.base).replace(/\/+$/, '');
let RH_API = RH_BASE + '/openapi/v2';
const UPLOAD_CACHE = '.h3swap_uploads.json';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** --region cn|ai 覆盖 RUNNINGHUB_BASE 并决定默认 appId；未指定时按 RUNNINGHUB_BASE 推断站点。 */
function setRegion(opts) {
  const customBase = Boolean(process.env.RUNNINGHUB_BASE); // 自定义端点（测试/代理）优先，不被 --region 覆盖
  if (typeof opts.region === 'string') {
    const key = String(opts.region).toLowerCase();
    const r = RH_REGIONS[key];
    if (!r) throw new Error('--region 只支持 cn（国内）或 ai（国际）');
    RH_REGION = key;
    if (!customBase) RH_BASE = r.base; // 只有没设自定义端点时才切换域名
  } else {
    const found = Object.entries(RH_REGIONS).find(([, v]) => v.base === RH_BASE);
    if (found) RH_REGION = found[0];
  }
  RH_API = RH_BASE + '/openapi/v2';
}

/** 两种路由各取自己的 ID，不允许跨用或将裸参数 true 当成 ID。 */
function resolveAppId(opts) {
  const workflow = resolveKind(opts) === 'workflow';
  if (workflow ? opts.app !== undefined : opts.workflow !== undefined) {
    throw new Error('路由与 ID 不匹配：应用用 --app ID；工作流用 --kind workflow --workflow ID。');
  }
  const id = workflow ? (opts.workflow ?? process.env.RUNNINGHUB_WORKFLOW_ID)
    : (opts.app ?? process.env.RUNNINGHUB_APP_ID ?? RH_REGIONS[RH_REGION].appId);
  if (typeof id !== 'string' || !/^\d+$/.test(id.trim())) {
    throw new Error(`请提供有效数字 ID：${workflow ? '--kind workflow --workflow' : '--app'} ID。`);
  }
  return id.trim();
}

function apiKey() {
  const k = process.env.RUNNINGHUB_API_KEY;
  if (!k || !String(k).trim()) {
    throw new Error('未设置 RUNNINGHUB_API_KEY。请在当前会话设好环境变量再重试（不要把密钥写进文件或命令历史）。');
  }
  return String(k).trim();
}

function requireNet() {
  if (typeof fetch !== 'function') throw new Error('当前 Node 不支持 fetch，请升级到 Node 18+');
  if (typeof FormData !== 'function') throw new Error('当前 Node 不支持 FormData，请升级到 Node 18+');
}

/** POST JSON。错误信息里绝不带请求头，避免密钥外泄。 */
async function rhJson(pathname, payload) {
  requireNet();
  let res;
  try {
    res = await fetch(RH_API + pathname, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey()}` },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(90_000),
    });
  } catch (e) {
    throw new Error(`${pathname} 请求失败：${e.name === 'TimeoutError' ? '超时' : e.message}`);
  }
  const text = await res.text();
  let j;
  try { j = JSON.parse(text); }
  catch { throw new Error(`${pathname} 响应非 JSON（HTTP ${res.status}）：${text.slice(0, 300)}`); }
  if (!res.ok) {
    throw new Error(`${pathname} HTTP ${res.status}：${j.errorMessage || j.message || text.slice(0, 300)}`);
  }
  return j;
}

/** 上传单个文件 → fileName（注: 上传链接 1 天有效） */
async function rhUpload(file) {
  requireNet();
  if (!existsSync(file)) throw new Error(`文件不存在：${file}`);
  const buf = readFileSync(file);
  const form = new FormData();
  form.append('file', new Blob([buf]), path.basename(file));
  let res;
  try {
    res = await fetch(RH_API + '/media/upload/binary', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey()}` },  // 不设 Content-Type，让 fetch 自己带 boundary
      body: form,
      signal: AbortSignal.timeout(600_000),
    });
  } catch (e) {
    throw new Error(`上传失败：${e.name === 'TimeoutError' ? '超时' : e.message}`);
  }
  const text = await res.text();
  let j;
  try { j = JSON.parse(text); }
  catch { throw new Error(`上传响应非 JSON（HTTP ${res.status}）：${text.slice(0, 300)}`); }
  if (j.code !== 0 || !j.data) {
    throw new Error(`上传被拒（HTTP ${res.status}）：${j.message || text.slice(0, 300)}`);
  }
  return { fileName: j.data.fileName, size: j.data.size, type: j.data.type };
}

/* 上传缓存：同一文件（路径+大小+mtime）不重复上传。缓存不含任何密钥。 */
function loadUploadCache() {
  try { return JSON.parse(readFileSync(UPLOAD_CACHE, 'utf8')); } catch { return {}; }
}
function saveUploadCache(c) { writeFileSync(UPLOAD_CACHE, JSON.stringify(c, null, 2), 'utf8'); }

async function uploadCached(file, { refresh = false } = {}) {
  const st = statSync(file);
  // 缓存 key 含端点：国内 .cn 与国际 .ai 是两个账号空间，fileName 不能串用
  const key = `${RH_BASE}|${path.resolve(file)}|${st.size}|${Math.floor(st.mtimeMs)}`;
  const cache = loadUploadCache();
  const hit = cache[key];
  const fresh = hit && (Date.now() - (hit.at || 0) < 20 * 3600 * 1000); // 1 天有效期，留 4 小时余量
  if (hit && fresh && !refresh) {
    log(`[upload] 缓存命中 ${path.basename(file)} → ${hit.fileName}`);
    return hit.fileName;
  }
  const r = await rhUpload(file);
  if (!r.fileName) throw new Error(`上传成功但未返回 fileName：${file}`);
  cache[key] = { fileName: r.fileName, at: Date.now(), size: r.size };
  saveUploadCache(cache);
  log(`[upload] ${path.basename(file)} → ${r.fileName}（${r.size || '?'} bytes）`);
  return r.fileName;
}

/* 素材参数 → 待上传清单 */
function resolveResources(opts) {
  const s = (v) => (typeof v === 'string' && v ? v : null);
  const n = (v, d) => (v === undefined ? undefined : num(v, d));
  return {
    sourceVideo: s(opts.video),      // #7  LoadVideo
    roleImage: s(opts.role),         // #198 LoadImage = Picture 1
    anchorImage: s(opts.anchor),     // #163 LoadImage 首帧锚点
    extraImage2: s(opts.img2),       // #183 参考图像2
    extraImage3: s(opts.img3),       // #185 参考图像3
    extraImage4: s(opts.img4),       // #187 参考图像4
    // 宽高比默认跟随参考视频（用户 2026-12-07 要求）；探测不到才回落到脚本兜底
    aspect: typeof opts.aspect === 'string' && opts.aspect
      ? opts.aspect
      : (aspectFromVideo(s(opts.video)) || undefined), // #139
    mp: n(opts.mp, 0.7),
    multiple: n(opts.multiple, 64),
    upscale: n(opts.upscale, 1.5),   // #146
    attnGroup: n(opts['attn-group'], 1), // #128
    ffnChunk: n(opts['ffn-chunk'], 1),   // #129
    refLong: n(opts['ref-long'], 960),   // #41
  };
}

async function uploadResources(res, { refresh = false } = {}) {
  const out = { ...res };
  for (const [key, label] of [
    ['sourceVideo', '参考视频'], ['roleImage', '角色图'], ['anchorImage', '锚点图'],
    ['extraImage2', '参考图2'], ['extraImage3', '参考图3'], ['extraImage4', '参考图4'],
  ]) {
    if (res[key]) {
      try { out[key] = await uploadCached(res[key], { refresh }); }
      catch (e) { throw new Error(`${label}上传失败：${e.message}`); }
    }
  }
  return out;
}

/** #139.aspect_ratio 的 COMBO 定义，文档示例原样携带（国际/国内一致）。 */
const ASPECT_FIELD_DATA = '["COMBO", {"default": "1:1 (Square)", "options": ["1:1 (Square)", "2:3 (Portrait Photo)", "3:2 (Photo)", "3:4 (Portrait Standard)", "4:3 (Standard)", "9:16 (Portrait Widescreen)", "16:9 (Widescreen)", "21:9 (Ultrawide)"], "tooltip": "The aspect ratio for the output dimensions.", "multiselect": false}]';

/**
 * 构造 nodeInfoList —— 严格按国内/国际站《调用 AI 应用》最新文档示例（2026-12-07 更新）：
 *   - nodeId / fieldName / fieldValue 三项必有；fieldValue 一律字符串
 *   - 未启用的图像槽显式填字符串 "None"（不是省略、不是 null）
 *   - #7 用 fieldName="file"；#198/#183/#185/#187 用 "image"
 *   - #139.aspect_ratio 带 fieldData（COMBO 定义）
 *   - description 仅注释用，文档国内站为中文、国际站为 null，这里省略（可选）
 *   - ★ 官方示例不含 #173/#163；仅 anchorNodes=true（旧带锚点 app）才补这两项
 */
function buildNodeInfo(row, res, kind = 'app', anchorNodes = false) {
  const list = [];
  const s = (v) => (v === undefined || v === null ? '' : String(v));
  const push = (nodeId, fieldName, fieldValue, fieldData) => {
    const item = { nodeId: String(nodeId), fieldName, fieldValue: s(fieldValue) };
    if (fieldData !== undefined) item.fieldData = fieldData;
    list.push(item);
  };
  const inj = row.inject || {};
  const bool = (v, key) => {
    if (v === undefined || v === false || v === 'false') return false;
    if (v === true || v === 'true') return true;
    throw new Error(`${key} 必须为 true 或 false`);
  };
  if (typeof inj['#76'] !== 'string' || !inj['#76'].trim()) throw new Error('缺少 #76 提示词，停止提交。');
  if (!res.sourceVideo?.trim() || !res.roleImage?.trim()) throw new Error('缺少 --video 或 --role，停止提交。');
  if (![row.start, row.duration].every(v => ['string', 'number'].includes(typeof v) && String(v).trim() && Number.isFinite(Number(v))) ||
      Number(row.start) < 0 || Number(row.duration) <= 0) throw new Error('段表需要有效的 start ≥ 0 和 duration > 0。');
  const anchored = bool(inj['#173'], '#173');
  if (anchored && (!anchorNodes || !res.anchorImage)) throw new Error('#173=true 需要本段同刻 --anchor 图像。');
  if (!anchored && res.anchorImage) throw new Error('提供了 --anchor，但段表未开启 #173=true。');

  // 素材槽注入策略（2026-12-07 实测结论）：
  //   kind='app'      → 新版 AI App 含全部图槽节点（#183/#185/#187/#163），
  //                     未提供的槽显式填 "None"，可清掉上一次残留值。
  //   kind='workflow' → 旧 workflow 可能缺这些节点，填 "None" 也会抛
  //                     NODE_INFO_MISMATCH(node_not_found)，只能“有值才注入”。
  const fillNone = kind === 'app';
  const slot = (id, field, val) => {
    if (val) push(id, field, val);
    else if (fillNone) push(id, field, 'None');
  };
  slot(7, 'file', res.sourceVideo);
  slot(198, 'image', res.roleImage);
  slot(183, 'image', res.extraImage2);
  slot(185, 'image', res.extraImage3);
  slot(187, 'image', res.extraImage4);
  // 仅旧带锚点 app 需要；官方最新示例（无锚点版）不含这两项，默认不注入
  if (anchorNodes) {
    push(173, 'value', anchored);
    slot(163, 'image', res.anchorImage);
  }
  push(58, 'value', row.start);
  push(63, 'value', row.duration);
  // 提示词默认手写（用户 2026-12-07 要求）：#202=false，#76 必须是完整六段
  push(202, 'value', bool(inj['#202'], '#202'));
  push(76, 'value', typeof inj['#76'] === 'string' ? inj['#76'] : '');

  // 画幅 / 分辨率 / 放大 / 显存策略
  push(139, 'aspect_ratio', res.aspect || '9:16 (Portrait Widescreen)', ASPECT_FIELD_DATA);
  push(139, 'megapixels', res.mp !== undefined ? res.mp : 0.7);
  push(146, 'value', res.upscale !== undefined ? res.upscale : 1.5);
  push(128, 'value', res.attnGroup !== undefined ? res.attnGroup : 1);
  push(129, 'value', res.ffnChunk !== undefined ? res.ffnChunk : 1);

  // 可选覆盖：钉死 Qwen 提示词模板（仅当用户显式提供时才加，示例默认不含）
  if (typeof inj['#13.prompt'] === 'string' && inj['#13.prompt'].trim()) {
    push(13, 'prompt', inj['#13.prompt']);
  }
  if (typeof inj['#78.string_a'] === 'string' && inj['#78.string_a'].trim()) {
    push(78, 'string_a', inj['#78.string_a']);
  }
  // 备选画幅参数（文档示例不含，显式传入才加）
  if (res.multiple !== undefined) push(139, 'multiple', res.multiple);
  if (res.refLong !== undefined) push(41, 'largest_size', res.refLong);

  return list;
}


function readSheetRow(segFile, segIndex) {
  if (!segFile) throw new Error('缺少清单文件：用 --sheet <check-sheet.json|segments.json>');
  if (!existsSync(segFile)) throw new Error(`清单不存在：${segFile}`);
  const j = JSON.parse(readFileSync(segFile, 'utf8'));
  const segs = j.segments || [];
  if (!segs.length) throw new Error('清单里没有 segments');
  const row = segs.find((s) => Number(s.segment ?? s.index) === Number(segIndex));
  if (!row) throw new Error(`清单里找不到第 ${segIndex} 段（共 ${segs.length} 段）`);
  return row;
}

/* ------------------------------ upload / submit / status / wait / download / run ------------------------------ */

async function cmdUpload(opts) {
  const file = opts._[1];
  if (!file) throw new Error('用法：h3swap.mjs upload <file> [--refresh]');
  const fileName = await uploadCached(file, { refresh: opts.refresh === true });
  log(fileName);
  return 0;
}

async function checkCrop(opts, retry) {
  const flags = ['crop-report','crop-track','crop-source'];
  if (!flags.some(k => opts[k] !== undefined)) return;
  if (!flags.every(k => typeof opts[k] === 'string' && opts[k].trim()) || typeof opts.video !== 'string')
    throw new Error('裁片预检需要 --crop-report、--crop-track、--crop-source 和本地 --video');
  const report = JSON.parse(readFileSync(opts['crop-report'],'utf8').replace(/^\uFEFF/,''));
  const raw = readFileSync(opts['crop-track']);
  const rows = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/,''));
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(opts['crop-source'])) hash.update(chunk);
  if (hash.digest('hex') !== report.sourceSHA256 ||
      createHash('sha256').update(raw).digest('hex') !== report.trackSHA256 ||
      (retry && retry.sourceSHA256 !== report.sourceSHA256))
    throw new Error('原片或轨迹与裁框报告不匹配，请重新运行 h3cropcheck.py');
  if (!Array.isArray(rows) || !rows.length || !Array.isArray(report.frames) ||
      rows.length !== report.frames.length || !Array.isArray(report.overflow) ||
      !Array.isArray(report.unmarked)) throw new Error('裁框报告不完整');
  if (report.overflow.length) throw new Error(`身体越界，先调整裁框，源帧 ${report.overflow.slice(0,10).join(',')}`);
  if (!report.videoSHA256) throw new Error('裁框报告未绑定裁片，请用 h3cropcheck.py --video 重新生成');
  const clipHash = createHash('sha256');
  for await (const chunk of createReadStream(opts.video)) clipHash.update(chunk);
  if (clipHash.digest('hex') !== report.videoSHA256) throw new Error('实际裁片与裁框报告不匹配');
  if (opts.aspect !== undefined && opts.aspect !== aspectFromVideo(opts.video))
    throw new Error('指定 --aspect 与实际裁片画幅不符');
  const first = rows[0].f, last = rows[rows.length-1].f;
  if (retry && (Math.min(first,last)>retry.start || Math.max(first,last)<retry.end-1))
    throw new Error('裁片轨迹未覆盖完整的重试窗');
  const byFrame = new Map(report.frames.map(r => [r.f,r]));
  const step = rows.length > 1 ? rows[1].f - rows[0].f : 1;
  const valid = a => Array.isArray(a) && a.length === 4 && a.every(Number.isSafeInteger) &&
    a[0]>=0 && a[1]>=0 && a[0]<a[2] && a[1]<a[3] && a[2]<=report.width && a[3]<=report.height;
  const result = run(FFPROBE,['-v','error','-select_streams','v:0','-count_frames','-show_entries','stream=width,height,nb_read_frames','-of','json',opts.video]);
  if (result.code || result.err) throw new Error('无法解码裁片');
  const v = JSON.parse(result.out).streams[0];
  if (!v || Number(v.nb_read_frames)!==rows.length || !(v.width>0 && v.height>0))
    throw new Error('裁片帧数与轨迹不符');
  const missing = [];
  for (const [i,{f,rect}] of rows.entries()) {
    const record = byFrame.get(f);
    if (!Number.isSafeInteger(f) || f<0 || Math.abs(step)!==1 || f!==rows[0].f+i*step ||
        !record || !valid(rect) || JSON.stringify(rect)!==JSON.stringify(record.rect) ||
        !Array.isArray(record.outside) || record.outside.length) throw new Error(`裁框轨迹或越界记录异常 f${f}`);
    const [x,y,r,b] = rect;
    if (Math.abs((r-x)*v.height/(b-y)/v.width-1)>.02) throw new Error(`裁片画幅与轨迹不符 f${f}`);
    const a = record.visible;
    if (a===null) missing.push(f);
    else if (!valid(a) || a[0]<x || a[1]<y || a[2]>r || a[3]>b)
      throw new Error(`标注无效或身体越界 f${f}`);
  }
  if (JSON.stringify(missing.sort((a,b)=>a-b)) !== JSON.stringify(report.unmarked))
    throw new Error('未标注帧与裁框报告不符');
  if (missing.length) console.error(`[crop] ${missing.length}/${rows.length} 帧未标注，请检查完整源画面叠框图`);
  console.error(`[crop] 核对 ${rows.length} 帧，仅检查已标范围及文件对应关系`);
}

async function cmdSubmit(opts) {
  const appId = resolveAppId(opts);
  const kind = resolveKind(opts);
  const sheet = typeof opts.sheet === 'string' ? opts.sheet : opts._[1];
  const seg = num(opts.seg, 1);
  const row = readSheetRow(sheet, seg);
  const retry = await retryWindow(opts);
  await checkCrop(opts,retry);

  // --dry-run：不上传、不提交，纯离线打印
  if (opts['dry-run']) {
    const res = resolveResources(opts);
    const nodeInfoList = buildNodeInfo(row, res, resolveKind(opts), wantAnchorNodes(opts));
    const body = buildBody(opts, nodeInfoList);
    log('[submit] --dry-run：不上传、不提交。以下是将提交的请求体（不含密钥）');
    log(JSON.stringify({ endpoint: `${RH_API}${submitPath(kind, appId)}`, region: RH_REGION, kind, body }, null, 2));
    log('[submit] 素材位置现在填的是本地路径；实际提交时会上传并换成 fileName（openapi/xxx.ext）。');
    return 0;
  }

  const res = await prepareResources(opts, row, kind);
  const nodeInfoList = buildNodeInfo(row, res, kind, wantAnchorNodes(opts));
  const body = buildBody(opts, nodeInfoList);

  log(`[submit] 第 ${seg} 段：${nodeInfoList.length} 个节点参数，instance=${body.instanceType}，kind=${kind}，id=${appId}`);
  const j = await rhSubmit(appId, body, kind, retry);
  if (!j.taskId) throw new Error(`提交未返回 taskId：${JSON.stringify(j).slice(0, 300)}`);
  log(`[submit] taskId ${j.taskId}  status=${j.status}`);
  if (j.promptTips) {
    try {
      const tips = typeof j.promptTips === 'string' ? JSON.parse(j.promptTips) : j.promptTips;
      if (tips && tips.result === false) {
        console.error('[submit 警告] 工作流校验未通过：' + JSON.stringify(tips.node_errors || tips.error).slice(0, 600));
      }
    } catch { /* promptTips 非 JSON 时忽略 */ }
  }
  if (opts.json) log(JSON.stringify({ segment: seg, taskId: j.taskId, status: j.status }, null, 2));
  else log(j.taskId);
  return 0;
}

/**
 * 是否注入 #173/#163 锚点节点。
 * 官方最新 nodeInfoList 不含这两项（无锚点版 app）；只有显式传 --anchor / --anchor-nodes
 * 或设 RUNNINGHUB_ANCHOR_NODES=true 才补，避免对无锚点 app 报 node_not_found。
 */
function wantAnchorNodes(opts) {
  if (opts['anchor-nodes'] === true || opts['anchor-nodes'] === 'true') return true;
  if (typeof opts.anchor === 'string' && opts.anchor) return true;
  return String(process.env.RUNNINGHUB_ANCHOR_NODES || '').toLowerCase() === 'true';
}

/** 构造顶层请求体：官方文档 2026-12-07 版支持的可选字段。 */
function buildBody(opts, nodeInfoList) {
  const body = {
    nodeInfoList,
    instanceType: opts.instance || 'default',
    usePersonalQueue: String(opts['personal-queue'] === true),
  };
  if (opts['retain-seconds'] !== undefined && opts['retain-seconds'] !== true) {
    const n = Number(opts['retain-seconds']);
    if (!Number.isInteger(n) || n < 10 || n > 180) {
      throw new Error('--retain-seconds 必须是 10~180 的整数（仅企业共享 Key 生效，会额外计费）');
    }
    body.retainSeconds = n;
  }
  if (typeof opts['webhook-url'] === 'string' && opts['webhook-url'].trim()) {
    body.webhookUrl = opts['webhook-url'].trim();
  }
  return body;
}

async function prepareResources(opts, row, kind) {
  const local = resolveResources(opts);
  buildBody(opts, buildNodeInfo(row, local, kind, wantAnchorNodes(opts)));
  if (opts['no-upload']) return local;
  return uploadResources(local, { refresh: opts.refresh === true });
}

function resolveKind(opts) {
  const k = String(opts.kind || process.env.RUNNINGHUB_KIND || 'app').toLowerCase();
  if (!['app', 'workflow'].includes(k)) throw new Error('--kind 只支持 app（AI 应用）或 workflow（工作流）');
  return k;
}

function submitPath(kind, id) {
  return kind === 'workflow' ? `/run/workflow/${id}` : `/run/ai-app/${id}`;
}

async function capacity() {
  requireNet();
  const key = apiKey();
  let j;
  try {
    const res = await fetch(`${RH_BASE}/uc/openapi/accountStatus`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ apiKey: key }),
    });
    if (!res.ok) throw new Error();
    j = await res.json();
  } catch { throw new Error('accountStatus 不可用，已停止创建。请检查区域、账号及网络。'); }
  const count = j?.data?.currentTaskCounts;
  if (![0, '0'].includes(j?.code) ||
      !(typeof count === 'number' || (typeof count === 'string' && /^\d+$/.test(count))) ||
      !Number.isSafeInteger(Number(count)) || Number(count) < 0) {
    throw new Error('accountStatus 返回无效，已停止创建。');
  }
  return { active: Number(count), limit: 5, available: Math.max(0, 5 - Number(count)) };
}

async function retryWindow(opts) {
  const flags = ['retry-source','retry-frames','retry-ledger','change'];
  if (!flags.some(k => opts[k] !== undefined)) return null;
  if (!flags.every(k => typeof opts[k] === 'string' && opts[k].trim()))
    throw new Error('局部重试须同时给 --retry-source 原片 --retry-frames 起帧:止帧 --retry-ledger 台账.json --change 修法');
  const source = path.resolve(opts['retry-source']);
  const file = path.resolve(opts['retry-ledger']);
  if (!file.toLowerCase().endsWith('.json') || file === source) throw new Error('重试台账须为独立 JSON 文件');
  const change = opts.change.trim();
  if (/https?:\/\/|[a-f0-9]{32}|bearer\s|api[_-]?key/i.test(change) || change.length > 400)
    throw new Error('修法只写简短说明，勿放入凭据、链接或完整请求');
  if (!/^\d+:\d+$/.test(opts['retry-frames'])) throw new Error('失败窗使用源帧半开区间，如 0:120');
  const [start,end] = opts['retry-frames'].split(':').map(Number);
  const count = run(FFPROBE,['-v','error','-select_streams','v:0','-count_frames','-show_entries','stream=nb_read_frames','-of','csv=p=0',source]);
  const n = Number(count.out.trim());
  if (count.code || count.err || ![n,start,end].every(Number.isSafeInteger) || !(start < end && end <= n))
    throw new Error('原片无法核验或失败窗超出源帧范围');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(source)) hash.update(chunk);
  const retry = {file, sourceSHA256:hash.digest('hex'),start,end,change};
  const state = checkRetry(retry);
  console.error(`[retry] 源帧 [${start},${end}) 第 ${state.attempt}/2 次${opts['dry-run']?'（预演，不计次）':''}`);
  return retry;
}

function checkRetry({file,sourceSHA256,start,end}) {
  const ledger = existsSync(file) ? JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,'')) : {schema:'h3-retry-v1',entries:[]};
  if (ledger.schema !== 'h3-retry-v1' || !Array.isArray(ledger.entries) ||
      !ledger.entries.every(e => /^[a-f0-9]{64}$/.test(e.sourceSHA256) && Number.isSafeInteger(e.start) &&
        Number.isSafeInteger(e.end) && e.start>=0 && e.end>e.start &&
        (e.state==='pending' || (e.state==='created' && typeof e.taskId==='string' && e.taskId.trim()))))
    throw new Error('重试台账格式无效，先核对原始记录');
  const matches = ledger.entries.filter(e => e.sourceSHA256===sourceSHA256 && e.start<end && e.end>start);
  if (matches.some(e=>e.state==='pending')) throw new Error('该窗创建结果未确认，请先查原任务并核对台账，禁止重复创建');
  if (matches.some(e=>e.start!==start || e.end!==end)) throw new Error('失败窗与既有记录重叠，沿用固定源帧范围，只改变生成上下文');
  if (matches.length>=2) throw new Error('该失败窗已创建两次，停止重试并择优或回退');
  return {ledger,attempt:matches.length+1};
}

function saveRetry(file,ledger) {
  mkdirSync(path.dirname(file),{recursive:true});
  const tmp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(tmp,JSON.stringify(ledger,null,2)+'\n',{flag:'wx',mode:0o600});
  renameSync(tmp,file);
}

async function rhSubmit(id, body, kind = 'app', retry = null) {
  // Serialize the check/create pair across both installed copies on this computer.
  const lock = path.join(tmpdir(), 'h3swap-runninghub-create.lock');
  const deadline = Date.now() + 120000;
  for (;;) {
    try { mkdirSync(lock); break; }
    catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (Date.now() >= deadline) throw new Error(`另一个创建进程占用锁。核实任务记录及进程后再处理 ${lock}`);
      await sleep(300);
    }
  }
  try {
    const { active, limit, available } = await capacity();
    console.error(`[accountStatus] ${active}/${limit}`);
    if (!available) throw new Error('并发已满，本次未创建。等待原任务结束后再检查。');
    let reservation;
    if (retry) {
      const {file,...window} = retry;
      const {ledger,attempt} = checkRetry(retry);
      const entry = {...window,attempt,state:'pending',createdUTC:new Date().toISOString(),
        requestSHA256:createHash('sha256').update(JSON.stringify([kind,id,body])).digest('hex')};
      ledger.entries.push(entry);
      saveRetry(file,ledger);
      reservation = {file,ledger,entry};
    }
    const result = await rhJson(submitPath(kind, id), body);
    if (result.taskId) {
      // Allow the remote counter to reflect the new task before the next local submitter.
      console.error(`[created] taskId ${result.taskId}`);
      if (reservation) {
        if (typeof result.taskId==='number' && !Number.isSafeInteger(result.taskId))
          throw new Error('任务 ID 超出安全整数，须在平台核对原 ID，勿重新提交');
        Object.assign(reservation.entry,{state:'created',taskId:String(result.taskId)});
        saveRetry(reservation.file,reservation.ledger);
      }
      for (let attempt = 0; attempt < 5; attempt++) {
        await sleep(600);
        try { if ((await capacity()).active > active) break; } catch { break; }
      }
    }
    return result;
  } finally { rmdirSync(lock); }
}

async function rhQuery(taskId) {
  return rhJson('/query', { taskId });
}

async function cmdStatus(opts) {
  const taskId = opts._[1];
  if (!taskId) throw new Error('用法：h3swap.mjs status <taskId>');
  const j = await rhQuery(taskId);
  log(JSON.stringify(j, null, 2));
  return String(j.status).toUpperCase() === 'FAILED' ? 1 : 0;
}

/**
 * 取消任务。
 * 注意：路径不在 /openapi/v2 下，而是 {BASE}/task/openapi/cancel；
 * body 必须带 apiKey（平台要求），所以这里请求体含密钥——但错误信息绝不打印请求体。
 */
async function cmdCancel(opts) {
  const taskId = opts._[1];
  if (!taskId) throw new Error('用法：h3swap.mjs cancel <taskId>');
  requireNet();
  const key = apiKey();
  let res;
  try {
    res = await fetch(RH_BASE + '/task/openapi/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ apiKey: key, taskId: String(taskId) }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    throw new Error(`取消请求失败：${e.name === 'TimeoutError' ? '超时' : e.message}`);
  }
  const text = await res.text();
  let j;
  try { j = JSON.parse(text); }
  catch { throw new Error(`取消响应非 JSON（HTTP ${res.status}）：${text.slice(0, 300)}`); }
  if (j.code === 0) { log(`[cancel] 已取消 ${taskId}（${j.msg || 'success'}）`); return 0; }
  if (j.code === 807) { log(`[cancel] 任务不存在或已结束（${taskId}），无需取消`); return 0; }
  throw new Error(`取消失败 code=${j.code} msg=${j.msg || text.slice(0, 200)}`);
}

async function rhWait(taskId, { timeoutSec = 1800, intervalSec = 6 } = {}) {  const t0 = Date.now();
  let wait = intervalSec;
  let last = '';
  for (;;) {
    const j = await rhQuery(taskId);
    const st = String(j.status || '').toUpperCase();
    if (st !== last) { log(`[wait] ${taskId} → ${st || '未知'}`); last = st; }
    if (st === 'SUCCESS') return j;
    if (st === 'FAILED') {
      const why = j.errorMessage
        || (j.failedReason && JSON.stringify(j.failedReason).slice(0, 500))
        || '未知原因';
      throw new Error(`任务失败：${why}`);
    }
    if (Date.now() - t0 > timeoutSec * 1000) {
      throw new Error(`轮询超时（${timeoutSec}s），任务 ${taskId} 仍未完成；可用 status 继续查`);
    }
    await sleep(wait * 1000);
    wait = Math.min(wait + 2, 15);
  }
}

async function cmdWait(opts) {
  const taskId = opts._[1];
  if (!taskId) throw new Error('用法：h3swap.mjs wait <taskId> [--timeout 1800]');
  const j = await rhWait(taskId, { timeoutSec: num(opts.timeout, 1800) });
  log(`[wait] SUCCESS  耗时 ${j.usage?.taskCostTime || '?'}s  结果 ${(j.results || []).length} 个`);
  log(JSON.stringify(j.results || [], null, 2));
  return 0;
}

function pickExt(r) {
  const t = String(r.outputType || '').toLowerCase();
  if (t) return t.replace(/^\./, '');
  const m = String(r.url || '').match(/\.([a-z0-9]{2,5})(?:\?|$)/i);
  return m ? m[1].toLowerCase() : '';
}

/** 结果 URL 是对象存储公开链接：绝不带 Authorization。 */
async function downloadOne(url, outPath) {
  const res = await fetch(url, { signal: AbortSignal.timeout(600_000) });
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}：${String(url).slice(0, 120)}`);
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(outPath, buf);
  return buf.length;
}

async function downloadResults(results, { outDir = '.', prefix = 'seg' } = {}) {
  if (!results || !results.length) throw new Error('结果为空（results 里没有条目）');
  mkdirSync(outDir, { recursive: true });
  const saved = [];
  for (const r of results) {
    const ext = pickExt(r);
    const isVideo = ['mp4', 'webm', 'mov', 'mkv'].includes(ext);
    const tag = isVideo ? 'video' : 'frame';
    const out = path.join(outDir, `${prefix}_${tag}_node${r.nodeId || '?'}.${ext || 'bin'}`);
    const bytes = await downloadOne(r.url, out);
    saved.push({ path: out, bytes, nodeId: r.nodeId, outputType: ext, kind: tag });
    log(`[download] node ${r.nodeId || '?'} ${ext} → ${out}（${bytes} bytes）`);
  }
  return saved;
}

async function cmdDownload(opts) {
  const taskId = opts._[1];
  if (!taskId) throw new Error('用法：h3swap.mjs download <taskId> --out-dir <dir> [--prefix seg01]');
  const j = await rhQuery(taskId);
  const st = String(j.status).toUpperCase();
  if (st !== 'SUCCESS') throw new Error(`任务未成功，当前状态 ${st || '未知'}`);
  const saved = await downloadResults(j.results || [], {
    outDir: typeof opts['out-dir'] === 'string' ? opts['out-dir'] : '.',
    prefix: typeof opts.prefix === 'string' ? opts.prefix : 'seg',
  });
  log(`[download] ${saved.length} 个产物已落盘。注意：平台链接仅 24 小时有效，已全部转存本地。`);
  return 0;
}

async function cmdRun(opts) {
  if (opts['dry-run']) return cmdSubmit(opts);
  const appId = resolveAppId(opts);
  const kind = resolveKind(opts);
  const sheet = typeof opts.sheet === 'string' ? opts.sheet : opts._[1];
  const seg = num(opts.seg, 1);
  const row = readSheetRow(sheet, seg);
  const retry = await retryWindow(opts);
  await checkCrop(opts,retry);
  const res = await prepareResources(opts, row, kind);
  const nodeInfoList = buildNodeInfo(row, res, resolveKind(opts), wantAnchorNodes(opts));
  const body = buildBody(opts, nodeInfoList);

  log(`[run] 第 ${seg} 段：${nodeInfoList.length} 个节点参数，instance=${body.instanceType}（按此档位计费），appId=${appId}`);
  const j = await rhSubmit(appId, body, kind, retry);
  if (!j.taskId) throw new Error(`提交未返回 taskId：${JSON.stringify(j).slice(0, 300)}`);
  log(`[run] taskId ${j.taskId}（取消请立即 Ctrl+C，已提交的仍会计费）`);

  const done = await rhWait(j.taskId, { timeoutSec: num(opts.timeout, 1800) });
  const prefix = typeof opts.prefix === 'string' ? opts.prefix : `seg${String(seg).padStart(2, '0')}`;
  const saved = await downloadResults(done.results || [], {
    outDir: typeof opts['out-dir'] === 'string' ? opts['out-dir'] : '.',
    prefix,
  });

  const summary = {
    segment: seg,
    start: row.start,
    duration: row.duration,
    taskId: j.taskId,
    cost: done.usage || null,
    results: saved,
  };
  log(`[run] 完成：${saved.length} 个产物已落盘（${prefix}_*）。`);
  if (opts.json) log(JSON.stringify(summary, null, 2));
  return 0;
}

/* ------------------------------ 入口 ------------------------------ */

const USAGE = `h3swap.mjs — H3 角色替换 · 本地处理 + RunningHub 调用

本地处理（不联网）：
  doctor                                  环境体检（含端点/密钥状态）
  preflight [--key-name N] [--mp 0.7] [--upscale 1.5] [--vram 24|48]
                                          开工前检查（密钥只报是否设置，不回显）
  probe  <video>                          读视频元信息
  plan   <video> [--out f.json] [--threshold 0.3]   按镜头切段 → 段表
  tail   <video> <out.png>                抽最后一帧（对缝检查用；不默认当锚点）
  concat <out.mp4> <seg1> <seg2> ...      按顺序拼接成片
  checksheet <segments.json> --prompts <dir|json> [--out f.json] [--strict]
                                          生成「检查模式」段清单（#202=false / #76=完整提示词）

RunningHub（AI 应用 API；国内 .cn / 国际 .ai 路径一致，域名与 appId 不同）：
  upload   <file> [--refresh]             上传素材 → fileName（1 天有效，带本地缓存）
  capacity [--region ai|cn]  只查活动数，submit 和 run 创建前自动检查，上限 5
  submit   --sheet f.json --seg N [--app ID] [素材参数] [--dry-run] [--json]
           局部重试另加 --retry-source 原片 --retry-frames 0:120 --retry-ledger 项目.json --change 修法（run 同样支持）
           跟踪裁片可加 --crop-source 原片 --crop-track frames.json --crop-report crop.json（run 同样支持）
                                          只提交，输出 taskId（POST /run/ai-app/{appId}）
  status   <taskId>                       查一次状态（POST /query）
  cancel   <taskId>                       取消排队/运行中的任务（{BASE}/task/openapi/cancel）
  wait     <taskId> [--timeout 1800]      轮询到终态
  download <taskId> --out-dir d [--prefix seg01]
                                          下载结果（按 outputType 分视频/图片）
  run      --sheet f.json --seg N [--app ID] [素材参数] [--json]
                                          一步：上传(缓存)→提交→轮询→下载

素材参数：
  --video f     参考视频（#7）
  --role f      目标角色图（#198 = Picture 1）
  --anchor f    仅有效锚点图使用本段同刻替换图，并在清单设 #173=true
  --img2 f      参考图像2（#183）
  --img3 f      参考图像3（#185）
  --img4 f      参考图像4（#187）

运行参数：
  --aspect "9:16 (Portrait Widescreen)"   画幅（#139）；默认跟随参考视频宽高比自动探测
  --mp 0.7  --multiple 64                 像素/对齐（#139，默认 0.7）
  --upscale 1.5                           二采放大（#146，默认 1.5）
  --attn-group 1  --ffn-chunk 1           显存策略（#128/#129），OOM 时 4 / 2 再重跑该段
  --ref-long 960                          参考视频处理长边（#41；不是角色图尺寸）
  --workflow ID                           仅配合 --kind workflow 使用
  --kind app|workflow                     端点类型：app=AI应用(/run/ai-app)，workflow=工作流(/run/workflow)。默认 app
  --instance default|plus|ultra           24G / 48G / 84G
  --personal-queue                        个人独占队列
  --out-dir d  --prefix seg01             产物落盘位置与前缀
  --app ID     AI 应用 ID（默认按站点：cn=2128050210202013698 / ai=2128050541065486338）
  --region cn|ai                          国内 / 国际端点（决定默认 appId 与域名）
  --anchor-nodes                          兼容旧带锚点 app：额外注入 #173/#163（默认不注入）
  --retain-seconds 10~180                 可选，企业共享 Key 实例保留秒数（额外计费）
  --webhook-url URL                       可选，任务完成回调地址
  --timeout 1800                          轮询上限（秒）

环境变量：
  RUNNINGHUB_API_KEY         必填；只从环境变量读，不回显、不落盘
  RUNNINGHUB_APP_ID          可选；AI 应用 ID，国内/国际站不同
  RUNNINGHUB_BASE            可选；默认 https://www.runninghub.cn
  RUNNINGHUB_ANCHOR_NODES    可选；true=兼容旧带锚点 app（注入 #173/#163）
`;

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (!cmd || cmd === '--help' || cmd === '-h') { log(USAGE); return 0; }
  const opts = parseArgs(argv);
  setRegion(opts);
  switch (cmd) {
    case 'doctor': return cmdDoctor();
    case 'preflight': return cmdPreflight(opts);
    case 'probe': return cmdProbe(opts);
    case 'plan': return cmdPlan(opts);
    case 'tail': return cmdTail(opts);
    case 'concat': return cmdConcat(opts);
    case 'checksheet': return cmdChecksheet(opts);
    case 'upload': return cmdUpload(opts);
    case 'capacity': log(JSON.stringify(await capacity())); return 0;
    case 'submit': return cmdSubmit(opts);
    case 'status': return cmdStatus(opts);
    case 'cancel': return cmdCancel(opts);
    case 'wait': return cmdWait(opts);
    case 'download': return cmdDownload(opts);
    case 'run': return cmdRun(opts);
    default: die(`未知命令：${cmd}\n${USAGE}`);
  }
}

main().then((code) => process.exit(code)).catch((e) => die(e.message));

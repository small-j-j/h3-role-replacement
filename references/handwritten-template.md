# 手写完整提示词 · 模板与自审

> 现行操作以 [技能入口](../SKILL.md) 和 [角色验收表](acceptance.md) 为准。历史样本中的秒数、几何测量、动作和文字评价只作诊断；不得据此单独拒收或重跑。每个确认失败窗最多重试两次。

**这是默认生产路径。** `#202=false`，`#76` 直接填下面这套六段，不经 Qwen。

每段一份，按 `prompt_seg01.txt` / `prompt_seg02.txt` 命名落盘。重跑时改哪句就是哪句，不要整段重写。

---

## 一、单镜头 · 人物讲解（最常用）

```
subject_definitions:
<Subject 1> is the female presenter whose identity, face, hair, skin tone, build, clothing and accessories come exclusively from <Picture 1> and from no other source; in <Video 1> she is the only performer in frame, <她在这段里的位置与动作>.
<Video 1> is the master take: it fixes the shot count, the cuts, the camera, the framing, the background, the props, the lighting, the timing and the performance. <Video 1> supplies only her performance and framing, never her identity.

summary:
[video editing + reference generation] Same take, same shots as <Video 1>: the performer's visible identity and appearance are replaced by <Subject 1>; every other element of <Video 1> is unchanged.

retention_analysis:
shot_plan: [Shot 1] <起>–<止>s eye-level medium shot, static camera level with her eyes.
<Video 1> (shot count, cuts, camera, framing, background, props, lighting, timing, performance): fully_preserved - do not re-stage, do not merge shots, do not change the camera.
<Subject 1> (the replaced performer): attribute_transfer - identity and wardrobe only, including face, hair, skin tone, build, clothing and accessories, all sourced exclusively from <Picture 1>; nothing else.
<Audio 1> (original soundtrack): fully_preserved - it is the only voice source; her lip movement follows <Audio 1> syllable by syllable.

detailed_description:
<只写 1–2 个识别用外观锚点，例如发色发型和上衣；这不缩小整个人替换范围>. She keeps <道具/动作状态，用正面既成状态写> from the first frame to the last. Her identity and wardrobe, including face, hair, skin tone, build, clothing and accessories, come exclusively from <Picture 1>; framing, camera, action and timing follow <Video 1> shot by shot.

overall_soundscape:
Ambient room tone and the original voice continue unchanged throughout.

non_diegetic_music:
N/A

原片已有的字幕/水印/台标照原样保留，不新增任何可读文字；禁止超现实夸张；禁止无反作用力动作。
```

**历史执行记录**：单人电饭煲讲解段 0–8.57s，`#202=false`，`#76`=1892 字，一次提交。该记录说明模板曾被执行，不表示该输出通过当前整个人物/全片验收。

---

## 二、多镜头段（源片在一段里有硬切）

`shot_plan` 按源片真实镜头数逐条写，**不合并**：

```
shot_plan: [Shot 1] 0.00–3.57s eye-level medium shot, static camera; [Shot 2] 3.57–5.02s higher and closer, camera continuously pushing in and tilting down.
```

两条硬要求：

- **镜头数必须等于源片的镜头数**（用 `scdet` 量出来，别靠看）
- **只写机位与景别类型**，不要写"能看到身体哪个范围"

---

## 三、群像段（≥3 人、服装相近）

`shot_plan` 之外，`retention_analysis` 再加两条：

```
<Subject 1> (the replaced performer): <用动作/道具指认，例如 the member singing into a black handheld microphone>; attribute_transfer - identity and wardrobe only, including face, hair, skin tone, build, clothing and accessories, all sourced exclusively from <Picture 1>.
stage lighting (purple LED wash): fully_preserved
```

关键三点：

1. **指认用动作/道具**，不要用"深色上衣+长棕发"（统一服装的群里不唯一）
2. **目标服装与配饰仍按 `<Picture 1>` 替换**；动作/道具只用于从相似队服成员中指认目标
3. **灯光色相写死**（`purple LED wash`），否则整段氛围会被重绘

---

## 四、本轮默认是「整个人替换」

角色替换 = 换成另一个人，**身份/脸、发型、肤色、体型、服装、配饰均来自 `<Picture 1>`**。提示词里的识别锚点可以精简，但替换范围必须写清且全片逐项验收。

**本轮验收要求整个人替换，不接受部分替换作为通过结果。** 若其他任务明确要求保留队服或只换脸，该提示词可按用户范围编写，但必须标成部分替换任务，不能通过本轮整个人替换验收。

仅在独立授权的部分替换任务中才可保留目标原服装：

| 情况 | 怎么写 |
|---|---|
| 用户明确要求只换脸/头发、不换服装 | 在任务、提示词和记录中写明部分替换；不得按本轮整个人物标准签收 |
| 用户明确要求保留团队制服 | 仅作为该独立部分替换范围执行；不得按本轮整个人物标准签收 |

保护队友与保护目标原服装是两件事。整个人替换任务中，提示词应保护非目标成员，同时将目标人物服装与配饰转自 `<Picture 1>`；队服不一致可作为外观结果描述，但不能擅自缩小目标替换范围。

---

## 四·五、六段格式的六条硬规则（2026-12-07 双人/多人 8 段实测踩坑）

下面六条是历史素材中用于降低目标指认歧义的提示词约束；它们不保证模型执行替换，也不能替代视觉验收。应用时须符合当前任务已锁定的整个人物范围。

| # | 规则 | 违反后的实测表现 |
|---|---|---|
| 1 | `<Subject 1>` 定义句里 `in <Video 1> this is <指认>` **只写画面定位**（位置 / 动作 / 道具 / 原片服装标识），**不写原片人物外貌**（长棕发、黄吊带、牛仔短裤…） | 我写成 `she is the long brown-haired dancer in the yellow camisole top, denim shorts...`，与「外观全部来自 `<Picture 1>`」直接冲突 → 双人 4 段里 2 段完全不换 |
| 2 | 被保留者 `<Subject 2..N>` **只写一句** `is preserved exactly as in <Video 1>.`，不描写她的外貌 / 位置 / 动作 | 我把她外貌、站位、动作写满 → 模型把她当生成对象，seg3 把参考图的黑透视袖 + 黑丝叠加到她身上（换错人） |
| 3 | **不写死站位**（`left front` / `at the centre` / `front row`） | 双人 / 群像素材站位在段内会交替，写死的那句在部分帧不成立 → 那几帧找不到目标，直接不换 |
| 4 | 提示词识别锚点保持精简；避免堆写下装/鞋/腿等细节。**这只是措辞约束，不缩小完整替换范围**：目标的所有可见服装和配饰仍须转自 `<Picture 1>` | 旧提示词曾因把下装细节写进识别句而增加保护者误换风险；需按当前素材复核 |
| 5 | 群像指认**用动作或道具**（手持黑色麦克风唱歌），不用外观（长棕发） | 统一队服的群里外观不唯一，模型换错人 |
| 6 | `attribute_transfer - identity and wardrobe only`（带 `only`），并补 `<Picture 1> (character reference): fully_preserved - the only source of <Subject 1>'s appearance.` | 身份来源不够强时，近景会把参考图的白底摄影棚背景带进成片（多人 seg3 后段背景变白） |

**实测对照（同素材、同 `#202=false`）**：

| 版本 | 双人 4 段 | 多人 4 段 |
|---|---|---|
| v1 手写（违反 1–4） | 2 段完全不换、1 段只叠服装换错人、1 段段内时换时不换 | seg1 成功，seg2/3 部分，seg4 完全不换，seg3 后段背景变白 |
| 旧 Qwen 编译版（同一双人素材） | **每帧都换对**：黄衣→银白长发 + 黑透视，黑衣完全保留；目标出画时保持原样、不换错人 | — |

这些旧素材结果不能单独证明手写或 Qwen 哪种更好；格式只帮助固定语义和审计，不保证视频达到整个人物替换标准。

**合规骨架（双人 / 多人通用）**：

```
subject_definitions:
<Subject 1> is the person whose identity, face, hair, skin tone, build, clothing and accessories come exclusively from <Picture 1> and from no other source; in <Video 1> this is <动作/道具/服装标识指认>. <Video 1> supplies only her performance and framing, never her identity.
<Subject 2> is preserved exactly as in <Video 1>.
<Video 1> is the master take: it fixes the shot count, the cuts, the camera, the framing, the background, the props, the lighting, the timing and the performance.

retention_analysis:
<Subject 1> (the replaced performer): attribute_transfer - identity and wardrobe only, including face, hair, skin tone, build, clothing and accessories, all sourced exclusively from <Picture 1>; nothing else.
<Subject 2> (the other dancer): fully_preserved.
<Picture 1> (character reference): fully_preserved - the only source of <Subject 1>'s appearance.
```

> **「服装标识指认」是定位线索，不是保留要求**：例如 `the dancer in the yellow camisole top` 用于说明源片里谁是目标。目标的服装是否替换仍依照锁定范围；本轮必须来自 `<Picture 1>`。

### 历史边界：两人同框仍可能「都不换」

2026-12-07 双人 v2 实测：按本节六条格式重写后，**单人镜头稳定整个人替换（含服饰）、换错人问题消失、目标出画时保持原样**，但**两人同框的帧仍倾向两个都不换**（A1 前 2 帧 / A4 全部 5 帧）。同一素材的 Qwen 编译版在两人同框帧能精准「换左、保留右」，说明还有一层差异没定位到。

该结果仅描述对应版本。可按以下顺序排查，但不保证能克服模型边界：

1. **先按源片真实镜头重切段**，别切太碎（4.24s / 2.14s 的段可能参考上下文不足；Qwen 版是 8.47s 整段）
2. 指认句加更唯一的**动作 / 道具 / 图案细节**，并显式补一条「`<Subject 2>` 的脸与服装一个像素都不改」
3. 仍不换 → **如实告诉用户这是模型边界**，不要用「参数没调好」糊过去，也不要偷偷换回 Qwen 编译

---

## 五、自审：四查 + 六条格式（交付前必跑）

```bash
python - <<'PY'
import io,re,sys
p=io.open('prompt_seg01.txt',encoding='utf-8').read()
bad={
 '通用五官词':['oval face','almond','small nose','full lips','fair skin','delicate jawline','youthful','beautiful'],
 '构图描述':['outside the frame','not shown in frame','head-and-chest','full torso','frame edge','below the frame','waist'],
 '否定句':['never sets','does not ','do not ','without ','don\'t '],
 '重拍类':['reshoot','re-shoot','re-stage the action','recreate'],
 '下装/袜/鞋':['mini skirt','skirt','stockings','thigh-high','boots','shoes','pants','denim shorts'],
 '原片外貌混入':['brown-haired','long brown hair','shaggy'],
 '写死站位':['left front','on the left','on the right','at the centre','front row'],
}
fail=False
for k,words in bad.items():
    hit=[w for w in words if w.lower() in p.lower()]
    print(f'{k:<8}: ' + ('✗ '+str(hit) if hit else '✓'))
    fail = fail or bool(hit)
for seg in ['subject_definitions:','summary:','retention_analysis:','detailed_description:','overall_soundscape:','non_diegetic_music:']:
    if seg not in p: print('✗ 缺段', seg); fail=True
d=p.split('detailed_description:')[1].split('overall_soundscape:')[0] if 'detailed_description:' in p and 'overall_soundscape:' in p else ''
if d and len(d.split())>60: print(f'✗ detailed_description {len(d.split())} 词 > 60'); fail=True
fmt={
 'Subject 1 用指认句': 'in <Video 1> this is' in p,
 'Subject 2 极简': 'is preserved exactly as in <Video 1>' in p,
 'Picture 1 保留项': '<Picture 1> (character reference): fully_preserved' in p,
 'wardrobe only': 'identity and wardrobe only' in p,
}
for k,v in fmt.items():
    if not v: print('✗ 格式', k); fail=True
print('\n结论：', '不通过，先改' if fail else '通过，可提交')
sys.exit(1 if fail else 0)
PY
```

> 注意：`retention_analysis` 里的 `do not re-stage / do not merge shots / do not change the camera` 是模板固定句式，属于对 `<Video 1>` 的保留声明，不是描述画面动作的否定句——自审脚本会命中 `do not`，**这三句例外，可以保留**。真正要避免的否定句是描述**主体行为**的（如 `never sets it down`）。

---

## 六、每次改哪句（对照表）

| 症状 | 改哪句 |
|---|---|
| 脸不像 | `detailed_description` 里删掉五官描述，只留发色发型 + 服装；检查有没有混进通用五官词 |
| 景别变宽 | 搜全文有没有 `frame` / `waist` / `torso` / `head-and-chest`，全删；`shot_plan` 只留机位与景别类型 |
| 动作不对 | `detailed_description` 最后那句动作改成**正面既成状态**（`she keeps X lifted in both hands`），不要写 `never puts it down` |
| 该换的服装没换 | 默认整个人替换——检查是不是误写了 `identity only` 或服装保留句，删掉；只有**群像统一队服 / 用户明确要求**才保留（见第四节） |
| 换错人 | `subject_definitions` 里把位置/动作写得更具体，群像改用动作/道具指认 |
| 灯光变色 | `retention_analysis` 加 `stage lighting (<色相>): fully_preserved` |
| 字幕乱码 | 末尾声明改成"原片已有字幕照原样保留，不新增"，或先 `delogo` |
| 口型不齐 | 确认 `retention_analysis` 里有 `<Audio 1>` 那条；确认参考音频真的接进了 `ref_video_audios` |

---

## 七、落盘与版本

```
prompts/
  prompt_seg01.txt          ← 每段一份，`#202=false` 时直接贴进 #76
  final_prompt_01.txt       ← checksheet --prompts 实际认的文件名（见下）
  prompt_seg01_v2.txt       ← 改过的版本不要覆盖旧版，出问题要能回看
```

交付时把 `prompts/` 整个目录一起给用户——这是复现的唯一依据。

> ⚠️ **文件名坑（2026-12-07 实测）**：`checksheet --prompts <目录>` 的 `loadPrompts()` 只认
> `final_prompt_NN.txt` / `final_prompt_N.txt` / `NN.txt` / `N.txt`，**不认 `prompt_segNN.txt`**。
> 只按文档写 `prompt_segNN.txt` 会报「这些段缺最终提示词」、`#76` 全空。两种文件名都落一份最省事。
>
> 另：**提示词文件数必须与段表 `segments` 数一致**，含「跳过生成、源片直用」的段也要放一份占位全文，
> 否则段号错位（第 4 段拿到第 3 段的提示词）。

---

## 八、双人段「两人同框」的新失败模式（2026-12-07 Plus/1.5 实测）

同一双人素材、两个版本，差在 `retention_analysis` 的保留声明写法：

| 版本 | 写法 | 结果 |
|---|---|---|
| v1 | `<Subject 2> (the other dancer): preserved exactly as in <Video 1>.` + `extra` 里的条件句 `when she is out of shot the picture stays exactly as in <Video 1>` | **段 2 末帧两个人都变成银白长发**，段 1 首帧只换脸没换服装 |
| v2 | 删掉条件句，补全局声明 `<Subject 1> is the only person replaced in this video; all other people in every frame are preserved exactly as in <Video 1>.` | 仍是段 2 末帧**两人都变银发**；段 1 前两帧完全不换 |
| v3 = v2 + 一条显式分工句 `Exactly one woman is transformed. In every shot with two women, the woman in the bright yellow sleeveless top becomes <Subject 1> and the woman in the black camisole top keeps her original face, hair and clothing.` | 段 2 首帧换对人（银发左/黄衣右）、中帧单人正确、末帧两人都没换（回弹） |

**结论（三版收敛）**：
1. 条件句 `when she is out of shot` 属于对画框的干预，与「不写构图」禁令同类，删掉。
2. 只写全局「只换一人」声明仍不够——模型在黑吊带单人帧会把唯一可见的人当替换对象，造成两人都换。
3. **显式分工句（谁换成什么 / 谁一个像素不改）是三版里唯一把「两人都换」消掉的写法**，代价是目标偶尔回弹成原人。两者取轻：回弹比「把别人也换了」好。
4. 两人同框仍是模型边界，**不要为此反复重跑**（本次 v1/v2/v3 共 6 次提交）。验收必须逐帧数人数，不能只看有没有银白长发。

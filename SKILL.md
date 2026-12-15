---
name: h3-role-replacement
description: >-
  MiniMax H3 视频角色替换：锁定目标与保护者，手写完整 #76、#202=false，通过 RunningHub 上传、提交、轮询和下载。先选最佳母段，再对确认的失败窗最多重试两次、按源 PTS 回填；多人先跟踪裁片与物理隔离，必要时倒序或处理源衣料，只合回目标。按整片角色持续覆盖、主要身份与服装、保护者及边缘遮挡验收，文字和孤立美甲不单独重跑，约10%镜头偏差可接受。支持限时交付与可复核记录。触发：H3角色替换、换人重拍、替换视频里的某某、参考视频换角色、分段生成再拼接、检查替换效果、H3 role replacement、H3 character swap、video character replacement。
---

# H3 角色替换

先把整片角色换完整，再修明确缺陷。交付实际可播放的成片、验收状态和有效方法，不把 API 成功或局部改善写成“完美”。用户已给素材、授权付费测试并委托决策时，直接在授权范围内执行，不重复询问参数或是否开跑。

新素材按这个顺序执行：先核目标与保护者，已有长候选先择优保留；需要生成时以真实单镜头、约5秒作为可比较起点。只有确认的角色失败窗才进入修复：先取既有同刻好片段，没有可用候选再在原窗台账内最多新增两次。多人先核整窗裁框；补片必须比较缺陷改善和接缝损失，无净收益立即回退。两次仍失败就交付当前最佳结果及未解决窗口，不继续抽签。

**现行规则以本入口和 [acceptance.md](references/acceptance.md) 为准。** 旧模板、报告、拒收标签与现行规则冲突时按当前口径重新判断。完整旧入口原样保存在 [history-20261212.md](references/history-20261212.md)，仅供追溯，不作为当前操作指令。

3186 新参考图的五项任务支持默认先用一张清晰全身主图。头肩辅图只有在主图缺少本段要表现的身份细节、且辅图与主图的身份及服装不冲突时再测试；当前同 App 对照没有显示其稳定增益，细节结论受提示词和抽样范围限制，见 [参考图指南](references/reference-images.md) 和 [现场结果](references/field-results.md)。

## 1. 开工前锁定范围

1. 读取源片、角色图和实际执行的工作流/API-format 快照；记录源文件 SHA-256、尺寸、帧率、显示 PTS、真实硬切及目标全部可见区间。自动切点只是候选，须顺序解码核实。
2. 写清“替换谁、外观来自哪张图、保护谁”。默认整个人替换：目标可见的身份/脸、发型、肤色、体型、服装和配饰来自 `<Picture 1>`；只换脸或保留队服须有对应任务范围，不能冒充整个人替换。提交前按 [角色参考图指南](references/reference-images.md) 核对主图清晰度、所需身体范围和服装一致性；不要把 `#41` 当成角色图分辨率设置。
3. 先看完整源片，沿连续动作追踪同一个人。切窗前先核源片首帧目标与保护者的前后层次、重叠和可见线索。**每次切段后，都要按该段自己的起始源绝对 PTS 复核它的首帧**：重新确认目标与保护者、前后层次、遮挡及可见部位，不沿用整片首帧或上一段尾帧的判断。随后再检查该段完整动作窗的运动方向；提示词按观察写明“从本段首帧起完整替换目标”，不要把后续左右关系倒套到首帧。例：首帧黄衣目标在前景居中、黑衣搭档在身后遮挡；随后目标向画面右侧移动，搭档从身后向画面左侧露出。左右位置、持麦状态、衣服颜色仅是定位线索，不能充当跨镜头身份。目标只剩手、袖口或头发仍算可见；真正完全离画才可保留原片。
4. 标出搭档/队员、道具及交叉遮挡。相似配饰先用同刻源帧和连续轨迹确定物主，证据不明记“待复核”，不凭一帧猜串位。
5. 密钥只读入当前进程的 `RUNNINGHUB_API_KEY`。用户授权的本机密钥文件可作为读取来源；不复制密钥到技能、段表、请求快照、日志或交付记录，不回显。每个新进程须分别设置环境变量。用户还没有密钥时，按 [intake.md](references/intake.md) 第二节的注册引导协助其先注册（中国站 https://www.runninghub.cn/?inviteCode=rh-v1058 ，国际站 https://www.runninghub.ai/?inviteCode=rh-v1058 ），再到控制台创建 Key；注册站要与后续 `--region cn|ai` 一致。
6. 运行 `doctor`、`preflight` 和离线 `--dry-run`，核对素材路径、输出目录、节点字段、画幅、起点、时长、角色参考、完整提示词和输出依赖。未取得计费授权或关键素材/身份确实缺失时，按 [intake.md](references/intake.md) 补齐；已有授权不重复确认。

## 2. 固定手写路径，核实实际工作流

生产默认 **`#202=false`，`#76` 放完整最终提示词**，使用 `subject_definitions`、`summary`、`retention_analysis`、`detailed_description`、`overall_soundscape`、`non_diegetic_music` 六段骨架。模板见 [handwritten-template.md](references/handwritten-template.md)。`#202=true` 选择 Qwen 编译结果，只在需要参考草稿时使用。

- 指认句写唯一目标在本段的动作/轨迹或必要源服装线索，随即明确完整外观来自 `<Picture 1>`。保护者用简短保留句；有串位证据时才补有区分度的保护线索，避免把保护者写成第二个生成对象。
- 用 `attribute_transfer - identity and wardrobe only` 明确范围。保留少量发型/服装识别锚点，不堆通用五官词、不臆造站位、镜头、动作或身体可见范围。约束用明确正向状态表达。写清真实镜头及本段时间，裁片提示词按裁片内容重新核对。
- `#202=false` 只证明选中了手写文本，不能据此宣称 Qwen 没执行。审计每个实际声明输出的祖先依赖；仅当 `#13` 不属于所需视频/尾帧依赖，才可省略会拉起它的非必要输出（本轮部分图为 `#151/#152`）。
- 不凭文件名或历史节点数猜图。桌面 JSON、发布 AI App 与实验副本可能不同；只传当前存在且接口接受的字段。图像槽不存在就省略，`"None"` 只用于已核验可清空的现有槽。脚本默认字段也要用当前图复查。
- 用户桌面工作流的 `#183 LoadImage` 已核实未禁用，并经 `#184 Set(参考图像2)`、`#193 Get → #50/#51` 进入采样，另一路 `#190 Get → #13` 进入提示词图像支路。云端是否有相同节点和连接，必须读取本次实际 API-format/工作流快照；不得从桌面图推断云路由。五项任务的实际路由和边界见 [现场结果](references/field-results.md)。

| 常用节点 | 当前用途与核对点 |
|---|---|
| `#7.file` / `#198.image` | 参考视频 / 目标角色图，传上传返回的 `fileName` |
| `#58.value` / `#63.value` | 输入视频内起点 / 请求秒数；物理裁片通常从 `0` 开始 |
| `#76.value` / `#202.value` | 完整手写提示词 / `false` |
| `#139.aspect_ratio` / `#139.megapixels` / `#146.value` | 画幅 / 一采 MP / 二采倍率；回读实际输出宽高 |
| `#183/#185/#187` | 辅助图；只在实际图中确认该槽存在、未使用且可安全清理时才清除，不能假定默认禁用 |
| `#128/#129` | 显存策略；OOM 后按失败节点选择切块、降 MP、缩窗或更换实例 |
| `#173/#163` | 仅在当前图存在有效首帧开关/图像槽时使用 |
| `#37/#167` | 本轮常见视频/诊断尾帧输出；仍按实际结果类型和执行图核对 |

**首帧图默认关闭。** 开启前核实图像槽、Guide、开关、两阶段采样器及视频输出的有效链路。锚图必须来自本段源首帧同刻的姿态/构图，先验目标与保护者；上一段尾帧不是下一段首帧。只有核验有效后，才在段表设 `#173=true`，加 `--anchor "本段同刻替换图.png" --anchor-nodes`。无节点/无图像输入不注入锚点；尾帧主要用于检查接缝。见 [workflow-map.md](references/workflow-map.md)、[prompt-76.md](references/prompt-76.md) 和 [prompt-quality.md](references/prompt-quality.md)。

## 3. 先选母段，再决定时长和修法

**没有跨素材证明的最佳秒数。** 约 `5 秒` 是可比较的起始窗口，不是成功保证，也不是强制生产长度。先看现有长候选，按真实硬切、目标可见性、交叉遮挡和当前图可运行范围划窗，不为凑秒数跨镜头。

- 请求用半开区间 `[start,end)`，边界来自源显示 PTS；物理裁片/倒序输入另存逐帧源映射，不能重复叠加原片起点。同步段表、`#63` 和提示词时间；`#13.duration` 若由连线驱动，不再注入覆盖。
- 区分请求时长、内部渲染帧数及实际裁出帧数。短请求可能仍触发较长的内部计算，实际帧数以当前图公式及输出为准，不套用旧图秒数/显存结论。
- `0.7 MP × 1.5` 可作本轮已用基线，`1.0/1.5 MP` 是可测试选项，均不保证更好。比较共同源窗口并固定其余可控条件；不能用不同种子的单次结果宣称某档/某秒数最佳。
- 本轮单人优先保留 **v6**：v7 局部重试未修好美甲且增加变化，补片没有收益就回退。双人保留 **Minimal** 长母段，并已有 **I 的5帧清晰度补片**候选；须比较实际全片，不能预设短段必优于12.75秒长母段。两者都是本素材择优记录，不是通用参数结论。

详细实物、适用范围及负向结果见 [field-results.md](references/field-results.md)。

## 4. 每个确认失败窗最多重试两次

1. 给最佳母段保留不可变副本。按同刻源/输出确认真正角色问题，写出失败 PTS、目标、证据和预期修法；文字、约10%偏差或孤立美甲不单独触发重跑。
2. 先检查已有候选能否提供同刻好片段，再提交新任务。每个明确失败窗最多新重试 **2 次**，逐次保存参数差异、taskId 和结果。局部重生成在 `submit/run` 原命令同时加 `--retry-source "未裁切原片.mp4" --retry-frames "574:694" --retry-ledger "项目重试.json" --change "保留一秒同镜头上文"`；示例帧号须换为本素材固定的零起点半开原帧区间。查询/下载恢复不算新生成，获得taskId的重试都记次数和费用，不能靠改名、改坏窗或换台账重置额度。脚本只约束带齐这四项并共用台账的本地提交；接续旧任务须先对照云端历史与原记录补齐台账，见 [local-patch.md](references/local-patch.md)。
3. 短窗身份上下文不足时，可向前/后带入同镜头上下文，只回填真正要修的区间。例如生成 `[8.566667,11.566667)`，只取对应 `[9.566667,11.566667)` 的部分。该路线可执行，未证明必然修好细节。
4. 只把实际改善的片段按显示时间/帧映射回填，保留其他母段区间；不同帧率采用保时长转帧，不能按总时长拉伸。保留母段尺寸、时间轴与原声，输出逐帧来源清单。用法见 [local-patch.md](references/local-patch.md)。
5. 检查每个接入/接出前后连续帧和原速效果。补片没修好缺陷、引入新角色问题或收益不明就回退母段。裁片/隔离/目标遮罩的修法按现有预算选择，不能在两次用完后换方法重置该坏窗次数；可继续本地合成或复用既有候选，无有效修复就诚实交付当前最佳候选及未解决窗口。

## 5. 多人先做物理隔离与单镜头跟踪

生成前用 [h3cropcheck.py](scripts/h3cropcheck.py) 把跟踪框画回完整原画，并用 `--video "待上传裁片.mp4"` 绑定实际输入；按 [多人裁框预检](references/multi-track.md) 检查整窗最大伸展和遮挡。`submit/run` 同时加 `--crop-source "未裁切原片.mp4" --crop-track "frames.json" --crop-report "crop-check/crop.json"`，上传前及 `--dry-run` 都会核原片/轨迹/裁片哈希、逐帧矩形、连续性、帧数和画幅；带重试参数时另核轨迹覆盖原坏窗。三参数传入任一项就必须传齐并提供本地 `--video`；不传三项则不会自动启用保护，跟踪裁片任务必须显式使用。已标身体越界或文件不匹配拒绝上传；未标注帧只警告，须看完整原画叠框图。此检查不会识别人，哈希一致也不能证明裁片内容正确。完整命令与退出码见多人手册。

完整画面漏换目标、衣服回弹或把参考外观给了邻人时，先核身份和源轨迹，再升级输入：

1. **一镜头一轨**，跟踪裁出目标全部可见身体并留必要余量。提交前把裁框画回同刻完整源帧，检查整窗活动范围，重点看首尾、遮挡、伸臂/甩发/衣摆/脚的运动极值和相邻帧。不能只看已裁好的输入，也不能为固定 `9:16` 裁断目标肢体；需要更宽画幅时先保全目标，再隔离重新进入的邻人。
2. 先只裁片；仍有歧义就用目标轮廓保留本人、遮掉邻人。开头只剩局部而后段身份清楚时，可测试单轨倒序输入；云输出须通过输入序号/PTS 映射恢复源正序，音轨从源片恢复。
3. 源白衣持续残留时，只在目标衣料包络内局部压暗；隔离邻人时保留目标真实可见肢体与遮挡。阈值、坐标和填色按当前镜头测试，不照搬历史像素参数，不把涂黑旧衣当成已换好角色。
4. 生成后仅把目标区域合回源片。使用**源目标与生成目标可见轮廓的并集**，消掉旧袖/发/裙摆并保住新轮廓；保护者与前景道具另作遮罩，避免整块裁片覆盖旁人。
5. 分割空检测或选错邻人必须人工修正，不能当目标离画。每帧保存裁框、源/输入/输出 PTS、遮罩版本与来源；重定时、补帧、延伸须显式标记并复核受影响角色。

本轮正确多人目标是深发、短黑外套、白衬衫、细领带、开头挥手的成员；棕发持麦者是保护者。早期误标任务不能用于正确目标效果统计。完整可复用流程见 [multi-track.md](references/multi-track.md)。

发现旧袖时先区分原因：输入和生成均完整、合片漏贴，补新旧轮廓并集及保护层；源肢体已在裁框外且生成截断，须改输入活动范围，羽化不能补出不存在的生成像素；生成框内仍留原衣结构，则择优既有同刻候选或按原坏窗台账有限重试。本轮多人D1的f628/632/636/640已确认旧外套袖与新躯干相连，当前合片该项**拒收**；D2_final已将同一 `[543,656)` 源窗改为3:2宽裁片，并送云作第2/2次重试；17/113帧已标范围均在框内，另96帧未标，不能按17帧推算全窗覆盖。宽框让上臂接入更自然，但输出 f0、20 仍见深发和白衬衫，f68、71、74、78 仍有白色翻袖。该候选拒收，保留原母段及其拒收标记，停止该窗云重试。

## 6. RunningHub 调用与恢复

在技能目录执行。当前进程先设置 `RUNNINGHUB_API_KEY`；FFmpeg/ffprobe 不在 PATH 时设置 `FFMPEG_PATH`、`FFPROBE_PATH`。下例区域/实例是已用配置，真实运行先核当前端点、账号权限和执行图。显式环境变量 `RUNNINGHUB_BASE` 的域名优先于 `--region`，跨站前检查它，避免域名与appId错配。

```powershell
node scripts/h3swap.mjs doctor
node scripts/h3swap.mjs preflight --mp 0.7 --upscale 1.5 --vram 48
node scripts/h3swap.mjs probe "源片.mp4"
node scripts/h3swap.mjs plan "源片.mp4" --out segments.json
# 先逐镜核对 segments.json 的切点、可见区和起止 PTS，再为每段准备提示词。
node scripts/h3swap.mjs checksheet segments.json --prompts ./prompts --out check-sheet.json --strict
node scripts/h3swap.mjs submit --sheet check-sheet.json --seg 1 --video "源片.mp4" --role "角色图.png" --region ai --instance plus --dry-run
node scripts/h3swap.mjs capacity --region ai
node scripts/h3swap.mjs submit --sheet check-sheet.json --seg 1 --video "源片.mp4" --role "角色图.png" --region ai --instance plus
node scripts/h3swap.mjs wait TASK_ID --region ai --timeout 1800
node scripts/h3swap.mjs status TASK_ID --region ai
node scripts/h3swap.mjs download TASK_ID --region ai --out-dir ./segs --prefix seg01
```

仅在需要取消误提交任务时另行执行 `node scripts/h3swap.mjs cancel TASK_ID --region ai`。`plan` 只给出候选段表：保留短切点，长镜头默认按 10 秒规划上限拆分；核实真实动作和工作流后可调整，切勿把规划上限当质量最优值。

`submit` 返回 taskId 后立即记账，后续查询和下载沿用同一个任务。也可用 `run` 完成上传→提交→轮询→下载，仍须保存终端已返回的 taskId 以便中断后恢复。`--dry-run` 不上传、不提交；不得用创建接口试探 ID 是否存在。

| 操作 | 路由/合同 |
|---|---|
| 区域 | `cn`：`https://www.runninghub.cn`；`ai`：`https://www.runninghub.ai`，默认 appId 分别为 `2128050210202013698` / `2128050541065486338`，提交前核实 |
| AI App | `POST {BASE}/openapi/v2/run/ai-app/{appId}`；覆盖用 `--app ID` |
| 工作流 | `POST {BASE}/openapi/v2/run/workflow/{workflowId}`；必须用 `--workflow ID --kind workflow`，不能把workflow ID送到app路由 |
| 上传/查询 | `POST {BASE}/openapi/v2/media/upload/binary` / `POST {BASE}/openapi/v2/query` |
| 活动任务/取消 | `POST {BASE}/uc/openapi/accountStatus` / `POST {BASE}/task/openapi/cancel`，均不加`/openapi/v2` |
| 请求字段 | `nodeInfoList.fieldValue`用字符串；`#7`字段名为`file`；上传后用`fileName`，画幅按接口COMBO及`fieldData`填写 |
| 结果下载 | 直接GET结果URL，不带Authorization；及时落盘并验证，勿依赖链接长期有效 |

**并发最多5。** 每次创建前实时查询账号活动数，只有有效非负整数且 `<5` 才提交；查询异常停止创建。所有本机提交使用脚本统一创建锁，其他机器/绕过脚本的提交也要纳入总数。脚本锁不是跨机器调度器。

- 轮询器按6秒起步、逐步到15秒查询。`RUNNING` 很久不等于失败；客户端超时、HTTP 503或查询中断后退避并恢复同taskId，绝不因此新建。下载报密钥未设置时重新设置当前进程环境，再下载原任务。
- 创建响应丢失时先核任务记录/账号活动任务，不能盲目重发。误提交才取消；取消不意味着退款。
- 带重试四参数时，脚本在共享创建锁内按原片SHA-256与固定坏窗复查次数，先落盘 `pending` 再创建，取得taskId后记为 `created`。响应丢失或未返回taskId保留 `pending` 并阻止该窗再提交。先查原任务，确认已创建则备份后补真实taskId与 `created`，确证未创建才备份并移出该预留项；不能把未知结果直接清空。`--dry-run` 不联网、不占次数。
- `901 webapp not exists`先核区域、ID和app/workflow路由；节点不匹配先核实际图与字段；输出父目录缺失先本地创建再运行。OOM看具体失败节点，采用有依据的新配置，避免原样无限重试。
- 每次记录实际请求、promptTips/node_errors、taskId、终态回执、真实规格和SHA-256。`taskCostTime`是秒；费用未返回就写“未返回”，不换算RH币。

完整字段与错误处理见 [platform-integration.md](references/platform-integration.md)。

## 7. 全片验收与限时交付

**角色硬门：**目标在全部可见区间持续为参考角色，主要身份与服装替换完整；搭档/队员未误换；没有明显原人回弹、漏换、角色融合或错误遮挡。远景或完全遮挡处按可见证据判断，不凭不可辨像素捏造脸部结论。

**不单独拒收或重跑：**字幕、台标和其他画面文字、音频与口型；约10%的镜头/位置/尺度偏差；孤立美甲等零散细节；纯动作、前后关系、切点或接缝变化。偏差超过约10%也不按数字自动拒收，只有实际造成漏换、身份混淆、覆盖不全或边缘/遮挡缺陷才按相应角色问题处理。

验收依次完成：

1. 核源/最终文件哈希、全长解码、帧数/规格、逐帧显示PTS及来源映射；音轨复制一致性可作追溯证据。技术通过不代表视觉通过。
2. 覆盖全部目标出镜区间，检查首尾、切镜、交叉遮挡、离画/重入和每个补片接缝。缩略帧表用于定位，疑点回到同刻原尺寸及连续帧。服装按实际可见的领袖、材质及裙裤结构判断；锅、桌或他人挡住的部分不猜类别。前景保护按实际待修输出的轮廓求，动作有偏差时不能直接套源遮罩。双人交叠先追手臂/饰品物主，补片同时看接入接出发束和保护者；局部更清楚不能自动抵消外观跳变。
3. 正常速度连续观看完整源片及**实际交付的最终文件**，记录版本哈希、观看范围、速度、问题PTS和结论。仅生成播放器页面、解码或看完联系表不算完成1×全片审片。
4. 分别填写“通过 / 拒收 / 待复核”和已检查范围。**明确角色硬伤优先判拒收**，即使尚未完成全片观看也不降为待复核；没有已确认硬伤但证据不足或未完整观看时才待复核。局部通过不能替代整片签收，任何未达标项都不得写“完美”。

先按 [逐帧覆盖记录](references/coverage.md) 用 [h3coverage.py](scripts/h3coverage.py) 记录已看的输出帧范围与检查尺度，查漏检区和各项未决区。覆盖率只表示看过多少帧。已确认硬伤可立即拒收，静帧结论与连续观看分别记录。

用 [h3review.py](scripts/h3review.py) 固化验收证据。在技能目录运行 `python scripts/h3review.py build --source "源片.mp4" --output "成片.mp4" --out "./review-v1" --target "唯一目标" --protect "保护者或无" --mark "7.875=补片入点"`，在新目录生成技术报告与人工复核页。真实审片后从页面导出JSON，再运行 `python scripts/h3review.py verify --out "./review-v1" --record "导出的记录.json"`。工具核文件哈希、目标/保护者、四项证据和1×观看声明，不能识别角色或证明有人实际看过；完整限制及退出码见 [acceptance.md](references/acceptance.md)。

用户给出截止时间时，先记录具体日期与时区，按近期任务耗时倒排生成、合成、全片审片和打包；到最后可交付窗口停止无收益试验。截止前交付当前最佳成片及真实状态，未完成的验收或仍失败的窗口明确列出，不用继续试验掩盖未交付。

交付至少包括：最终视频、源/片段/补片来源清单、简明MD测试记录、API问题与修法、有效/无效方法及适用范围、全片验收表和证据入口。标准见 [acceptance.md](references/acceptance.md)，记录格式见 [output-template.md](references/output-template.md)。

## 按需导航

- [local-patch.md](references/local-patch.md) 与 [h3patch.py](scripts/h3patch.py)：失败窗回填、重试台账、时间/帧率校验与回退。回填只支持从零开始的恒定帧率正序视频；`h3swap` 的四参数约束仅保护统一台账，仍须核对云端历史。
- [multi-track.md](references/multi-track.md)：单轨裁片、物理隔离、倒序、衣料预处理和只合回目标。
- [acceptance.md](references/acceptance.md) 与 [h3review.py](scripts/h3review.py)：现行角色验收、技术证据、完整1×审片记录校验及拒收优先。
- [field-results.md](references/field-results.md)：三组择优、实测有效/无效方法、证据与限制。
- [intake.md](references/intake.md) / [preferences.md](references/preferences.md)：缺失信息收集和用户偏好；已授权事项按现行入口执行。
- [platform-integration.md](references/platform-integration.md) / [workflow-map.md](references/workflow-map.md)：API合同、节点、输出依赖和时长公式。
- [handwritten-template.md](references/handwritten-template.md) / [prompt-76.md](references/prompt-76.md) / [prompt-quality.md](references/prompt-quality.md)：手写六段模板、路由和提示词诊断；历史绝对化建议须按当前实测范围使用。
- [reference-images.md](references/reference-images.md)：整个人物替换的角色参考图选择、服装一致性和同源 A/B 方法。
- [segmentation.md](references/segmentation.md) / [output-template.md](references/output-template.md)：切段、组装和交付格式；按现行角色硬门验收。
- [perfect-replacement.md](references/perfect-replacement.md) / [history-20261212.md](references/history-20261212.md)：历史实验与原入口归档，失败标签须按现行口径复核。
- [scripts/h3swap.mjs](scripts/h3swap.mjs)：`doctor / preflight / probe / plan / tail / concat / checksheet / capacity / upload / submit / status / cancel / wait / download / run`；`concat`不是失败窗自动回填，`tail`不默认提供下段锚图。

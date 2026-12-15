# 平台接入 · 密钥安全 · RunningHub 调用契约（AI 应用 API）

> 现行路由与恢复规则见 [技能入口](../SKILL.md)。AI 应用用 `--app ID`，工作流用 `--kind workflow --workflow ID`，不得混用。`run` 与 `submit` 创建前检查活动数；最多 5 并发，异常停止。锚点要求本段同刻图和段表 `#173=true` 同时具备。

本技能已接入 RunningHub **openapi/v2 的 AI 应用 API**（`run/ai-app`，不是 `run/workflow`）。调用层在 `scripts/h3swap.mjs`，本页是契约事实源。字段格式来自国内站与国际站《调用 AI 应用》官方文档，两站接口完全一致，只有域名与 AI 应用 ID 不同。

---

## 一、密钥安全规范（最高优先级）

**铁律：密钥只走环境变量，绝不落盘、绝不回显。**

- 读取：只从环境变量取 `RUNNINGHUB_API_KEY`；新平台用该平台约定的变量名（问用户）。
- 不写入：技能文件、段表 JSON、check-sheet、上传缓存、日志、交付清单、临时文件、git。
- 不回显：`preflight`/`doctor` 只报"已设置 / 未设置"，**不打印密钥值**；请求失败的错误信息里不带请求头。
- **权限门槛（官方文档）**：消费级-会员 API Key 需**基础版及以上会员**才能调用 AI 应用 API / 工作流 API；企业级-共享或企业级-独占 Key 不受此限。开工前让用户确认 Key 类型与会员等级，否则提交会被拒。
- 让用户自己设环境变量（当前会话即可）：
  - PowerShell：`$env:RUNNINGHUB_API_KEY = "..."`
  - CMD：`set RUNNINGHUB_API_KEY=...`
  - macOS/Linux：`export RUNNINGHUB_API_KEY='...'`
- 用户若把密钥贴进对话：提醒其用完在控制台撤销/重置；技能侧仍只写环境变量。
- 验证：`node scripts/h3swap.mjs preflight`，能看到密钥状态与显存提醒。

---

## 二、端点与区域

| 区域 | Base URL | AI 应用 ID（默认） |
|---|---|---|
| 国内 | `https://www.runninghub.cn` | `2128050210202013698` |
| 国际 | `https://www.runninghub.ai` | `2128050541065486338` |

⚠️ **两站的应用 ID 不同，不能串用**。默认按 `--region` 自动选；也可用 `--app <ID>` 或环境变量 `RUNNINGHUB_APP_ID` 覆盖。

切换方式：

```bash
# 方式一：命令行（同时决定域名与默认 appId）
node scripts/h3swap.mjs run ... --region ai

# 方式二：环境变量
export RUNNINGHUB_BASE=https://www.runninghub.ai
export RUNNINGHUB_APP_ID=2128050541065486338
```

> `RUNNINGHUB_BASE` 若显式设置，优先级高于 `--region` 的域名切换（`--region` 仍决定默认 appId）。这方便走代理/自定义端点。

---

## 三、接口（已实现）

### 3.1 提交任务

```
POST {BASE}/openapi/v2/run/ai-app/{appId}
Authorization: Bearer ${RUNNINGHUB_API_KEY}
Content-Type: application/json
```

请求体：

| 字段 | 类型 | 说明 |
|---|---|---|
| `nodeInfoList` | List | **必填**，节点参数映射，见第四节 |
| `instanceType` | String | 可选，`default`(24G) / `plus`(48G) / `ultra`(84G) |
| `usePersonalQueue` | String | 可选，`"false"` / `"true"`，个人独占队列 |
| `webhookUrl` | String | 可选（2026-12-07 官方文档），任务完成时向该地址 POST 回调；本脚本用轮询，不依赖它。CLI：`--webhook-url URL` |
| `retainSeconds` | Integer | 可选（2026-12-07 官方文档），10~180，**仅企业共享 Key 生效**；成功后优先复用同用户同工作流实例、减少冷启动，该时段额外计费。CLI：`--retain-seconds N` |

> 注意：请求体**不含** `addMetadata`（旧版工作流 API 的字段，AI 应用 API 示例没有）。
> `webhookUrl` / `retainSeconds` 都是可选，不传时请求体不包含它们（脚本 `--dry-run` 可核对）。

响应关键字段：`taskId`、`status`、`promptTips`。

`promptTips` 是后端校验结果（JSON 字符串）。`result: false` 时 `node_errors` 会指出哪个节点参数不对——**这是调试 nodeInfoList 的主要手段**，脚本会在提交后自动检查并打印警告。

### 3.2 查询任务

```
POST {BASE}/openapi/v2/query
{ "taskId": "..." }
```

`status`：`QUEUED` / `RUNNING` / `SUCCESS` / `FAILED`。
失败时看 `errorMessage` 和 `failedReason`（ComfyUI 侧原因）。
成功时 `results[]` 每项含 `url`、`nodeId`、`outputType`、`text`；`usage` 含 `consumeCoins` / `consumeMoney` / `taskCostTime` / `thirdPartyConsumeMoney`。

### 3.3 上传素材

```
POST {BASE}/openapi/v2/media/upload/binary
Authorization: Bearer ${RUNNINGHUB_API_KEY}
Content-Type: multipart/form-data   ← 不要手工设，让 fetch 自己带 boundary
form: file=@本地文件
```

响应 `data.fileName`（形如 `openapi/xxxx.png`）和 `data.download_url`、`data.size`、`data.type`。

**注入时用 `fileName`**，不是 `download_url`：`fileName` 正是 ComfyUI input 目录下的相对路径。上传链接 1 天有效。

### 3.4 下载结果

结果 `url` 指向对象存储的**公开链接**，直接 GET 即可，**绝对不要带 Authorization**（脚本已如此实现）。

**链接 24 小时失效**；上传得到的链接 1 天有效。所以每段产出必须当场落盘。

### 3.5 取消任务

```
POST {BASE}/task/openapi/cancel
Authorization: Bearer ${RUNNINGHUB_API_KEY}
Content-Type: application/json

{ "apiKey": "<同一个 KEY>", "taskId": "..." }
```

**⚠️ 路径不在 `/openapi/v2` 下**，是根路径的 `/task/openapi/cancel`。加 `/openapi/v2/` 前缀会返回 `1001 Invalid URL`。

| code | msg | 含义 |
|---:|---|---|
| `0` | `success` | 已取消 |
| `807` | `APIKEY_TASK_NOT_FOUND` | 任务不存在或已结束（无需取消） |

只对**排队中 / 运行中**的任务有效；已完成的照样计费。取消不退款，但能截断后续运行时长。请求体里必须带 `apiKey`（平台要求），所以**报错信息绝不打印请求体**。

---

## 四、nodeInfoList 字段格式（严格按文档示例）

**这一节的字段格式来自官方文档示例，不要按 ComfyUI widget 直觉改。** 两站示例完全一致（仅 `description` 国内为中文、国际为 `null`，属可选注释，脚本省略）。

### 4.1 元素结构

```json
{
  "nodeId": "58",
  "fieldName": "value",
  "fieldValue": "0"
}
```

三条铁律：

1. **`fieldValue` 一律是字符串**——数字 `"0"`、`"1.5"`，布尔 `"true"` / `"false"`，不是 JSON 数字/布尔。
2. **图像槽按当前发布图逐节点核验**：只有当前图里确实存在该节点、且该端点接受 `"None"` 来清空该槽时，才发送字符串 `"None"`；节点不存在就整条省略。不能仅按 `app` / `workflow` 端点推断节点是否存在，也不能把 `"None"` 当成通用占位值（详见 4.5、4.6）。
3. **`#7` 用 `fieldName: "file"`**，不是 `video`。
4. **2026-12-07 发布示例**列出 14 项且不含 `#173/#163`：`#7`、`#198`、`#183`、`#185`、`#187`、`#58`、`#63`、`#202`、`#76`、`#139.aspect_ratio`、`#139.megapixels`、`#146`、`#128`、`#129`。该示例只描述当时的请求字段，不证明当前发布图包含哪些节点或锚点链路。默认不注入锚点；只有当前图确认锚点节点、输入槽、Guide 和输出依赖均有效后，才显式启用 `--anchor-nodes`/`--anchor`。

### 4.2 本技能的注入表

| 节点 | fieldName | fieldValue | 备注 |
|---|---|---|---|
| `#7` | `file` | 上传后的 fileName | 参考视频；未传填 `"None"` |
| `#198` | `image` | 上传后的 fileName | 目标角色图 = Picture 1；未传 `"None"` |
| `#183` | `image` | 上传后的 fileName / `"None"` | 参考图像 2 |
| `#185` | `image` | 上传后的 fileName / `"None"` | 参考图像 3 |
| `#187` | `image` | 上传后的 fileName / `"None"` | 参考图像 4 |
| `#173` | `value` | `"false"` / `"true"` | **仅旧带锚点 app**：默认全 false；显式 `--anchor-nodes` 才注入。官方最新示例无此项 |
| `#163` | `image` | 本段首帧 fileName / `"None"` | **仅旧带锚点 app**：首帧锚点，放本段首帧不是上一段尾帧。官方最新示例无此项 |
| `#58` | `value` | 段表 start（字符串） | 起点秒 |
| `#63` | `value` | 段表 duration（字符串） | 按源显示 PTS、镜头/动作边界及当前发布图已核验的技术限制确定，不套用横竖屏通用秒数 |
| `#202` | `value` | `"true"` / `"false"` | true=Qwen 编译，false=#76 直出；**脚本默认 false（手写）**，用户 2026-12-07 要求 |
| `#76` | `value` | 提示词全文 | 生成模式大白话 / 检查模式完整提示词（默认） |
| `#139` | `aspect_ratio` | `"16:9 (Widescreen)"` 等 | **带 `fieldData`**：COMBO 定义见脚本 `ASPECT_FIELD_DATA`；**脚本默认跟随参考视频**（`probe` 探测 → 最接近档，探测不到回落 `"9:16 (Portrait Widescreen)"`） |
| `#139` | `megapixels` | `"0.7"` 等 | 一采分辨率；**脚本默认 0.7**，Plus/48G 认可才提到 1.5；文档示例也用 `"0.7"` |
| `#146` | `value` | `"1.5"` | 二采放大倍数（默认 1.5） |
| `#128` | `value` | `"1"` / `"4"` | 注意力分组；OOM 时 4 |
| `#129` | `value` | `"1"` / `"2"` / `"4"` | 前馈切块；OOM 时 4/2 组合重跑该段 |

> `#13.duration` **不注入**：工作流里它由 `#99 GetNode` 连线驱动（link148），注入字段会被连线覆盖。文档示例也没有这一项。

### 4.3 字段名不确定时怎么查

1. `--dry-run` 看请求体（不上传、不提交、不花钱）——脚本输出应逐字段匹配上面 4.2 表。
2. 只有在完成当前发布图与输出依赖核验后，才提交已授权的真实任务。检查 `promptTips.node_errors`、服务端实际执行输出和返回结果；提交请求的字段校验通过，不等于所需输出节点已执行或视觉结果合格。

### 4.4 ⛔ 绝不能用提交接口做"存在性探测"

实测教训（2026-12-06）：

传 `instanceType: "__probe__"` 想让校验失败以确认 ID 是否存在——**平台不校验 instanceType，直接按默认档位开跑**，产生 `taskId` 并开始计费。

- `run/ai-app` 只要 appId 有效**就会真的开跑**，任何"试探"都会变成真任务。
- **正确做法**：让用户从网页地址栏复制 appId，不要用提交接口试探。
- 万一误提交：立刻 `cancel <taskId>`，能截断大部分运行时长。

### 4.5 结果按类型分类

- `mp4` / `webm` → 段视频（来自 `#37 VHS_VideoCombine`）
- `png` / `jpg` → 尾帧图（来自 `#167 SaveImage`），下一段的锚点

脚本按扩展名判断并命名为 `<prefix>_video_node37.mp4` / `<prefix>_frame_node167.png`。⚠️ 不要硬依赖 nodeId：工作流重新导入后节点 ID 可能变，用 `outputType` 判断，nodeId 只作核对。

---

## 五、命令速查

```bash
# 0. 体检 / 开工前检查
node scripts/h3swap.mjs doctor
node scripts/h3swap.mjs preflight --mp 0.7 --upscale 1.5 --vram 24

# 1. 先看请求体（不上传不提交，核对字段格式）
node scripts/h3swap.mjs submit --sheet check-sheet.json --seg 1 \
  --video "源片.mp4" --role "角色图.png" --dry-run

# 2. 只提交（appId 按 --region 自动选，也可 --app 覆盖）
node scripts/h3swap.mjs submit --sheet check-sheet.json --seg 1 \
  --video "源片.mp4" --role "角色图.png" --instance plus

# 3. 轮询 / 误提交取消 / 下载
node scripts/h3swap.mjs wait <taskId> --timeout 1800
node scripts/h3swap.mjs cancel <taskId>
node scripts/h3swap.mjs download <taskId> --out-dir ./segs --prefix seg01

# 4. 一步到位（上传缓存 → 提交 → 轮询 → 下载）——默认无锚点
node scripts/h3swap.mjs run --sheet check-sheet.json --seg 1 \
  --video "源片.mp4" --role "角色图.png" \
  --instance plus --region cn --out-dir ./segs --prefix seg01

# 5. 旧带锚点 app 才加 --anchor-nodes（本段首帧+目标脸，不是上一段尾帧）
node scripts/h3swap.mjs run --sheet check-sheet.json --seg 2 \
  --video "源片.mp4" --role "角色图.png" --anchor "本段首帧+目标脸.png" --anchor-nodes \
  --instance plus --region cn --out-dir ./segs --prefix seg02

# 6. 可选：实例保留（企业共享 Key）/ 完成回调
node scripts/h3swap.mjs submit --sheet check-sheet.json --seg 1 \
  --video "源片.mp4" --role "角色图.png" --retain-seconds 60 --webhook-url "https://example.com/hook"
```

---

## 六、成本与失败处理

| 项 | 说明 |
|---|---|
| 计费 | 按 `instanceType` 档位按时长计；24G 约 0.2 RH币/秒、48G 约 0.4 RH币/秒（以官网当期为准） |
| **每段一次** | 默认手写（`#202=false`），每段只提交一次；不通过才改提示词重跑该段。**旧口径「生成+检查两次 = 2 倍成本」已废弃**（2026-12-07） |
| 提交后取消 | 已提交的任务仍会计费，Ctrl+C 只停本地轮询 |
| 链接时效 | 结果 24 小时、上传 1 天，必须当场落盘 |
| 失败重试 | 先复用已有同刻候选；每个确认失败窗最多新增两次，`submit/run` 同加 `--retry-source / --retry-frames / --retry-ledger / --change`，按固定原帧坏窗与统一台账约束。默认无锚点，旧带锚点app也须核有效链路及本段同刻首帧 |
| 上传缓存 | `.h3swap_uploads.json` 记 路径+大小+mtime → fileName，20 小时内复用；`--refresh` 强制重传。**缓存不含密钥** |

局部重试的创建锁内先记 `pending`，取得taskId再转 `created`；响应丢失或结果未知时先查原任务，禁止盲目重提。改源文件名不会重置同一内容哈希的次数，重叠改坏窗被拒绝。限制只覆盖带齐四参数并共用台账的本机提交，旧云历史须先核对纳入，不能通过新台账或修改原片绕过上限。台账恢复、示例与具体边界见 [local-patch.md](local-patch.md)。

---

## 七、新平台接入（不用 RunningHub 时）

### 7.1 先问清这些

| # | 要问的 | 为什么 |
|---|---|---|
| 1 | 平台名称、网址、API 文档 | 有没有公开接口 |
| 2 | 鉴权方式、密钥获取路径、环境变量名 | 怎么传、怎么验 |
| 3 | 提交接口（URL/方法/请求体）、节点参数怎么注入 | `submit` 怎么实现 |
| 4 | 查询接口（URL/方法/状态字段） | `wait` 怎么实现 |
| 5 | 素材上传方式（multipart/base64/对象存储 URL） | `upload` 怎么实现 |
| 6 | 结果下载方式、链接时效 | `download` 怎么实现 |
| 7 | 计费、显存档位、失败码、超时 | 报价与失败处理 |
| 8 | 是否支持"节点号 + 字段名"注入；不支持就给参数映射 | 适配层怎么写 |

### 7.2 适配层契约

```js
upload(file)        -> remoteRef
submit(nodeInject)  -> taskId
poll(taskId)        -> { status, resultRefs }
download(resultRef) -> localPath
```

`scripts/h3swap.mjs` 里对应的就是 `rhUpload` / `rhSubmit` / `rhQuery` / `downloadOne` 四个函数。换平台时**只替换这四个**，其余流程（切段、提示词、检查、接力、拼接）不动。

---

## 八、接入自检

- [ ] 密钥只走环境变量，preflight 通过，未落盘、未回显；确认 Key 类型满足会员门槛
- [ ] 区域选对（`.cn` / `.ai`），appId 与区域匹配（两站不同）
- [ ] 当前 API-format 图快照已保存并标记哈希/版本；节点存在性、字段、连线和所需输出的祖先依赖已核对
- [ ] `--dry-run` 的 `nodeInfoList` 格式符合第四节：fieldValue 全字符串、仅对已存在且支持清空的图像槽发送 `"None"`、#7=file、#139 带 fieldData；缺失节点不注入
- [ ] 最小任务（单段、最低分辨率）跑通"上传 → 提交 → 轮询 → 下载"
- [ ] `promptTips.node_errors` 为空
- [ ] 服务端实际执行输出与请求意图一致，所需视频/尾帧节点均有返回结果
- [ ] 每段产物已当场落盘，不依赖链接时效
- [ ] 报价按默认单段手写（` #202=false`）一次提交核算（旧"生成+检查两遍"口径已废弃）

---

## 4.5 实测补充：两种端点与「有值才注入」（2026-12-07）

### ① 端点分两类，必须与 ID 类型匹配

| 端点 | 路径 | ID 类型 | 实测报错 |
|---|---|---|---|
| AI 应用 | `/openapi/v2/run/ai-app/{appId}` | webappId | 拿 workflow ID 调 → `901 webapp not exists` |
| 工作流 | `/openapi/v2/run/workflow/{workflowId}` | workflow ID | 拿 appId 调 → `380 workflow not exists` |

脚本已加 `--kind app|workflow`（默认 `app`）与 `RUNNINGHUB_KIND` 环境变量。

**判据**：`webapp not exists` 或 `workflow not exists` 不能单独证明 ID 类型。先核对站点、权限和已发布的资源类型，再选择 `--app ID` 或 `--kind workflow --workflow ID`。不要盲目切换路由重新创建。

### ② 「未启用槽填 `"None"`」这条会翻车

前面 4.1 写的「未启用图像槽显式填 `"None"`」，只在**工作流里确实有那个节点**时成立。

本次实测：平台工作流缺 `#183` / `#185` / `#187` / `#163`，此时连填 `"None"` 都报：

```
NODE_INFO_MISMATCH(nodeId=183, fieldName=image, reason=node_not_found_in_workflow)
```

**正确做法：有值才注入，没值整条不发。**

```js
if (res.sourceVideo) push(7, 'file', res.sourceVideo);
if (res.roleImage)   push(198, 'image', res.roleImage);
if (res.extraImage2) push(183, 'image', res.extraImage2);
// ...未传的槽直接跳过，不要填 "None"
```

> 同理：想用首帧锚点却报 `nodeId=163 not_found`，说明这个工作流版本身就没有锚点图节点。要么在平台上补节点，要么放弃接力。

### ③ 平台工作流的节点 ID 可能与本地 JSON 不一致

本地 `H3角色替换-首帧手动拼接版-…json` 里有 150 个节点、含 `#163`；平台版少 `#163/#183/#185/#187`。

**开跑前先对一遍节点 ID**：先只注入"必然存在"的几个（`#58/#63/#76/#202/#7/#198`），跑通后再逐个加，比一次性全上有用得多。

---

## 4.6 AI App 两版：无锚点（默认）/ 带锚点（旧，opt-in）—— 2026-12-07 更新

用户把工作流发布成 **AI 应用**，两站各一个 appId：

| 区域 | 端点 | appId |
|---|---|---|
| 国内 `.cn` | `/openapi/v2/run/ai-app/` | `2128050210202013698` |
| 国际 `.ai` | `/openapi/v2/run/ai-app/` | `2128050541065486338` |

> workflow ID `2128044502299758594` 本轮已成功用于三项单张角色图的工作流任务：`2131770014986227714`、`2131771521370509313`、`2131772459472744449` 均返回 API `SUCCESS`。这确认该 ID 本轮可走工作流路由；视觉替换是否通过仍须单独验收。其他工作流或 AI App 路由，以及节点字段和连线，均须以本次实际图和 API-format 快照核实。

**2026-12-07 官方文档更新**：示例 `nodeInfoList` 精简为 14 项，**不含 `#173`/`#163`**；对应本地的 `H3角色替换-无首帧锚点版.json`（140 节点/132 连线，整条首帧链已删）。锚点实测净收益≈0，新项目一律用无锚点版。

### 注入策略（按当前快照中的节点与有效连线）

| 场景 | 图槽 `#183/#185/#187` | 锚点 `#173/#163` |
|---|---|---|
| 当前图存在槽位且接口接受清空值 | 未传图时可填 `"None"` 清残留 | 不适用 |
| 当前图缺少任一图像槽节点 | 缺失节点整条不注入 | 不适用 |
| 当前图有锚点节点但图像/Guide/输出链路不完整 | 按节点存在性与接口契约处理图槽 | 不注入；先修复/重新发布并验证链路 |
| 当前图锚点链路及接口字段均有效 | 按节点存在性与接口契约处理图槽 | 默认不启用；显式请求同刻锚图实验时才注入 |

`--anchor-nodes` 只表示调用者想传字段，不证明当前 API 图存在节点或锚点有效。每次提交仍须以当前快照为准；`checksheet` / `dry-run` 的字段清单要与实际图逐项比对。

### 首帧锚点只在旧版可用，且"能传≠该传"

旧带锚点 app 里 `--anchor <图>` + `#173=true` 能生效（官方示例 `#163` 默认 `"None"`，需要时填 fileName）。
`#163` 应放**本段源片首帧**（目标角色脸拼上去），**不是上一段尾帧**——实测尾帧会把上段姿势搬进本段、偏离源片。详见 `prompt-quality.md` 第十二节、第十四节。

默认仍是**全段无锚点**——段间身份一致靠共用同一张 `<Picture 1>`，不靠锚点接力。

## 4.7 API 输出节点与执行依赖闭包

`#202=false` 只表示提示词选择支路使用 `#76` 原文；它本身不能证明任务不会执行 Qwen `#13`。有些已发布图会通过额外请求输出节点间接触发 `#13`。

提交前按当前 API-format 快照执行以下审计：

1. 固定本次请求必须取得的输出（例如段视频 `#37`，以及本次确需留存的尾帧 `#167`）。
2. 从每个所需输出沿输入连线反向递归，列出完整祖先闭包；确认 `#13` 是否位于任一所需输出的依赖路径。
3. 若 `#13` 不在所需输出祖先闭包内，且 `#151/#152` 在当前图中只是会额外拉起 `#13` 的非必要输出，才可在**本次请求输出列表**省略 `#151/#152`。若它们不存在、属于必要输出，或 `#13` 是所需输出的祖先，不得套用此修法。
4. 保存脱敏请求配置和依赖审计；提交后核对服务端实际 `outputsToExecute`、`promptTips.node_errors`、终态、各输出结果以及本地文件。API 成功只证明所请求任务完成，不代表视觉验收通过。

2026-12-08 的 70 节点 API-format 快照曾因请求 `#151/#152` 拉起 `#13`；在逐输出祖先审计证明 `#13` 不属于 `#37/#167` 所需闭包后，省略这两个辅助输出才修复了该快照的提交。该结果是特定图版本的修复记录，不是删除节点或省略输出的通用规则。

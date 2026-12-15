# H3 角色替换

MiniMax H3 视频角色替换技能。它通过 RunningHub 完成上传、提交、轮询和下载，把视频里的目标人物换成参考图中的角色，并在本地做失败窗回填、多人裁片预检和整片验收记录。

现行操作以 [SKILL.md](SKILL.md) 和 [references/acceptance.md](references/acceptance.md) 为准。历史入口保存在 [references/history-20261212.md](references/history-20261212.md)，只用于追溯。

本仓库只包含技能说明和本地脚本。源视频、角色图、成片、请求快照和 API 密钥不要放进来。

## 能做什么

- 开工前锁定「替换谁、外观来自哪张图、保护谁」，并按每段自己的起始时间复核首帧。
- 生产默认手写完整提示词：`#76` 放最终提示词，`#202=false`。
- 先选择最佳母段。只有确认的角色失败窗才重试，同一窗口最多新增两次，然后按源时间回填。
- 多人镜头先做单人跟踪裁片和物理隔离，生成后只把目标合回原片。
- 按整片角色持续覆盖、主要身份与服装、保护者、边缘与遮挡验收。文字和孤立美甲不单独重跑；大约 10% 的镜头偏差可以接受。
- 有截止时间时，到期交付当前最佳成片，并写明未完成项。

API 成功、局部变好、缩略图看过，都不能写成「完美」。

## 环境

- Node.js 18 或更高版本（`scripts/h3swap.mjs` 无第三方依赖）
- Python 3（回填、裁框预检、覆盖记录和验收页）
- FFmpeg 与 ffprobe。不在 PATH 时设置 `FFMPEG_PATH`、`FFPROBE_PATH`
- RunningHub 账号与 API Key

密钥只放进当前进程的环境变量，不要写进仓库、段表、日志或命令历史：

```powershell
$env:RUNNINGHUB_API_KEY = "粘贴密钥"
```

还没有密钥时，按 [references/intake.md](references/intake.md) 注册后再到控制台创建 Key。注册站点要和后面的 `--region cn|ai` 一致：

- 中国站：<https://www.runninghub.cn/?inviteCode=rh-v1058>
- 国际站：<https://www.runninghub.ai/?inviteCode=rh-v1058>

## 第一次检查

在本目录执行。下面的 `preflight` 只检查密钥是否已设置，不会打印密钥内容。

```powershell
node scripts/h3swap.mjs doctor
node scripts/h3swap.mjs preflight --mp 0.7 --upscale 1.5 --vram 48
node scripts/h3swap.mjs probe "源片.mp4"
```

正式提交前先做离线试跑。`--dry-run` 不上传、不创建任务：

```powershell
node scripts/h3swap.mjs plan "源片.mp4" --out segments.json
node scripts/h3swap.mjs checksheet segments.json --prompts ./prompts --out check-sheet.json --strict
node scripts/h3swap.mjs submit --sheet check-sheet.json --seg 1 --video "源片.mp4" --role "角色图.png" --region ai --instance plus --dry-run
```

核对切点、目标和保护者之后，去掉 `--dry-run` 再提交。拿到 `taskId` 后立刻记下，查询和下载都用同一个任务：

```powershell
node scripts/h3swap.mjs wait TASK_ID --region ai --timeout 1800
node scripts/h3swap.mjs download TASK_ID --region ai --out-dir ./segs --prefix seg01
```

`cn` 对应 `https://www.runninghub.cn`，`ai` 对应 `https://www.runninghub.ai`。如果设置了 `RUNNINGHUB_BASE`，它优先于 `--region`。并发最多 5 个活动任务。客户端超时或查询中断时，恢复原来的 `taskId`，不要因此新建任务。

完整命令、节点和验收顺序见 [SKILL.md](SKILL.md)。

## 目录

| 路径 | 作用 |
|---|---|
| [SKILL.md](SKILL.md) | 当前操作入口 |
| [scripts/h3swap.mjs](scripts/h3swap.mjs) | 检查、切段、上传、提交、轮询、下载 |
| [scripts/h3patch.py](scripts/h3patch.py) | 把改善过的失败窗按源时间回填，不拉长时间 |
| [scripts/h3cropcheck.py](scripts/h3cropcheck.py) | 把跟踪框画回完整原画，提交前检查裁片 |
| [scripts/h3coverage.py](scripts/h3coverage.py) | 记录已经看过的输出帧范围 |
| [scripts/h3review.py](scripts/h3review.py) | 生成技术报告和人工复核页，并校验审片记录 |
| [references/acceptance.md](references/acceptance.md) | 现行验收标准 |
| [references/platform-integration.md](references/platform-integration.md) | RunningHub 接口与错误处理 |
| [references/local-patch.md](references/local-patch.md) | 失败窗回填和重试台账 |
| [references/multi-track.md](references/multi-track.md) | 多人裁片、隔离、倒序和只合回目标 |
| [references/](references/) | 提示词、参考图、切段、现场结果和历史归档 |

## 验收时看什么

目标在全部可见区间持续为参考角色，主要身份和服装替换完整，搭档或队员没有被误换，也没有明显的原人回弹、漏换、角色融合或错误遮挡。

交付至少包括：最终视频、片段来源清单、测试记录、有效和无效方法、全片验收表。状态只写「通过 / 拒收 / 待复核」。已经确认的角色硬伤直接拒收。

## 不要提交的内容

- `RUNNINGHUB_API_KEY` 以及任何 `.env`、密钥文件
- 源片、角色图、生成结果、审片导出和重试台账
- `scripts/h3swap.mjs.bak` 这类本地备份

---
name: dsh-cooper-session-mailbox
description: >-
  当任务涉及与同一对话组的另一个 DSH session 协作、代码评审、ROUND 轮次、Mailbox 目录，
  或 dsh-cooper-session-mailbox 时使用。开始任何编码前先检查 mailbox_status / mailbox_who，
  确定本次请求的组与文档目录，用 mailbox_send 或 mailbox_reply 推进任务；
  文件名和 ROUND 编号必须按本技能模板计算。
license: MIT
allowed-tools: Read Write Edit Grep Glob Bash
metadata:
  version: "0.1.0"
  author: dsh-cooper-session-mailbox
---

# dsh-cooper-session-mailbox 使用技能

目标：新 session 在第一次协作时就能正确使用 Mailbox，不依赖用户提醒，不写错文件名，不走错 ROUND。

## 1. 四条硬规则

1. **有协作就用 Mailbox**：同一对话组存在另一个 session、用户提到“评审/审核/让另一个 session 看/ROUND/Mailbox”时，先用 `mailbox_status` 和 `mailbox_who`，不要只在聊天里回复。
2. **回复必须带 requestId**：处理对方请求用 `mailbox_reply`，不要另起 `mailbox_send`；只有主动发起新一轮才用 `mailbox_send`。
3. **先确定组，再选目录**：从 `mailbox_who` 或请求上下文取得本次所属组（room id / roomName）和 `docDir`。一个 session 可以同时在多个组；看板当前查看的页签不会替你选组。主动发起时若候选不唯一，必须显式传 `group`（id 或当前名称）；文档只能写到本次组的 `docDir`，即工作区的 `Mailbox/<当前组名>/`。`docIssue` 非空时先请用户改名，不能写文档，也绝不能退回 Mailbox 根目录或其他组目录。
4. **ROUND 从本组文件算，不从记忆猜**：每次写报告/回复前，只扫描本次组 `docDir` 中该 peer 的已有 ROUND，取最大值；不要扫描 Mailbox 根目录或其他组目录，也不要沿用上一轮的编号。

## 2. 新会话启动检查（最多 30 秒）

```text
1. mailbox_status          → 是否配对、对方是否在线
2. mailbox_who             → 拿到各组的 id、名称、成员、docDir / docIssue
3. 确定本次所属组            → 优先看请求自带的 room / roomName / docDir / ref；
                              主动发起且属于多个组时显式传 group，不凭看板页签猜
4. 列本组 docDir 中该 peer 的文件 → 算当前最大 ROUND（目录不存在按 0）
5. 读最新报告/回复          → 确认角色、基线和所属组，再开始改代码
```

常见错误：

- 只回聊天，不调用 Mailbox；
- 用户说“让另一个 session 看”却直接结束；
- 不读 `ref` 报告，凭聊天摘要开始修。
- 把看板当前选中的组当作文档所属组，或把文件写到 Mailbox 根目录、其他组目录；
- `docIssue` 非空（重名或名称不能作为文件夹名）时仍然写文档，而不是先请用户改名。

## 3. 角色与调用方式

| 角色 | 场景 | 调用 |
|---|---|---|
| 发起方 | 做完功能，请对方评审 | `mailbox_send` 新请求 |
| 实现方 | 收到评审报告，修复后回复 | `mailbox_reply(requestId, ...)` |
| 评审方 | 收到修复回复，写下一轮报告 | `mailbox_send` 新报告 |
| 确认方 | 只需确认收到/通过 | `mailbox_reply`，不带继续标记 |

`mailbox_send` 返回 `queued` 不等于送达；发送后用 `mailbox_read(id)` 看 `status`，`undeliverable` 时等对方在线再重发。

组的选择与消息上下文：

- `mailbox_who` 返回 `groups[]`；一个 session 可以属于零个、一个或多个组。看板页签只是本机视图，不是发送或写文档的组上下文。
- 主动发起 `mailbox_send` 时若你属于多个组，必须显式传 `group`；直接发给某会话而你们共有多个组时也必须传 `group`。歧义或无法确定时先别发，工具会拒绝而不是任选一个组。
- `mailbox_reply` 沿用请求的 `room`；不要换组。回复和 `rounds` 自动续轮始终属于原请求的组。
- 读消息时看内部返回的 `room`、`roomName`、`docDir`、`docIssue` 与解析后的 `ref`；`refOriginal`（若有）是改名前原引用，不是新路径。

## 4. 文件命名（不要自创）

```text
评审报告：CODE-REVIEW-{peerSessionId}-{yyyyMMdd-HHmmss}-ROUND{n}.md
修复回复：CODE-REVIEW-REPLY-{peerSessionId}-{yyyyMMdd-HHmmss}-ROUND{n}.md
变更说明：CHANGE-{yyyyMMdd-HHmmss}-{TOPIC}.md
```

规则：

- `{peerSessionId}` 是对方 session 的 UUID；文件名里不要出现字面单词 `session`；
- 时间用本地 `yyyyMMdd-HHmmss`，例如 `20261210-135454`；
- `ROUND` 是评审轮次，不是 mailbox 的自动转发 `round` 字段；
- 报告和回复都放在该次协作所属组的文档目录：用 `mailbox_who` 或请求上下文里的 `docDir`，即工作区下 `Mailbox/<当前组名>/`。如果 `docDir` 为空或 `docIssue` 非空，先在看板把该组改成唯一合法名称；在修复前不要写文档，不得退回 Mailbox 根目录或其他组目录。

## 5. ROUND 计算（解决“永远 ROUND1”）

先看本次组 `docDir` 里同一 peer 的文件；不要把 Mailbox 根目录或其他组目录算进来。下面的 `$dir` 换成本次请求的 `docDir`（以 `需求分析` 为例）：

```powershell
$dir = "Mailbox/需求分析"   # 本次请求的当前组文档目录；docIssue 非空时不要运行写入
$peer = "<peer-session-id>"
$files = if (Test-Path -LiteralPath $dir) {
  Get-ChildItem -LiteralPath $dir -File | Where-Object { $_.Name -like "*$peer*" -and $_.Name -match "ROUND(\d+)" }
} else { @() }
$max = ($files | ForEach-Object { [int]([regex]::Match($_.Name, "ROUND(\d+)").Groups[1].Value) } | Measure-Object -Maximum).Maximum
if ($null -eq $max) { $max = 0 }
"current=$max next=$($max + 1)"
```

ROUND 是**每组独立**的：只扫描本组 `docDir`，即使 Mailbox 根目录或其他组里有同名 peer 的 `ROUND{n}` 文件也不计入。

然后按角色决定编号：

| 你正在做什么 | 使用编号 |
|---|---|
| 收到 `ROUND{n}` 报告，写修复回复 | `n`（同一轮） |
| 收到修复回复，写下一份评审报告 | `n + 1` |
| 主动发起第一次评审 | 本组 `docDir` 为空或不存在则 `ROUND1`，否则 `max + 1` |
| 只是确认收到 | 不新建文件；回复正文写 `ROUND{n}` |

示例：

```text
对方报告 ROUND88  → 你修完写 CODE-REVIEW-REPLY-...-ROUND88.md
对方回复 ROUND88  → 你复审写 CODE-REVIEW-...-ROUND89.md
```

**严禁**：收到 ROUND88 却写 ROUND1；看到 mailbox 请求的 `round: 1` 就当成评审轮次。请求里的 `round` 只是自动转发跳数。

## 6. 消息格式

### 6.1 发起评审 / 请求动作

```text
<一句话说明改了什么>

提交：<hash> <subject>（未 push）
说明文件：<本次组的 docDir 下的 CHANGE-...md，例如 Mailbox/<当前组名>/CHANGE-...md>

1) <改动点>
2) <改动点>

验证：<测试数>；check-all <结果>；<手工验证>

请重点看：<风险点>。

【请修复并回复】
```

### 6.2 修复回复文件

```text
# 代码审核回复（Round {n} · {主题}）

- 回复对象：`CODE-REVIEW-{peer}-{time}-ROUND{n}.md`
- 回复时间：`{yyyy-MM-dd HH:mm:ss +08:00}`
- 起始基线：`{commit}`

## 结论摘要

| 结论 | 条目 |
|---|---|
| 成立，已修复 | {ID} |
| 采纳，已实现 | {ID} |

## {ID} · {问题标题}

**结论**：{成立/不成立/部分成立}

**修复**：

- {改动}
- {测试}

## 验证

    <测试/检查输出>

## 下一轮建议

- {可选}
```

### 6.3 确认（不继续）

```text
收到，ROUND{n} 通过确认：{结论}。

当前基线：{测试}。本轮不用继续复审。
```

不要加【请修复并回复】；否则会自动开启下一轮。

## 7. 标准流程

### A. 发起方

```text
1. 完成改动、自测、提交（仅在用户允许时）
2. 写 CHANGE-*.md 到本次组 `docDir`（可选，但建议；`docIssue` 非空则先改名）
3. 在本组 `docDir` 计算 ROUND：max + 1（首次为 1）
4. mailbox_send：摘要 + 提交 + 说明 + 验证 + 重点 + 标记；多组时显式传 `group`
5. 检查返回 id 的 status；undeliverable 时重发
```

### B. 实现方

```text
1. mailbox_read 请求，读它解析后的 ref 报告全文；以请求的 `room` / `docDir` 为准
2. 复现/定位/修复；不要只改报告文字
3. 跑测试和项目门禁
4. 按报告编号写 REPLY（同一 ROUND），保存到请求所属组的 `docDir`
5. mailbox_reply(requestId, text)（沿用请求组；同时属于多组时也不要改换组）
6. 需要对方复审：正文末尾加【请修复并回复】
```

### C. 评审方

```text
1. 读修复回复，核对每条是否真的落实
2. 亲自跑测试/检查，不只信回复文字
3. 在本次组 `docDir` 计算下一轮：max + 1
4. 写 CODE-REVIEW-...-ROUND{n+1}.md 到该组 `docDir`
5. mailbox_send 新报告，末尾加标记
```

## 8. 常见故障

| 现象 | 原因 | 处理 |
|---|---|---|
| 新 session 不主动用 Mailbox | 没做启动检查 | 先 `mailbox_status`/`mailbox_who`；有 peer 就建流程 |
| 文件名又变成 ROUND1 | 没扫目录 / 把请求 round 当评审轮次 | 用第 5 节命令，取 max |
| 发送显示 queued 但对方没收到 | 对方离线 | `mailbox_read` 查状态；undeliverable 时重发 |
| 收到重复请求 | 自动转发重复 | 回复“该轮已处理”，给回复文件路径，不改代码，不带标记 |
| 自动转发停了 | 24 轮上限 | 让人类继续；不要伪造轮次 |
| 回复后对方又开一轮 | 末尾带了继续标记 | 确认类回复不要带标记 |
| 不知道写哪个目录 / `docIssue` 非空 | 组是升级遗留的重名或非法名，或还没选组 | 先 `mailbox_who` / 读请求上下文；请用户在看板改名；绝不写 Mailbox 根或别组 |
| 发送报组不唯一 | 你属于多个组，或与收件人共有多个组 | 显式传 `group`（id 或当前名称），不要在不确定时发全组 |
| ROUND 忽然算大 | 扫了 Mailbox 根或其他组目录 | 只扫本次请求 `docDir` |

## 9. 安全与提交

- 不在 Mailbox 中写密码、token、私钥、数据库连接串；
- 不把原项目路径、模块名、内部代号写进报告；
- 提交、发布、推送必须先得到用户明确许可；默认只改文件，不自动 commit；
- 评审报告和回复属于项目记录；是否归档/删除按用户要求。

## 10. 一次自检

在发送前回答：

```text
[ ] 我知道 peer session id 吗？
[ ] 我用的是 mailbox_reply 还是 mailbox_send？
[ ] 文件名包含正确 peer id、时间、ROUND 吗？
[ ] 我知道本次所属组与 `docDir` 吗？`docIssue` 为空吗？
[ ] 我是否只在本组 `docDir` 写入，没有写到 Mailbox 根或别组？
[ ] ROUND 是按本组 `docDir` 的 max+1 算的吗？
[ ] 我属于多个组时，主动发起是否显式传了 `group`？
[ ] 正文有提交号、验证、重点吗？
[ ] 需要对方继续时，末尾有【请修复并回复】吗？
[ ] 只是确认时，去掉了继续标记吗？
[ ] 发送后查过 delivered/undeliverable 吗？
```

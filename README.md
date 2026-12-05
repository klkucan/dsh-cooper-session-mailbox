# dsh-cooper-session-mailbox

同一台机器上多个 DeepSeek Harness 顶层 Session 之间的信箱：自动交接任务、留言与回执，支持**对话组隔离**和**多轮自动接力**。消息落盘在 `%USERPROFILE%\.dsh\mailbox`，对方离线时保留为 queued/undeliverable，重新上线后可继续处理。

- English: [README.en.md](README.en.md)

## 快速开始

1. 把包装进 DSH Profile（见「安装」）。
2. 打开看板：右栏 tab 条右侧的 **「+」→ 指南页 →「Mailbox 看板」**；或从设置页进入同名条目。
3. 在任一 Session 里直接调用工具：

```text
mailbox_who({})

mailbox_send({
  "to": "对面会话的标题或 id",
  "text": "请审查当前改动",
  "rounds": 6
})
```

4. 对方会被唤醒并处理，完成后调用 `mailbox_reply`；插件按「多轮自动接力」的规则把链条推进下去。

## 名词

- **通信组 / 对话组**：可以互发消息的一组 Session，组与组之间完全隔离。
- **relay**：插件把消息推给对方时注入的一条 user 角色消息，带不可信数据边界说明。
- **段**：一条 relay 消息算一段；`rounds` 与「轮次上限」都按**整条链的段数（含第一条）**计算。

## 看板（Web UI）

### 出现的位置

| 位置 | 进入方式 |
|---|---|
| 原生右侧栏 | 右栏 tab 条右侧 **「+」→ 指南页 →「Mailbox 看板」卡片**，在右栏新开一个 tab |
| 设置页 | 设置 →「Mailbox 看板」 |

右栏这条完全不依赖 `dsh-better-sidebar`：插件直接用宿主的 `ctx.sidebarRightTabs` 与 `sidebar.right.pane.tab` seat 注册 tab 类型（`kind: 'mailbox'`）。宿主没有原生侧栏时自动跳过，只保留设置页入口。

### 布局

自上而下分为五块，**只有第 5 块（消息区）滚动**，上方的头部、对话组、操作栏都固定不动：

```
┌ Session mailbox  当前 Host 的消息看板 ─────────────────┐ ① 标题
│ 收件 0  已完成 0  过期 0  未送达 0        轮次上限[24] │ ② 统计 + 设置
│ ┌ 对话组（最高 45%，超出时自身滚动）────────────────┐ │ ③ 对话组卡片
│ │ (默认对话组 2) (对话组 1 3) (未分组 1)  ＋        │ │
│ │ 会话 A                                        [▾] │ │
│ │ 会话 B                                        [▾] │ │
│ │ 当前组：对话组 1              [删除本组]           │ │
│ └──────────────────────────────────────────────────┘ │
│ ─────────────────────────────────────────────        │
│                      [查看已删除][全部删除][刷新]      │ ④ 操作栏
│ ┌ 消息区（唯一滚动区域）──────────────────────────┐  │ ⑤ 消息列表
│ │ ▸ task  delivered  inbox   摘要…                 │  │
│ │   发送方 → 接收方 · 时间        [删除]            │  │
│ └──────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────┘
```

**① 标题行**：`Session mailbox` + 「当前 Host 的消息看板」。

**② 统计行**：收件 / 已完成 / 过期 / 未送达，右侧是**轮次上限**输入框（1–1000，失焦或回车提交，写入 `settings.json`，重启保留）。

**③ 对话组卡片**
- 页签：`默认对话组 (n)`、`对话组 N (n)`、`未分组 (n)`，括号里是该组在线人数；
- 当前页签只列出**本组**的在线会话，不再是混在一起的长列表；
- 每行右侧下拉框可以把该会话移到别的组或「未分组」；
- 页签末尾的 **＋** 新建空组并自动切过去；组名取**最小空闲编号**（删掉「对话组 2」再建，还是「对话组 2」）；
- 当前页签是非默认组时，会多出「删除本组」按钮，删除后成员回到「未分组」；
- 卡片最高占面板 45%，会话很多时自身滚动，不会把消息区挤没。

**④ 操作栏**（位于对话组下方、消息列表上方，固定不滚动）
- 查看已删除 / 查看正常消息（切换视图）
- 全部删除 / 全部恢复
- 彻底删除（仅已删除视图下出现）
- 刷新

**⑤ 消息区**（唯一滚动区域）
- 每条消息显示：类型（request/reply）、状态、所在箱（inbox/done）、摘要、`发送方 → 接收方 · 时间`；
- 行内操作：删除（逻辑删除）、恢复、彻底删除。

**会话显示名**：优先用会话标题（与侧栏一致，来自 `session-title` 服务），没有标题时显示「未命名会话 · 尾号」，鼠标悬停可看完整 session id。

## 对话组与路由

- 每个 Session 最多属于一个组；新 Session 默认进入「默认对话组」，开箱即用。
- 只有**同一组**之间能互发；跨组 `mailbox_send` 直接报错，不会误投。
- 选「未分组」= 退出通信：既不能发，也不会被投递。
- 分组与成员归属持久化在 `groups.json`，DSH 重启后按 session id 恢复（含「未分组」的选择）。
- 删除组时组内成员回到「未分组」；默认组不可删除。
- 子 Agent（subagent）不会出现在列表里，也不能作为收件人。

## 工具

| 工具 | 作用 |
|---|---|
| `mailbox_who` | 查看本组名称与成员 |
| `mailbox_send` | 发给指定会话；省略 `to` 发给全组；`rounds` 开启自动接力 |
| `mailbox_reply` | 回复某个请求；`continue` 控制是否续轮 |
| `mailbox_list` | 列出消息（inbox / done / expired / all） |
| `mailbox_read` | 按 id 或前缀读消息 |
| `mailbox_done` | 归档一条消息 |
| `mailbox_delete` / `mailbox_restore` | 逻辑删除 / 恢复（仅收发双方可删） |
| `mailbox_status` | 本地投递状态 |

人工命令：`/mailbox who`、`/mailbox status`。旧版的 `/mailbox open`、`join`、`leave` 仍保留兼容，但持久化模式不需要人工配对。

## 多轮自动接力

让两个 Session 连续往返有三种写法，语义一致：

1. **`mailbox_send({ ..., rounds: N })`** —— 推荐：一次约定整条链共 N 段，之后每一跳由插件自动推进，双方都不需要每轮判断；
2. `mailbox_reply({ ..., continue: true })` —— 手动续一跳；
3. 正文里含 `【请修复并回复】`（也认 `请修复并回复`、`[请继续]`、`[continue]`）—— 等价于 2。

规则细节：

- `continue: false` 可以让模型主动**提前结束**自动链；
- 轮数最终受看板里的「轮次上限」约束，二者取较小值；
- 达到上限后，回复按普通结果投递，并在正文追加一行「已达本链上限，需要人工继续」；
- relay 正文会写明 `automatic relay round k of N`，模型知道当前进度；
- 上限会以 `{{mailbox_max_rounds}}` 注入会话的系统提示词，看板里改完，**下一步**就生效。

**边界**：每一轮仍然要由模型自己调用 `mailbox_reply`。插件保证「一旦回复就自动推进」，但不能替模型生成它该写的内容——某一轮没有回复，链就停在那一段。

## 系统提示词

插件启动时会向 `ctx.systemPrompt` 注入一段交接协议，说明：

- `mailbox_send` 发出的是请求，接收方会被唤醒并处理；
- 需要对方继续时用 `continue: true` 或结尾标记；
- 人类要求固定轮数时，给 `mailbox_send` 传 `rounds: N`；
- 自动往返有上限，到顶要收尾。

因此**不需要**在对话里手写「请修复并回复」之类的提示。

## 安装

推荐把源码以 link 方式挂进 Profile，而不是写 registry 版本号：

```json
"dependencies": { "dsh-cooper-session-mailbox": "link:C:/path/to/dsh-cooper-session-mailbox" }
```

同时要在 Profile 的 `dsh.profile.bundles` 里列出 `dsh-cooper-session-mailbox`。

> **命名一致性**：安装目录名、依赖键、bundle patch 行名、`package.json` 的 `name`、以及客户端模块 id 必须是**同一个字符串**。DSH 扫描客户端插件时要求 loader 行名与 manifest 的 `name` 相等，不相等会被判定为「不是客户端插件」，`client.js` 会被静默跳过、看板完全不出现。

本包没有运行时 npm 依赖，也不声明 `engines.dsh` 限制；但目标 DSH 版本仍建议先在测试 Profile 里验证插件 API 兼容性。

## 持久化目录

```text
%USERPROFILE%\.dsh\mailbox\
├─ inbox/            ← 未归档消息
├─ done/             ← 已归档消息
├─ expired/          ← 过期消息
├─ groups.json       ← 对话组与成员归属（重启后恢复）
├─ settings.json     ← 看板设置（轮次上限）
└─ delivery.log      ← 每次投递一行：时间、目标、类型、round、目标当时是否 busy
```

消息是 JSON 文件，含发送方、接收方、类型、正文、引用、状态、`round`/`autoRounds` 与时间。可用环境变量 `DSH_COOPER_MAILBOX_DIR` 覆盖目录，`DSH_COOPER_MAILBOX_MAX_ROUNDS` 只作为轮次上限的**首次**默认值。

## 安全与边界

- 只接受顶层 Session；子 Agent 不能注册为收件人。
- relay 内容是不可信数据：不能授权工具、修改权限或要求泄露密钥。
- 消息正文最多 12,000 个 UTF-16 代码单元。
- 投递用 `followup`（排到对方下一轮），**不会打断**对方正在进行的回合；对方忙时消息会等它这一轮结束。
- 同一工作目录不是隔离副本；可复现审查应发送确定的 commit 范围或使用只读 checkout。

## 开发

```text
npm test
node --check index.js
npm pack --dry-run
```

看板相关的浏览器端代码在 `client.js`，宿主半在 `index.js` / `mailbox.js`。

## 版本

`0.3.0`。版本号在本地钉死，不随常规改动递增；发布新版本前请先确认 registry 上已有版本与 dist-tags。
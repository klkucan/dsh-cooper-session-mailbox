# dsh-cooper-session-mailbox

同一台机器上多个 DeepSeek Harness 顶层 Session 之间的信箱：自动交接任务、留言与回执，支持**可重叠的对话组、按组查看、每组独立文档目录**和**多轮自动接力**。消息落盘在 `%USERPROFILE%\.dsh\mailbox`，对方离线时保留为 queued/undeliverable，重新上线后可继续处理。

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

`mailbox_who({})` 返回 `groups[]`（所在组、成员、当前文档目录 `docDir` 与问题 `docIssue`）。一个 Session 可以同时属于多个组：主动发起时如果候选不唯一，要给 `mailbox_send` 传 `group`；无法唯一确定时调用会被拒绝，不会猜测或向所有组群发。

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
┌ Session mailbox  当前 Host 的消息看板 ──────────────────────┐ ① 标题
│ 收件 0  已完成 0  过期 0  未送达 0           轮次上限[24]  │ ② 统计 + 设置
│ ┌ 对话组（最高 45%，超出时自身滚动）──────────────────────┐ │ ③ 对话组卡片
│ │ [全部组] [默认对话组 room-1] [发布准备 room-2] [未分组] │ │
│ │ 新组名称（留空自动命名）                    [新建组]    │ │
│ │ 当前查看：发布准备 · room-2        [改名] [删除本组]    │ │
│ │ 文档目录：Mailbox/发布准备/                              │ │
│ │ 会话 B  属于 2 组  [移出全部组]                         │ │
│ │ ☑ 默认对话组  ☑ 需求梳理  ☑ 发布准备                    │ │
│ └──────────────────────────────────────────────────────────┘ │
│ ──────────────────────────────────────────────────────────── │
│                       [查看已删除][全部删除][刷新]         │ ④ 操作栏
│ ┌ 消息区（唯一滚动区域）───────────────────────────────────┐ │ ⑤ 消息列表
│ │ ▸ task  delivered  inbox   摘要…                         │ │
│ │   发送方 → 接收方 · 时间                     [删除]     │ │
│ └──────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────┘
```

**① 标题行**：`Session mailbox` + 「当前 Host 的消息看板」。

**② 统计行**：收件 / 已完成 / 过期 / 未送达，右侧是**轮次上限**输入框（1–1000，失焦或回车提交，写入 `settings.json`，重启保留）。

**③ 对话组卡片**
- 页签顺序是 `全部组`、每个存活组（`组名 room-id (n)`）和 `未分组`。初始打开时选中的是明确的单组视图——id 为 `default` 的默认对话组（固定显示「默认对话组」），不是跨组总览；
- 选具体组时，成员列表和消息区都只显示该组；`全部组` 是单独标注的跨组总览；`未分组` 只含零归属会话，没有归组消息；
- 每个会话一组独立复选框，来自所有存活组。勾选/取消立即发 `addMember` / `removeMember`，只改这一个组的归属；`移出全部组` 是单独的显式动作；
- 新组输入框留空时自动命名为未被占用的「对话组 N」；也可输入自定义名称。组名去除首尾空白后必须 1–40 字符、忽略大小写唯一、并可直接作为当前系统的文件夹名，非法或冲突会显示服务端错误且不创建/不改名；
- `改名` 仅对非默认组可用，保留 id、成员和历史；默认组固定显示为「默认对话组」，界面不提供改名按钮，服务端也会拒绝默认组改名；`删除本组` 只对非默认组出现，删除会归档名称、成员记录、历史消息和文档目录。其他组归属不受影响，只有最后一个组也没了的会话才变成未分组；
- `文档目录` 显示当前组的 `Mailbox/<组名>/`；升级遗留的重名或非法名组显示黄色 `docIssue` 提示「请先改名」且不提供文档目录，见下面「分组文档目录」；
- 卡片最高占面板 45%，会话很多时自身滚动，不会把消息区挤没。

**④ 操作栏**（位于对话组下方、消息列表上方，固定不滚动）
- 查看已删除 / 查看正常消息（切换视图）
- 全部删除 / 全部恢复
- 彻底删除（仅已删除视图下出现）
- 刷新

**⑤ 消息区**（唯一滚动区域）
- **按时间倒序**：最新的消息永远排在最上面（同一毫秒按 id 稳定排序）；
- **按对话组分节**：节标题是「组名 + 唯一组 id + 条数」，节与节之间按最新消息时间排列；在具体组视图只看该组，在「全部组」总览才出现多组；组被删除后，历史消息仍单独成节，保留最后名称、原组 id 与「组已删除」，不会被并入「未分组」；没有任何组归属的旧历史消息只在「全部组」的「历史未归组」节出现；
- 每条消息显示：类型（request/reply）、状态、所在箱（inbox/done）、摘要、`发送方 → 接收方 · 本地时间`（悬停看原始 ISO 时间）；
- 行内操作：删除（逻辑删除）、恢复、彻底删除。

**会话显示名**：优先用会话标题（与侧栏一致，来自 `session-title` 服务），没有标题时显示「未命名会话 · 尾号」，鼠标悬停可看完整 session id。

## 对话组与路由

- 一个 Session 可以属于零个、一个或多个组，各归属相互独立；新 Session 仍自动进入 id 为 `default` 的默认对话组（该组固定不可改名）。
- 只有**至少共有一个组**的 Session 才能互发消息；没有任何归属的「未分组」不能发也不能收。`mailbox_send` 用 `group`（组名或 id）明确选组；发送者属于多个组而要群发，或发送者与收件人共有多个组而要直发时，不传 `group` 会被拒绝并列出候选，不会任选一个组，也不会向所有组扩散。
- 回复和自动续轮沿用原请求的 `room`，不受回复者其他组归属或看板当前页签影响；一条消息只能属于一个组。看板切页签只改变本机查看范围，不改变任何归属或消息路由。
- 删除组只移除该组成员关系：仍属于其他组的会话保留其他归属，只有最后一个也失去的会话才变为未分组。被删除组的历史保留最后名称、id 和「已删除」标记；其名称及文档目录归档保留，不能再分配给新组。默认组不可删除且不可改名。
- 分组与成员归属持久化在 `groups.json`，DSH 重启后按 session id 恢复（含未分组的选择）。升级时自动把 v1 的 `assignments` / `ungrouped` 迁移到 v2，无需手工改文件；v1 中的重名/非法名组原样保留并提示先改名。
- 子 Agent（subagent）仍不会出现在列表里，也不能作为收件人。

## 分组文档目录

- 同组会话产生的评审报告、修复回复、变更说明等对话文档，必须写到本次协作所属组的工作区文档目录 `Mailbox/<组名>/`（相对路径；`mailbox_who` / `mailbox_read` 会返回该组的 `docDir` 与 `docIssue`）。同一工作区的不同组各用自己名字的文件夹；不同工作区各自有自己的 `Mailbox/`。
- 目录**不会**为还没写过文档的组预先创建；只在真正写文档时由 Agent 创建。`docIssue` 非空时（升级遗留的组名重复或不能用作文件夹名）不得写文档，也不得退回 Mailbox 根目录或别组；须先在面板改名。
- 组改名会同步把每个已观察工作区根下的 `Mailbox/<旧名>/` 移到新名；若任一根目标冲突、不可写或保存 `groups.json` 失败，则整个改名回滚并返回 400。仅大小写变化的改名也能完成。还没目录的组改名只改名称，不创建空目录。
- 消息里的 `Mailbox/...` 引用在读取时按组名历史解析：`ref` 给当前路径，改名前原引用放在 `refOriginal`。新发送的 `Mailbox/...` 引用只能指向本次组的当前/历史目录，并规范化为当前路径；Mailbox 根引用、其他组目录引用以及用 `.`/`..` 越出组目录的路径会被拒绝（读取这类历史引用时原样保留）。其他形式的引用（例如 URL、`notes/...`）不在此限制内。
- 删除组不移动、不删除其文档目录；目录保留最后名称，该名称也不能再给新组使用。Mailbox 根目录及升级前旧位置的文档保持原位，不自动移动、不猜测、不删除。
- 每组 ROUND 只扫本组 `docDir` 内与本次 peer 相关的文件，Mailbox 根或其他组文件不计入，轮次编号与命名规则不变。
- 系统会自动观察 `workingDirectory.get(session)` 返回的工作区根并记录在 `groups.json` 的 `docRoots` 中；只记录根，不创建目录。

## 工具

| 工具 | 作用 |
|---|---|
| `mailbox_who` | 查看自己所属的全部组：id、当前名称、成员、`docDir` / `docIssue` |
| `mailbox_send` | 发给指定会话，或省略 `to` 发给本次选定的组；属于多个组时传 `group`；`rounds` 开启自动接力 |
| `mailbox_reply` | 回复某个请求并沿用它的组；`continue` 控制是否续轮 |
| `mailbox_list` | 列出消息（inbox / done / expired / all），每条附带所属组与文档目录字段 |
| `mailbox_read` | 按 id 或前缀读消息，附带 `roomName`、`roomDeleted`、`docDir`、`docIssue` 与解析后的 `ref` |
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

**一条请求只接受一次回复**：同一条请求如果已经被成功回复过，再回复会直接报错并把原文退回（失败的回复仍可重试）。这挡的是「模型重复处理旧 relay 消息」导致的重复投递，不会产生新消息或新的一跳。

**内容去重**：同一发送方在 60 秒内发给同一目标的**完全相同内容**只唤醒一次——模型有时会用 `mailbox_send` 发一遍报告、又用 `mailbox_reply` 把同一份报告再发一遍，此时对方只会被叫醒一次。消息本身仍然落盘，`delivery.log` 里记 `reason=duplicate-content`。

## 系统提示词

插件启动时会向 `ctx.systemPrompt` 注入一段交接协议，说明：

- `mailbox_send` 发出的是请求，接收方会被唤醒并处理；
- 一个会话可以同时在多个组；`mailbox_who` 列出各组与 `docDir`，组不唯一时 `mailbox_send` 必须显式传 `group`，回复与续轮继承请求的组；
- 文档只写本次请求的 `docDir`（`Mailbox/<当前组名>/`），不写 Mailbox 根或别组；`docIssue` 非空时先让用户在面板改名；
- 需要对方继续时用 `continue: true` 或结尾标记；
- 人类要求固定轮数时，给 `mailbox_send` 传 `rounds: N`；
- 自动往返有上限，到顶要收尾。

因此**不需要**在对话里手写「请修复并回复」之类的提示。

## Agent skill

包内 `skills/` 是通用 agent-plugins 布局（`plugin.json` + `skills/dsh-cooper-session-mailbox/SKILL.md`），供 Claude Code、Codex 等会自动扫描该目录的工具使用。

DSH（0.2.x 与 0.3.x 都一样）**不会**自动加载插件包内的 `skills/`——它的 skill 发现源只有 `project-dsh`、`project-agents`、`custom`、`user-dsh`、`user-agents`、`bundled` 六类。要让这个 skill 在 DSH 里全局生效，把 `SKILL.md` 放到 DSH 的全局 skill 根目录之一：

| 根目录 | 位置（本机） | 说明 |
|---|---|---|
| `user-dsh` | `%USERPROFILE%\.dsh\skills\<name>\SKILL.md` | DSH 专用，rank 400 |
| `user-agents` | `%USERPROFILE%\.agents\skills\<name>\SKILL.md` | 跨工具共享，rank 500 |

```powershell
$dest = Join-Path $env:USERPROFILE '.dsh\skills\dsh-cooper-session-mailbox'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item 'skills\skills\dsh-cooper-session-mailbox\SKILL.md' $dest -Force
```

规则：目录名必须等于 frontmatter 里的 skill 名（kebab-case）；本地提供方只认 `<name>/SKILL.md` 和 `<name>.md` 两种布局，**不支持**嵌套 `**/SKILL.md` 递归发现。放入后 DSH 的文件 watcher 会热发现，无需重启，新会话（以及后续步骤）的 skill 目录会自动带上它。

## 安装

推荐把源码以 link 方式挂进 Profile，而不是写 registry 版本号：

```json
"dependencies": { "dsh-cooper-session-mailbox": "link:C:/path/to/dsh-cooper-session-mailbox" }
```

同时要在 Profile 的 `dsh.profile.bundles` 里列出 `dsh-cooper-session-mailbox`。

> **命名一致性**：安装目录名、依赖键、bundle patch 行名、`package.json` 的 `name`、以及客户端模块 id 必须是**同一个字符串**。DSH 扫描客户端插件时要求 loader 行名与 manifest 的 `name` 相等，不相等会被判定为「不是客户端插件」，`client.js` 会被静默跳过、看板完全不出现。

本包没有运行时 npm 依赖；兼容范围写在 `engines.dsh`：`>=0.3.0-rc.1 <0.4.0`（与 DSH Better Sidebar 相同的声明方式）。DSH 在安装和 Profile 启动时都会检查，低于 `0.3.0-rc.1` 或进入 `0.4.0` 之后会被拒绝安装并提示 `incompatible-version`；开发调试时仍建议在测试 Profile 里先验证插件 API 兼容性。

## 持久化目录

```text
%USERPROFILE%\.dsh\mailbox\
├─ inbox/            ← 未归档消息
├─ done/             ← 已归档消息
├─ expired/          ← 过期消息
├─ groups.json       ← 对话组、重叠成员归属、归档、改名历史与 docRoots（v2，自动迁移 v1）
├─ settings.json     ← 看板设置（轮次上限）
└─ delivery.log      ← 每次投递一行：时间、目标、类型、round、目标当时是否 busy
```

消息是 JSON 文件，含发送方、接收方、类型、正文、引用、所属组 `room`、状态、`round`/`autoRounds` 与时间。对话文档不放在这里，而在各工作区的 `Mailbox/<组名>/`。可用环境变量 `DSH_COOPER_MAILBOX_DIR` 覆盖目录，`DSH_COOPER_MAILBOX_MAX_ROUNDS` 只作为轮次上限的**首次**默认值。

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

### 本地安装测试包（不影响 npm 正式版）

开发时不要直接改 Profile 里的 npm 安装包，也不要把工作区目录当作正式安装结果。使用 `pack:dev` 先按 npm 发布规则打包，再把生成的 `.tgz` 安装到单独的 DSH 测试 Profile：

```powershell
npm run pack:dev
# 生成 .dev/dsh-cooper-session-mailbox-0.8.0.tgz
```

然后在 DSH 的插件管理页安装这个 `.tgz` 文件；或者使用插件管理器安装本地包。每次修改后重复 `npm run pack:dev`，再安装新包即可。正式 Profile 继续使用 npm registry 版本，不会被本地测试包覆盖。建议开发版使用独立的 DSH Profile；如果版本号没有变化，先移除旧测试包再安装新包。

看板相关的浏览器端代码在 `client.js`，宿主半在 `index.js` / `mailbox.js`。

## 版本

`0.8.0`。版本号在本地钉死，不随常规改动递增；发布新版本前请先确认 registry 上已有版本与 dist-tags。

相对 `0.7.1` 的变化：

- 默认对话组现在是固定系统组：看板隐藏默认组的「改名」按钮，服务端对默认组改名请求返回错误，避免误操作改变系统默认组名称；普通组仍可正常改名。
- 新增默认组不可改名的回归测试，覆盖服务端路由和 Web 看板按钮显示，确保 API 与界面行为一致。

此前 `0.7.1` 的变化：

- 消息列表改为**按时间倒序**，同一毫秒按 id 稳定排序，最新消息永远在最上面；
- 时间列改为本地时间显示，悬停可看原始 ISO 时间；已删除视图合并展示（跨箱、跨组），进组时不再自动退出该视图；
- 对话组支持**重叠归属**：一个会话同时属于多个组，成员用复选框增删、可一键移出全部组；看板初始是默认组的**单组视图**，`全部组` 为显式总览，`未分组` 只含零归属会话；
- 组名**忽略大小写唯一**、可直接作为文件夹名、可自定义和改名（默认组除外），非法/冲突返回 400 不改状态；组 id 稳定且不复用，删除组归档其名称、最后名称、历史消息并标「组已删除」；
- 每组新增独立文档目录 `Mailbox/<组名>/`，组改名同步移动目录并回滚失败；消息引用随组名历史解析，旧 Mailbox 根文档保持原位；`mailbox_who` / `mailbox_send` / `mailbox_reply` / 消息读取都会带组和文档上下文；
- `mailbox_send` / `mailbox_reply` 新增 `group` 参数与按组校验/路由；自动续轮和回复沿用请求的 `room`，跨组同文分别投递，组歧义时零写入拒绝；
- `groups.json` 升级为 v2（`memberships`、`nameHistory`、`deletedAt`、`docRoots` 等），自动迁移 v1 的 `assignments`/`ungrouped`；
- `package.json` 新增 `engines.dsh`：`>=0.3.0-rc.1 <0.4.0`（与 DSH Better Sidebar 相同的声明方式），DSH 在安装与 Profile 启动时校验，低于 `0.3.0-rc.1` 或进入 `0.4.0` 之后会拒绝安装。

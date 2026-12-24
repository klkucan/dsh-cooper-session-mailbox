# Implementation Plan: 可重叠分组、按组查看与分组文档目录

**Branch**: `001-multi-group-conversation-view` | **Date**: 2026-12-22 | **Spec**: [spec.md](./spec.md)

## Summary

把当前「每个会话最多属于一个组、组名可重复、文档全放 Mailbox 根目录」的单一归属模型，升级为「会话可加入多个组、组名是唯一且可复用的文件夹级名称、每个组拥有按当前组名寻址的文档目录」。主要改动集中在三处：`groups.json` 的 v2 数据模型与 v1 自动迁移；`index.js` 中的组解析、消息路由与文件夹改名；`client.js` 的单组查看、多选归属和命名界面。Agent 侧的文档写入规则通过内置技能、系统提示和工具返回值同步更新。

技术路线是：用 `memberships: { sessionId: [roomId...] }` 取代 `roomOf` 单值映射；所有消息只保存稳定的 `room` 标识，组名从组记录解析；组的当前名称决定 `Mailbox/<组名>/`，组记录保存已知工作区根与历史名以完成改目录和旧 `ref` 解析；对旧版遗留的重名或非法名称组保留数据但不启用文档目录，直到用户改名。

## Technical Context

**Language/Version**: JavaScript（ESM），Node.js >= 20；浏览器端为宿主 `__ModuleLoader__` 加载的纯 JavaScript + `React.createElement`，无 JSX。

**Primary Dependencies**: 仅 Node 内置模块（`node:crypto`、`node:fs`、`node:path`、`node:os`）与 DSH 宿主服务（现有的 `agents`、`commands`、`tools`、`webServer`、可选 `systemPrompt`；新增可选使用的 `workingDirectory`）；React 由宿主提供。不新增第三方依赖。

**Storage**: `DSH_COOPER_MAILBOX_DIR`（默认 `~/.dsh/mailbox`）下的 `groups.json` 升级为 v2；消息仍保存在既有 `inbox/`、`done/`、`expired/` JSON 中；对话文档是工作区文件系统中的普通文件，位于 `Mailbox/<当前组名>/`；`settings.json` 不变。

**Testing**: `node --test`（Node 内置测试运行器）。当前工作树 31 个测试全部通过，作为升级前基线。新增/调整模型、看板、路由、文档目录和客户端测试，均使用临时目录，不触碰真实 `~/.dsh/mailbox`。

**Target Platform**: DSH `>=0.3.0-rc.1 <0.4.0` 的 Host 插件（含侧栏 Web 客户端与内置 Agent 技能）；Node >= 20；主要使用环境为 Windows 11，但名称规则在所有平台一致地按 Windows 文件夹规则校验。

**Project Type**: 单包 DSH 插件（Host 模块 + 浏览器侧栏模块 + 内置技能）；无构建步骤。

**Performance Goals**: 10 个组、50 个会话（含跨组成员）、1000 条消息时，组页签切换和按组筛选在 1 秒内完成并保持 100% 隔离；看板 5 秒轮询与持久化体积保持原有量级，不按消息逐条读盘。

**Constraints**: 不引入依赖；不改变消息的投递通道和现有文档内容格式；v1 `groups.json` 必须自动迁移且保留既有分组；升级前 `Mailbox/` 根目录旧文档绝不自动移动；不自动提交或发布；`workingDirectory` 必须作为可选服务使用，缺失时退回 `session.header.cwd`，不得破坏旧宿主和现有测试桩。

**Scale/Scope**: 典型规模为几十个组、数百个会话、数千条消息；单机单用户；每个任务组沿用同一 Mailbox 根目录。若观察到多个工作区根，组记录按根集合处理改名。

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

`.specify/memory/constitution.md` 目前是 Speckit 的未填充模板（占位符 `[PROJECT_NAME]`、`[PRINCIPLE_1_NAME]` 等），尚无已批准的宪法条款，因此不存在可执行的语义门禁。项目按以下工程门禁推进：

- 规格的 29 条 FR、9 条 SC 与 6 个用户故事为验收依据；
- 现有 31 个测试继续通过（需要随数据模型变更调整的用例以新行为断言），并新增覆盖；
- 不新增运行时依赖；保留 v1 数据与旧根目录文档；不修改 `mailbox.js` 的投递基本语义，只补组上下文传递；
- 所有组操作必须可回滚地失败，不能出现「组名改了但文档目录未改」或「文档目录改了但组名未改」的半状态。

**Phase 1 后复核**: 数据模型、接口契约和客户端状态均未引入新依赖或超出规格的结构复杂度；迁移规则覆盖旧数据；检查通过，无需在 Complexity Tracking 中登记违例。

## Project Structure

### Documentation (this feature)

```text
specs/001-multi-group-conversation-view/
├── plan.md              # 本文件
├── research.md          # Phase 0：现有实现、关键决定与取舍
├── data-model.md        # Phase 1：v2 持久化、迁移、不变量和状态转换
├── quickstart.md        # Phase 1：实现后的验证步骤
├── contracts/
│   ├── dashboard-api.md # 看板 GET/POST 契约与客户端视图规则
│   └── agent-tools.md   # mailbox_* 工具契约、组选择与文档目录规则
└── tasks.md             # Phase 2：由 /speckit-tasks 生成，本阶段不创建
```

### Source Code (repository root)

```text
index.js                 # Host 插件：组状态、路由、工具、看板 API、目录改名编排
group-model.js           # 新增：名称/成员资格/迁移/组解析的纯函数，便于单测
client.js                # 侧栏看板：单组视图、归属编辑、命名与概览
mailbox.js               # 消息持久化：回复通知补充 room，默认沿用请求的 room
skills/skills/dsh-cooper-session-mailbox/SKILL.md  # 更新文档目录、ROUND 与组选择指引
package.json             # files 增加 group-model.js（如需），版本与测试脚本保持约定
README.md / README.en.md # 更新多组归属、命名和文档目录说明

test/
├── groups.test.js            # 新增：名称、唯一性、v1 迁移、成员资格纯函数
├── dashboard.test.js         # 扩展：重叠归属、单组筛选、重名/改名、归档
├── groups-persistence.test.js# 扩展：v2 持久化、重启、删除只移除该组
├── routing.test.js           # 新增：多组下 send/reply/续轮与歧义拦截
├── documents.test.js         # 新增：目录改名、失败回滚、旧 ref 解析、旧根文档不动
├── client.test.js            # 调整：新视图、多选归属、无不带组筛选的开关
├── relay.test.js             # 回归：自动接力、上限、去重在同组/跨组下正确
└── 其余既有测试             # host/mailbox/persistence/settings 作为回归
```

**Structure Decision**: 保持单包、零依赖结构。把可纯函数化的名称校验、唯一键、v1→v2 迁移、成员关系与组解析拆到 `group-model.js`；`index.js` 继续负责宿主服务接线、文件持久化、文档目录改名和工具/看板处理；`client.js` 只处理视图状态与展示。不引入状态管理库、数据库或新的抽象层。

## Design Overview

### 1. 数据模型、持久化与迁移

- 用 `memberships: { [sessionId]: roomId[] }` 取代 `roomOf` 单值映射；键存在且数组为空表示「用户显式移出全部组」，**键不存在**表示新会话，`enroll` 时自动加入默认组。
- `rooms` 同时保存存活组和已删除归档：归档记录带 `deletedAt`，保留最后名称、唯一 id、`docRoots` 与 `nameHistory`；新增组只能选存活组与归档组都未占用的名称。
- `groups.json` 读入 v1（`assignments` + `ungrouped`）时无损转换成 v2：每个旧归属变成单元素数组，旧 `ungrouped` 变成空数组；不修改旧组名。所有写操作使用临时文件 + 重命名；用户可见的组变更在落盘失败时回滚并报错。
- 组 id 继续使用单调递增的 `room-N` 和固定 `default`，永不复用；消息记录只保存组 id，组改名/删除不重写历史消息的 `room`。v1 已删除的组没有可恢复的名称，只能保留 id 并显示「已删除」，不虚构名称（详见 research）。

### 2. 名称与组生命周期

- 创建/改名走同一纯函数校验：trim 后 1–40 个 Unicode 字符、不含控制字符与 `< > : " / \ | ? *`、不以点/空格结尾、不是 `.`/`..`/Windows 保留设备名（含带扩展名形式）；唯一性按 `trim + 小写` 比较，排除自身后不得与任何存活或归档组重名。非法或不唯一必须 400 且状态不变。
- 不指定名称时按最小空闲编号生成 `对话组 N`，要跳过存活组和归档组已占用的名称。默认对话组可改名但不可删除，改名后新会话仍自动加入它。
- 改名时把旧名称追加到 `nameHistory`；删除时写归档记录，不能删除 `default`。删除只移除该组的所有成员关系；仍有其他组的会话保持原样，只有没有任何剩余组的会话才进入「未分组」。删除不删/不移动文档目录，其名称继续保留给归档。

### 3. 成员资格与路由

- 组操作拆成显式动作：`addMember`（幂等，不移除其他组）、`removeMember`（只移除指定组）、`leaveAll`（全部移出）；不再用单值 `assign` 让「选择一个组」隐式退出其他组。只有最后一个归属被移除的会话才从 mailbox 注册表注销；只要还在任何组，仍可收发。
- `mailbox_send` 新增可选 `group`（组 id 或当前名称）：全组发送时发送者属于多个组则必须指定，只有一个组自动沿用；直接发送时按「发送者与目标共有的组」求交集，唯一则自动、多个则要求指定、零个则拒绝。`group` 必须属于发送者；历史重名组必须用 id 指定。解析失败不得留下任何消息记录。
- `mailbox_reply` 的组固定继承原请求的 `room`：先确认组仍存活且回复者是该组成员，再把同一个 `room` 传给新回复和自动续轮请求；不受回复者其他组归属、看板选中组影响。旧请求缺 `room` 时只按双方唯一共有组回退，多组歧义时拒绝并要求显式选择。
- 投递通知（request/reply/continuation）都带组名与 `Mailbox/<组名>`；内容去重键加入 `room`，避免同一对会话在两个组发送相同内容时被误判为重复唤醒。`mailbox_who` 返回该会话的全部组（名称、id、成员、docDir、改名提示），`mailbox_list`/`mailbox_read` 的每条消息带 `room` 和解析后的组名/删除状态。

### 4. 文档目录、改名与引用

- 组的规范文档目录是工作区相对路径 `Mailbox/<当前组名>/`；不预建空目录，由 Agent 首次写入文档时创建。Agent 从 `mailbox_who`、`mailbox_read`、`mailbox_send` 的返回值和交接提示获得 `docDir`；`SKILL.md` 的启动检查、文件命名示例、ROUND 计算与模板全部改为只扫描该组目录，并明确不能回退到根目录或其他组。
- 通过可选的 `ctx.get('workingDirectory').get(session)`（缺失时用 `session.header.cwd`）观察成员工作区根，并把去重后的绝对路径存入对应组的 `docRoots`。改名时只在该集合中检查 `Mailbox/<旧名>`：已存在的目录必须能改成 `<新名>`（对大小写仅变化使用中间临时目录，多根时预先校验并逐项回滚）；目标已存在或任何一步失败则整体失败，组名和所有已改目录恢复原状并报错。没有文档目录时改名不触碰磁盘。
- 旧版重名或非法名称组不启用文档目录：返回 `docDir: null` 和改名提示，工具层拒绝新的 `Mailbox/` 路径 `ref`，但仍保留消息收发。改名完成且唯一后，后续写入使用新目录；不自动迁移升级前根目录/旧位置文件。
- 结构化 `ref` 用每条消息的 `room` 找到所属组，再按 `nameHistory` 把旧名称前缀解析为当前路径；`mailbox_read`、`mailbox_list` 与 relay 通知给出当前有效路径。文件仍只在新目录中，不保留旧目录副本。自由文本中的路径不改写。

### 5. 看板客户端

- 初始选中固定为单个「默认对话组」；页签是「全部组」概览、各存活组、「未分组」。选中具体组时，成员与消息同时且只显示该组（`sessions.roomIds.includes(tab)`、`message.room === tab`），已删除消息切换不改变组范围；移除「只看当前组」开关。「全部组」是显式概览，按组 id 分节，已删除组用归档名称 + id +「已删除」标识；「未分组」只列零归属会话，不显示消息。
- 会话行的单选下拉改为多选归属控件：每一组的添加/移除是独立动作，并提供明确的「移出全部组」按钮；删除组确认文案说明有其它组的会话不会被移出。新建/改名提供输入和打开状态，把 400 的错误文本显示出来；默认组保留不可删除但可改名。
- 选中组被删除或不再是存活组时回退到默认组；客户端状态不参与路由（服务端从不读取页面选择）。

### 6. 实施顺序（供 /speckit-tasks 使用）

1. 增加 `group-model.js` 与纯函数测试：名称校验/唯一性、v1→v2 迁移、成员资格和组解析。
2. 改造 `index.js` 的组状态、持久化、组操作与迁移；扩展 `groups-persistence.test.js`。
3. 改造 `mailbox_send`、`mailbox_reply`、`mailbox_read/list/who` 和 relay 元数据；新增路由测试与回归。
4. 接入 `docRoots` 观察、目录改名与回滚、`ref` 历史名解析；新增 `documents.test.js`，更新 `SKILL.md` 与系统提示。
5. 改造 `client.js` 和 `client.test.js`，更新看板契约测试；同步 README。
6. 全量运行 `node --test` 与 `quickstart.md` 的手工核对。

## Complexity Tracking

没有 Constitution 违例，也没有需要以复杂度换取的额外结构；不填违例条目。

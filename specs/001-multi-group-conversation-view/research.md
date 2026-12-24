# Phase 0 Research: 可重叠分组、按组查看与分组文档目录

**Input**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md) | **Date**: 2026-12-22

本阶段只读取了仓库源码、内置技能、测试和 DSH 当前运行实例的服务契约；未修改实现代码、未提交。基线 `node --test` 为 31 个测试全部通过。

## R1. 对话文档是谁写的、在哪里写

**现状证据**

- 插件代码没有任何写 `Mailbox/` 文档的逻辑。评审报告、修复回复、变更说明由 Agent 按内置技能的文件命名和模板自行用文件工具写出。
- 规则在 `skills/skills/dsh-cooper-session-mailbox/SKILL.md`：`报告和回复都放同一个 Mailbox 目录`，ROUND 示例直接扫描 `Mailbox` 根（`SKILL.md:51-76`）；消息模板和启动检查也把 `Mailbox/<文件名>` 当根目录（`SKILL.md:22-32`、`96-114`）。
- `mailbox_send`/`mailbox_reply` 只接收并保存 `ref` 字符串（`index.js:365-425`、`mailbox.js:39-81`）；它们不解析文档路径，也不写文件。

**决定**

不新增写文档的宿主工具。通过三处让 Agent 自然写进组目录：`mailbox_who`/`mailbox_read`/发送结果返回 `docDir`；交接系统提示词说明 `Mailbox/<组名>/` 与多组选择的规则；重写 `SKILL.md` 的目录、示例和 ROUND 命令。ROUND 必须使用 `-LiteralPath` 限定在 `Mailbox/<当前组名>/`，只统计该目录中该 peer 的文件，绝不递归根目录或其他组。

插件无法拦截 Agent 的通用文件工具有意写到别处，因此协议层用 `docDir` 与 `ref` 校验约束（R8），文档内容本身仍由 Agent 生成。**不**通过目录预创建、全局扫描或后台搬移来“兜底”。

## R2. 现有分组模型、消息字段与持久化

**现状证据**

- `index.js:108-153`：`roomOf = new Map()` 是 session→唯一 roomId；`ungrouped = new Set()` 记录显式移出全部组；`rooms` 仅含存活组；`groups.json` 保存 `version:1, seq, rooms, assignments, ungrouped`。删除组会从 `rooms` 删除记录，因此旧版已删除组的**名称从未持久化**。
- `index.js:165-233`：`ensureRoom` 在会话无归属时自动加默认组、`assignRoom` 会替换或清空唯一归属、`roomPeers`/`resolveTarget` 都按唯一 `roomOf` 比较、`deleteRoom` 把该组全部成员加入 `ungrouped`。
- `index.js:248-265, 467-477`：`whoPayload` 和看板消息的 `roomName` 由当前存活组表解析；旧版删组后历史消息只有 room id，无法补回名称。
- `mailbox.js:44-49, 69-78`：消息记录已有可选 `room` 字段（发送时由 `options.room` 写入）；回复和自动续轮都写 `room`。`mailbox.js:70,79` 的普通回复通知没有 `room`，需要补上，续轮对象已有。
- `index.js:64-82`：`delivery` 的 60 秒内容级去重键是 `from|target|text[:400]`，不含组。允许重叠分组后，同一对会话在两个组发送相同文本会被误抑制——必须把 `room` 加入去重键。

**决定**

- v2 用 `memberships: { sessionId: roomId[] }`；**缺失键**=新会话（自动进默认组），**空数组**=显式未分组。旧的 `ungrouped` 列表迁移为空数组。消息的 `room` 语义不变（稳定组 id），绝不改成组名。
- `rooms` 同时保存存活和归档记录，以 `deletedAt` 区分；归档保留最终名称、id、`nameHistory`、`docRoots`。名称唯一性在存活+归档全集上检查，所以归档名称不能被新建或改名占用。
- 组 id 继续 `default` + 单调递增 `room-N`、永不复用。v1 直接按上述规则转换；旧组数据不改名、不合并。**已知不可恢复项**：v1 在删除组时就丢弃了名称，所以升级前已删除的组只能由历史消息里的 room id 表示（显示为已删除，无名称）；不为它编造名字，也不改变历史消息。

## R3. 组名的校验与唯一性边界

**现状证据**

- v1 `createRoom` 仅 `trim`，空名称自动生成；`renameRoom` 空值直接保持原名（`index.js:194-201, 451`）；`nextRoomLabel` 只看当前 rooms，不看已删除组；现有注释与测试明确允许重名（`client.js:28-34`、`test/client.test.js:111-136`）。v1 名称只有展示用途，所以重名还不影响路由。

**决定**

- 名称规则集中到 `group-model.js` 的 `validateRoomName()`：先 trim；按 Unicode 码点计 1–40 字符；禁止换行、C0/C1 控制字符及 `< > : " / \ | ? *`；禁止以 `.` 或空格结尾；禁止 `.`、`..`；禁止 Windows 设备名 `CON, PRN, AUX, NUL, COM1–9, LPT1–9`（不区分大小写，含 `CON.txt` 形式，按第一个点前的主名判断）。所有平台统一按 Windows 规则，保证数据可在 Windows 上直接建目录。
- `nameKey(name) = name.trim().toLowerCase()`；创建/改名与所有存活或归档组比较（改名时排除自身），不自动加后缀、不合并、不自动改名。创建时留空按 `对话组 N` 自动生成，并跳过所有存活/归档名称占用的编号（复用最小可用编号，但不复用 id）。改名必须给非空合法名称；空字符串不得被静默当成「保持原名」。
- 升级前遗留的同名组或非法命名组（包括与归档名称冲突者）原样保留；`documentDirectoryOf(room)` 在这种情况下返回不可用（`docDir: null` + `docIssue`），不对其执行目录创建/改名。把它们改成唯一合法名称后立即变为可用。新创建或改名成功不能产生新的重复。
- 新组/改名仍写入旧名称的名称历史 `nameHistory`，供旧引用解析（R6）。旧名称可以释放给以后的新组吗？`nameHistory` 只在**消息的 room 上下文**里解析，不靠全局旧名称映射，因此旧名称不需要永久保留，只有归档组的最终名称会被保留。

## R4. 路由：从唯一 room 推导到显式/交集解析

**现状证据**

- `mailbox_send` 从 `roomOf.get(id)` 取唯一组作为 `options.room`；群发遍历 `roomPeers`；直发用 `resolveTarget` 只在当前组里找名字或 id（`index.js:216-233, 375-390`）。
- `mailbox_reply` 传给 `box.reply` 的 `room` 是 `roomOf.get(id) || ''`（`index.js:422-424`），即回复者此刻的唯一组。这在新模型里会错归，必须改用请求的 `room`。
- 当前 `mailbox_who` 只返回单个 `room` 和在线成员；`mailbox_list` 直接返回 `box.list` 的原始记录（`index.js:391, 426`）。测试 `test/dashboard.test.js` 和 `test/relay.test.js` 依赖现有错误文案与返回字段，部分需要按新语义调整。

**决定**

- `mailbox_send` 增加可选 `group`（组 id 或当前名称；先匹配 id，再匹配 trim 后忽略大小写的名称）。解析顺序：
  1. 发送者零归属 → 拒绝；全部组按 id/名称排序后用于提示消息。
  2. 群发：传了 `group` 必须属于发送者；未传时发送者只有一个组则用它，多组则拒绝并列出组，**不**默认扩散到多组。
  3. 直发：有 `group` 时只在那个组里找 `to`（id 精确或在线显示名精确），收件人不在该组则拒绝；未传时在发送者所有组的成员并集里找 `to`，再求发送者与目标的共有组：唯一则自动，多个则拒绝并列出候选组 id/名称，零个则拒绝。同名会话无法唯一匹配时也必须拒绝，提示用 session id 或选择组。
  4. 只有解析完全成功后才调用 `box.send`；任何拒绝都不能留下消息 JSON。
- `mailbox_reply`：先读请求；请求的 `room` 存在时必须存活，且回复者与原请求发起者都仍是该组成员，才能把 `request.room` 显式传给 `box.reply`，让回复和自动续轮共用。若请求缺 `room`（更老数据），按回复者与原请求发送者的唯一共有组回退；歧义时可用新增的可选 `group` 明确选择，否则拒绝。绝不能用回复者其他组或当前看板 tab。
- `mailbox_who` 改为返回 `groups: [{id, name, docDir, docIssue, members: [{id, name, online}]}]`（没有组返回空数组）；`mailbox_list`/`mailbox_read` 为消息附上 `roomName`/`roomDeleted`/`docDir`/`docIssue` 并解析 `ref`。不改变 `mailbox_done/delete/restore/purge` 的现有行为。
- 所有 relay notice（含普通 reply）都携带 room 信息；`delivery` 的文本与 `source` 仍可保留原结构，但内容需带所属组，无法归组时不进入歧义路由。`mailbox.js` 的 `reply` 将普通 reply notice 也补 `room`，并在未显式传 room 时回退到 `request.room`。去重键加入 `notice.room`（缺失用空串），同一组内的去重行为不变。

## R5. 文档目录、工作区根与改名的可执行性

**现状证据**

- 插件运行在 DSH Host 进程，不拥有会话文件工具的当前目录；但当前 DSH Host 的 `workingDirectory` 服务提供 `get(session): string`，其说明是相对路径的解析根源与工作区根；`SessionHeader` 也有可选 `cwd`（通过 `cordis_inspect` 读取当前 Host 服务契约）。读取型 `get` 无 I/O。
- 该插件现有 `inject` 只声明 `commands, agents, tools, webServer`（`index.js:8`），并以 `ctx.get('sessionTitle')` 这种可选方式接入没有硬依赖的服务（`index.js:22-29`）。测试桩没有 `workingDirectory` 或 `ctx.get`。
- 当前测试 `test/groups-persistence.test.js` 的假 agent 有 `session.header` 但没有 `cwd`；新增文档测试可在 `session.header.cwd` 或 `workingDirectory` 中提供临时工作区。

**决定**

- 新增 `room.docRoots: string[]`（去重的绝对路径），观测时机：会话 enroll/成员变化/执行工具时读取 `ctx.get('workingDirectory')?.get?.(agent.session)`，异常或缺失则用 `agent.session.header.cwd`，都缺失就不记录。**不**把 `workingDirectory` 加入硬依赖。看板 GET 不做写盘副作用；根只随已有写操作或 enroll 保存。
- 规范 `docDir` 是带尾斜杠的相对 POSIX 路径 `Mailbox/<当前组名>/`（不用绝对路径，避免多根/显示差异）。改名时对 `docRoots` 中每个根检查 `Mailbox/<旧名>`：不存在则跳过；存在则必须是目录。所有要改的源/目标预先校验，目标（大小写不敏感比较后不同于源时）不能已存在；仅大小写变化的改名先经临时目录再从临时名改成目标名。全部成功后写 `groups.json`；任一失败按逆序恢复已动过的目录并返回错误，组名保持不变。写盘失败也要尝试把目录改回。没有目录时仅改内存/组名，不需要 fs 权限。
- 删除组永远不触碰目录；归档记录保留名称，名称不可复用。默认组也可改名，其目录随名字改，id 仍是 `default`。
- 只有名称校验通过且不与任何其它存活/归档组重复的组才有文档目录。对遗留非法/重名组，`docDir` 为 `null`，系统不创建/改名任何对应目录；改名成功后按新名称启用。旧根目录的文档及旧位置完全不自动迁移。

## R6. 改名后旧 `ref` 如何仍能定位

**现状证据**

- `ref` 是消息中的可选字符串（`mailbox.js:49, 76`），原样展示/转发；没有统一的路径解析层。`client.js` 只显示消息摘要，不显示 ref。
- 改名只移动目录，无法安全地重写所有消息正文或外部引用；因此需要结构化的等价解析。

**决定**

- 组记录保留 `nameHistory`（按改名顺序去重）。显示/返回一条消息时，用它的 `room` 找到归属组，把 `ref` 开头匹配 `Mailbox/<某历史名>/`（同时接受 `/` 与 Windows `\` 分隔符）的路径前缀替换成 `Mailbox/<当前名>/`；匹配仅从 `Mailbox/` 起，不对任意字符串替换。对已删除组使用归档的最终名称（若旧名曾被复用于其他组，也不会混淆，因为解析上下文是消息的 room）。消息存储保留原 `ref` 以便可追溯。
- `mailbox_read`、`mailbox_list`、自动 relay 通知以及 `mailbox_who`/发送结果给出的 `docDir` 都使用当前有效路径。若文件就在当前目录内，打开该路径即可定位同一份文件。正文里的自由文本路径不做正则重写（不可靠），规格的「消息里的引用」以结构化 `ref` 为准。
- 重命名成功但文件改名失败的场景不存在：目录不能完成改名时组改名整体失败（R5），所以旧 `ref` 仍对应原组名与原目录。删除组不改名、不移动，旧 ref 仍指向保留目录。

## R7. 已删除组的展示、名称保留与迁移限制

**现状证据**

- `deleteRoom` 删除 `rooms` 记录（`index.js:202-213`）；看板消息的 `roomName` 由 `rooms.get(room)?.name` 计算，所以已删组消息当前 `roomName: null`，客户端显示「已删除的对话组」+ id（`client.js:236-242`）。测试 `test/dashboard.test.js:121-126` 断言 `roomName` 为 null。
- v1 `groups.json` 不保存已删除组；消息 JSON 只保存 `room` id，没有组名快照。

**决定**

- 以后删除组写归档记录 `deletedAt`，看板/工具对历史消息返回归档名称并标 `roomDeleted: true`；新客户端显示「名称 + id + 已删除」。
- 对升级前已经删除的组，`groups.json` 里没有名字；只能返回 `roomName: null, roomDeleted: true`，客户端显示「已删除的对话组」+ id。删除组的名称保留规则适用于升级后删除的记录；不能从当前存活组凭空猜测。此限制记入 `data-model.md` 的边界说明。
- 读取历史消息/删除/恢复/彻底删除都不改变 `room`，也不会恢复已删组。

## R8. `ref` 的协议层校验与遗留组

**决定**

- `mailbox_send` 的 `ref` 若不是 `Mailbox/` 相对路径（例如提交号、普通文件名、URL）保持原样，不做组目录强制。
- 若 `ref` 以 `Mailbox/`（或 `Mailbox\`）开头，按所选组解析：先按该组当前名/历史名规范化；必须位于该组的当前 `Mailbox/<组名>/` 内，且该组名合法、唯一。否则在写入任何消息前拒绝并说明应放入 `docDir`、旧文档如何保留。遗留非法/重名组没有可用 `docDir`，因此任何 `Mailbox/` ref 都被拒绝并提示先改名；无 ref 的消息仍可按原有规则收发。
- 该约束只针对用户要求的分组文档；不改变消息正文/kind/轮次。测试覆盖合法组内 ref、根目录 ref、其他组 ref、历史名 ref、遗留非法组 ref。

## R9. 看板视图状态与客户端测试

**现状证据**

- `client.js:74-96` 有 `showDeleted`、`tab`、`onlyActiveTab`、`roundDraft` 等状态；当前初始 tab=`default`，但 `onlyActiveTab` 默认 `false`，所以消息默认显示所有组；页签成员下拉只有一个 `select`，`onChange` 直接 `assign` 替换；`deleteRoom` 文案说组内所有会话都会变未分组（`client.js:133-152, 210-219`）。
- `test/client.test.js:163-181` 用 6 个 `useState` 顺序数组模拟状态，并断言「只看当前组」；`test/dashboard.test.js` 有 `body.sessions[].room`（单值）断言。这些都会随契约更新。
- `index.js:433-478` 看板 POST 失败返回 400 `{ok:false,error}`，成功在设置状态码后继续走 GET 形状的响应体；现有客户端 `act` 在成功后依赖返回的 rooms 查找新建组。

**决定**

- 删除 `onlyActiveTab` 状态及开关；新增：初始 `tab='default'`；`showDeleted` 只在当前选组内切换；显式「全部组」和「未分组」选项；成员多选控件（对每个组独立 add/remove）与「移出全部组」；新建/改名输入状态；组被删或不再是存活组回退 default。`sectionsOf` 仅服务「全部组」概览（含归档信息），具体组的消息列表不再需要分节。
- 看板 `sessions` 改 `roomIds`（旧 `room` 移除）；`rooms` 为存活组（含 members）；新增 `archivedRooms` 和消息 `roomDeleted`。POST 契约如下：
  - `createRoom(name?, assign?)`（`assign` 改为加成员，非替换）；`addMember(id, roomId)`；`removeMember(id, roomId)`；`leaveAll(id)`；`renameRoom(id, name)`（必填非空且做校验，不再静默保持原名）；`deleteRoom(id)`；
  - `assign`、`join`、`leave` 不作为新客户端契约（可返回 400 提示改用新动作），旧 `join`/`leave` 的语义会与多组冲突；
  - 已存在消息动作和 `setMaxRounds` 保持；未知 POST 动作返回 400。
- 默认组不可删除但可改名：UI 对 default 隐藏删除按钮但展示改名控件。
- 客户端不做任何路由/归属决策，所有归属与组范围以服务端返回数据为准；服务端只在生成消息时使用消息 `room` 或请求 `room`。

## R10. 测试与验证方案

- 先写/扩纯函数测试：名称的合法/非法/保留名、大小写与首尾空格唯一性、自动编号跳过归档名、v1→v2 迁移、空数组成员与背景默认自动加入的区分、共有组交集解析。
- 宿主集成测试用 `mkdtempSync` 隔离每个用例的 mailboxDir；假 agent 补 `session.header.cwd` 指向临时工作区。覆盖：重叠归属与幂等、删除只移该组、重启恢复、默认组改名后可自动加入、看板筛选数据正确、归档名保留及重名拦截、目录改名成功/冲突失败回滚、旧 ref 解析、遗留非法组禁用目录、旧根文档不动。
- 路由测试覆盖：多组群发无 group 拒绝、指定 group 成功且不扩散、单组自动、直接发送按共有组唯一/多个/零个、同名组只认 id、按名字/ id 匹配目标、回复和续轮继承请求 room 而不受回复者其他组影响、移除某组后该组不可达、跨组同文不被去重误抑制、遗漏 room 的旧请求唯有一致回退。
- 客户端测试更新 `useState` 次数/初值，断言默认单组视图、显式全部组、未分组无消息、多选控件与命名提示。`node --test` 为唯一验收入口，不需要新增测试依赖。
- 手工按 [quickstart.md](./quickstart.md) 在临时工作区核对文件改名、失败回滚和旧引用路径；不操作真实 `~/.dsh/mailbox`、不提交。

## 未决问题

无。只剩实现阶段确认运行环境具体路径的展示方式（`docDir` 用相对 POSIX 形式 `Mailbox/<name>`），不涉及行为或契约歧义。

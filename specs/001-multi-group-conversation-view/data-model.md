# Data Model: 可重叠分组、按组查看与分组文档目录

**Feature**: `001-multi-group-conversation-view` | **Date**: 2026-12-22 | **Spec**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md)

本文定义要实现的持久化形状、迁移、状态转换和派生规则，不规定代码风格。JSON 接口的字段级说明在 [contracts/dashboard-api.md](./contracts/dashboard-api.md) 与 [contracts/agent-tools.md](./contracts/agent-tools.md)。

## 1. 状态与来源

| 状态 | 位置 | 所有者 | 说明 |
|---|---|---|---|
| 组、成员资格、归档、名称历史、已知文档根 | `$DSH_COOPER_MAILBOX_DIR/groups.json`（默认 `~/.dsh/mailbox/groups.json`） | Host 插件 `index.js` | 本文核心。写盘采用现有「临时文件 + rename」方式。 |
| 消息记录 | 同上目录的 `inbox/`、`done/`、`expired/*.json` | `mailbox.js` | 不重写既有文件来迁移；新消息必须写 `room`。 |
| 对话文档 | 各工作区 `Mailbox/<当前组名>/` 中的普通文件 | Agent 的文件工具（按内置技能） | 插件只提供路径/改名/引用解析，不代替 Agent 写报告。根目录旧文档不自动移动。 |
| 当前选中的组、消息筛选状态 | `client.js` 内存状态 | 浏览器侧栏 | 不是持久数据，不参与路由。 |
| `settings.json` | 同 `groups.json` 目录 | Host | 不变（`maxRounds` 等）。 |

`room` 在所有地方都指**稳定组 id**（`default`、`room-N`），不是显示名；`name` 是可改的显示名和目录名。

## 2. `groups.json` v2

```json
{
  "version": 2,
  "seq": 2,
  "rooms": [
    {
      "id": "default",
      "name": "默认对话组",
      "nameHistory": ["默认对话组"],
      "docRoots": ["C:\\Users\\me\\project"]
    },
    {
      "id": "room-1",
      "name": "需求分析",
      "nameHistory": ["需求梳理", "需求分析"],
      "docRoots": ["C:\\Users\\me\\project"],
      "deletedAt": "2026-12-22T10:00:00.000Z"
    },
    {
      "id": "room-2",
      "name": "发布准备",
      "nameHistory": ["发布准备"],
      "docRoots": []
    }
  ],
  "memberships": {
    "session-a": ["default", "room-2"],
    "session-b": ["room-1"],
    "session-c": []
  }
}
```

### 2.1 Room 记录

| 字段 | 类型 | 约束 |
|---|---|---|
| `id` | string | `default` 或 `room-N`（N 为正整数）。永久不变、全局唯一、永不复用。`default` 固定为默认组 id。 |
| `name` | string | 当前显示名；存活组和归档组都一样保存。必须优先保留升级前原值，即使它不符合新名称规则。 |
| `nameHistory` | string[] | 该组用过的全部名称，去重，含当前名，最后一项是当前 `name`。旧名在前，用于 `ref` 解析。v2 新建的组为 `[name]`；改名时若新名已出现过则移到末尾，否则追加。归档组继续保留。 |
| `docRoots` | string[] | 已知的工作区绝对路径（`workingDirectory.get(session)` 或 `session.header.cwd` 的 `path.resolve` 结果），去重，无顺序语义。只观察，不预建目录。缺失/空数组表示还没观察到根。 |
| `deletedAt` | string（可选） | ISO 时间。缺失或 `undefined` = 存活；存在 = 归档（已删除）。归档记录仍留在 `rooms` 中，不出现在看板的存活组页签里，但用于消息显示、名称保留、`ref` 解析。`default` 永不归档。 |

`room.nameHistory` 必须是 `name` 的完整历史集合；若升级前组只有 `name`，则 `nameHistory` 至少含 `name`。不要求 `nameHistory` 中所有旧名仍互不相同于其他组的名称，因为归属永远由消息里的 `room` id 决定。

### 2.2 成员资格

`memberships` 是 `{ [sessionId]: roomId[] }`：

- **键不存在**：该会话是尚未登记的新会话；`enroll`/自动加入逻辑会把它设为 `[default]`。这是「新会话自动进默认组」的唯一表示。
- **键存在且数组为空**：显式「未分组」，不会再次自动进入默认组；`leaveAll`、把最后一个归属移除后得到此状态，v1 的 `ungrouped` 也迁移为此状态。
- **键存在且数组非空**：该会话同时属于数组中的每一个组；重复 id 无意义，保存前去重。数组顺序没有业务含义，比较成员关系按集合。
- 任何数组元素都应当是现存 `rooms` 的 id（存活或归档？**只能存活**；删除组时移除该 id，见 3.3）。读取旧数据时若遇到未知/已归档 id，不崩溃：忽略它来算存活归属，下一次写盘时清理；不得把这种情况当作新的自动加入。
- 只要一个会话至少有一个存活组归属，它就能收发；它可以在多个组，但发/收仍只针对当前解析出的一个组（见 contracts）。没有存活组归属时，该会话不作为可投递成员注册，`mailbox_send`/`mailbox_reply` 拒绝，不接收消息；`mailbox_who` 仍可调用并返回 `groups:[]`，旧消息历史仍可读取。已有归属记录保留在 `memberships` 中，但数组为空（或只剩无效 id 时清理为空）。

`ungrouped` 不再作为独立字段写入 v2；它由 `memberships[sid]` 不存在或为空计算。

### 2.3 其他顶层字段

- `version`: 必须为 `2`。
- `seq`: 非负整数，最后一次分配的 `room-N` 的 N。新建组时先 `seq+1`，若生成的 id 已存在就继续加，永不复用已归档或仍在 `rooms` 中的 id。迁移时 `seq = max(旧 seq, 所有 room-N 的 N)`。`default` 不占 N。
- 读取到 `version: 1` 按第 4 节迁移；读取到 `version: 2` 做轻量规范化（去重、`nameHistory` 补齐）；写到磁盘时保留 `version:2`。

## 3. 不变量与状态转换

### 3.1 不变量（每次成功写操作后应成立）

1. `rooms` 中 id 唯一；`id === 'default'` 的记录存在、无 `deletedAt`；`seq` 大于等于所有 `room-N` 的 N，且新 id 永不复用任何历史 id。
2. 每个成员数组无重复，只引用存活组；每个存活组在 `members` 的计数等于各 `memberships` 中含其 id 的会话数（包括离线和仍保留 id 的会话）。一个会话在每个组最多出现一次。
3. `nameHistory` 包含 `name`，且 `nameHistory` 最后一个元素等于 `name`。
4. 对于**新建或改名的组**，其名称是合法名称，并且 `nameKey(name)` 与任何其它房间（存活或归档）的 `nameKey` 不相等。升级前遗留的非法名/重名组是唯一例外，保留到用户主动改名。任何操作都不得**新产生**这种例外。
5. `default` 永不被归档；归档 `room` 不再出现在成员数组里。归档记录永不物理删除（除非未来功能明确提供）。
6. 消息记录一旦写入，`room` 不再被改名或删除重写；消息的 `room` id 永不指向新分配的组（ id 不复用）。
7. 一个组只要没有唯一合法名称，就没有可用的文档目录（`docDir=null`），也绝不允许插件层把文档写入根目录或别的组目录。

### 3.2 组生命周期

```
(新) --createRoom--> 存活 [name 合法且唯一] --renameRoom--> 存活 [更新 name/nameHistory]
                        |                                       |
                        |                                        +-- 有文档目录: 先全成 
                        |                                            功改目录，再落盘名字；失败全回滚
                        |
                        +--deleteRoom(default 禁止)--> 归档(deletedAt)
                                                          │
                                                          ├ memberships 中删除该 id（其它组保留）
                                                          ├ 不再能 send/reply/被添加
                                                          ├ 名称占用仍有效（新建/改名不可用）
                                                          └ 文档目录与文档不删、不移动、仍可访问
```

- **新建 `createRoom(name?, assign?)`**：`name` 为 `undefined`/空/纯空白时按自动名生成（见 3.4）；否则先 trim 后必须是合法名称。新名 key 不得与任何存活或归档 room 相同；失败不创建任何记录。可选 `assign`（一个 session id）只在同一事务中向新组添加该成员，等价于 `addMember`，只添加、不替换或移除该会话的任何其他归属；缺省时新组一开始无成员。也可在创建后单独调用 `addMember`。
- **加成员 `addMember(sid, roomId)`**：`roomId` 必须存在且存活。`memberships[sid]` 不存在时视为 `[]`，再追加；已有不重复。**不改变其它成员数组中的 id**。重复调用无副作用。
- **移除一个归属 `removeMember(sid, roomId)`**：从 `memberships[sid]` 过滤该 id；仍保留该会话在其它组的 id。若这是最后一个，数组变 `[]`（显式未分组），不会自动加回默认。`roomId` 必须存在且存活；移除不存在的关联也成功但不改变数据。
- **移出全部 `leaveAll(sid)`**：`memberships[sid] = []`。即使此前没有键（新会话），也创建空数组，表示显式未分组。
- **删除组 `deleteRoom(roomId)`**：禁止 `default`；只能删存活组，归档重复调用是错误/无变化（二选一由 contract 明说，默认返回「未知或已删除」）。对该 id 做归档：`deletedAt=nowISO`，保留 name/nameHistory/docRoots；对**每个** `memberships` 数组过滤 `roomId`（仅移除这一组，不需重算其它组）；保留 `memberships[sid]=[]` 的零归属语义（不要删掉键，否则会错误自动回默认）。不触碰磁盘目录。写入失败应回滚到删除前。
- **改名 `renameRoom(roomId, newName)`**：目标必须是存活组；`newName` 必须非空（不能静默保持旧名）、trim 后合法、与所有其它 room（存活+归档）不同 `nameKey`；还要按第 5 节完成目录改名或确认无目录。成功后 `name = trimmed`、更新 `nameHistory`（含当前名）、保存。`id`、成员、消息 `room` 不变。失败时名称和目录都保持原样。
- **自动加入 `ensureEnrolled(sessionId)`**：仅当 `memberships[sessionId]` 键不存在且会话已登记/正在 enroll 时，设为 `['default']`。键存在且为空 → 不动。旧版 `assignRoom` 的单值替换语义不再暴露给新操作；`assign/join/leave` 旧入口见 contracts，已停用并返回 400，均不得静默替换已有其它归属。
- **默认组改名**：只改 `default` 的 `name/nameHistory` 并走目录改名；`default` id 不变，未登记新会话仍加入 `default` 而非新名字匹配的组。

### 3.3 未分组与「没有任何存活组」的判定

- `liveRoomIdsOf(sid)` = `memberships[sid]` 中指向存活组的 id 去重集合。
- 已登记但 `liveRoomIdsOf(sid).length === 0` 的会话为「未分组」：看板只显示在「未分组」视图，不作为收件人，不能发送；已有的空数组/键状态保存。
- 归档组不参与可达性：两个会话只有共有归档组时不能发消息；回复归档组中的请求见 agent-tools 契约。

### 3.4 名称校验、唯一性与自动命名

由纯函数（`group-model.js`）实现，URL 返回错误字符串供 400 使用。规则与 spec FR-008 一致，校验输入先 `trim()`（Unicode 空白首尾）：

- 长度（按 Unicode 码点，`[...s].length`）1–40；空串表示「未填写」只在 create 时合法；rename 必须非空。
- 不得含 C0/C1 控制字符（`U+0000–001F`、`U+007F–009F`，包括换行/制表）和 `< > : " / \ | ? *`。
- 不得以 `.` 或空格结尾；不得是 `.` 或 `..`。
- 不得是 Windows 保留设备名：取第一个 `.` 前的主名（去掉末尾空格/点，全部转大写），不得为 `CON`、`PRN`、`AUX`、`NUL`、`COM1`–`COM9`、`LPT1`–`LPT9`。因此 `CON.txt`、`con .log` 也拒绝；`CONSOLE` 可以。该规则在所有平台一致执行。
- `nameKey(name) = name.trim().toLowerCase()`。唯一性比较忽略首尾空格与大小写。`findConflict(name, exceptRoomId)` 遍历所有 `rooms`（存活与归档，包括 `default` 当前名），排除自己后检查 key。
- 升级遗留的非法/重名不是校验函数合法性的例外：它们只是被保留的「需改名」数据。`docIssue(room)`：`invalid-name`（自身 name 不合法）或 `duplicate-name`（与其它 room 的 key 碰撞）；两者都可让同一 legacy 组既有自己的非法名又与别重名，判定优先 invalid-name；无问题才给 `docDir`。

自动命名 `autoGroupName()`：从 N=1 递增，候选 `对话组 ${N}`，`nameKey` 不得命中**任何存活或归档组**（包括手工改名的组、默认组）。不存在「已保留但无记录」的名称；v1 已删除组已丢失名字，不在此列。选择最小可用的 N。创建后该名字必须通过普通合法性校验（`对话组 1` 合法）。

## 4. v1 → v2 迁移

### 4.1 v1 形状

```json
{
  "version": 1,
  "seq": 2,
  "rooms": [{"id": "default", "name": "默认对话组"}, {"id": "room-1", "name": "AB"}],
  "assignments": {"session-a": "default", "session-b": "room-1"},
  "ungrouped": ["session-c"]
}
```

### 4.2 算法（幂等，不改名、不合并）

1. 先读原对象；若 `version === 2` 走正常规范化。
2. `rooms = v1.rooms.map(r => ({id:r.id, name:String(r.name ?? ''), nameHistory:[String(r.name ?? '')], docRoots:[]}))`，保留原顺序、原 id、原名字（包括重复名/非法名）；若原 `rooms` 缺 `default`，补一个 `{id:'default', name:'默认对话组', nameHistory:['默认对话组'], docRoots:[]}`（不覆盖已有 room）。
3. `memberships = {}`：遍历 v1 `assignments` 的键（会话 id）和值（room id）；若该 room 在 `rooms` 中存在，设为 `[roomId]`；若指向不存在的 room，设为 `[]`（不凭空制造归属）。遍历 `ungrouped` 的会话 id，置 `[]`（覆盖冲突的 assignment）。**注意** `ungrouped` 的会话必须保留键，否则会被 `ensureEnrolled` 当新会话重新加默认组。
4. `seq = max(Number(v1.seq)||0, 最大 room-N 的 N)`。
5. `version = 2`；写回（临时文件 + rename）。新会话（无键）以后才由 enroll 加 `['default']`。
6. 不修改 `inbox/done/expired` 消息文件，不改 v1 已删除组历史（name 无来源，不编造），不碰工作区文件。同名的两个旧组都保留，且都将得到 `docIssue='duplicate-name'`；名字非法组得到 `invalid-name`。

**幂等与失败**：迁移只遍历一次 v1，写回后版本为 2；再读不会重复添加。若写回失败，内存状态不变/返回错误，下次仍可从 v1 再来；不能出现父进程已 v2 而磁盘仍 v1 的混合状态。旧 v1 字段写完不再保留。

### 4.3 升级前的消息与已删除组

v1 的 `deleteRoom` 没有留下归档记录，只留下带那个 room id 的消息和用户的记忆。因此：

- 旧消息中有 `room` 的保持原 id。若该 room 在迁移后的 `rooms` 内（存活），正常解析名称；若不在（升级前已删除），返回 `room` 原 id、`roomName:null`、`roomDeleted:true`，客户端显示「已删除的对话组（room-id）」。这不是新建组，也不会占用名字或 id（新 id 从 seq 之后分配）。
- v1 已有删除组的名字无法从 `groups.json` 恢复；不从现存同名组推断、不虚构。`nameHistory` 也不包含它。此已知丢失限制不影响 v1 存活组。
- 旧消息没有 `room` 字段（分组功能之前的历史记录）：迁移不推断、不写入组归属；`room` 返回 `''`，`roomName:null`。只在「全部组」总览的「历史未归组」小节可见，不进入任何具体组；消息仍可按 id 读/删/恢复/彻底删除。`mailbox_reply` 对这类旧请求只能按双方唯一共存组回退（见 contracts）从而让新回复有组；否则拒绝。
- 消息有 `room` 但指向不存在的 id 或归档组：`roomDeleted:true`；它们不参与可达性判定，只用于历史显示。

## 5. 文档根、派生目录与改名算法

### 5.1 派生字段（不入盘）

对每个存活组（包括 legacy）：

| 派生值 | 规则 |
|---|---|
| `docDir` | 若 `docIssue(room)===null` 则为 `Mailbox/<room.name>/`（POSIX 正斜杠、尾斜杠）；否则 `null`。它相对每个已知工作区根；无已知根时仍返回该相对路径供 Agent 在其工作区使用。 |
| `docIssue` | `null`，或 `invalid-name` / `duplicate-name`（含用户可读提示，例如「组名不合法/重名，请先改名后启用文档目录」）。 |
| 存储的 `docRoots` | 内部用于实际改目录；看板可以只暴露 `docDir`/`docIssue`，工具返回也只需规范相对目录。 |

- `docDir` 不是持久化字段；组改名后随 `name` 改变。`Mailbox/` 根旧文档不受影响。
- 文档目录由 Agent 在第一次写文档时创建。插件不预建空目录；`docRoots` 收集不产生文件系统改动；看板 GET 不得写 `groups.json`。
- 观察时机（实现阶段按此）：`enroll`/新成员注册、成员被加入组、执行 mailbox 工具以及生成交接提示时，尝试读取 `ctx.get('workingDirectory')?.get?.(agent.session)`，异常/缺失时用 `agent.session?.header?.cwd`；取到就 `path.resolve` 并加入该组 `docRoots`。只保存已知根；若某根以后不存在，改名时跳过不存在的源目录，不报错。
- 目录跨多个根时各自操作；组名和目录名始终相同（同一组名在各根下）。没有已知根时改名为纯数据操作，不检查磁盘。

### 5.2 改名目录（`renameRoom` 的组合流程）

前置：名称已通过 3.4 校验及全体 room 唯一性检查；记录旧名 `old`、新名 `new`、旧名的 key 与新名 key。若 `nameKey(old) === nameKey(new)` 且仅大小写/首尾空白变化，仍视作需要改名（最终 `name` 以 trim 后为准）。

1. 对每个 `root ∈ room.docRoots`，令 `base = path.join(root, 'Mailbox')`，`from = path.join(base, old)`，`to = path.join(base, new)`。`from` 不存在 → 此根无事可做；`from` 存在但不是目录 → 直接判失败（不要尝试重命名文件）；`to` 已存在且与 `from` 不是同一路径（按大小写不敏感路径比较）→ 失败，绝不覆盖。无法访问 → 失败。
2. 若全部可改，逐个执行：若源与目标仅大小写不同（同一路径大小写不敏感比较相等），先改到 `base` 内一个唯一临时目录（随机后缀，不与现有项同名），再改到最终 `to`；否则一步 `fs.renameSync(from,to)`。记录该根的动作。
3. 若任何一步失败：对已成功改过的根按逆序恢复（`to → from`，若用过临时名也按原顺序逆回）；返回错误。**此时不修改 `room.name/nameHistory`，不写 groups.json。**
4. 所有目录动作成功后：内存更新 `room.name = new`、`nameHistory` 更新、`saveGroups`。若保存抛错：尽最大努力把所有已改目录回滚到旧名，内存还原旧名，返回错误。只有全部成功才对外反映新名。
5. 没有 `docRoots` 或旧目录在任何根都不存在 → 仅更新名字和保存（后续首次写文档使用新名）。**不会**为了改名而创建新目录或把旧根目录文档移过去。
6. 对 legacy 非法/重名组：`docIssue !== null` 时没有可用 `docDir`。若用户把它改成合法唯一名且旧目录实际上存在怎么办？按 FR-029 在改名成功前系统不得为其创建或使用文档目录；因此改名流程不得触碰旧目录。成功改名后这些目录按新名变为可用（若恰好存在同名新目录这也是新的当前名；为不覆盖旧文件，目标冲突检查仍需做）。旧文档位置不自动迁移。没有任何文档目录（`docRoots` 空或目录不存在）时改名即可。

这是「组名与目录名一致」的边界：系统只能管它观察到/已记录根的目录；不递归扫描整个磁盘，也不把其他工作区未记录目录视为文档根。

## 6. 消息记录与派生的组字段

### 6.1 持久消息（`mailbox.js`）

现有字段保持：`id`、`type`（`request`/`reply`）、`replyTo`、`from`、`to`、`text`、`kind`、`ref`、`status`、`createdAt`、`box`、可选 `round`/`autoRounds`、`delete`/`deletedAt` 等。本次变化：

- **新消息**（`mailbox_send`、`mailbox_reply`、自动续轮）必须带非空的 `room` = 解析出的组 id；没有有效组的发送/回复必须在写消息前拒绝。`mailbox_send` 不再把 `room` 传给无法解析、无组或归档的组。
- `mailbox_reply` 的普通 reply 通知和续轮请求都带同一个 `room`（目前普通通知不带）。`mailbox.js` 的 `reply` 在未显式传 `options.room` 时回退到 `request.room`；显式传入时由 Host 保证等于请求组，`mailbox.js` 仍以显式 `room` 为准。非持久双人 API（无 `dir`）不要求 room，保持原样。
- `delivery` 去重键（`index.js`）：`from|target|room|text.slice(0,400)`；没有 room 的不进入自动接力去重。同一对会话在两组发相同文本不应互相抑制。

### 6.2 消息的读取视图（不是重写存储）

为 `mailbox_read`/`mailbox_list`（持久模式）和看板消息提供派生的 `roomName`、`roomDeleted`、`ref` 解析：

- 用 `message.room` 查 `rooms`（包含归档）：found → `roomName=room.name`，`roomDeleted=!!deletedAt`；非空但找不到（v1 已删除或脏数据）→ `roomName=null, roomDeleted=true`；`message.room===''` → `roomName=null, roomDeleted=false`，作为无组历史。
- `ref` 解析：存储 `ref` 不变。仅当 ref 以 `Mailbox/`（或 `Mailbox\`，比较忽略大小写）开头、且 `message.room` 指向一个存在的 group 时，把 `Mailbox/<名称>/...` 的第一段名称与**该组**的 `nameHistory`/当前 `name` 按 `nameKey` 比较；命中则输出规范当前路径 `Mailbox/<当前name>/<其余部分>`（用 `/` 分隔，其余部分仅把首个反斜杠规范成 `/`）。不匹配、无 room、不是 `Mailbox/` 路径（如 `abc123`、`README.md`）、方向为其他组名，或余下路径含可能越出组目录的 `.`/`..` 段（含尾随空格/点写法）→ 原样。命中且被改写的输出可额外带 `refOriginal`（原字符串）便于追溯；不改存储。发送时这类越界 `Mailbox/` 引用于写入前拒绝。
- 注意旧组名被别的组复用时：必须用 `message.room` 的组的历史名来判断，不能建立全局 oldName→room 的歧义映射。归档组用它的最终名称解析历史名；删除后旧引用仍指向保留的目录。
- 该派生规则也用于握手提示/看板/`mailbox_read` 等输出的展示层；内部存储永远不替换 ref。

### 6.3 发送/回复的组解析（完整规则见 agent-tools 契约）

- 纯函数 `resolveSendGroup(roomIds, membership, groupArg, target)`：`groupArg` 若给（id 或当前 `name`，trim，id 优先；同名只可 id）必须属于发送者；没有给时：broadcast 必须发送者只有恰好 1 个存活组；direct 先解析唯一目标，再求双方共有存活组，唯一则用，多个/零个报错并列出候选。名字解析只在发送者自己的组成员中做（direct 目标解析在所选/候选组内）；**不能**用 `roomOf` 以唯一值为前提的旧函数。
- `reply`：`request.room` 若存在必须存活，且回复者与请求的发起者都仍是该组成员；新消息/续轮使用同一个 `room`。`request.room` 缺失时以 `from` 与 `request.from` 的唯一共有存活组作为回退；多个共有组时必须让调用方用 `group` 明确选择；没有任何共有组 → 拒绝。归档/无组请求拒绝（不自动用回复者其它组）。
- 目标解析：直接发送的 `to` 先按 id 精确匹配会话；否则按显示名精确匹配，候选必须属于解析范围（有 group 时该组成员；无 group 时发送者所有组并集）并且唯一；同名多人则报错列出 id，不得任选。子 Agent 的注册/exclusion 规则保持。

## 7. 兼容与边界

- **v1 已删除名字丢失**：v1 的删除组没有持久名称，迁移后无法补；与新规则下的归档组区分（后者有 `deletedAt` 记录）。文档「存档保留名称」只保证从 v2 起删除的组。
- **遗留重名/非法组**：原样保留，不给 docDir；它们仍可正常收发（消息归属用 id）、仍可改名/删除；删除后其名称（非法或重名）也占位，其他组若要获得可用 docDir 仍需解除所有冲突（改名/保留归档名）。新建与改名永远不产生新的冲突。
- **历史未归组消息**：无 `room` 的旧消息不强行归组；只在全部组总览可见，可按原 API 管理。
- **原子性范围**：groups.json 原子替换保证单文件一致；目录改名是多个系统操作，采用预检 + 逐项回滚，不是跨文件系统事务。所有可预见失败（目标存在、源不是目录、rename 异常）在任何可见改名之前被检查/回滚。
- **不在范围**：DSH 宿主原生会话侧栏、不同工作区之间的文件同步、群聊/多播到多个组、为 Agent 自动移动/生成文档内容、迁移旧根目录文档、恢复 v1 已删除组的名字。

## 8. 测试映射（数据层）

| 数据规则 | 测试文件/组 |
|---|---|
| 名称校验、nameKey、自动编号、唯一性（含归档） | `test/groups.test.js` |
| v1→v2 迁移（assignments/ungrouped/重名/非法名/缺 default/幂等） | `test/groups.test.js`、`test/groups-persistence.test.js` |
| 加/减/全移/幂等/删除只删本组/默认组保护 | `test/groups.test.js`、`test/groups-persistence.test.js`、`test/dashboard.test.js` |
| 重启恢复、groups.json v2 形状、seq 不复用 | `test/groups-persistence.test.js` |
| 路由/回复继承/歧义/回退 | 新增 `test/routing.test.js`、既有 `test/relay.test.js` |
| docRoots 观察、docIssue、目录改名/冲突/回滚、ref 解析 | 新增 `test/documents.test.js` |
| 客户端初始单组、全部组/未分组、无 onlyActiveTab | `test/client.test.js` |

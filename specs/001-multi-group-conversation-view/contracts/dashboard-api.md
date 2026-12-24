# Contract: Mailbox Dashboard HTTP API 与客户端视图

**Feature**: `001-multi-group-conversation-view` | **Plan**: [../plan.md](../plan.md) | **Data model**: [../data-model.md](../data-model.md)

本契约规定侧栏看板 `/dsh-cooper-session-mailbox.board` 的 JSON 形状、组操作以及浏览器端必须保持的视图规则。服务端不读取看板的选中页签或任何客户端状态来决定 Agent 消息的组。

## 1. GET `/dsh-cooper-session-mailbox.board`

返回一个 JSON 对象。成功响应的请求前缀和现有字段不变：

```json
{
  "ok": true,
  "modern": true,
  "settings": { "maxRounds": 40 },
  "rooms": [
    {
      "id": "default",
      "name": "默认对话组",
      "members": ["session-a", "session-b"],
      "docDir": "Mailbox/默认对话组/",
      "docIssue": null
    },
    {
      "id": "room-1",
      "name": "发布准备",
      "members": ["session-b", "session-c"],
      "docDir": "Mailbox/发布准备/",
      "docIssue": null
    }
  ],
  "archivedRooms": [
    {
      "id": "room-2",
      "name": "旧任务",
      "deletedAt": "2026-12-22T10:00:00.000Z",
      "docDir": "Mailbox/旧任务/",
      "docIssue": null
    }
  ],
  "sessions": [
    { "id": "session-a", "name": "A", "roomIds": ["default"], "member": true },
    { "id": "session-b", "name": "B", "roomIds": ["default", "room-1"], "member": true },
    { "id": "session-c", "name": "C", "roomIds": ["room-1"], "member": true }
  ],
  "messages": [
    {
      "id": "m-1",
      "type": "request",
      "from": "session-b",
      "to": "session-c",
      "kind": "task",
      "status": "delivered",
      "createdAt": "2026-12-22T10:01:00.000Z",
      "summary": "review …",
      "box": "inbox",
      "delete": false,
      "room": "room-1",
      "roomName": "发布准备",
      "roomDeleted": false,
      "ref": "Mailbox/发布准备/REPORT.md"
    }
  ],
  "counts": { "inbox": 1, "done": 0, "expired": 0, "undeliverable": 0 }
}
```

### 1.1 组与归档组

- `rooms` 只包含**存活组**，按组列表顺序排列；`default` 是固定 id，排在第一位。
- `rooms[i].members` 是保存的成员资格中的全部 session id，包含当前离线、仅保留 id 的成员；顺序不承诺。它不从 `sessions` 派生。
- `archivedRooms` 只包含有完整记录、带 `deletedAt` 的已删除组。升级前已被删除且没有名称记录的组不会出现在这里；它们仅由历史消息的 `room` 暴露（见 1.4）。
- `docDir` 是已清理首尾空白的相对 POSIX 路径 `Mailbox/<当前 name>/`，末尾有 `/`；当且仅当 `docIssue !== null` 时为 `null`。
- `docIssue` 为 `null`，或 `{ "code": "invalid-name" | "duplicate-name", "message": "<用户可读的中文提示>" }`。`message` 必须包含「请先改名」（例如「组名不能用作文件夹名，请先改名」「组名与其它组重名，请先改名」）。`docIssue` 只会在升级遗留数据上出现；新建/改名不会产生它。
- `docDir` 和 `docIssue` 都是派生值，不存盘；GET 不调用保存，也不收集/写入 `docRoots`。没有已知工作区根时仍返回上述相对路径。
- `archivedRooms` 的名称同样保留占用。判断 `duplicate-name` 时，比较对象是 `rooms` 与 `archivedRooms` 的全部记录（含自己以外的其他归档组），比较 `nameKey = trim().toLowerCase()`。

### 1.2 会话

- `sessions` 是当前可见的顶层会话；子 Agent 仍排除。
- `roomIds`（**替换旧的单值 `room`/`roomName` 字段**）是存活组 id 的数组：可以为零、一个或多个，无重复；只包含存活组（归档组不再出现在成员资格中）。
- `member = roomIds.length > 0`。`roomIds: []` 表示未分组：不在任何组的成员列表里，不作为收件人，也不能发送。已被移出全部组、但仍在 `sessions` 里的会话必须仍然显示在「未分组」视图。
- 所有显示用的组名都必须从 `rooms`/`archivedRooms` 按 id 解析，不得从 `sessions.room` 推断或另行保存副本。

### 1.3 消息

每条消息保留原有字段（`id`、`type`、`from`、`to`、`kind`、`status`、`createdAt`、`summary`、`box`、`delete`、`deletedAt` 等），另提供：

| 字段 | 类型 | 规则 |
|---|---|---|
| `room` | string | 已保存的组 id；历史未归组消息为 `""`。 |
| `roomName` | string \| null | `room` 指向现存记录（存活或归档）时为其最后名称；`room === ""` 时为 `null`；指向未知 id（如升级前已删除的组）时为 `null`。 |
| `roomDeleted` | boolean | `room` 指向归档组，或非空却找不到组记录时为 `true`；存活组及 `room === ""` 时为 `false`。 |
| `ref` | string | 按 [agent-tools.md](./agent-tools.md) 的规则解析后的引用；无法解析或不属于 `Mailbox/` 时原样返回。 |
| `refOriginal` | string（可选） | 仅当 `ref` 被解析为不同字符串时出现，保存原始引用。 |

- 消息顺序、状态筛选及 `counts` 语义与现有看板一致，最新在前。组过滤只是客户端在这个集合上的筛选，不由 GET 按页签裁剪。
- `room` 是消息永久归属；组改名/归档不重写消息文件。`roomName` 与 `roomDeleted` 是读取时的派生值。
- 看板 GET 不在每条消息上重复 `docDir`/`docIssue`；需要时按 `room` 在 `rooms`/`archivedRooms` 中查找。客户端在「全部组」总览里仍须能显示归档组和未知历史组的名称；未知 id 显示为「已删除的对话组（<room>）」，缺 `room` 的历史消息归入「历史未归组」小节。

## 2. POST `/dsh-cooper-session-mailbox.board`

- 请求体是 `{ "action": "<动作>", ...字段 }`。成功返回 **HTTP 200 和与 GET 完全同形的看板 JSON**。
- 业务校验失败返回 **HTTP 400**、Content-Type JSON，形状 `{ "ok": false, "error": "<可操作的错误文本>" }`；失败的组操作不得留下内存、磁盘或文档目录的半状态。
- 缺失/未知的 `action` 返回 400。现有消息操作（`delete`、`restore`、`purge`、`deleteAll`、`restoreAll`、`purgeAll`）及 `setMaxRounds` 语义不变，仍可用。消息操作可作用于任意组（含归档、未知组、无组历史）的消息，不改变其 `room`。
- **旧单值操作 `assign`、`join`、`leave` 不再执行**：返回 400，`error` 说明已停用并指向 `addMember`、`removeMember` 或 `leaveAll`。尤其不得让它们隐式退出其他组。

### 2.1 组动作

| action | 请求字段 | 语义 |
|---|---|---|
| `createRoom` | `name`（可选字符串）、`assign`（可选 session id） | 未提供、空串或仅空白时自动生成最小的空闲 `对话组 N`；否则 trim 后按名称规则校验（FR-008/010），不合法或重名 → 400 且不创建。成功后创建空组；若 `assign` 非空则在同一事务中把该 session 作为新成员加入（只添加，不替换任何已有归属）。整个动作一次持久化，失败回滚。 |
| `addMember` | `id`、`roomId` | 把 `id` 加入 `roomId`（只添加）；`roomId` 必须是存活组，否则 400。重复加入幂等。不得移除 `id` 的任何其他组归属。允许保存离线或当前未在 `sessions` 中的 session id。 |
| `removeMember` | `id`、`roomId` | 只从 `id` 的成员资格中移除 `roomId`；`roomId` 必须是存活组。移除不存在的关系也返回成功。若 `roomId` 是最后一个归属，结果为 `[]`（显式未分组，不自动加回默认组）。其他组的归属不变。 |
| `leaveAll` | `id` | 把 `id` 的成员资格设为 `[]`；即使此前没有该键也如此处理，保证不会在下次 enroll 时被重新加到默认组。其他会话的归属不变。 |
| `renameRoom` | `id`、`name`（必填字符串） | `id` 必须是存活组；`name` 必须非空（不能只含空白），按 FR-008 校验，并且 trim+小写比较后不得与任何其他存活/归档组冲突；错误 → 400 且名称、成员、文档全不变。成功时先按 data-model 5.2 节完成所有已启用文档目录的已知根下改名，再更新 `name`、`nameHistory` 并保存；任何目录或保存失败都要整体回滚。`docIssue` 原本非空的 legacy 组没有启用的文档目录：改名不移动旧名文件夹，成功后才按新名启用（若新名下已有目录则作为该组目录，不迁移旧文档）。`default` 可改名但 id 不变，新会话仍自动加入 `default`。 |
| `deleteRoom` | `id` | 只允许删除存活的非 `default` 组；未知、归档或 `default` → 400。成功即写 `deletedAt` 归档，保留名称/历史/根记录，并从**所有** `memberships` 中只过滤该 id（保留显式的空数组）；不改任何消息的 `room`，不删除/移动文档目录，不新增空组。重复删除失败并保持状态。 |

统一约束：

- 名称的错误与冲突不得自动加后缀、合并或任选；无用名冲突判断忽略首尾空白与大小写（见 data-model 3.4 的 Windows 文件夹名校验）。
- 成员操作只影响指定的那一条「会话—组」关联。任何会移除多条归属的动作都必须由用户明确触发对应的单独动作。
- 用户可见的组变更必须先通过校验，再更新状态并保存；`saveGroups` 失败时不得只停留在内存中。目录改名、持久化的失败顺序遵循 data-model 第 5.2 节。
- `createRoom` 的 `assign` 是便捷的「创建 + 向新组添加」，不是旧的 `assign` 动作。创建本身失败时不得创建成员关系；组合事务中任一步失败要回滚房间与成员关系。

## 3. 看板客户端视图与状态规则

以下规则是看板在浏览器端必须满足的可观察行为，不规定内部用 React 还是别的结构实现。

### 3.1 初始态与页签

- 首次打开固定选中**单独的默认对话组**（`tab = 'default'`）。不得默认展示所有人混合的消息，也不得自动选「全部组」。
- 页签至少包含：**全部组**（显式跨组总览）、每一个存活组（按 id 区分，显示当前名称）、**未分组**。
- 删除组后不要依赖历史页签：若当前选中的组已不在 `rooms` 中，界面必须回退到 `default`。
- 已删除的归档组或未知组不生成新的普通组页签；它们的历史只在「全部组」总览中按组小节显示，标明归档名称和「已删除」。v1 未知 id 不虚构名称。

### 3.2 选中单个组

对选中的存活组 `tab`：

- 成员区域只包含 `sessions` 中 `s.roomIds.includes(tab)` 的会话（即成员资格交集；不在该组中的会话一条都不显示）。
- 消息区域只包含 `messages.filter(m => m.room === tab)`；再应用现有的正常/已删除消息状态筛选。正常、已删除消息切换不得放宽组条件。
- 页签/标题清楚地显示 `rooms.find(r => r.id === tab).name`。
- 组里没有成员或没有消息时显示对应空态；不得用其他组的成员或消息填补。
- **移除「只看当前组」开关及其状态**（旧 `onlyActiveTab`）。选中具体组本身就只展示该组，不存在「选中组但仍混合显示全部」的模式。
- 实时收到消息或 5 秒轮询更新后仍按同一个 id 过滤；其他组的新消息不能出现在当前组。组改名后，同一 `tab` 的标题、成员、消息标签从新的 GET 数据立即更新。
- 旧维护动作 `assign`/`join`/`leave` 不再被客户端调用。

### 3.3 「全部组」与「未分组」

- 「全部组」是显式标注的总览：可同时显示跨组消息，但每条消息/每个分组必须可看出所属组。消息按 `room` 分组；存活组用当前 `roomName`，归档组用最后名称并标「已删除」，未知 `room` 显示「已删除的对话组（<room>）」，`room === ''` 展示在「历史未归组」小节。组改名后同一消息按 id 找到新名称，不分叉。
- 「未分组」不是组，也不是可发送目标：只显示 `roomIds.length === 0` 的会话，消息区域为空（可提示没有组消息）；绝不把 `room === ''` 的历史未归组消息当作「未分组」消息显示。移出全部组前的历史仍留在原组下。
- 看板对成员的操作不能因为切换到了「全部组」或「未分组」而改变：它只按服务端的组成员资格执行。

### 3.4 归属编辑

- 每个会话成员行的归属控件是**多选**：对每个存活组显示独立的选择状态，初始根据 `roomIds.includes(room.id)`；勾选/点击加入发送 `addMember`，取消发送 `removeMember`。每次只发送一个动作并以其成功的 GET 形状响应刷新视图；两个组的操作互不影响。不得用一个「改选」请求隐式移除其他归属。
- 提供一个明确标注的**「移出全部组」**按钮，发送 `leaveAll`。按钮不得与单个组的移除混淆。
- 若某个成员添加/移除请求失败，在界面显示服务端错误，不先假装状态已改变。离线/不在 `sessions` 列表中的已保存成员不应被静默删除。
- 多选控件的选项顺序与 `rooms` 一致；默认组修改名称后选项文字随新名称更新。

### 3.5 命名、删除与文档提示

- 新建组有名称输入框，空/仅空白可提交以自动命名；服务端返回的名称错误（不合法/重名）必须显示为可见文本，不能只吞掉。成功的新组出现在页签和归属选项中。
- 每个存活组（**包括默认组**）有改名入口。改名提交当前名称到 `renameRoom`；空值/非法/重名/目录失败必须保持旧名并显示服务端错误。默认组不显示可用的删除按钮。
- 删除非默认组要确认；确认文案必须说明：会话只失去这个组（仍留在其他组），历史与文档目录会保留，组名与文档目录归档后不能给新组使用。
- 对 `rooms`/`archivedRooms` 的 `docIssue !== null` 必须显示可见的提示，包含「请先改名」；改名成功成为唯一合法名称后提示消失。对 `docDir !== null` 可显示该路径，便于用户确认文档落点。
- 任何看板选择、改名、删除、成员编辑都不得修改 `mailbox_send`/`mailbox_reply` 的组解析结果；客户端不向 Agent 提供「当前选中组」作为路由提示。

## 4. 验收对照

| 范围 | 必须覆盖的契约断言 |
|---|---|
| 初始单组、全部组、未分组 | 默认 `tab='default'`；无 `onlyActiveTab`；选中组同时过滤成员和消息；状态切换仍按组；全部组显式展示且带组名；未分组不显示组消息。 |
| 重叠归属 | 同一 `id` 可同时在两个 `rooms[].members`；`addMember` 不移除旧组；`removeMember` 只改一个；`leaveAll` 才清空；响应中 `sessions[].roomIds` 同步。 |
| 命名/归档 | 非法、重名、超长、控制字符、Windows 保留名均 400；默认组可改名；删除后 `roomName` 仍在、归档名阻止新组复用、成员只失该组。 |
| 文档提示 | 合法组有 `docDir`；legacy 非法/重名组 `docDir:null` + `docIssue`，提示含「请先改名」；重命名/删除失败时 GET 状态保持原样。 |

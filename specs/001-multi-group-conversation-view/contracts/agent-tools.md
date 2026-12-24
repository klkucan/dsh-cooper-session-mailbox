# Contract: Agent Mailbox 工具、组解析与文档目录

**Feature**: `001-multi-group-conversation-view` | **Plan**: [../plan.md](../plan.md) | **Data model**: [../data-model.md](../data-model.md)

本契约适用于当前的 durable/modern 宿主模式；工具返回值仍是 JSON 字符串。错误必须是可操作的普通工具错误（抛出异常或由宿主呈现的 error），并且错误路径不得先写入消息、成员关系或文档。看板选中的页签、`onlyActiveTab`、客户端状态从不是路由输入。

## 1. 公共类型与派生规则

`GroupRef`（看板和工具使用的组字段）：

| 字段 | 值 |
|---|---|
| `id` | 稳定的 `default` 或 `room-N`，永远用 id 判断归属。 |
| `name` | 当前名称；归档组返回最后名称；不能用于文件夹的 legacy 名称也原样显示。 |
| `docDir` | `Mailbox/<当前 name>/`（首尾空白已清理，正斜杠，末尾 `/`）；若 `docIssue !== null` 则为 `null`。 |
| `docIssue` | `null`，或 `{ "code": "invalid-name" \| "duplicate-name", "message": "…请先改名…" }`。 |

`mailbox_list` / `mailbox_read` 返回的持久消息保留全部原字段，并附加：

```json
{
  "id": "…", "type": "request", "from": "…", "to": "…", "text": "…",
  "room": "room-1", "roomName": "发布准备", "roomDeleted": false,
  "docDir": "Mailbox/发布准备/", "docIssue": null,
  "ref": "Mailbox/发布准备/round-1.md", "refOriginal": "Mailbox/旧名/round-1.md"
}
```

- 查 `message.room`：找到存活组 → `roomName=name`、`roomDeleted=false`、`docDir`/`docIssue` 同 GroupRef；找到归档组 → `roomName=name`、`roomDeleted=true`，文档字段仍照常派生（历史归档可回看文档路径）；非空但找不到记录（v1 已删除的组或脏数据）→ `roomName=null`、`roomDeleted=true`、`docDir=null`、`docIssue=null`；`room === ""` → `roomName=null`、`roomDeleted=false`、`docDir=null`、`docIssue=null`。
- `docDir`/`docIssue` 是只读派生字段，不写入消息文件。`mailbox_done`、`mailbox_delete`、`mailbox_restore`、`mailbox_status` 的语义不变。
- **`ref` 解析**（读取时，不改盘）：仅当 `ref` 以 `Mailbox/` 或 `Mailbox\` 开头（忽略大小写方向）且 `message.room` 能找到组记录时适用。取 `Mailbox` 后的首个路径段作为组目录名，与**该组**的 `name` 和 `nameHistory` 逐项按 `nameKey = trim().toLowerCase()` 比较：
  - 命中当前名或历史名，且后面还有文件路径：输出规范路径 `Mailbox/<当前 name>/<余下部分>`（正斜杠；把首个反斜杠也按路径处理），`refOriginal` 保存原字符串（仅在被改写时需要，可选）。
  - 不匹配、无组、`room === ""` 或不是 `Mailbox/` 路径：`ref` 原样返回，不设或保留原 `refOriginal` 规则为空。
  - 不得建立全局「旧名→组」映射；旧名可能被其他组复用，必须用消息自己的 `room` 和该组的历史判断。
  - 旧名仅用于读取解析。已发送消息里写的是旧名路径时，读取结果必须仍指向当前目录中的同一文件；磁盘上不留旧目录副本。

## 2. `mailbox_who`

- 输入：无参数。返回调用者**当前所属的全部存活组**（不是所有看板组）：
  ```json
  { "groups": [
    { "id": "default", "name": "默认对话组", "docDir": "Mailbox/默认对话组/", "docIssue": null,
      "members": [ { "id": "session-a", "name": "A", "online": true },
                   { "id": "session-b", "name": "B", "online": false } ] },
    { "id": "room-1", "name": "发布准备", "docDir": "Mailbox/发布准备/", "docIssue": null,
      "members": [ { "id": "session-b", "name": "B", "online": true },
                   { "id": "session-c", "name": "C", "online": true } ] }
  ] }
  ```
- `members` 覆盖该组的所有已保存成员，包括离线的（`online:false`）；`online:true` 表示当前已登记/在线。`name` 是当前可用显示名，未知时可用 id。调用者自己也在相应成员列表中。成员数量按会话 id 去重。
- 旧版顶层的单组 `room`/`members` 字段移除。legacy 同名组必须同时返回唯一 `id`，文档目录不可用者 `docDir:null` 并带提示。
- 不返回归档组；归档/未知历史通过 `mailbox_list`/`mailbox_read` 的派生字段查看。
- 无任何存活归属时仍可调用 `mailbox_who`，但只返回 `{ "groups": [] }`（不返回可发送的组）；不能据此发送。未分组只禁止收发，不禁止查询与读取旧历史。

## 3. `mailbox_send`

### 3.1 参数

在原参数上新增可选 `group`，其余不变（`to` 省略、`*` 或 `group` 仍表示向全组发送；`text` 必填；`rounds` 仍受上限约束）：

| 参数 | 说明 |
|---|---|
| `to?: string` | 目标显示名或 session id；省略/`*`/`group` 为全组广播。 |
| `group?: string` | 要使用的组：稳定 id **或**当前名称。省略时按下述唯一性规则推导；有歧义时必填。 |
| `text` | 正文。 |
| `kind?`, `ref?`, `rounds?` | 同现有语义；`ref` 的组目录校验见 3.4。 |

### 3.2 明确给出 `group` 时

- 只在**调用者自己的存活组**中解析。先按 `group.trim()` 精确匹配 id；没有 id 命中再按 `nameKey`（`trim().toLowerCase()`）匹配当前名称。
- 不属于调用者的 id/name、已归档/未知组：拒绝，不发送。
- 仅名称命中多个组（只可能来自升级遗留的重名组）：拒绝，并列出各组的 `id` 与 `name`，要求用 id 指定。
- `group` 参数永远不是权限代理：不能把消息发给调用者不属于的组。

### 3.3 未给出 `group` 时与组选择

**全组广播**（`to` 缺失、`*` 或 `group`）：

1. 调用者恰好有 1 个存活组 → 使用该组的 id 作为 `room`。
2. 有多个存活组 → **拒绝**；错误须列出候选 `name (id)` 并提示传 `group`。不能默认发到所有组或第一个组。
3. 调用者没有存活组 → 拒绝（未分组不能发送）。

**直接发送**（有明确 `to`）：

1. 搜索范围：若给了 `group`，为该组；否则为调用者全部存活组的成员并集。
2. 目标解析：先在该范围内按 session id 精确匹配（可命中离线但仍有归属的成员）；没有 id 命中时，再按当前显示名精确匹配在线会话，必须唯一。找不到或同名多个 → 拒绝，列出候选 id；不得任选。
3. 若给了 `group`：目标必须是该组成员 → 使用该组。
4. 若未给 `group`：求调用者与目标**仍共有的存活组**。0 个 → 拒绝（无共同组）；1 个 → 自动使用它；多个 → 拒绝，并列出 `name (id)` 要求传 `group`。`room` 只能是被选中的一个组，不能把同一条消息写入多个组。
5. 已有的 `to` 按名称/id 规则、自动续轮、轮次上限、kind、note 等语义保持不变；只有组解析变化。

**广播的接收者**是所选组的全部已保存成员（含离线）去掉发送者；没有其他成员时报错。一个组都不再共有的会话之间不能发送。无论哪种发送，解析失败都必须在 `box.send` 之前结束，不产生任何消息文件。

### 3.4 `Mailbox/…` 文档引用

在真正写入前，对 `ref` 执行以下校验（广播在给任何接收者写入前校验一次）：

1. `ref` 为空，或不以 `Mailbox/`/`Mailbox\`（忽略大小写）开头：按原样保存/传递（URL、commit、普通文件名不受影响）。
2. `ref` 以 `Mailbox` 目录开头时，所选组必须 `docIssue === null`；否则拒绝，并提示先在看板改名启用该组文档目录。**不能回退到 Mailbox 根目录或其他组目录。**
3. 取 `Mailbox` 后首个目录段，与该组 `name` 或 `nameHistory` 按 `nameKey` 匹配；必须命中当前名/历史名并带有文件路径余下部分。命中旧名（如 `Mailbox/旧名/report.md`）时，存储为规范化后的当前路径 `Mailbox/<当前名称>/report.md`。根目录旧文档路径（如 `Mailbox/report.md`）、别的组目录或不能识别的 `Mailbox` 路径一律拒绝，不能静默写入。余下部分不得包含 `.`/`..` 路径段，也不得用 Windows 会视作这些段的尾随空格/点写法越出组目录；这类引用在发送时拒绝，读取时原样返回、不改写。
4. 该规则只约束以 `Mailbox` 开头的 `ref`；不影响已存在于 Mailbox 根目录的旧文档，也不迁移/改名这些旧文件。其他 `ref` 原样保存。

### 3.5 返回值

写明组上下文，供 Agent 下一次写文档时直接使用。`docDir` 可以是 `null`（此时必有 `docIssue`）：

- 直接发送（保留顶层 `requestId`/`status`）：
  ```json
  { "requestId": "…", "status": "submitted",
    "room": "room-1", "roomName": "发布准备",
    "docDir": "Mailbox/发布准备/", "docIssue": null }
  ```
- 广播：
  ```json
  { "room": "room-1", "roomName": "发布准备",
    "docDir": "Mailbox/发布准备/", "docIssue": null,
    "recipients": 2, "autoRounds": 0, "results": [ …各 box.send 结果… ] }
  ```
- **`room` 输出是稳定组 id**，显示用 `roomName`；这有意改变了 v1 广播结果里 `room` 是名称的写法。直接发送仍保留顶层 `requestId`/`status`，新增字段只增不改。所有实际写入的消息都带这个 `room`（请求、续轮都一样）。

## 4. `mailbox_reply`

参数：`requestId`、`text`、`continue?`，新增可选 `group`（当前名称或稳定 id）。

在调用 `box.reply` 之前解析组：

1. 读取请求；找不到时沿用既有错误。若请求已有非空 `room`：
   - 该组必须仍是**存活组**（归档或未知 → 拒绝，不能因为回复者还在别的组就改投）；
   - 回复者必须仍是该组成员；
   - 请求的发起者（`from`）也必须仍在该组中，保证已被移出该组的会话不再收到组上下文回复；
   - 如果显式传了 `group`，它必须解析为**同一个**组；否则拒绝（不得把已有组的请求改到另一组）。
2. 若请求的 `room` 为空（升级前的旧请求）：候选组 = 回复者与 `request.from` 当前共有的存活组。
   - 显式 `group` 必须属于候选集；
   - 无显式 `group` 且候选恰好 1 个 → 回退使用它；
   - 候选多于 1 个且未指定 → 拒绝并列出候选 `name (id)`，要求用 `group` 选择；
   - 候选为 0 → 拒绝。
3. 解析出的组作为同一个 `room` 传给 `box.reply`；普通回复通知、后续自动续轮请求都必须继承它。`continue:true`/`false`、标记文本、`rounds` 上限和结束提示等现有逻辑不变。原请求归哪个组只由请求自己的 `room`（或第 2 步的唯一回退）决定，和回复者其他组、看板当前标签无关。
4. 输出在 `box.reply` 原字段（`requestId`、`status`，以及存在时的 `continuationId`、`round`）之外附加 `room`、`roomName`、`docDir`、`docIssue`。任何拒绝都不得写入回复或续轮。

旧版本普通 reply 通知缺失 `room` 的问题一并修复：`mailbox.js` 的 `reply` 在未显式传 `options.room` 时回退到 `request.room`，显式值由 Host 保证与请求组相同。

## 5. `mailbox_list` / `mailbox_read`

- 入参/筛选语义不变：`mailbox_list` 按 `box`（默认 `inbox`）列出 `from` 或 `to` 为自己的消息；`mailbox_read` 按 id 或前缀取消息；`mailbox_done`、逻辑删除/恢复等仍只依赖既有规则。
- 返回的每条消息按第 1 节附加 `roomName`、`roomDeleted`、`docDir`、`docIssue`、解析后的 `ref`/可选 `refOriginal`。**不新增按当前归属隐藏历史的过滤**：被移出某组后仍可读取自己参与过的旧消息历史；移出只阻止之后通过该组的收发。
- 每条消息必须能看出其 `room` id。对 legacy 同名组显示名称 + id；对已删除/未知组按第 1 节显示，不把历史消息重新归组/归入其他组。
- 升级前的 `room === ""` 历史保持无组，不推定为默认组。回复这种旧请求时必须走第 4 节的候选规则；多候选时让调用者明确传入 `group`。

## 6. 投递通知、系统提示与内置技能

### 6.1 投递通知（host `delivery`）

- 每条交给模型的通知（新 request、普通 reply、continuation request）都包含 `room`（id）及派生的 `roomName`、`docDir`、`docIssue`。保留现有 type/requestId/from/text/kind/ref/round/autoRounds/sentAt 等字段。
- 通知中供模型阅读的指引必须说明「消息属于哪个组」和该组的规范文档目录（`docDir`）；当 `docIssue` 非空时必须明确要求用户先在看板给该组改成唯一合法名称，在改名成功前不要写入文档，也不能退回 `Mailbox/` 根目录或其他组目录。
- 去重键改成 `from|targetSessionId|room|text.slice(0,400)`。同一对会话在两个组发送相同文本必须分别投递；同一组同一文本的重复投递仍被抑制。没有组的旧消息不应被新逻辑重新赋予默认组。
- 请求、回复、自动续轮使用同一套通知字段与指引；续轮始终带原 `room`。

### 6.2 系统提示与 `skills/skills/dsh-cooper-session-mailbox/SKILL.md`

两者都必须与上述契约一致，至少覆盖：

1. 开始或不确定归属时用 `mailbox_who` 查看自己所在的组、成员、`docDir`、`docIssue`；组有歧义时传 `group`，不得猜测或群发到所有组。
2. 处理请求时，用请求（或回读消息）携带的 `room`/`roomName`/`docDir` 判断本次对话所属组；看板当前选中组、回复者的其他组归属均与目录无关。`docIssue` 非空时先让用户改名，不写文档。
3. 报告、评审与回复文档只放在该组 `Mailbox/<当前组名>/`（从 `docDir` 取得）；**不写 Mailbox 根目录、不跨组写入、不预先创建空目录**。原有文件命名、时间格式和 ROUND 规则不变，只在当前组目录中扫描本次 peer 的文档计算 ROUND。
4. 组改名后使用新的 `docDir`；旧消息中的 `Mailbox/<旧名>/…` 引用按读取结果中的当前路径定位，不能回退或复制到根目录。已发送引用不重写消息文件。
5. 已有根目录或其他旧位置的文档不自动移动、不删除、不猜测归属（用户明确保留原位）；`ref` 的新写入校验按 3.4 执行。
6. 群发必须明确组：多组时传 `group`；直接发送在有多个共有组时也必须传 `group`。回复/续轮沿用请求组，不因看板或其它归属改变。删除组后其消息和文档仍在原处，该组不能再回复或发送。

## 7. 验收场景（必须覆盖）

| 场景 | 期望 |
|---|---|
| A,B 在 G1；B,C 在 G2；B 无 `group` 群发 | 工具拒绝，列出 G1/G2；没有任何新消息。 |
| 同上，B 以 `group=G1` 群发 | 只投递给 A（及 G1 其他成员），消息 `room=G1`；C/G2 视图无此消息；返回 `docDir=Mailbox/<G1 名>/`。 |
| B 直接发给 A，未传 `group` | A、B 只共有 G1 → 自动归 G1。 |
| B 与 D 共有 G1、G2，B 直接发 D 未传 `group` | 拒绝并列出两个候选；传 G2 后只投一次、`room=G2`。 |
| B 收到 G2 的请求，B 还属于 G1 | 回复及自动续轮都 `room=G2`；普通 reply 通知也有 G2 的上下文。 |
| 旧请求无 `room`，双方只共有 G1 | 回复回退到 G1；若共有多个则拒绝并提示 `group`；归档组中的请求不可回复。 |
| 组从「需求梳理」改名「需求分析」 | 读取旧消息时 `roomName=需求分析`，旧 `Mailbox/需求梳理/x.md` 解析为 `Mailbox/需求分析/x.md`；新发送用新 `docDir`。 |
| 删除有文档的组 | `mailbox_list/read` 仍能读到历史消息；`roomDeleted=true`、归档名称可用，`ref` 仍可解析；回复/新发送拒绝；新建组不能使用旧名。 |
| legacy 重名/非法组 | `mailbox_who` 给出 `docDir:null` + `docIssue`；普通消息发送仍可用（必带合法 `room`）；`Mailbox/…` 的 ref 被拒绝；改名取得唯一合法名后恢复文档目录。 |
| 新会话且默认组已改名 | 首次自动加入的仍是 id `default`，返回当前默认组名称与 `docDir`，不是按旧名新建的组。 |
| 从组移除成员 | 其他组归属和该组历史读取不变；之后该组的广播/回复不再投递给它，除非它重新加入且仍有资格。 |
| 看板页签变化 | 对工具解析无任何影响：即使选中 G1，B 未传 `group` 的群发仍因多组歧义被拒；传 G2 时仍归 G2。 |

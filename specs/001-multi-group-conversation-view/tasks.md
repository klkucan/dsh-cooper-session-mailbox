# Tasks: 可重叠分组、按组查看与分组文档目录

**Input**: `specs/001-multi-group-conversation-view/`（spec.md、plan.md、research.md、data-model.md、contracts/、quickstart.md）

**Tests**: 本任务采用测试先行；每个行为先写失败测试，再写最小实现，并运行完整 `node --test`。

**Format**: `[ID] [P?] [Story?] 描述 + 文件路径`

## Phase 1: Setup

- [x] T001 更新 `package.json` 的 `files` 清单，将新增的 `group-model.js` 纳入发布包；确认现有测试与脚本不变。

---

## Phase 2: Foundational（阻塞所有用户故事）

- [x] T002 [P] 新建 `test/groups.test.js`：为 `group-model.js` 编写失败测试，覆盖 `nameKey`、名称合法性、Windows 保留名、`findConflict`、自动命名、legacy `docIssue`、v1→v2 迁移、成员资格和组解析纯函数；引用 `data-model.md` 的 `Room.name`、`Room.nameHistory`、`Room.docRoots`、`Room.deletedAt`、`Room.id`、`seq`、`memberships[sessionId]`。
- [x] T003 新建 `group-model.js`：实现 T002 所需的纯函数与常量，遵循 `data-model.md` 的 `Room.name`、`Room.nameHistory`、`Room.docRoots`、`Room.deletedAt`、`Room.id`、`seq`、`memberships[sessionId]` 约束；不引入依赖。
- [x] T004 扩展 `test/groups-persistence.test.js`：先写 v2 `groups.json` 读取/保存、v1 迁移落盘、重复读取幂等、`seq` 不复用归档 id、保存失败回滚的失败测试。
- [x] T005 修改 `index.js` 的组状态与持久化：接入 `group-model.js`，读取 v1/v2、规范化与迁移、原子保存并可传播失败；实现 `memberships` 读取、`ensureEnrolled` 与持久化辅助，遵循 `data-model.md` 的 `Room.id`、`Room.nameHistory`、`Room.docRoots`、`Room.deletedAt`、`seq`、`memberships[sessionId]`。

**Checkpoint**: 纯函数与 v2 存储可用，所有用户故事可以开始。

---

## Phase 3: User Story 1 - 一个会话同时属于多个组 (P1)

**Goal**: 会话可同时属于零个、一个或多个组，添加/移除一个组不影响其他组，并可在看板完成多选。

**Independent Test**: 用临时 mailbox 创建 A/B/C、两组，调用 addMember/removeMember/leaveAll 后检查成员、持久化与 `sessions.roomIds`。

- [x] T006 [US1] 扩展 `test/dashboard.test.js`：覆盖新旧动作的 HTTP 行为——重复加入幂等、移除一个组只失该组、`leaveAll` 清空、旧 `assign/join/leave` 返回 400、`createRoom.assign` 只添加不替换；引用 `data-model.md` 的 `memberships[sessionId]`。
- [x] T007 [US1] 在 `index.js` 的组 API 中实现 `addMember`、`removeMember`、`leaveAll` 与 `createRoom.assign` 事务，停用旧单值动作；遵循 `data-model.md` 的 `memberships[sessionId]`。
- [x] T008 [P] [US1] 扩展 `test/client.test.js`：断言看板使用 `roomIds` 多选、没有 `onlyActiveTab` 状态、加入/移除每个组只发对应动作，另有明确的「移出全部组」。
- [x] T009 [US1] 修改 `client.js`：把单值归属控件改为按 `rooms` 逐项多选（`addMember`/`removeMember`），并提供「移出全部组」按钮。

**Checkpoint**: 重叠归属在看板与持久层都可用。

---

## Phase 4: User Story 2 - 选择组后只看到该组的对话记录与成员 (P1)

**Goal**: 初始默认单组视图；选中具体组时成员与消息严格按该组过滤；「全部组」为显式总览；「未分组」只列零归属会话。

**Independent Test**: 渲染看板并切换页签，检查 `rooms` 成员交集、消息 `room` 过滤、状态筛选和总览分组。

- [x] T010 [US2] 扩展 `test/dashboard.test.js`：断言 GET 的 `rooms`、`archivedRooms`、`sessions[].roomIds`、消息 `roomName`/`roomDeleted`/`ref` 派生；引用 `data-model.md` 的 `Room.name`、`Room.nameHistory`、`Room.deletedAt`。
- [x] T011 [US2] 修改 `index.js` 的看板 GET 序列化：按契约返回存活组/归档组/会话/消息派生字段，并按 `Room.name`、`Room.nameHistory`、`Room.deletedAt` 解析历史；不按页签裁剪存储。
- [x] T012 [US2] 扩展 `test/client.test.js`：断言默认 `tab='default'`、组页签、全部组总览（按组显示、已删除/未归组标识）、未分组空消息、状态筛选不越过组范围。
- [x] T013 [US2] 修改 `client.js`：实现初始单组、存活组页签、「全部组」分节总览、「未分组」视图与严格组过滤，移除 `onlyActiveTab`。

**Checkpoint**: 看板可按组严格隔离，且默认不会混排。

---

## Phase 5: User Story 3 - 重叠分组下消息仍只进入指定的组 (P1)

**Goal**: 多组下的广播/直发/回复/自动续轮只进入唯一解析出的组；歧义或无权失败且不写入任何消息。

**Independent Test**: 用 `test/routing.test.js` 构造 A-B 在 G1、B-C 在 G2，验证无 `group` 广播被拒、指定 G1 只到 A、直发唯一共有组自动、多个共有组需显式 `group`、回复继承 `room`。

- [x] T014 [US3] 新建 `test/routing.test.js` 并调整 `test/relay.test.js`/`test/host.test.js` 的旧形状断言：覆盖广播歧义、显式组、直发交集、回复与续轮继承、旧请求无 `room` 的唯一回退、归档组拒绝、去重按 `room` 区分；引用 `data-model.md` 的 `memberships[sessionId]` 与持久消息 `room`。
- [x] T015 [US3] 在 `group-model.js` 补齐发送/回复/目标/组解析纯函数（id 优先、名称唯一性、交集、旧组 legacy id 提示），遵循 `data-model.md` 的 `memberships[sessionId]`、`Room.name`。
- [x] T016 [US3] 修改 `index.js` 的 `mailbox_send`、`mailbox_reply`、`mailbox_who`、`mailbox_list`、`mailbox_read`：校验并写入解析出的 `room`，返回组上下文与派生字段，失败路径在写消息前结束；遵循持久消息 `room`、`Room.nameHistory`、`Room.deletedAt`。
- [x] T017 [US3] 修改 `mailbox.js` 与 `index.js` 投递逻辑：普通回复通知和续轮继承 `room`，所有通知带组名/docDir/docIssue，去重键加入 `room`，保证显式 `room` 由 Host 校验。

**Checkpoint**: 所有发送、回复、自动续轮与通知都按组唯一路由。

---

## Phase 6: User Story 4 - 给组起一个能长期记住的名字 (P2)

**Goal**: 组名可自定义、持久、唯一且可作为文件夹名；改名/删除保持历史、成员和文档一致。

**Independent Test**: 创建/改名非法、重名、保留名返回 400 且状态不变；默认组可改名；删除组只移除该组归属并归档名称，新组不能复用。

- [x] T018 [US4] 扩展 `test/dashboard.test.js` 与 `test/groups.test.js`：覆盖创建空名自动编号、非法/重名/保留名拒绝、默认组改名、改名保留 id/成员、归档名称保留且不能复用、删除只失去该组；引用 `data-model.md` 的 `Room.name`、`Room.nameHistory`、`Room.deletedAt`、`memberships[sessionId]`。
- [x] T019 [US4] 修改 `index.js`：实现 `createRoom`、`renameRoom`、`deleteRoom`、`createRoom.assign` 的校验/归档/成员清理与错误返回，复用 T003 的纯函数；遵循 `Room.name`、`Room.nameHistory`、`Room.deletedAt`、`seq`。
- [x] T020 [P] [US4] 扩展 `test/client.test.js`：覆盖名称输入、改名/删除按钮、错误文本显示、带 docIssue 的「请先改名」提示与 docDir 展示。
- [x] T021 [US4] 修改 `client.js`：实现创建/改名输入与错误显示、删除确认文案、默认组禁删、legacy 文档问题提示。

---

## Phase 7: User Story 5 - 升级后原有分组原样延续 (P2)

**Goal**: 无需手工迁移即可打开 v1 `groups.json`；旧成员、名称、id、历史与消息归属保留。

- [x] T022 [US5] 扩展 `test/groups-persistence.test.js`：以真实临时目录写入 v1 `assignments`/`ungrouped`/重复名/非法名/缺 default 文件，重启后检查自动迁移 v2、保留原值、幂等，并确认原有单组路由未回归。
- [x] T023 [US5] 修改 `index.js` 迁移接线并修复 T022 暴露的差异：迁移写回失败不暴露半状态，不重写旧消息，升级前删除但无名称记录的组保持未知历史；遵循 `Room.nameHistory`、`Room.deletedAt`、`seq`、`memberships[sessionId]`。

---

## Phase 8: User Story 6 - 每组对话文档放进以组名命名的独立文件夹 (P2)

**Goal**: Agent 从组上下文得到 `Mailbox/<组名>/`，写入只落在那组；改名同步目录并可回滚；旧根文档不动；ROUND 只扫描本组目录。

**Independent Test**: 用临时工作区检查 docRoots 观察、改名成功/冲突/失败回滚、消息里旧 ref 解析、新 ref 校验、legacy docIssue 禁写、root 文档不动。

- [x] T024 [US6] 新建 `test/documents.test.js`：覆盖 `docDir`/`docIssue`、docRoots 可达根观察、目录改名成功/大小写改名/预检冲突/回滚/保存失败写回滚、`ref` 历史名解析、`Mailbox/` ref 校验与 legacy 组禁写、旧根文档不动；引用 `data-model.md` 的 `Room.name`、`Room.nameHistory`、`Room.docRoots`、`Room.deletedAt`。
- [x] T025 [US6] 在 `group-model.js` 增加文档派生与 `ref` 解析/校验纯函数，遵循 `Room.name`、`Room.nameHistory` 与持久消息 `ref` 规则。
- [x] T026 [US6] 修改 `index.js`：接入可选 `workingDirectory` 服务观察 `docRoots`；在 `renameRoom` 中实现多根预检、逐项改名、逆序回滚与保存失败恢复，遵循 `Room.docRoots`、`Room.name`、`Room.nameHistory`。
- [x] T027 [US6] 修改 `index.js` 的读取/发送层：消息返回派生 `roomName`/`roomDeleted`/`docDir`/`docIssue` 与解析 `ref`，发送前校验/规范化 `Mailbox/` ref，绝不回落根目录；遵循 `Room.nameHistory`、`Room.deletedAt`、`Room.docRoots`、持久消息 `room`/`ref`。
- [x] T028 [US6] 更新 `skills/skills/dsh-cooper-session-mailbox/SKILL.md` 与 `index.js` 系统提示：覆盖 `mailbox_who`、显式 `group`、请求上下文、`docDir`、`Mailbox/<组名>/` 写入、本组 ROUND 扫描、旧 ref 解析、legacy docIssue 禁写。
- [x] T029 [P] [US6] 在 `test/client.test.js` 补充或核对文档提示相关客户端断言，确保 docIssue 可见且不能假装已写目录。

---

## Phase 9: Polish & Cross-Cutting Concerns

- [x] T030 更新 `README.md` 与 `README.en.md`：多组归属、单组视图、唯一组名、组文档目录、升级兼容与旧文档不迁移说明。
- [x] T031 运行 `node --test` 全量测试并修复所有回归；确认不新增第三方依赖、原有 31 个基线场景继续通过。
- [x] T032 按 `quickstart.md` 在临时数据上核对关键手工场景（重叠归属、按组视图、路由、改名、文档目录与旧数据迁移）。
- [x] T033 逐条核对 spec 的 29 条 FR 与两份契约，修复遗漏；检查 `git diff --check` 与无敏感信息/无意改动。
- [x] T034 将 `tasks.md` 已完成项标记为 `[x]`，复核任务数量与最终变更摘要；不提交、不发布。

---

## Dependencies & Execution Order

- T001 → T002–T005（foundational）。
- T002 → T003；T004 → T005。
- US1（T006–T009）与 US2（T010–T013）在 T005 后按优先级推进；US3（T014–T017）在 T005 后；US4（T018–T021）依赖组操作与看板；US5（T022–T023）依赖 T005；US6（T024–T029）依赖 T003/T005/T016/T019。
- 每个故事的测试先写并观察到失败，再实现；任何时候都要保持已有测试通过。
- T030–T034 在功能完成后收尾。

## Parallel Opportunities

- T002、T004 可并行准备测试；T008、T020、T029 的客户端测试可与服务端实现并行准备。
- 纯函数（T003/T015/T025）与对应测试分离文件，可独立验证。
- README 更新（T030）可在实现收尾阶段并行准备，但要以最终 JSON 字段与技能说明为准。

## Implementation Strategy

先完成 T001–T005 的共享组模型与 v2 存储，再按 US1 → US2 → US3 的优先级交付可独立验证的增量；US4 组命名/归档与 US6 文档目录在服务端与客户端之间闭环；最后用 US5 的真实升级数据验证兼容性，并更新文档、全量测试与逐条 FR 核对。

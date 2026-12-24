import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'

const CLIENT_URL = new URL('../client.js', import.meta.url)

/** 只实现 apply 期会用到的 React 成员，组件体不会被渲染。 */
function fakeReact() {
  return {
    createElement: (type, props, ...children) => ({type, props, children}),
    useEffect: () => {},
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  }
}

/**
 * 用桩 __ModuleLoader__ + 桩 React 加载客户端模块。
 * @returns {Promise<any>} 模块加载器收到的入口对象。
 */
let cached

function loadClient() {
  // ESM 只执行一次模块体，因此入口只捕获一次并复用。
  cached ??= (async () => {
    let entry
    globalThis.window = {__ModuleLoader__: {load(value) { entry = value }}}
    await import(CLIENT_URL.href)
    assert.ok(entry, 'client.js 必须调用 window.__ModuleLoader__.load')
    return entry
  })()
  return cached
}

/**
 * 记录 slot / tab 类型注册的最小 ctx。
 * @param {{native?: boolean}} options 是否提供原生右栏服务。
 * @returns {{ctx: any, registered: any[]}}
 */
function harness(options = {}) {
  const registered = []
  const slots = {
    inject(_name, factory) { return factory() },
    register(spec, component) {
      registered.push({surface: spec.name, spec, component})
      return () => {}
    },
  }
  const tabs = {
    register(definition) {
      registered.push({surface: 'sidebarRightTabs.register', definition})
      return () => {}
    },
  }
  const ctx = {
    slots,
    effect(callback) { return callback() },
    inject(deps, callback) {
      if (deps.every(dep => dep === 'slots' || ctx[dep] !== undefined)) callback(ctx)
    },
  }
  if (options.native !== false) ctx.sidebarRightTabs = tabs
  return {ctx, registered}
}

test('客户端模块不再依赖 dsh-better-sidebar', async () => {
  const entry = await loadClient()
  const api = entry.factory((name) => {
    assert.equal(name, 'react')
    return fakeReact()
  })
  assert.deepEqual(api.inject, ['slots'])
  const source = await readFile(CLIENT_URL, 'utf8')
  assert.equal(/\bbetterSidebar\b/.test(source), false, 'client.js 不应再取用 ctx.betterSidebar')
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const injected = manifest.dsh.client.inject
  assert.equal(injected.some(name => name.includes('better-sidebar')), false, 'dsh.client.inject 不应再声明 better-sidebar')
  assert.ok(injected.includes('@deepseek-ai/dsh-client-ui-sidebar-right'), 'dsh.client.inject 应声明原生右栏客户端模块')
})

test('注册原生右栏 tab 类型与指南页卡片', async () => {
  const entry = await loadClient()
  const api = entry.factory(() => fakeReact())
  const {ctx, registered} = harness()
  api.apply(ctx)

  const type = registered.find(row => row.surface === 'sidebarRightTabs.register')
  assert.ok(type, '应注册原生侧栏 tab 类型')
  assert.equal(type.definition.id, 'dsh-cooper-session-mailbox')
  assert.equal(type.definition.kind, 'mailbox')
  assert.equal(type.definition.priority, 'extension')
  assert.equal(type.definition.title(), 'Mailbox')
  assert.equal(type.definition.guide.length, 1)
  assert.equal(type.definition.guide[0].id, 'board')
  assert.equal(typeof type.definition.guide[0].title(), 'string')
  assert.equal(typeof type.definition.guide[0].icon, 'function')
})

test('正文注册到 keyed seat，key 等于 tab 类型 id', async () => {
  const entry = await loadClient()
  const api = entry.factory(() => fakeReact())
  const {ctx, registered} = harness()
  api.apply(ctx)

  const body = registered.find(row => row.surface === 'sidebar.right.pane.tab')
  assert.ok(body, '应向原生侧栏注册正文')
  assert.equal(body.spec.name, 'sidebar.right.pane.tab')
  assert.equal(body.spec.key, 'dsh-cooper-session-mailbox')
  assert.equal(typeof body.component, 'function')
})

test('消息分节纯函数：按组唯一 id 分节，节内与节间都是新数据在上', async () => {
  const entry = await loadClient()
  const api = entry.factory(() => fakeReact())
  const {sectionsOf, timeText} = api.testables
  const rooms = [{id: 'default', name: '默认对话组'}, {id: 'room-9', name: '对话组 1'}]
  const messages = [
    {id: 'm3', room: 'room-9', createdAt: '2026-01-02T10:00:00.000Z'},
    {id: 'm2', room: 'default', createdAt: '2026-01-02T09:00:00.000Z'},
    {id: 'm1', room: 'room-9', createdAt: '2026-01-02T08:00:00.000Z'},
    {id: 'm0', createdAt: '2026-01-02T07:00:00.000Z'},
  ]
  const sections = sectionsOf(messages, rooms)
  assert.deepEqual(sections.map(section => section.id), ['room-9', 'default', ''])
  assert.deepEqual(sections[0].messages.map(message => message.id), ['m3', 'm1'])
  assert.equal(sections[0].name, '对话组 1')
  assert.equal(sections[2].name, '历史未归组')

  // 组被删除后仍按原 id 单独成节，只是没有名字——不会并进「未分组」。
  const orphan = sectionsOf([{id: 'm9', room: 'room-5', createdAt: '2026-01-02T11:00:00.000Z'}], rooms)
  assert.equal(orphan[0].id, 'room-5')
  assert.equal(orphan[0].name, null)
  assert.equal(orphan[0].live, false)

  assert.equal(typeof timeText('2026-01-02T10:00:00.000Z'), 'string')
  assert.equal(timeText('not-a-date'), 'not-a-date')
})

/** 递归拼出一棵树里的文本，用来断言渲染结果。 */
function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children || []).map(textOf).join('')
}

test('看板正文按组 id 分节渲染，已删除的组单独成节', async () => {
  const entry = await loadClient()
  const payload = {
    ok: true,
    modern: true,
    settings: {maxRounds: 12},
    rooms: [{id: 'default', name: '默认对话组', members: ['A']}, {id: 'room-9', name: '对话组 1', members: ['B']}],
    sessions: [{id: 'A', name: 'A', room: 'default', roomName: '默认对话组', member: true}],
    messages: [
      // 服务端已是时间倒序；room-5 那一组现在已删除。
      {id: 'm4', type: 'request', from: 'A', to: 'B', kind: 'task', status: 'submitted', createdAt: '2026-01-02T10:00:00.000Z', summary: 'latest', box: 'inbox', room: 'room-9', roomName: '对话组 1'},
      {id: 'm3', type: 'reply', from: 'B', to: 'A', status: 'done', createdAt: '2026-01-02T09:00:00.000Z', summary: 'older', box: 'done', room: 'default', roomName: '默认对话组'},
      {id: 'm2', type: 'request', from: 'A', to: 'C', status: 'done', createdAt: '2026-01-02T08:00:00.000Z', summary: 'deleted group', box: 'done', room: 'room-5', roomName: null},
      {id: 'm1', type: 'request', from: 'A', to: 'D', status: 'done', createdAt: '2026-01-02T07:00:00.000Z', summary: 'ungrouped', box: 'done', room: '', roomName: null},
    ],
    counts: {inbox: 1, done: 3, expired: 0, undeliverable: 0},
  }
  const values = [payload, '', false, '__all__', '', null]
  let index = 0
  const react = fakeReact()
  react.useState = () => [values[index++], () => {}]
  const api = entry.factory(() => react)
  const {ctx, registered} = harness()
  api.apply(ctx)
  const board = registered.find(row => row.surface === 'sidebar.right.pane.tab').component

  const text = textOf(board())
  assert.equal(index, 6, 'useState 调用次数应与 Board 的状态数量一致')
  assert.match(text, /全部组/, '全部组是显式总览页签')
  assert.match(text, /对话组 1/, '在册的组显示组名')
  assert.match(text, /room-9/, '页签/分节上显示唯一组 id')
  assert.match(text, /已删除的对话组/, '已删除的组单独成节')
  assert.match(text, /room-5/, '已删除的组仍显示原 id')
  assert.match(text, /未分组/, '未分组的消息单独成节')
  assert.ok(text.indexOf('latest') < text.indexOf('older'), '新消息渲染在上')
})

test('设置页看板入口保持可用', async () => {
  const entry = await loadClient()
  const api = entry.factory(() => fakeReact())
  const {ctx, registered} = harness()
  api.apply(ctx)

  const section = registered.find(row => row.surface === 'settings.section')
  assert.ok(section, '设置页看板不应被移除')
  assert.equal(section.spec.id, 'dsh-cooper-session-mailbox')
  assert.equal(section.spec.label, 'Mailbox 看板')
})

test('宿主没有原生侧栏时只保留设置页入口', async () => {
  const entry = await loadClient()
  const api = entry.factory(() => fakeReact())
  const {ctx, registered} = harness({native: false})
  api.apply(ctx)

  assert.equal(registered.some(row => row.surface === 'sidebarRightTabs.register'), false)
  assert.equal(registered.some(row => row.surface === 'sidebar.right.pane.tab'), false)
  assert.ok(registered.some(row => row.surface === 'settings.section'))
})

/** 按 props/children 遍历 h() 产出的元素树（不执行函数组件）。 */
function nodesOf(node, result = []) {
  if (Array.isArray(node)) {
    for (const child of node) nodesOf(child, result)
  } else if (node && typeof node === 'object') {
    result.push(node)
    nodesOf(node.children || [], result)
  }
  return result
}

/** 用给定状态渲染 Board 一次。useEffect 由 fakeReact 留空，不会真的发 fetch。 */
function boardFrom(entry, state) {
  const values = [state.data ?? null, state.error ?? '', state.showDeleted ?? false, state.tab ?? 'default', state.newGroupName ?? '', state.roundDraft ?? null]
  let index = 0
  const react = fakeReact()
  react.useState = () => [values[index++], () => {}]
  const api = entry.factory(() => react)
  const {ctx, registered} = harness()
  api.apply(ctx)
  const board = registered.find(row => row.surface === 'sidebar.right.pane.tab').component
  const node = board()
  assert.equal(index, values.length, 'useState 调用次数应与 Board 的状态数量一致')
  return node
}

/** 新看板 GET 形状的测试数据：两个存活组、一个归档组、一个未知旧组和一条未归组旧消息。 */
function clientPayload() {
  return {
    ok: true,
    modern: true,
    settings: {maxRounds: 12},
    rooms: [
      {id: 'default', name: '默认对话组', members: ['A'], docDir: 'Mailbox/默认对话组/', docIssue: null},
      {id: 'room-9', name: '对话组 1', members: ['A', 'B'], docDir: 'Mailbox/对话组 1/', docIssue: null},
    ],
    archivedRooms: [
      {id: 'room-5', name: '旧项目', members: [], docDir: 'Mailbox/旧项目/', docIssue: null, deletedAt: '2026-01-01T00:00:00.000Z'},
    ],
    sessions: [
      {id: 'A', name: 'A', roomIds: ['default', 'room-9'], member: true},
      {id: 'B', name: 'B', roomIds: ['room-9'], member: true},
      {id: 'C', name: 'C', roomIds: [], member: false},
    ],
    messages: [
      {id: 'm4', type: 'request', from: 'A', to: 'B', kind: 'task', status: 'submitted', createdAt: '2026-01-02T10:00:00.000Z', summary: 'latest', box: 'inbox', room: 'room-9', roomName: '对话组 1', roomDeleted: false},
      {id: 'm3', type: 'reply', from: 'B', to: 'A', status: 'done', createdAt: '2026-01-02T09:00:00.000Z', summary: 'older', box: 'done', room: 'default', roomName: '默认对话组', roomDeleted: false},
      {id: 'm2', type: 'request', from: 'A', to: 'C', status: 'done', createdAt: '2026-01-02T08:00:00.000Z', summary: 'deleted group', box: 'done', room: 'room-5', roomName: '旧项目', roomDeleted: true},
      {id: 'm1', type: 'request', from: 'A', to: 'D', status: 'done', createdAt: '2026-01-02T07:00:00.000Z', summary: 'unknown group', box: 'done', room: 'room-77', roomName: null, roomDeleted: false},
      {id: 'm0', type: 'request', from: 'A', to: 'D', status: 'done', createdAt: '2026-01-02T06:00:00.000Z', summary: 'ungrouped legacy', box: 'done', room: '', roomName: null, roomDeleted: false},
    ],
    counts: {inbox: 1, done: 4, expired: 0, undeliverable: 0},
  }
}

test('消息/成员筛选：默认单组严格隔离，全部组才跨组总览，未分组不显示任何组消息', async () => {
  const entry = await loadClient()
  const api = entry.factory(() => fakeReact())
  const {messagesOf, sessionsOf} = api.testables
  const messages = clientPayload().messages.map(message => ({...message}))
  messages.push({id: 'm9', room: 'room-9', createdAt: '2026-01-02T05:00:00.000Z', summary: 'deleted-in-room-9', delete: true})
  const sessions = clientPayload().sessions

  assert.deepEqual(messagesOf(messages, 'default', false).map(message => message.id), ['m3'])
  assert.deepEqual(messagesOf(messages, 'room-9', false).map(message => message.id), ['m4'])
  assert.deepEqual(messagesOf(messages, 'room-9', true).map(message => message.id), ['m9'])
  assert.deepEqual(messagesOf(messages, '__all__', false).map(message => message.id), ['m4', 'm3', 'm2', 'm1', 'm0'])
  assert.deepEqual(messagesOf(messages, '__all__', true).map(message => message.id), ['m9'])
  assert.deepEqual(messagesOf(messages, '', false), [], '未分组视图没有可以跨组显示的组消息')
  assert.deepEqual(messagesOf(messages, '', true), [], '已删除筛选也不得越过未分组范围')

  assert.deepEqual(sessionsOf(sessions, 'default').map(session => session.id), ['A'])
  assert.deepEqual(sessionsOf(sessions, 'room-9').map(session => session.id), ['A', 'B'])
  assert.deepEqual(sessionsOf(sessions, '__all__').map(session => session.id), ['A', 'B', 'C'])
  assert.deepEqual(sessionsOf(sessions, '').map(session => session.id), ['C'], '未分组只列零归属会话')
  assert.deepEqual(sessionsOf([{id: 'legacy-room', room: 'default'}], 'default'), [], '旧单值 room 字段不再被拿来当作多选归属')
})

test('看板默认态严格单组，全部组为显式总览；归档、未知旧组、历史未归组分开显示', async () => {
  const entry = await loadClient()
  const payload = clientPayload()
  const defaultText = textOf(boardFrom(entry, {data: payload, tab: 'default'}))
  assert.match(defaultText, /older/)
  assert.equal(defaultText.includes('latest'), false, '默认组视图不混入其他组的消息')
  assert.equal(defaultText.includes('deleted group'), false)
  assert.equal(defaultText.includes('只看当前组'), false, '单值开关已移除')
  assert.match(defaultText, /全部组/, '全部组是显式总览页签')
  assert.match(defaultText, /文档目录：Mailbox\/默认对话组\//)
  assert.match(defaultText, /新建组/)

  const allText = textOf(boardFrom(entry, {data: payload, tab: '__all__'}))
  assert.match(allText, /对话组 1/)
  assert.match(allText, /room-9/)
  assert.match(allText, /旧项目/)
  assert.match(allText, /组已删除/)
  assert.match(allText, /已删除的对话组（room-77）/, '无归档记录的未知旧组保留 id，不冒充当前组')
  assert.match(allText, /历史未归组/)
  assert.match(allText, /latest/)
  assert.ok(allText.indexOf('latest') < allText.indexOf('older'), '跨组分节后总览仍按新数据在上')

  const ungroupedText = textOf(boardFrom(entry, {data: payload, tab: ''}))
  assert.match(ungroupedText, /没有组消息/)
  assert.equal(ungroupedText.includes('older'), false)
  assert.equal(ungroupedText.includes('latest'), false)
})

test('初始 useState 为默认单组视图且没有 onlyActiveTab；文档问题、目录与错误均可见', async () => {
  const entry = await loadClient()
  const initialStates = []
  const initialReact = fakeReact()
  initialReact.useState = initial => {
    initialStates.push(initial)
    return [initial, () => {}]
  }
  const initialApi = entry.factory(() => initialReact)
  const initialHarness = harness()
  initialApi.apply(initialHarness.ctx)
  const board = initialHarness.registered.find(row => row.surface === 'sidebar.right.pane.tab').component
  const loadingText = textOf(board())
  assert.match(loadingText, /读取中/)
  assert.deepEqual(initialStates, [null, '', false, 'default', '', null])
  assert.equal(/\bonlyActiveTab\b/.test(await readFile(CLIENT_URL, 'utf8')), false)

  const invalidDefault = clientPayload()
  invalidDefault.rooms[0] = {
    ...invalidDefault.rooms[0],
    docDir: null,
    docIssue: {code: 'invalid-name', message: '组名不能用作文件夹名，请先改名。'},
  }
  const invalidText = textOf(boardFrom(entry, {data: invalidDefault, tab: 'default'}))
  assert.match(invalidText, /请先改名/)
  assert.equal(invalidText.includes('文档目录：'), false, '有文档问题的组不能显示成一个已启用的目录')

  const archivedIssue = clientPayload()
  archivedIssue.archivedRooms[0] = {
    ...archivedIssue.archivedRooms[0],
    docDir: null,
    docIssue: {code: 'duplicate-name', message: '组名与其他组重复，请先改名。'},
  }
  const archivedIssueText = textOf(boardFrom(entry, {data: archivedIssue, tab: 'default'}))
  assert.match(archivedIssueText, /组「旧项目」：组名与其他组重复，请先改名。（已归档）/)

  const goodRoomText = textOf(boardFrom(entry, {data: clientPayload(), tab: 'room-9'}))
  assert.match(goodRoomText, /文档目录：Mailbox\/对话组 1\//)
  assert.match(goodRoomText, /名称修改/)
  assert.match(goodRoomText, /删除本组/)

  const defaultNode = boardFrom(entry, {data: clientPayload(), tab: 'default'})
  assert.equal(nodesOf(defaultNode).some(node => node.type === 'button' && textOf(node) === '删除本组'), false, '默认组不显示删除按钮')
  assert.equal(nodesOf(defaultNode).some(node => node.type === 'button' && textOf(node) === '名称修改'), false, '默认组不显示名称修改按钮')
  const errorText = textOf(boardFrom(entry, {data: clientPayload(), tab: 'default', error: '组名已存在'}))
  assert.match(errorText, /组名已存在/)
})

test('多选成员控件按组发送 addMember/removeMember，移出全部组发送 leaveAll', async () => {
  const entry = await loadClient()
  const payload = clientPayload()
  payload.sessions[0] = {...payload.sessions[0], roomIds: ['default']}
  const node = boardFrom(entry, {data: payload, tab: 'default'})
  const checkboxes = nodesOf(node).filter(child => child.type === 'input' && child.props.type === 'checkbox')
  assert.equal(checkboxes.length, 2, '成员行按 rooms 逐组渲染复选框，而不是单值下拉框')
  assert.deepEqual(checkboxes.map(box => box.props.checked), [true, false])
  assert.equal(nodesOf(node).some(child => child.type === 'select'), false, '不再使用单个组下拉框')

  const calls = []
  const oldFetch = globalThis.fetch
  const oldConfirm = globalThis.window.confirm
  try {
    globalThis.fetch = async (url, init) => {
      calls.push(JSON.parse(init.body))
      return {json: async () => ({...payload, ok: true})}
    }
    globalThis.window.confirm = () => true

    await checkboxes[1].props.onChange({target: {checked: true}})
    assert.deepEqual(calls.at(-1), {action: 'addMember', id: 'A', roomId: 'room-9'})

    await checkboxes[0].props.onChange({target: {checked: false}})
    assert.deepEqual(calls.at(-1), {action: 'removeMember', id: 'A', roomId: 'default'})

    const leaveAll = nodesOf(node).find(child => child.type === 'button' && textOf(child).includes('移出全部组'))
    assert.ok(leaveAll, '每个会话行都有明确的移出全部组按钮')
    leaveAll.props.onClick()
    await Promise.resolve()
    assert.deepEqual(calls.at(-1), {action: 'leaveAll', id: 'A'})
    assert.equal(calls.some(call => call.action === 'assign' || call.action === 'join' || call.action === 'leave'), false, '不再发送旧的单值动作')
  } finally {
    globalThis.fetch = oldFetch
    globalThis.window.confirm = oldConfirm
  }
})

test('改名与删除发送 renameRoom/deleteRoom；名称原样交给服务端校验', async () => {
  const entry = await loadClient()
  const payload = clientPayload()
  const node = boardFrom(entry, {data: payload, tab: 'room-9'})
  const rename = nodesOf(node).find(child => child.type === 'button' && textOf(child) === '名称修改')
  const remove = nodesOf(node).find(child => child.type === 'button' && textOf(child) === '删除本组')
  assert.ok(rename, '具体组 Toolbar 有改名按钮')
  assert.ok(remove, '非默认组有删除本组按钮')

  const calls = []
  const oldFetch = globalThis.fetch
  const oldPrompt = globalThis.window.prompt
  const oldConfirm = globalThis.window.confirm
  try {
    globalThis.fetch = async (url, init) => {
      calls.push(JSON.parse(init.body))
      return {json: async () => ({...payload, ok: true})}
    }
    globalThis.window.prompt = () => '  新名称  '
    await rename.props.onClick()
    assert.deepEqual(calls.at(-1), {action: 'renameRoom', id: 'room-9', name: '  新名称  '})

    globalThis.window.confirm = () => true
    await remove.props.onClick()
    assert.deepEqual(calls.at(-1), {action: 'deleteRoom', id: 'room-9'})
  } finally {
    globalThis.fetch = oldFetch
    globalThis.window.prompt = oldPrompt
    globalThis.window.confirm = oldConfirm
  }
})

test('名称修改优先使用新组名称输入框中的草稿，不再要求浏览器 prompt', async () => {
  const entry = await loadClient()
  const api = entry.factory(() => fakeReact())
  assert.equal(typeof api.testables.chooseRenameName, 'function')
  let prompted = false
  const name = api.testables.chooseRenameName(
    {name: '对话组 2'},
    '哈哈',
    () => { prompted = true; return '不应使用' },
  )
  assert.equal(name, '哈哈')
  assert.equal(prompted, false)
})

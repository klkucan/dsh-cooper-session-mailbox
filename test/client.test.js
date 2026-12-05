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
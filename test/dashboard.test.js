import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {apply} from '../index.js';

// Keep every run out of the real mailbox directory.
process.env.DSH_COOPER_MAILBOX_DIR = mkdtempSync(join(tmpdir(), 'mailbox-dashboard-'));

const BOARD = '/dsh-cooper-session-mailbox.board';

/** Minimal host context: live agents, the board route, tools, and lifecycle events. */
function harness() {
  const agents = new Map();
  const routes = new Map();
  const events = new Map();
  const tools = new Map();
  const ctx = {
    agents: {get: id => agents.get(id), list: () => [...agents.values()]},
    commands: {register: () => {}},
    tools: {register: definition => { tools.set(definition.name, definition); }},
    webServer: {register: route => { routes.set(route.path, route); return () => {}; }},
    on: (name, listener) => { events.set(name, listener); },
    effect: run => run(),
  };
  const agent = (id, origin = 'user') => {
    const inbox = [];
    const handle = {id, name: id, session: {id, header: {origin}}, inbox, followup: message => inbox.push(message)};
    agents.set(id, handle);
    return handle;
  };
  return {ctx, agents, routes, events, tools, agent};
}

/** Drive the board route the way the page's fetch does. */
async function board(route, body) {
  const res = {
    statusCode: 200,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(text) { this.body = text; },
  };
  const req = body === undefined
    ? {method: 'GET'}
    : {method: 'POST', async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); }};
  await route.handler(req, res);
  return {status: res.statusCode, body: JSON.parse(res.body)};
}

const send = (tools, agent, args) => tools.get('mailbox_send').execute(args, {agent, signal: new AbortController().signal});

test('在线顶层 Session 默认进入默认对话组，子 Agent 不出现', async () => {
  const host = harness();
  host.agent('A');
  host.agent('B');
  host.agent('C', 'subagent');
  apply(host.ctx);

  const {status, body} = await board(host.routes.get(BOARD));
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.deepEqual(body.sessions.map(s => s.id), ['A', 'B']);
  assert.ok(body.sessions.every(s => s.room === 'default'));
  assert.deepEqual(body.rooms.map(r => [r.id, r.members]), [['default', ['A', 'B']]]);
});

test('不同对话组互不可达，同组可互发且支持群发', async () => {
  const host = harness();
  const a = host.agent('A');
  const b = host.agent('B');
  const c = host.agent('C');
  const d = host.agent('D');
  apply(host.ctx);
  const route = host.routes.get(BOARD);

  const ab = (await board(route, {action: 'createRoom', name: 'AB', assign: 'A'})).body.rooms.find(r => r.name === 'AB').id;
  await board(route, {action: 'assign', id: 'B', roomId: ab});
  const cd = (await board(route, {action: 'createRoom', name: 'CD', assign: 'C'})).body.rooms.find(r => r.name === 'CD').id;
  await board(route, {action: 'assign', id: 'D', roomId: cd});

  await assert.rejects(send(host.tools, a, {to: 'C', text: 'cross group'}), /is in this conversation group/);
  assert.equal(c.inbox.length, 0);

  const paired = JSON.parse(await send(host.tools, a, {to: 'B', text: 'pair only'}));
  assert.equal(paired.status, 'submitted');
  assert.equal(b.inbox.length, 1);

  const group = JSON.parse(await send(host.tools, a, {text: 'whole group'}));
  assert.equal(group.recipients, 1);
  assert.equal(b.inbox.length, 2);
  assert.equal(c.inbox.length, 0);
  assert.equal(d.inbox.length, 0);
});

test('未分组不能发言，删除对话组会把成员移回未分组', async () => {
  const host = harness();
  const a = host.agent('A');
  host.agent('B');
  apply(host.ctx);
  const route = host.routes.get(BOARD);

  const room = (await board(route, {action: 'createRoom', name: 'AB', assign: 'A'})).body.rooms.find(r => r.name === 'AB').id;
  await board(route, {action: 'assign', id: 'B', roomId: room});

  await board(route, {action: 'assign', id: 'A', roomId: null});
  await assert.rejects(send(host.tools, a, {text: 'nobody'}), /not in a conversation group/);

  const removed = await board(route, {action: 'deleteRoom', id: room});
  assert.equal(removed.status, 200);
  const rows = (await board(route)).body.sessions;
  assert.equal(rows.find(s => s.id === 'B').room, null);
  assert.equal(rows.find(s => s.id === 'A').room, null);

  const bad = await board(route, {action: 'deleteRoom', id: 'default'});
  assert.equal(bad.status, 400);
});
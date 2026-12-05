import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {apply} from '../index.js';

const BOARD = '/dsh-cooper-session-mailbox.board';

/** Fresh host context rooted at `dir`; a second call simulates a DSH restart. */
function boot(dir, ids) {
  process.env.DSH_COOPER_MAILBOX_DIR = dir;
  const agents = new Map();
  const routes = new Map();
  const ctx = {
    agents: {get: id => agents.get(id), list: () => [...agents.values()]},
    commands: {register: () => {}},
    tools: {register: () => {}},
    webServer: {register: route => { routes.set(route.path, route); return () => {}; }},
    on: () => {},
    effect: run => run(),
  };
  for (const id of ids) {
    agents.set(id, {id, name: id, session: {id, header: {origin: 'user'}}, inbox: [], followup: () => {}});
  }
  apply(ctx);
  return routes.get(BOARD);
}

async function board(route, body) {
  const res = {statusCode: 200, headers: {}, setHeader() {}, end(text) { this.body = text; }};
  const req = body === undefined
    ? {method: 'GET'}
    : {method: 'POST', async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); }};
  await route.handler(req, res);
  return JSON.parse(res.body);
}

test('对话组与成员归属在重启后恢复', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-groups-'));
  const ids = ['A', 'B', 'C', 'D'];

  let route = boot(dir, ids);
  const ab = (await board(route, {action: 'createRoom', name: 'AB', assign: 'A'})).rooms.find(r => r.name === 'AB').id;
  await board(route, {action: 'assign', id: 'B', roomId: ab});
  const cd = (await board(route, {action: 'createRoom', name: 'CD', assign: 'C'})).rooms.find(r => r.name === 'CD').id;
  await board(route, {action: 'assign', id: 'D', roomId: cd});
  await board(route, {action: 'assign', id: 'B', roomId: null});

  // Restart: same mailbox directory, brand-new plugin instance.
  route = boot(dir, ids);
  const after = await board(route);
  const roomOf = Object.fromEntries(after.sessions.map(s => [s.id, s.room]));
  assert.equal(roomOf.A, ab, 'A 的分组应恢复');
  assert.equal(roomOf.B, null, '未分组应保持未分组');
  assert.equal(roomOf.C, cd, 'C 的分组应恢复');
  assert.equal(roomOf.D, cd, 'D 的分组应恢复');
  assert.deepEqual(after.rooms.map(r => r.name).sort(), ['AB', 'CD', '默认对话组'].sort());
});

test('删除后重建对话组复用最小可用编号', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-relabel-'));
  const route = boot(dir, ['A']);

  const first = await board(route, {action: 'createRoom'});
  const created1 = first.rooms.find(r => r.id !== 'default');
  assert.equal(created1.name, '对话组 1');

  await board(route, {action: 'deleteRoom', id: created1.id});
  const second = await board(route, {action: 'createRoom'});
  const rooms = second.rooms.filter(r => r.id !== 'default');
  assert.equal(rooms.length, 1);
  assert.equal(rooms[0].name, '对话组 1', '编号应复用最小空闲值，而不是继续增长');
  assert.notEqual(rooms[0].id, created1.id, '内部 id 不复用，避免旧引用指向新组');
});

test('删除对话组会持久化，重启后不再出现', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-delete-'));
  const ids = ['A', 'B'];

  let route = boot(dir, ids);
  const ab = (await board(route, {action: 'createRoom', name: 'AB', assign: 'A'})).rooms.find(r => r.name === 'AB').id;
  await board(route, {action: 'assign', id: 'B', roomId: ab});
  assert.equal((await board(route, {action: 'deleteRoom', id: ab})).ok, true);

  route = boot(dir, ids);
  const after = await board(route);
  assert.equal(after.rooms.some(r => r.id === ab), false, '删除的组不应被恢复');
  assert.ok(after.sessions.every(s => s.room === null), '成员回到未分组');
});
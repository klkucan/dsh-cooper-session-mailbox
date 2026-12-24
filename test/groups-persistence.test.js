import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {apply} from '../index.js';

const BOARD = '/dsh-cooper-session-mailbox.board';

/** Fresh host context rooted at `dir`; a second call simulates a DSH restart. */
function boot(dir, ids) {
  process.env.DSH_COOPER_MAILBOX_DIR = dir;
  const agents = new Map();
  const routes = new Map();
  const tools = new Map();
  const ctx = {
    agents: {get: id => agents.get(id), list: () => [...agents.values()]},
    commands: {register: () => {}},
    tools: {register: definition => { tools.set(definition.name, definition); }},
    webServer: {register: route => { routes.set(route.path, route); return () => {}; }},
    on: () => {},
    effect: run => run(),
  };
  for (const id of ids) {
    agents.set(id, {id, name: id, session: {id, header: {origin: 'user'}}, inbox: [], followup: () => {}});
  }
  apply(ctx);
  return {route: routes.get(BOARD), agents, tools};
}

async function board(route, body) {
  const res = {statusCode: 200, headers: {}, setHeader() {}, end(text) { this.body = text; }};
  const req = body === undefined
    ? {method: 'GET'}
    : {method: 'POST', async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); }};
  await route.handler(req, res);
  return {status: res.statusCode, body: JSON.parse(res.body)};
}

const sessionOf = (body, id) => body.sessions.find(session => session.id === id);
const roomOf = (body, id) => body.rooms.find(room => room.id === id);
const sorted = values => [...values].sort();
const groupsFile = dir => join(dir, 'groups.json');

async function send(api, id, args) {
  return JSON.parse(await api.tools.get('mailbox_send').execute(args, {
    agent: api.agents.get(id), signal: new AbortController().signal,
  }));
}

test('多组成员归属在重启后恢复，显式离开默认组后不会自动加回', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-groups-'));
  const ids = ['A', 'B', 'C', 'D'];
  let api = boot(dir, ids);

  let res = await board(api.route, {action: 'createRoom', name: 'AB', assign: 'A'});
  const ab = res.body.rooms.find(room => room.name === 'AB').id;
  res = await board(api.route, {action: 'addMember', id: 'B', roomId: ab});
  assert.equal(res.status, 200);
  res = await board(api.route, {action: 'createRoom', name: 'CD', assign: 'C'});
  const cd = res.body.rooms.find(room => room.name === 'CD').id;
  res = await board(api.route, {action: 'addMember', id: 'D', roomId: cd});
  assert.equal(res.status, 200);
  res = await board(api.route, {action: 'addMember', id: 'B', roomId: cd});
  assert.equal(res.status, 200);
  res = await board(api.route, {action: 'leaveAll', id: 'D'});
  assert.equal(res.status, 200);
  res = await board(api.route, {action: 'removeMember', id: 'A', roomId: 'default'});
  assert.equal(res.status, 200);

  // Restart: same mailbox directory, brand-new plugin instance.
  api = boot(dir, ids);
  const after = (await board(api.route)).body;
  assert.deepEqual(sessionOf(after, 'A').roomIds, [ab], 'A 离开默认组后只保留 AB');
  assert.deepEqual(sessionOf(after, 'B').roomIds, ['default', ab, cd], 'B 的重叠归属应原样恢复');
  assert.deepEqual(sessionOf(after, 'C').roomIds, ['default', cd]);
  assert.deepEqual(sessionOf(after, 'D').roomIds, [], '显式空数组是未分组，不在启动时重新加入默认组');
  assert.deepEqual(sorted(roomOf(after, ab).members), ['A', 'B']);
  assert.deepEqual(sorted(roomOf(after, cd).members), ['B', 'C']);
  assert.equal(roomOf(after, 'default').members.includes('A'), false);
  assert.equal(roomOf(after, 'default').members.includes('D'), false);
});

test('v1 groups.json 自动迁移并落盘：保留名称/id/成员顺序、重复和非法名称、缺失默认组', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-v1-'));
  const v1 = {
    version: 1,
    seq: 4,
    rooms: [
      {id: 'room-1', name: 'Same'},
      {id: 'room-2', name: 'same'},
      {id: 'room-3', name: 'bad/name'},
      {id: 'room-4', name: 'Alpha'},
    ],
    assignments: {A: 'room-1', H: 'room-1', B: 'room-2', C: 'room-3', Gone: 'room-99'},
    ungrouped: ['D', 'E', 'D'],
  };
  writeFileSync(groupsFile(dir), JSON.stringify(v1, null, 2), 'utf8');

  let api = boot(dir, ['A', 'B', 'C', 'D', 'E', 'F', 'H']);
  let res = await board(api.route);
  const body = res.body;

  assert.deepEqual(body.rooms.map(room => room.id), ['default', 'room-1', 'room-2', 'room-3', 'room-4']);
  assert.deepEqual(body.rooms.slice(1).map(room => room.name), ['Same', 'same', 'bad/name', 'Alpha']);
  assert.equal(body.rooms[0].name, '默认对话组');
  assert.deepEqual(sorted(body.rooms[0].members), ['F'], '缺失默认组会被补出，新会话仍自动加入');
  assert.deepEqual(sorted(body.rooms[1].members), ['A', 'H']);
  assert.deepEqual(body.rooms[2].members, ['B']);
  assert.deepEqual(body.rooms[3].members, ['C']);
  assert.equal(body.rooms[4].docDir, 'Mailbox/Alpha/');
  assert.deepEqual(body.rooms[1].docIssue === null, false);
  assert.equal(body.rooms[1].docIssue.code, 'duplicate-name');
  assert.equal(body.rooms[2].docIssue.code, 'duplicate-name');
  assert.equal(body.rooms[3].docIssue.code, 'invalid-name');
  assert.equal(body.rooms[1].docDir, null);
  assert.match(body.rooms[1].docIssue.message, /请先改名/);
  assert.equal(body.rooms[4].docIssue, null);
  assert.deepEqual(sorted(roomOf(body, 'default').members), ['F']);
  assert.deepEqual(sessionOf(body, 'A').roomIds, ['room-1']);
  assert.deepEqual(sessionOf(body, 'H').roomIds, ['room-1']);
  assert.deepEqual(sessionOf(body, 'B').roomIds, ['room-2']);
  assert.deepEqual(sessionOf(body, 'C').roomIds, ['room-3']);
  assert.deepEqual(sessionOf(body, 'D').roomIds, []);
  assert.deepEqual(sessionOf(body, 'E').roomIds, []);
  assert.deepEqual(sessionOf(body, 'F').roomIds, ['default']);

  const saved = JSON.parse(readFileSync(groupsFile(dir), 'utf8'));
  assert.equal(saved.version, 2);
  assert.equal(saved.seq, 4);
  assert.deepEqual(saved.rooms[0].nameHistory, ['默认对话组']);
  assert.deepEqual(saved.rooms[1].nameHistory, ['Same']);
  assert.deepEqual(saved.memberships.A, ['room-1']);
  assert.deepEqual(saved.memberships.B, ['room-2']);
  assert.deepEqual(saved.memberships.C, ['room-3']);
  assert.deepEqual(saved.memberships.D, []);
  assert.deepEqual(saved.memberships.E, [], 'ungrouped 重复项去重仍保留显式空数组');
  assert.deepEqual(saved.memberships.F, ['default']);
  assert.deepEqual(saved.memberships.Gone, [], '指向 v1 已删除组的 assignment 不制造幽灵成员');
  assert.equal(saved.rooms.some(room => room.id === 'default' && room.deletedAt), false);

  // v1 路由：A 与 H 都在 room-1，直发仍自动取唯一共有组；A 与 B 不在同一组仍不可达。
  const sent = await send(api, 'A', {to: 'H', text: 'legacy route'});
  assert.equal(sent.room, 'room-1');
  assert.equal(sent.roomName, 'Same');
  const afterSend = (await board(api.route)).body;
  assert.equal(afterSend.messages.find(message => message.summary === 'legacy route').room, 'room-1');
  await assert.rejects(
    send(api, 'A', {to: 'B', text: 'not shared'}),
    /No session named or identified as "B" is in any of your live conversation groups/,
  );

  // 再次启动：文件已经是规范 v2，不再重写（mtime 不变）。
  const stamp = statSync(groupsFile(dir)).mtimeMs;
  await delay(25);
  api = boot(dir, ['A', 'B', 'C', 'D', 'E', 'F', 'H']);
  const again = (await board(api.route)).body;
  assert.deepEqual(again.rooms, afterSend.rooms);
  assert.deepEqual(again.sessions, afterSend.sessions);
  assert.equal(statSync(groupsFile(dir)).mtimeMs, stamp, '规范化幂等，不重复写盘');
});

test('v1 中已存在的默认组自定义名称与归属保留，不被默认名称覆盖', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-v1-default-'));
  const v1 = {
    version: 1,
    rooms: [{id: 'default', name: '团队默认'}, {id: 'room-1', name: '技术组'}],
    assignments: {A: 'default', B: 'room-1'},
    ungrouped: [],
  };
  writeFileSync(groupsFile(dir), JSON.stringify(v1), 'utf8');
  const api = boot(dir, ['A', 'B']);
  const {body} = await board(api.route);
  assert.equal(body.rooms[0].id, 'default');
  assert.equal(body.rooms[0].name, '团队默认');
  assert.equal(body.rooms[0].docDir, 'Mailbox/团队默认/');
  assert.deepEqual(body.rooms[0].members, ['A']);
  assert.deepEqual(body.rooms[1].members, ['B']);
  const saved = JSON.parse(readFileSync(groupsFile(dir), 'utf8'));
  assert.deepEqual(saved.rooms[0].nameHistory, ['团队默认']);
});

test('v2 载入会清理失效成员/归档 id/重复值并保存；seq 不复用已归档 id', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-v2-'));
  const raw = {
    version: 2,
    seq: 1,
    rooms: [
      {id: 'default', name: '默认对话组', nameHistory: ['旧默认'], docRoots: ['C:/workspace', 'C:/workspace']},
      {id: 'room-2', name: '研发', nameHistory: [], docRoots: []},
      {id: 'room-3', name: '旧组', nameHistory: ['旧名', '旧组'], docRoots: [], deletedAt: '2026-01-01T00:00:00.000Z'},
    ],
    memberships: {
      A: ['room-2', 'default', 'room-2', 'room-3', 'unknown'],
      B: ['room-3'],
      C: [],
      E: ['default'],
      Offline: ['room-2'],
    },
  };
  writeFileSync(groupsFile(dir), JSON.stringify(raw), 'utf8');
  let api = boot(dir, ['A', 'B', 'C', 'E']);
  let {body} = await board(api.route);
  assert.deepEqual(body.rooms.map(room => room.id), ['default', 'room-2']);
  assert.equal(body.archivedRooms.length, 1);
  assert.equal(body.archivedRooms[0].id, 'room-3');
  assert.equal(body.archivedRooms[0].name, '旧组');
  assert.equal(body.archivedRooms[0].docDir, 'Mailbox/旧组/');
  assert.deepEqual(body.rooms[0].members, ['A', 'E']);
  assert.deepEqual(body.rooms[1].members, ['A', 'Offline']);
  assert.deepEqual(sessionOf(body, 'A').roomIds, ['room-2', 'default']);
  assert.deepEqual(sessionOf(body, 'B').roomIds, [], '只有归档组归属的会话成为未分组');
  assert.deepEqual(sessionOf(body, 'C').roomIds, []);
  assert.deepEqual(sessionOf(body, 'E').roomIds, ['default']);

  assert.equal(body.rooms[0].docDir, 'Mailbox/默认对话组/');
  assert.equal(body.rooms[0].docIssue, null);
  const saved = JSON.parse(readFileSync(groupsFile(dir), 'utf8'));
  assert.equal(saved.version, 2);
  assert.equal(saved.seq, 3);
  assert.deepEqual(saved.rooms[0].docRoots, ['C:/workspace']);
  assert.deepEqual(saved.rooms[0].nameHistory, ['旧默认', '默认对话组']);
  assert.deepEqual(saved.rooms[0].docRoots, ['C:/workspace']);
  assert.deepEqual(saved.memberships.A, ['room-2', 'default']);
  assert.deepEqual(saved.memberships.B, []);
  assert.deepEqual(saved.memberships.C, []);
  assert.deepEqual(saved.memberships.Offline, ['room-2']);

  let res = await board(api.route, {action: 'createRoom', name: '旧组'});
  assert.equal(res.status, 400, '归档名称仍被占用');
  res = await board(api.route, {action: 'createRoom'});
  assert.equal(res.status, 200);
  const created = res.body.rooms.find(room => room.id !== 'default' && room.id !== 'room-2');
  assert.equal(created.id, 'room-4', 'seq 至少推进到已归档的 room-3 之后');
  assert.equal(created.name, '对话组 1');

  const stamp = statSync(groupsFile(dir)).mtimeMs;
  await delay(25);
  api = boot(dir, ['A', 'B', 'C', 'E']);
  await board(api.route);
  assert.equal(statSync(groupsFile(dir)).mtimeMs, stamp, '已是规范 v2 时不重复写盘');
});

test('组操作保存失败时不留下内存/磁盘半状态；恢复写盘后同一操作可成功', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-savefail-'));
  const api = boot(dir, ['A']);
  let res = await board(api.route, {action: 'createRoom', name: 'Beta', assign: 'A'});
  assert.equal(res.status, 200);
  const beta = res.body.rooms.find(room => room.name === 'Beta').id;
  const before = (await board(api.route)).body;

  const blocker = join(dir, 'groups.json.tmp');
  mkdirSync(blocker);
  try {
    res = await board(api.route, {action: 'createRoom', name: 'Blocked'});
    assert.equal(res.status, 400);
    assert.equal(res.body.ok, false);
    const afterFail = (await board(api.route)).body;
    assert.deepEqual(afterFail.rooms, before.rooms, '创建失败不留下内存中的新组');
    assert.deepEqual(afterFail.sessions, before.sessions);
    assert.equal(afterFail.rooms.some(room => room.name === 'Blocked'), false);
    assert.equal(JSON.parse(readFileSync(groupsFile(dir), 'utf8')).rooms.some(room => room.name === 'Blocked'), false);

    res = await board(api.route, {action: 'renameRoom', id: beta, name: 'Gamma'});
    assert.equal(res.status, 400);
    const afterRenameFail = (await board(api.route)).body;
    assert.equal(roomOf(afterRenameFail, beta).name, 'Beta');
    assert.deepEqual(roomOf(afterRenameFail, beta).members, ['A']);

    res = await board(api.route, {action: 'addMember', id: 'B', roomId: beta});
    assert.equal(res.status, 400);
    const afterAddFail = (await board(api.route)).body;
    assert.equal(roomOf(afterAddFail, beta).members.includes('B'), false);
    assert.equal(afterAddFail.sessions.some(session => session.id === 'B'), false);
  } finally {
    rmSync(blocker, {recursive: true, force: true});
  }

  res = await board(api.route, {action: 'renameRoom', id: beta, name: 'Gamma'});
  assert.equal(res.status, 200);
  assert.equal(roomOf(res.body, beta).name, 'Gamma');
  res = await board(api.route, {action: 'createRoom', name: 'After'});
  assert.equal(res.status, 200);
  assert.ok(res.body.rooms.some(room => room.name === 'After'));
});

test('v1 迁移写盘失败时不暴露半迁移状态；解除阻塞后重启可从原 v1 重试', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-migfail-'));
  const v1 = {
    version: 1,
    seq: 1,
    rooms: [{id: 'room-1', name: 'Legacy'}],
    assignments: {A: 'room-1'},
    ungrouped: [],
  };
  const file = groupsFile(dir);
  writeFileSync(file, JSON.stringify(v1), 'utf8');
  const blocker = join(dir, 'groups.json.tmp');
  mkdirSync(blocker);

  let api;
  try {
    api = boot(dir, ['A']);
    const failed = (await board(api.route)).body;
    assert.deepEqual(failed.rooms.map(room => room.id), ['default'], '写盘失败后停留在迁移前内存状态，不启用半迁移的组');
    assert.deepEqual(sessionOf(failed, 'A').roomIds, []);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, 1, '原 v1 文件保持原样，供重启重试');
  } finally {
    rmSync(blocker, {recursive: true, force: true});
  }

  api = boot(dir, ['A']);
  const migrated = (await board(api.route)).body;
  assert.equal(migrated.rooms.some(room => room.name === 'Legacy'), true);
  assert.deepEqual(sessionOf(migrated, 'A').roomIds, ['room-1']);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, 2);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readdirSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {apply} from '../index.js';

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

/** A fresh temp mailbox plus a freshly-applied plugin instance. */
function fresh(ids = [], subagents = []) {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-dashboard-'));
  process.env.DSH_COOPER_MAILBOX_DIR = dir;
  const host = harness();
  for (const id of ids) host.agent(id);
  for (const id of subagents) host.agent(id, 'subagent');
  apply(host.ctx);
  return {...host, dir, route: host.routes.get(BOARD)};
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

function sendRaw(host, id, args) {
  return host.tools.get('mailbox_send').execute(args, {agent: host.agents.get(id), signal: new AbortController().signal});
}
async function send(host, id, args) {
  return JSON.parse(await sendRaw(host, id, args));
}
const roomOf = (body, name) => body.rooms.find(room => room.name === name);
const sessionOf = (body, id) => body.sessions.find(session => session.id === id);
const sorted = values => [...values].sort();

test('在线顶层 Session 默认进入默认对话组，看板返回多归属与文档派生字段', async () => {
  const host = fresh(['A', 'B'], ['C']);
  const {status, body} = await board(host.route);
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.deepEqual(body.sessions.map(s => s.id), ['A', 'B']);
  for (const session of body.sessions) {
    assert.deepEqual(session.roomIds, ['default']);
    assert.equal(session.member, true);
    assert.equal('room' in session, false, '单值 room 字段已移除');
    assert.equal('roomName' in session, false);
  }
  assert.equal(body.rooms.length, 1);
  const [defaultRoom] = body.rooms;
  assert.equal(defaultRoom.id, 'default');
  assert.equal(defaultRoom.name, '默认对话组');
  assert.deepEqual(sorted(defaultRoom.members), ['A', 'B']);
  assert.equal(defaultRoom.docDir, 'Mailbox/默认对话组/');
  assert.equal(defaultRoom.docIssue, null);
  assert.deepEqual(body.archivedRooms, []);
});

test('成员多选：addMember 只加、removeMember 只删、leaveAll 才清空；旧单值动作停用', async () => {
  const host = fresh(['A', 'B', 'C']);
  const {route} = host;

  let res = await board(route, {action: 'createRoom', name: 'AB', assign: 'A'});
  assert.equal(res.status, 200);
  const ab = roomOf(res.body, 'AB');
  assert.equal(ab.id, 'room-1');
  assert.deepEqual(ab.members, ['A']);
  assert.deepEqual(sessionOf(res.body, 'A').roomIds, ['default', ab.id], 'createRoom.assign 只加新组，不移除默认组');

  res = await board(route, {action: 'addMember', id: 'B', roomId: ab.id});
  assert.equal(res.status, 200);
  assert.deepEqual(sorted(roomOf(res.body, 'AB').members), ['A', 'B']);
  assert.deepEqual(sessionOf(res.body, 'B').roomIds, ['default', ab.id]);

  res = await board(route, {action: 'addMember', id: 'B', roomId: ab.id});
  assert.equal(res.status, 200);
  assert.deepEqual(sessionOf(res.body, 'B').roomIds, ['default', ab.id], '重复加入幂等');

  res = await board(route, {action: 'createRoom', name: 'BC', assign: 'B'});
  const bc = roomOf(res.body, 'BC');
  assert.equal(res.status, 200);
  assert.deepEqual(sessionOf(res.body, 'B').roomIds, ['default', ab.id, bc.id]);
  assert.equal(sessionOf(res.body, 'A').roomIds.includes(bc.id), false);
  assert.equal(roomOf(res.body, 'BC').members.includes('A'), false);

  res = await board(route, {action: 'addMember', id: 'Z-offline', roomId: ab.id});
  assert.equal(res.status, 200);
  assert.ok(roomOf(res.body, 'AB').members.includes('Z-offline'), '允许保存离线成员 id');
  assert.equal(res.body.sessions.some(s => s.id === 'Z-offline'), false);

  const beforeOld = await board(route);
  for (const action of ['assign', 'join', 'leave']) {
    const old = await board(route, {action, id: 'B', roomId: ab.id});
    assert.equal(old.status, 400);
    assert.equal(old.body.ok, false);
    assert.match(old.body.error, /addMember.*removeMember.*leaveAll/);
  }
  const unknown = await board(route, {action: 'not-an-action'});
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.ok, false);
  const untouched = await board(route);
  assert.deepEqual(untouched.body.rooms, beforeOld.body.rooms);
  assert.deepEqual(untouched.body.sessions, beforeOld.body.sessions);

  res = await board(route, {action: 'removeMember', id: 'B', roomId: ab.id});
  assert.equal(res.status, 200);
  assert.deepEqual(sessionOf(res.body, 'B').roomIds, ['default', bc.id], '只移除 AB，保留其他归属');
  assert.deepEqual(sorted(roomOf(res.body, 'AB').members), ['A', 'Z-offline']);
  assert.ok(roomOf(res.body, 'BC').members.includes('B'));

  res = await board(route, {action: 'removeMember', id: 'C', roomId: 'default'});
  assert.deepEqual(sessionOf(res.body, 'C').roomIds, []);
  assert.equal(sessionOf(res.body, 'C').member, false);
  assert.equal(roomOf(res.body, '默认对话组') ?? res.body.rooms[0], res.body.rooms[0]);
  assert.equal(res.body.rooms[0].members.includes('C'), false);

  res = await board(route, {action: 'addMember', id: 'C', roomId: bc.id});
  assert.deepEqual(sessionOf(res.body, 'C').roomIds, [bc.id], '显式空数组不会在 addMember 时自动补回默认组');

  res = await board(route, {action: 'leaveAll', id: 'B'});
  assert.equal(res.status, 200);
  assert.deepEqual(sessionOf(res.body, 'B').roomIds, []);
  assert.equal(sessionOf(res.body, 'B').member, false);
  assert.equal(roomOf(res.body, 'AB').members.includes('B'), false);
  assert.equal(roomOf(res.body, 'BC').members.includes('B'), false);
  assert.equal(sessionOf(res.body, 'A').roomIds.includes(ab.id), true, '其他会话不受影响');

  res = await board(route, {action: 'leaveAll', id: 'B'});
  assert.equal(res.status, 200);
  assert.deepEqual(sessionOf(res.body, 'B').roomIds, []);

  const missingRoom = await board(route, {action: 'addMember', id: 'A', roomId: 'room-999'});
  assert.equal(missingRoom.status, 400);
  const missingFields = await board(route, {action: 'addMember', id: 'A'});
  assert.equal(missingFields.status, 400);
});

test('组名：自动命名、trim/大小写唯一、非法拒绝、默认组不可改名、删除归档并保留历史', async () => {
  const host = fresh(['A', 'B']);
  const {route} = host;

  let res = await board(route, {action: 'createRoom', name: '   '});
  assert.equal(res.status, 200);
  const auto1 = res.body.rooms.find(room => room.id !== 'default');
  assert.equal(auto1.name, '对话组 1');
  assert.equal(auto1.id, 'room-1');

  res = await board(route, {action: 'createRoom', name: '  发布团队  '});
  const team = roomOf(res.body, '发布团队');
  assert.equal(res.status, 200);
  assert.equal(team.id, 'room-2');
  assert.equal(team.name, '发布团队');
  assert.equal(team.docDir, 'Mailbox/发布团队/');
  assert.equal(team.docIssue, null);

  for (const name of ['发布团队', ' 发布团队 ']) {
    const duplicate = await board(route, {action: 'createRoom', name});
    assert.equal(duplicate.status, 400);
    assert.match(duplicate.body.error, /重复/);
  }
  for (const name of ['bad/name', 'CON', 'x'.repeat(41), 'name.', 'bad\u0001name']) {
    const bad = await board(route, {action: 'createRoom', name});
    assert.equal(bad.status, 400, `${JSON.stringify(name)} 应被拒绝`);
    assert.ok(bad.body.error && bad.body.error.length > 0);
  }

  res = await board(route, {action: 'addMember', id: 'A', roomId: team.id});
  assert.deepEqual(sessionOf(res.body, 'A').roomIds, ['default', team.id]);

  res = await board(route, {action: 'renameRoom', id: team.id, name: '  Release Team  '});
  assert.equal(res.status, 200);
  const renamed = res.body.rooms.find(room => room.id === team.id);
  assert.equal(renamed.name, 'Release Team');
  assert.equal(renamed.docDir, 'Mailbox/Release Team/');
  assert.deepEqual(renamed.members, ['A']);
  assert.equal(sessionOf(res.body, 'A').roomIds.includes(team.id), true);

  const conflictRename = await board(route, {action: 'renameRoom', id: team.id, name: '对话组 1'});
  assert.equal(conflictRename.status, 400);
  assert.match(conflictRename.body.error, /重复/);
  const isEmptyRename = await board(route, {action: 'renameRoom', id: team.id, name: '   '});
  assert.equal(isEmptyRename.status, 400);
  assert.equal(roomOf((await board(route)).body, 'Release Team').id, team.id, '失败改名保持旧名');

  res = await board(route, {action: 'renameRoom', id: 'default', name: '团队默认'});
  assert.equal(res.status, 400);
  assert.match(res.body.error, /默认对话组不能改名/);
  const afterDefaultRename = (await board(route)).body;
  assert.equal(afterDefaultRename.rooms[0].id, 'default');
  assert.equal(afterDefaultRename.rooms[0].name, '默认对话组');
  assert.equal(afterDefaultRename.rooms[0].docDir, 'Mailbox/默认对话组/');
  assert.ok(afterDefaultRename.sessions.every(session => session.roomIds.includes('default')));
  const reuseDefaultName = await board(route, {action: 'createRoom', name: ' 默认对话组 '});
  assert.equal(reuseDefaultName.status, 400);
  assert.match(reuseDefaultName.body.error, /重复/);

  await board(route, {action: 'addMember', id: 'A', roomId: auto1.id});
  await board(route, {action: 'addMember', id: 'B', roomId: auto1.id});
  const sent = await send(host, 'A', {to: 'B', group: auto1.id, text: 'auto group message', kind: 'note'});
  assert.equal(sent.room, auto1.id);
  assert.equal(sent.roomName, '对话组 1');

  res = await board(route, {action: 'deleteRoom', id: auto1.id});
  assert.equal(res.status, 200);
  assert.equal(res.body.rooms.some(room => room.id === auto1.id), false);
  const archived = res.body.archivedRooms.find(room => room.id === auto1.id);
  assert.equal(archived.name, '对话组 1');
  assert.equal(archived.docDir, 'Mailbox/对话组 1/');
  assert.equal(typeof archived.deletedAt, 'string');
  assert.deepEqual(sessionOf(res.body, 'A').roomIds.includes(auto1.id), false);
  assert.deepEqual(sessionOf(res.body, 'B').roomIds, ['default']);
  assert.ok(sessionOf(res.body, 'A').roomIds.includes('default'), '删除只移除该组归属');
  const oldMessage = res.body.messages.find(message => message.summary === 'auto group message');
  assert.equal(oldMessage.room, auto1.id);
  assert.equal(oldMessage.roomName, '对话组 1');
  assert.equal(oldMessage.roomDeleted, true);

  const archivedName = await board(route, {action: 'createRoom', name: '对话组 1'});
  assert.equal(archivedName.status, 400);
  const nextAuto = await board(route, {action: 'createRoom'});
  assert.equal(nextAuto.status, 200);
  assert.equal(nextAuto.body.rooms.find(room => room.id !== 'default' && room.id !== team.id).name, '对话组 2', '自动命名避开已归档组的名称');

  assert.equal((await board(route, {action: 'deleteRoom', id: 'default'})).status, 400);
  assert.equal((await board(route, {action: 'deleteRoom', id: auto1.id})).status, 400);
  assert.equal((await board(route, {action: 'deleteRoom', id: 'room-missing'})).status, 400);
  assert.equal((await board(route, {action: 'renameRoom', id: auto1.id, name: '任何名称'})).status, 400);
});

test('历史消息跟随组：改名校验派生字段，删除后保留最后名称与归档记录，不重复 docDir', async () => {
  const host = fresh(['A', 'B', 'C']);
  const {route, dir} = host;

  let res = await board(route, {action: 'createRoom', name: 'Old Name', assign: 'A'});
  const old = roomOf(res.body, 'Old Name');
  await board(route, {action: 'addMember', id: 'B', roomId: old.id});

  const sent = await send(host, 'A', {to: 'B', group: old.id, text: 'report ready', kind: 'note', ref: 'Mailbox/Old Name/report.md'});
  assert.equal(sent.room, old.id);
  assert.equal(sent.roomName, 'Old Name');
  assert.equal(sent.docDir, 'Mailbox/Old Name/');
  assert.equal(sent.docIssue, null);

  const sentDefault = await send(host, 'A', {to: 'B', group: 'default', text: 'default note'});
  assert.equal(sentDefault.room, 'default');
  assert.equal(sentDefault.roomName, '默认对话组');

  const countBefore = (await board(route)).body.messages.length;
  await assert.rejects(sendRaw(host, 'A', {to: 'C', group: old.id, text: 'not a member'}), /No session named or identified as "C" is in conversation group/);
  assert.equal((await board(route)).body.messages.length, countBefore, '目标不在组内时不写消息');

  let body = (await board(route)).body;
  let message = body.messages.find(item => item.summary === 'report ready');
  assert.equal(message.room, old.id);
  assert.equal(message.roomName, 'Old Name');
  assert.equal(message.roomDeleted, false);
  assert.equal(message.ref, 'Mailbox/Old Name/report.md');
  assert.equal('docDir' in message, false, '看板消息不重复 docDir');
  assert.equal('docIssue' in message, false);
  assert.equal(body.messages.find(item => item.summary === 'default note').roomName, '默认对话组');

  res = await board(route, {action: 'renameRoom', id: old.id, name: '新名称'});
  assert.equal(res.status, 200);
  body = res.body;
  message = body.messages.find(item => item.summary === 'report ready');
  assert.equal(message.room, old.id);
  assert.equal(message.roomName, '新名称');
  assert.equal(message.roomDeleted, false);
  assert.equal(message.ref, 'Mailbox/新名称/report.md');
  assert.equal(message.refOriginal, 'Mailbox/Old Name/report.md');

  const inbox = join(dir, 'inbox');
  const raw = readdirSync(inbox).map(name => JSON.parse(readFileSync(join(inbox, name), 'utf8'))).find(item => item.text === 'report ready');
  assert.equal(raw.ref, 'Mailbox/Old Name/report.md', '组改名不重写已保存消息');
  assert.equal(raw.room, old.id);

  res = await board(route, {action: 'deleteRoom', id: old.id});
  assert.equal(res.status, 200);
  message = res.body.messages.find(item => item.summary === 'report ready');
  assert.equal(message.room, old.id);
  assert.equal(message.roomName, '新名称');
  assert.equal(message.roomDeleted, true);
  assert.equal(message.ref, 'Mailbox/新名称/report.md');
  assert.ok(res.body.archivedRooms.some(room => room.id === old.id && room.name === '新名称' && room.docDir === 'Mailbox/新名称/'));
  assert.equal(sessionOf(res.body, 'A').roomIds.includes(old.id), false);
  assert.equal(sessionOf(res.body, 'A').roomIds.includes('default'), true, '删除组不改变其他组归属');
  await assert.rejects(sendRaw(host, 'A', {to: 'B', group: old.id, text: 'after delete'}), /deleted/);
});

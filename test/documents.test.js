import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {apply} from '../index.js';

const BOARD = '/dsh-cooper-session-mailbox.board';

/** Fresh host context with an optional workingDirectory service and per-session workspace roots. */
function boot(mailDir, roots) {
  process.env.DSH_COOPER_MAILBOX_DIR = mailDir;
  const agents = new Map();
  const routes = new Map();
  const tools = new Map();
  const ctx = {
    agents: {get: id => agents.get(id), list: () => [...agents.values()]},
    commands: {register: () => {}},
    tools: {register: definition => { tools.set(definition.name, definition); }},
    webServer: {register: route => { routes.set(route.path, route); return () => {}; }},
    get: name => name === 'workingDirectory' ? {get: session => roots[session?.id]} : undefined,
    on: () => {},
    effect: run => run(),
  };
  for (const [id, root] of Object.entries(roots)) {
    agents.set(id, {
      id, name: id, session: {id, header: {origin: 'user', cwd: root}}, inbox: [],
      followup: message => agents.get(id).inbox.push(message),
    });
  }
  apply(ctx);
  return {route: routes.get(BOARD), agents, tools, mailDir};
}

async function board(route, body) {
  const res = {statusCode: 200, headers: {}, setHeader() {}, end(text) { this.body = text; }};
  const req = body === undefined
    ? {method: 'GET'}
    : {method: 'POST', async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); }};
  await route.handler(req, res);
  return {status: res.statusCode, body: JSON.parse(res.body)};
}

async function call(api, id, tool, args = {}) {
  return JSON.parse(await api.tools.get(tool).execute(args, {
    agent: api.agents.get(id), signal: new AbortController().signal,
  }));
}

async function enroll(api, ids) {
  for (const id of ids) await call(api, id, 'mailbox_who');
}

async function addToGroup(api, id, roomId) {
  const res = await board(api.route, {action: 'addMember', id, roomId});
  assert.equal(res.status, 200, res.body.error);
}

async function makeGroup(api, name, members = []) {
  const res = await board(api.route, {action: 'createRoom', name, ...(members[0] ? {assign: members[0]} : {})});
  assert.equal(res.status, 200, res.body.error);
  const created = res.body.rooms.find(room => room.name === name);
  assert.ok(created, '新建组应出现在看板 rooms');
  for (const id of members.slice(1)) await addToGroup(api, id, created.id);
  return created.id;
}

function stateOf(mailDir) {
  return JSON.parse(readFileSync(join(mailDir, 'groups.json'), 'utf8'));
}

function roomState(mailDir, roomId) {
  return stateOf(mailDir).rooms.find(room => room.id === roomId);
}

function documentIn(root, directory, filename, content = filename) {
  mkdirSync(join(root, 'Mailbox', directory), {recursive: true});
  writeFileSync(join(root, 'Mailbox', directory, filename), content, 'utf8');
}

const inboxCount = mailDir => readdirSync(join(mailDir, 'inbox')).filter(name => name.endsWith('.json')).length;

test('workingDirectory 被观察为文档根且不预建空目录；改名在多个根移动目录、保留根文档与原历史名', async () => {
  const mailDir = mkdtempSync(join(tmpdir(), 'mailbox-docs-'));
  const rootA = mkdtempSync(join(tmpdir(), 'mailbox-root-a-'));
  const rootB = mkdtempSync(join(tmpdir(), 'mailbox-root-b-'));
  const api = boot(mailDir, {A: rootA, B: rootB});
  await enroll(api, ['A', 'B']);
  // enroll 已观察两个工作区根到默认组，但不会创建任何文档目录。
  assert.deepEqual([...stateOf(mailDir).rooms.find(room => room.id === 'default').docRoots].sort(), [resolve(rootA), resolve(rootB)].sort());
  assert.equal(existsSync(join(rootA, 'Mailbox')), false);
  assert.equal(existsSync(join(rootB, 'Mailbox')), false);

  const id = await makeGroup(api, '文档组', ['A']);
  await addToGroup(api, 'B', id);
  assert.deepEqual([...roomState(mailDir, id).docRoots].sort(), [resolve(rootA), resolve(rootB)].sort());
  assert.equal(existsSync(join(rootA, 'Mailbox')), false, '仅记录根不创建文档目录');

  documentIn(rootA, '文档组', 'a.md');
  documentIn(rootB, '文档组', 'b.md');
  documentIn(rootA, '', 'root-old.md', 'kept in the old root');
  const renamed = await board(api.route, {action: 'renameRoom', id, name: '发布文档'});
  assert.equal(renamed.status, 200, renamed.body.error);

  assert.ok(existsSync(join(rootA, 'Mailbox', '发布文档', 'a.md')));
  assert.ok(existsSync(join(rootB, 'Mailbox', '发布文档', 'b.md')));
  assert.equal(existsSync(join(rootA, 'Mailbox', '文档组')), false);
  assert.equal(existsSync(join(rootB, 'Mailbox', '文档组')), false);
  assert.ok(existsSync(join(rootA, 'Mailbox', 'root-old.md')), 'Mailbox 根下的旧文档不被移动或删除');

  const state = roomState(mailDir, id);
  assert.equal(state.name, '发布文档');
  assert.ok(state.nameHistory.includes('文档组'));
  assert.ok(state.nameHistory.includes('发布文档'));
  assert.deepEqual([...state.docRoots].sort(), [resolve(rootA), resolve(rootB)].sort());
  const who = await call(api, 'B', 'mailbox_who');
  assert.equal(who.groups.find(group => group.id === id).docDir, 'Mailbox/发布文档/');
  assert.equal(renamed.body.rooms.find(room => room.id === id).docDir, 'Mailbox/发布文档/');
});

test('改名先预检所有根：目标冲突不改任何目录或状态；解除冲突后可成功改名', async () => {
  const mailDir = mkdtempSync(join(tmpdir(), 'mailbox-docs-'));
  const rootA = mkdtempSync(join(tmpdir(), 'mailbox-root-a-'));
  const rootB = mkdtempSync(join(tmpdir(), 'mailbox-root-b-'));
  const api = boot(mailDir, {A: rootA, B: rootB});
  await enroll(api, ['A', 'B']);
  const id = await makeGroup(api, '旧名', ['A', 'B']);
  documentIn(rootA, '旧名', 'a.md');
  documentIn(rootB, '旧名', 'b.md');
  documentIn(rootB, '新名', 'existing.md', 'must not be overwritten');

  const before = JSON.stringify(roomState(mailDir, id));
  const blocked = await board(api.route, {action: 'renameRoom', id, name: '新名'});
  assert.equal(blocked.status, 400);
  assert.match(blocked.body.error, /目标已存在/);
  assert.ok(existsSync(join(rootA, 'Mailbox', '旧名', 'a.md')));
  assert.ok(existsSync(join(rootB, 'Mailbox', '旧名', 'b.md')));
  assert.equal(existsSync(join(rootA, 'Mailbox', '新名')), false, '第二个根预检冲突前不得先移动第一个根');
  assert.equal(readFileSync(join(rootB, 'Mailbox', '新名', 'existing.md'), 'utf8'), 'must not be overwritten');
  assert.equal(JSON.stringify(roomState(mailDir, id)), before);

  rmSync(join(rootB, 'Mailbox', '新名'), {recursive: true});
  const retried = await board(api.route, {action: 'renameRoom', id, name: '新名'});
  assert.equal(retried.status, 200, retried.body.error);
  assert.ok(existsSync(join(rootA, 'Mailbox', '新名', 'a.md')));
  assert.ok(existsSync(join(rootB, 'Mailbox', '新名', 'b.md')));
  assert.equal(roomState(mailDir, id).name, '新名');
});

test('目录已改名但 groups.json 保存失败时恢复旧目录和旧组名，随后可重试', async () => {
  const mailDir = mkdtempSync(join(tmpdir(), 'mailbox-docs-'));
  const rootA = mkdtempSync(join(tmpdir(), 'mailbox-root-'));
  const api = boot(mailDir, {A: rootA});
  await enroll(api, ['A']);
  const id = await makeGroup(api, '旧名', ['A']);
  documentIn(rootA, '旧名', 'a.md');
  const staging = join(mailDir, 'groups.json.tmp');
  if (existsSync(staging)) rmSync(staging, {recursive: true, force: true});
  mkdirSync(staging);
  assert.ok(existsSync(join(rootA, 'Mailbox', '旧名', 'a.md')));

  let failed;
  try {
    failed = await board(api.route, {action: 'renameRoom', id, name: '新名'});
  } finally {
    rmSync(staging, {recursive: true, force: true});
  }
  assert.equal(failed.status, 400);
  assert.ok(existsSync(join(rootA, 'Mailbox', '旧名', 'a.md')), '写盘失败后目录应回滚到旧名');
  assert.equal(existsSync(join(rootA, 'Mailbox', '新名')), false);
  assert.equal(roomState(mailDir, id).name, '旧名');
  assert.equal((await board(api.route)).body.rooms.find(room => room.id === id).name, '旧名');

  const retried = await board(api.route, {action: 'renameRoom', id, name: '新名'});
  assert.equal(retried.status, 200, retried.body.error);
  assert.ok(existsSync(join(rootA, 'Mailbox', '新名', 'a.md')));
  assert.equal(roomState(mailDir, id).name, '新名');
});

test('仅大小写变化的改名也能在不区分大小写的文件系统上完成', async () => {
  const mailDir = mkdtempSync(join(tmpdir(), 'mailbox-docs-'));
  const rootA = mkdtempSync(join(tmpdir(), 'mailbox-root-'));
  const api = boot(mailDir, {A: rootA});
  await enroll(api, ['A']);
  const id = await makeGroup(api, 'Docs', ['A']);
  documentIn(rootA, 'Docs', 'a.md');

  const renamed = await board(api.route, {action: 'renameRoom', id, name: 'docs'});
  assert.equal(renamed.status, 200, renamed.body.error);
  assert.ok(readdirSync(join(rootA, 'Mailbox')).includes('docs'), '磁盘目录名应变为新的大小写写法');
  assert.ok(existsSync(join(rootA, 'Mailbox', 'docs', 'a.md')));
  assert.equal(roomState(mailDir, id).name, 'docs');
  assert.ok(!readdirSync(join(rootA, 'Mailbox')).includes('.mailbox-rename-stale'));
});

test('改名后的读取解析旧 Mailbox 引用到当前目录；新 ref 校验、历史名规范化并拒绝根目录/别组', async () => {
  const mailDir = mkdtempSync(join(tmpdir(), 'mailbox-docs-'));
  const rootA = mkdtempSync(join(tmpdir(), 'mailbox-root-'));
  const rootB = mkdtempSync(join(tmpdir(), 'mailbox-root-b-'));
  const api = boot(mailDir, {A: rootA, B: rootB});
  await enroll(api, ['A', 'B']);
  const id = await makeGroup(api, '旧名', ['A', 'B']);
  documentIn(rootA, '旧名', 'round-1.md');

  const first = await call(api, 'A', 'mailbox_send', {group: '旧名', to: 'B', text: 'phase 1', ref: 'Mailbox/旧名/round-1.md'});
  assert.equal(first.room, id);
  let stored = await call(api, 'B', 'mailbox_read', {id: first.requestId});
  assert.equal(stored.ref, 'Mailbox/旧名/round-1.md');
  assert.equal(stored.refOriginal, undefined);

  const renamed = await board(api.route, {action: 'renameRoom', id, name: '新名'});
  assert.equal(renamed.status, 200, renamed.body.error);
  const reread = await call(api, 'B', 'mailbox_read', {id: first.requestId});
  assert.equal(reread.ref, 'Mailbox/新名/round-1.md');
  assert.equal(reread.refOriginal, 'Mailbox/旧名/round-1.md');
  assert.equal(reread.roomName, '新名');
  assert.equal(reread.roomDeleted, false);
  assert.equal(reread.docDir, 'Mailbox/新名/');
  assert.equal(reread.docIssue, null);
  assert.ok(existsSync(join(rootA, 'Mailbox', '新名', 'round-1.md')));

  const second = await call(api, 'A', 'mailbox_send', {group: '新名', to: 'B', text: 'phase 2', ref: 'Mailbox/旧名/round-2.md'});
  stored = await call(api, 'B', 'mailbox_read', {id: second.requestId});
  assert.equal(stored.ref, 'Mailbox/新名/round-2.md', '新发送的历史名引用写入时规范到当前目录');
  assert.equal(stored.room, id);

  const backslash = await call(api, 'A', 'mailbox_send', {group: '新名', to: 'B', text: 'phase 2b', ref: 'Mailbox\\新名\\round-2b.md'});
  assert.equal((await call(api, 'B', 'mailbox_read', {id: backslash.requestId})).ref, 'Mailbox/新名/round-2b.md');

  const before = inboxCount(mailDir);
  for (const ref of ['Mailbox/新名/../escape.md', 'Mailbox/新名/sub/../../escape.md', 'Mailbox/新名/./report.md']) {
    await assert.rejects(
      call(api, 'A', 'mailbox_send', {group: '新名', to: 'B', text: 'escaping ref', ref}),
      /path segments are not allowed/i,
    );
  }
  await assert.rejects(
    call(api, 'A', 'mailbox_send', {group: '新名', to: 'B', text: 'root ref', ref: 'Mailbox/round-3.md'}),
    /root-level Mailbox refs/i,
  );
  await assert.rejects(
    call(api, 'A', 'mailbox_send', {group: '新名', to: 'B', text: 'other group ref', ref: 'Mailbox/别组/round-3.md'}),
    /must point inside this group's document folder/i,
  );
  assert.equal(inboxCount(mailDir), before, '无效 Mailbox 引用在写消息前被拒绝');

  const plain = await call(api, 'A', 'mailbox_send', {group: '新名', to: 'B', text: 'plain ref', ref: 'notes/round-3.md'});
  assert.equal((await call(api, 'B', 'mailbox_read', {id: plain.requestId})).ref, 'notes/round-3.md');
});

test('legacy 非法名组可发普通消息但禁写 Mailbox 引用；改名为合法唯一名后启用文档目录', async () => {
  const mailDir = mkdtempSync(join(tmpdir(), 'mailbox-docs-'));
  const rootA = mkdtempSync(join(tmpdir(), 'mailbox-root-a-'));
  const rootB = mkdtempSync(join(tmpdir(), 'mailbox-root-b-'));
  writeFileSync(join(mailDir, 'groups.json'), JSON.stringify({
    version: 1, seq: 1,
    rooms: [{id: 'room-1', name: 'bad/name'}],
    assignments: {A: 'room-1', B: 'room-1'},
    ungrouped: [],
  }, null, 2), 'utf8');
  const api = boot(mailDir, {A: rootA, B: rootB});

  const who = await call(api, 'A', 'mailbox_who');
  assert.equal(who.groups.length, 1);
  assert.equal(who.groups[0].docDir, null);
  assert.equal(who.groups[0].docIssue.code, 'invalid-name');
  assert.match(who.groups[0].docIssue.message, /请先改名/);

  const before = inboxCount(mailDir);
  await assert.rejects(
    call(api, 'A', 'mailbox_send', {group: 'room-1', to: 'B', text: 'bad ref', ref: 'Mailbox/bad/name/report.md'}),
    /cannot be used as a document folder/,
  );
  assert.equal(inboxCount(mailDir), before);

  const plain = await call(api, 'A', 'mailbox_send', {group: 'room-1', to: 'B', text: 'plain message'});
  assert.equal(plain.room, 'room-1');
  assert.equal(plain.docDir, null);
  assert.equal(plain.docIssue.code, 'invalid-name');
  const read = await call(api, 'B', 'mailbox_read', {id: plain.requestId});
  assert.equal(read.docDir, null);
  assert.equal(read.docIssue.code, 'invalid-name');

  const renamed = await board(api.route, {action: 'renameRoom', id: 'room-1', name: '合法组'});
  assert.equal(renamed.status, 200, renamed.body.error);
  const recovered = await call(api, 'B', 'mailbox_read', {id: plain.requestId});
  assert.equal(recovered.roomName, '合法组');
  assert.equal(recovered.docDir, 'Mailbox/合法组/');
  assert.equal(recovered.docIssue, null);
  const after = await call(api, 'A', 'mailbox_send', {group: '合法组', to: 'B', text: 'now with ref', ref: 'Mailbox/合法组/report.md'});
  assert.equal((await call(api, 'B', 'mailbox_read', {id: after.requestId})).ref, 'Mailbox/合法组/report.md');
});

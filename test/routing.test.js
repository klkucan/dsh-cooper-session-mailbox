import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {apply} from '../index.js';

const BOARD = '/dsh-cooper-session-mailbox.board';

/** Fresh host context rooted at `dir`, with a minimal DSH tool/agent surface. */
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
    agents.set(id, {id, name: id, session: {id, header: {origin: 'user'}}, inbox: [], followup: message => agents.get(id).inbox.push(message)});
  }
  apply(ctx);
  return {route: routes.get(BOARD), agents, tools, dir};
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

async function removeDefault(api, ids) {
  for (const id of ids) {
    const res = await board(api.route, {action: 'removeMember', id, roomId: 'default'});
    assert.equal(res.status, 200, res.body.error);
  }
}

async function makeGroup(api, name, members) {
  const res = await board(api.route, {action: 'createRoom', name, ...(members[0] ? {assign: members[0]} : {})});
  assert.equal(res.status, 200, res.body.error);
  const created = res.body.rooms.find(room => room.name === name);
  assert.ok(created, '新建组应出现在看板 rooms');
  for (const id of members.slice(1)) {
    const added = await board(api.route, {action: 'addMember', id, roomId: created.id});
    assert.equal(added.status, 200, added.body.error);
  }
  return created.id;
}

const inboxCount = dir => readdirSync(join(dir, 'inbox')).filter(name => name.endsWith('.json')).length;
const noticeText = agent => agent.inbox.at(-1).content[0].text;

/** Simulate a v1 request, which has no room field, by editing its persisted JSON. */
function stripRoom(dir, requestId) {
  const file = join(dir, 'inbox', `${requestId}.json`);
  const message = JSON.parse(readFileSync(file, 'utf8'));
  delete message.room;
  writeFileSync(file, JSON.stringify(message, null, 2), 'utf8');
}

test('广播：多组不传 group 拒绝并零写入；显式 group 只投递该组且通知带组与目录', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-routing-'));
  const api = boot(dir, ['A', 'B', 'C']);
  await enroll(api, ['A', 'B', 'C']);
  await removeDefault(api, ['A', 'B', 'C']);
  const g1 = await makeGroup(api, '发布准备', ['A', 'B']);
  const g2 = await makeGroup(api, '需求分析', ['B', 'C']);

  const whoB = await call(api, 'B', 'mailbox_who');
  assert.deepEqual(whoB.groups.map(group => group.id).sort(), [g1, g2].sort());
  assert.equal(whoB.room, undefined, 'mailbox_who 不再返回旧版顶层单组字段');
  assert.equal(whoB.members, undefined);
  const group1 = whoB.groups.find(group => group.id === g1);
  assert.equal(group1.docDir, 'Mailbox/发布准备/');
  assert.equal(group1.docIssue, null);
  assert.deepEqual(group1.members.map(member => member.id).sort(), ['A', 'B']);

  const before = inboxCount(dir);
  await assert.rejects(call(api, 'B', 'mailbox_send', {text: 'ambiguous broadcast'}), error => {
    assert.match(String(error?.message || error), /发布准备/);
    assert.match(String(error?.message || error), /需求分析/);
    return true;
  });
  assert.equal(inboxCount(dir), before, '有歧义的广播不得先给任何接收者写消息');
  assert.equal(api.agents.get('A').inbox.length, 0);
  assert.equal(api.agents.get('C').inbox.length, 0);

  const sent = await call(api, 'B', 'mailbox_send', {group: '发布准备', text: 'only G1', kind: 'task'});
  assert.equal(sent.room, g1);
  assert.equal(sent.roomName, '发布准备');
  assert.equal(sent.docDir, 'Mailbox/发布准备/');
  assert.equal(sent.docIssue, null);
  assert.equal(sent.recipients, 1);
  assert.equal(sent.results.length, 1);
  assert.equal(api.agents.get('A').inbox.length, 1);
  assert.equal(api.agents.get('C').inbox.length, 0, 'G2 的成员不应收到 G1 的群发');

  const delivered = noticeText(api.agents.get('A'));
  assert.ok(delivered.includes(`Conversation group: 发布准备 (id ${g1})`));
  assert.ok(delivered.includes(`"room":"${g1}"`));
  assert.ok(delivered.includes('"roomName":"发布准备"'));
  assert.ok(delivered.includes('"docDir":"Mailbox/发布准备/"'));
  assert.ok(delivered.includes('"docIssue":null'));

  const stored = JSON.parse(readFileSync(join(dir, 'inbox', `${sent.results[0].requestId}.json`), 'utf8'));
  assert.equal(stored.room, g1, '消息文件持久化稳定组 id');
});

test('直发：唯一共有组自动归属，共有多组拒绝，显式 group 只写一次且可读组上下文', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-routing-'));
  const api = boot(dir, ['A', 'B', 'C', 'D']);
  await enroll(api, ['A', 'B', 'C', 'D']);
  await removeDefault(api, ['A', 'B', 'C', 'D']);
  const g1 = await makeGroup(api, '发布准备', ['A', 'B', 'D']);
  const g2 = await makeGroup(api, '需求分析', ['B', 'C', 'D']);

  const toA = await call(api, 'B', 'mailbox_send', {to: 'A', text: 'direct to A'});
  assert.equal(toA.room, g1);
  assert.equal(toA.roomName, '发布准备');
  assert.equal(toA.recipients, undefined, '直发保持顶层 requestId/status，不包成 results');
  assert.equal(api.agents.get('A').inbox.length, 1);
  assert.equal(api.agents.get('C').inbox.length, 0);

  const toC = await call(api, 'B', 'mailbox_send', {to: 'C', text: 'direct to C'});
  assert.equal(toC.room, g2);
  assert.equal(api.agents.get('C').inbox.length, 1);
  assert.equal(api.agents.get('A').inbox.length, 1);

  const before = inboxCount(dir);
  const dBefore = api.agents.get('D').inbox.length;
  await assert.rejects(call(api, 'B', 'mailbox_send', {to: 'D', text: 'ambiguous direct'}), error => {
    assert.match(String(error?.message || error), /发布准备/);
    assert.match(String(error?.message || error), /需求分析/);
    return true;
  });
  assert.equal(inboxCount(dir), before, '直发有歧义时也不得写入任何接收者');
  assert.equal(api.agents.get('D').inbox.length, dBefore);

  const chosen = await call(api, 'B', 'mailbox_send', {to: 'D', group: '需求分析', text: 'chosen G2'});
  assert.equal(chosen.room, g2);
  assert.equal(chosen.docDir, 'Mailbox/需求分析/');
  assert.equal(api.agents.get('D').inbox.length, 1);
  assert.equal(noticeText(api.agents.get('D')).includes(`"room":"${g2}"`), true);

  const listed = await call(api, 'D', 'mailbox_list', {box: 'inbox'});
  const matching = listed.filter(message => message.text === 'chosen G2');
  assert.equal(matching.length, 1, '直发指定组后只写入一次');
  assert.equal(matching[0].room, g2);
  assert.equal(matching[0].roomName, '需求分析');
  assert.equal(matching[0].docDir, 'Mailbox/需求分析/');

  const after = inboxCount(dir);
  await assert.rejects(call(api, 'A', 'mailbox_send', {group: '需求分析', text: 'not mine'}), /not a member|not in a live conversation group/i);
  assert.equal(inboxCount(dir), after, 'group 参数不是权限代理');
});

test('回复与续轮继承请求的 room，普通回复通知也带组；已有组的回复不能改投别组', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-routing-'));
  const api = boot(dir, ['A', 'B', 'C']);
  await enroll(api, ['A', 'B', 'C']);
  await removeDefault(api, ['A', 'B', 'C']);
  const g1 = await makeGroup(api, '发布准备', ['A', 'B']);
  await makeGroup(api, '需求分析', ['B', 'C']);
  const a = api.agents.get('A');
  const b = api.agents.get('B');

  const first = await call(api, 'A', 'mailbox_send', {group: '发布准备', to: 'B', text: 'G1 first'});
  assert.equal(first.room, g1);
  assert.equal(b.inbox.length, 1);

  const aBefore = a.inbox.length;
  await assert.rejects(
    call(api, 'B', 'mailbox_reply', {requestId: first.requestId, text: 'wrong group', group: '需求分析'}),
    /cannot be moved|belongs to|same group/i,
  );
  assert.equal(a.inbox.length, aBefore, '改投被拒绝时不得写回复');

  const reply = await call(api, 'B', 'mailbox_reply', {requestId: first.requestId, text: 'G1 reply'});
  assert.equal(reply.room, g1);
  assert.equal(reply.roomName, '发布准备');
  assert.equal(reply.docDir, 'Mailbox/发布准备/');
  assert.equal(reply.docIssue, null);
  assert.equal(reply.status, 'reply-submitted');
  assert.equal(a.inbox.length, aBefore + 1);
  const replyNotice = noticeText(a);
  assert.match(replyNotice, /"type":"reply"/);
  assert.ok(replyNotice.includes(`"room":"${g1}"`));
  assert.ok(replyNotice.includes('"roomName":"发布准备"'));
  assert.ok(replyNotice.includes(`Conversation group: 发布准备 (id ${g1})`));

  const second = await call(api, 'A', 'mailbox_send', {group: '发布准备', to: 'B', text: 'G1 continue'});
  assert.equal(second.room, g1);
  const br = await call(api, 'B', 'mailbox_reply', {requestId: second.requestId, text: 'please continue', continue: true});
  assert.equal(br.room, g1);
  assert.ok(br.continuationId, 'continue:true 应产生下一轮请求');
  const contNotice = noticeText(a);
  assert.match(contNotice, /"type":"request"/);
  assert.ok(contNotice.includes(br.continuationId));
  assert.ok(contNotice.includes(`"room":"${g1}"`), '续轮请求保留原组');

  const answer = await call(api, 'A', 'mailbox_reply', {requestId: br.continuationId, text: 'G1 answer'});
  assert.equal(answer.room, g1);
  assert.equal(answer.continuationId, undefined);
  const lastNotice = noticeText(b);
  assert.match(lastNotice, /"type":"reply"/);
  assert.ok(lastNotice.includes(`"room":"${g1}"`));
});

test('持久回复只允许请求接收者，组内第三成员不得伪造回复', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-routing-'));
  const api = boot(dir, ['A', 'B', 'C']);
  await enroll(api, ['A', 'B', 'C']);
  await removeDefault(api, ['A', 'B', 'C']);
  const room = await makeGroup(api, '共同评审', ['A', 'B', 'C']);

  const request = await call(api, 'A', 'mailbox_send', {group: '共同评审', to: 'B', text: '请回复'});
  const before = api.agents.get('A').inbox.length;
  await assert.rejects(
    call(api, 'C', 'mailbox_reply', {requestId: request.requestId, text: '伪造回复'}),
    /recipient|receiver|not authorized|not the recipient/i,
  );
  assert.equal(api.agents.get('A').inbox.length, before, '未授权回复不得通知请求发送者');

  const reply = await call(api, 'B', 'mailbox_reply', {requestId: request.requestId, text: '正式回复'});
  assert.equal(reply.room, room);
  assert.equal(api.agents.get('A').inbox.length, before + 1);
});

test('无 room 旧请求：唯一共有组回退，多共有组需显式 group；已归档组的请求不可回复', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-routing-'));
  const api = boot(dir, ['A', 'B', 'C']);
  await enroll(api, ['A', 'B', 'C']);
  await removeDefault(api, ['A', 'B', 'C']);
  const g1 = await makeGroup(api, '发布准备', ['A', 'B']);
  const g2 = await makeGroup(api, '需求分析', ['B', 'C']);
  const g3 = await makeGroup(api, '临时组', ['A', 'B']);

  const unique = await call(api, 'B', 'mailbox_send', {group: '需求分析', to: 'C', text: 'legacy unique'});
  stripRoom(dir, unique.requestId);
  const uniqueReply = await call(api, 'C', 'mailbox_reply', {requestId: unique.requestId, text: 'unique fallback'});
  assert.equal(uniqueReply.room, g2);
  assert.equal(uniqueReply.roomName, '需求分析');
  assert.equal(uniqueReply.docDir, 'Mailbox/需求分析/');

  const ambiguous = await call(api, 'A', 'mailbox_send', {group: '发布准备', to: 'B', text: 'legacy ambiguous'});
  stripRoom(dir, ambiguous.requestId);
  await assert.rejects(call(api, 'B', 'mailbox_reply', {requestId: ambiguous.requestId, text: 'no group'}), error => {
    const text = String(error?.message || error);
    assert.match(text, /share multiple live conversation groups/);
    assert.match(text, /发布准备/);
    assert.match(text, /临时组/);
    return true;
  });

  const chosen = await call(api, 'B', 'mailbox_reply', {requestId: ambiguous.requestId, group: '临时组', text: 'chosen fallback'});
  assert.equal(chosen.room, g3);
  assert.equal(chosen.roomName, '临时组');

  const g4 = await makeGroup(api, '归档组', ['A', 'B']);
  const archived = await call(api, 'A', 'mailbox_send', {group: g4, to: 'B', text: 'will be archived'});
  assert.equal(archived.room, g4);
  const deleted = await board(api.route, {action: 'deleteRoom', id: g4});
  assert.equal(deleted.status, 200, deleted.body.error);

  const before = inboxCount(dir);
  await assert.rejects(call(api, 'B', 'mailbox_reply', {requestId: archived.requestId, text: 'too late'}), /no longer active/);
  assert.equal(inboxCount(dir), before, '归档组的请求被拒时不得写回复');

  const listed = await call(api, 'B', 'mailbox_list', {box: 'inbox'});
  const archivedMessage = listed.find(message => message.id === archived.requestId);
  assert.equal(archivedMessage.room, g4);
  assert.equal(archivedMessage.roomDeleted, true);
  assert.equal(archivedMessage.roomName, '归档组');
  assert.equal(archivedMessage.docDir, 'Mailbox/归档组/');
});

test('移出组：之后的广播、直发与回复不再投递，历史仍可读，重新加入后恢复', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-routing-'));
  const api = boot(dir, ['A', 'B']);
  await enroll(api, ['A', 'B']);
  await removeDefault(api, ['A', 'B']);
  const g1 = await makeGroup(api, '发布准备', ['A', 'B']);
  const a = api.agents.get('A');
  const b = api.agents.get('B');

  const sent = await call(api, 'A', 'mailbox_send', {group: '发布准备', to: 'B', text: 'before removal'});
  assert.equal(sent.room, g1);
  assert.equal(b.inbox.length, 1);
  const removed = await board(api.route, {action: 'removeMember', id: 'B', roomId: g1});
  assert.equal(removed.status, 200, removed.body.error);

  await assert.rejects(call(api, 'B', 'mailbox_reply', {requestId: sent.requestId, text: 'late reply'}), /no longer a member/);
  let before = inboxCount(dir);
  await assert.rejects(
    call(api, 'A', 'mailbox_send', {group: g1, to: 'B', text: 'after removal'}),
    /No session named or identified/,
  );
  assert.equal(inboxCount(dir), before, '被移出的会话不再接收组内消息');
  await assert.rejects(call(api, 'A', 'mailbox_send', {text: 'broadcast to nobody'}), /No other session/);
  assert.equal(b.inbox.length, 1, '被移出后只剩历史通知');

  const history = await call(api, 'B', 'mailbox_list', {box: 'inbox'});
  assert.ok(history.some(message => message.id === sent.requestId && message.room === g1), '移出不隐藏旧历史');
  const who = await call(api, 'B', 'mailbox_who');
  assert.deepEqual(who.groups, [], '被移出后不再把该组列为当前可发送组');

  const added = await board(api.route, {action: 'addMember', id: 'B', roomId: g1});
  assert.equal(added.status, 200, added.body.error);
  const reply = await call(api, 'B', 'mailbox_reply', {requestId: sent.requestId, text: 'back in the group'});
  assert.equal(reply.room, g1);
  assert.equal(a.inbox.length, 1);
  const again = await call(api, 'A', 'mailbox_send', {text: 'restored group'});
  assert.equal(again.room, g1);
  assert.equal(again.recipients, 1);
  assert.equal(b.inbox.length, 2);
});

test('投递去重键包含组 id：同一文本跨组分别投递，同组重复仍被抑制', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-routing-'));
  const api = boot(dir, ['A', 'B']);
  await enroll(api, ['A', 'B']);
  await removeDefault(api, ['A', 'B']);
  const g1 = await makeGroup(api, '发布准备', ['A', 'B']);
  const g2 = await makeGroup(api, '需求分析', ['A', 'B']);
  const a = api.agents.get('A');

  await call(api, 'B', 'mailbox_send', {group: '发布准备', to: 'A', text: 'same content'});
  assert.equal(a.inbox.length, 1);
  await call(api, 'B', 'mailbox_send', {group: '需求分析', to: 'A', text: 'same content'});
  assert.equal(a.inbox.length, 2, '同一文本发到不同组必须分别投递');
  assert.ok(a.inbox[0].content[0].text.includes(`"room":"${g1}"`));
  assert.ok(a.inbox[1].content[0].text.includes(`"room":"${g2}"`));

  await call(api, 'B', 'mailbox_send', {group: '发布准备', to: 'A', text: 'same content'});
  assert.equal(a.inbox.length, 2, '同组、同发送者、同文本在去重窗口内仍只唤醒一次');
});

test('默认组保持不可改名；新会话首次查询仍自动加入 default 并使用默认名称与目录', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-routing-'));
  const api = boot(dir, ['A']);
  await enroll(api, ['A']);
  const renamed = await board(api.route, {action: 'renameRoom', id: 'default', name: '开发主组'});
  assert.equal(renamed.status, 400);
  assert.match(renamed.body.error, /默认对话组不能改名/);
  const boardBody = (await board(api.route)).body;
  const room = boardBody.rooms.find(item => item.id === 'default');
  assert.equal(room.name, '默认对话组');
  assert.equal(room.docDir, 'Mailbox/默认对话组/');

  const eInbox = [];
  api.agents.set('E', {id: 'E', name: 'E', session: {id: 'E', header: {origin: 'user'}}, inbox: eInbox, followup: message => eInbox.push(message)});
  const whoE = await call(api, 'E', 'mailbox_who');
  assert.equal(whoE.groups.length, 1);
  assert.equal(whoE.groups[0].id, 'default');
  assert.equal(whoE.groups[0].name, '默认对话组');
  assert.equal(whoE.groups[0].docDir, 'Mailbox/默认对话组/');

  const sent = await call(api, 'E', 'mailbox_send', {text: 'hello renamed default'});
  assert.equal(sent.room, 'default');
  assert.equal(sent.roomName, '默认对话组');
  assert.equal(sent.docDir, 'Mailbox/默认对话组/');
  assert.equal(api.agents.get('A').inbox.length, 1);
  assert.ok(noticeText(api.agents.get('A')).includes('Conversation group: 默认对话组 (id default)'));
});

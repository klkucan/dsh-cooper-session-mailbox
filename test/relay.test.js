import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {apply} from '../index.js';

process.env.DSH_COOPER_MAILBOX_DIR = mkdtempSync(join(tmpdir(), 'mailbox-relay-'));

/** Two live root sessions in the default conversation group, plus the relay tools. */
function harness() {
  const agents = new Map();
  const tools = new Map();
  const sections = [];
  const variables = [];
  const ctx = {
    agents: {get: id => agents.get(id), list: () => [...agents.values()]},
    commands: {register: () => {}},
    tools: {register: definition => { tools.set(definition.name, definition); }},
    webServer: {register: () => () => {}},
    systemPrompt: {
      section: definition => { sections.push(definition); return () => {}; },
      variable: (name, provider) => { variables.push({name, provider}); return () => {}; },
    },
    inject: (deps, callback) => { callback(ctx); },
    on: () => {},
    effect: run => run(),
  };
  const agent = id => {
    const inbox = [];
    const handle = {id, name: id, session: {id, header: {origin: 'user'}}, inbox, followup: message => inbox.push(message)};
    agents.set(id, handle);
    return handle;
  };
  return {ctx, tools, sections, variables, agent};
}

const call = (tools, tool, agent, args) => tools.get(tool).execute(args, {agent, signal: new AbortController().signal});
const noticeOf = agent => agent.inbox.at(-1).content[0].text;

test('带【请修复并回复】的回复升级为新请求，可继续下一轮；无标记则终止', async () => {
  const host = harness();
  const a = host.agent('A');
  const b = host.agent('B');
  apply(host.ctx);

  const first = JSON.parse(await call(host.tools, 'mailbox_send', a, {to: 'B', text: 'ROUND1 报告已产出，请修复并回复'}));
  assert.match(noticeOf(b), /"type":"request"/);

  const reply = JSON.parse(await call(host.tools, 'mailbox_reply', b, {requestId: first.requestId, text: 'ROUND1 修复完成，请继续审核【请修复并回复】'}));
  assert.ok(reply.continuationId, '带标记的回复应产生新的请求 id');
  assert.equal(reply.round, 1);
  const forwarded = noticeOf(a);
  assert.match(forwarded, /"type":"request"/, '对端应收到请求而不是结果');
  assert.ok(forwarded.includes(reply.continuationId), '新请求必须带自己的 id');
  assert.match(forwarded, /"round":1/);

  const answer = JSON.parse(await call(host.tools, 'mailbox_reply', a, {requestId: reply.continuationId, text: 'ROUND2 修复完成'}));
  assert.equal(answer.continuationId, undefined, '没有标记就不再续轮');
  assert.match(noticeOf(b), /"type":"reply"/);
});

test('系统提示词自动声明交接协议，continue:true 不需要手写标记', async () => {
  const host = harness();
  const a = host.agent('A');
  const b = host.agent('B');
  apply(host.ctx);

  assert.equal(host.sections.length, 1, '应注册一段系统提示词');
  assert.match(host.sections[0].text, /【请修复并回复】/);
  assert.match(host.sections[0].text, /continue: true/);
  // 轮次上限通过变量注入，改设置后上一步就能生效。
  assert.match(host.sections[0].text, /\{\{mailbox_max_rounds\}\}/);
  assert.equal(host.variables.length, 1);
  assert.equal(host.variables[0].name, 'mailbox_max_rounds');
  assert.match(host.variables[0].provider(), /^\d+$/);

  const first = JSON.parse(await call(host.tools, 'mailbox_send', a, {to: 'B', text: 'ROUND5 报告已产出'}));
  const reply = JSON.parse(await call(host.tools, 'mailbox_reply', b, {requestId: first.requestId, text: 'ROUND5 修复完成', continue: true}));
  assert.ok(reply.continuationId, 'continue:true 应产生下一轮请求');
  assert.match(noticeOf(a), /【请修复并回复】/, '标记应被插件补进正文');
});

test('mailbox_send 带 rounds 时自动接力，不需要每轮加标记', async () => {
  const host = harness();
  const a = host.agent('A');
  const b = host.agent('B');
  apply(host.ctx);

  // rounds = 整条链的总段数（含第一条），与「轮次上限」同一单位。
  const first = JSON.parse(await call(host.tools, 'mailbox_send', a, {to: 'B', text: 'line 1', rounds: 3}));
  assert.match(noticeOf(b), /"autoRounds":3/);
  assert.match(noticeOf(b), /round 1 of 3/);

  const r1 = JSON.parse(await call(host.tools, 'mailbox_reply', b, {requestId: first.requestId, text: 'line 2'}));
  assert.ok(r1.continuationId, '自动接力第 2 段');
  assert.equal(r1.round, 1);

  const r2 = JSON.parse(await call(host.tools, 'mailbox_reply', a, {requestId: r1.continuationId, text: 'line 3'}));
  assert.ok(r2.continuationId, '自动接力第 3 段');
  assert.equal(r2.round, 2);

  const r3 = JSON.parse(await call(host.tools, 'mailbox_reply', b, {requestId: r2.continuationId, text: 'line 4'}));
  assert.equal(r3.continuationId, undefined, '三段跑完就停');
});

test('continue:false 可以让模型提前结束自动链', async () => {
  const host = harness();
  const a = host.agent('A');
  const b = host.agent('B');
  apply(host.ctx);

  const first = JSON.parse(await call(host.tools, 'mailbox_send', a, {to: 'B', text: 'line 1', rounds: 10}));
  const r1 = JSON.parse(await call(host.tools, 'mailbox_reply', b, {requestId: first.requestId, text: 'line 2', continue: false}));
  assert.equal(r1.continuationId, undefined, '显式 false 立即停止');
  assert.match(noticeOf(a), /"type":"reply"/);
});

test('同一条请求只接受一次回复，重复回复被拒绝', async () => {
  const host = harness();
  const a = host.agent('A');
  const b = host.agent('B');
  apply(host.ctx);

  const first = JSON.parse(await call(host.tools, 'mailbox_send', a, {to: 'B', text: 'please review'}));
  await call(host.tools, 'mailbox_reply', b, {requestId: first.requestId, text: 'done'});

  await assert.rejects(
    call(host.tools, 'mailbox_reply', b, {requestId: first.requestId, text: 'done again'}),
    /already answered/,
  );
  assert.equal(b.inbox.length, 1, '只应有一次投递');
});

test('60 秒内完全相同的消息只唤醒一次', async () => {
  const host = harness();
  const a = host.agent('A');
  const b = host.agent('B');
  apply(host.ctx);

  await call(host.tools, 'mailbox_send', a, {to: 'B', text: '同一份报告内容'});
  await call(host.tools, 'mailbox_send', a, {to: 'B', text: '同一份报告内容'});
  assert.equal(b.inbox.length, 1, '重复内容只应投递一次');
});

test('轮次上限会终止自动往返', async () => {
  const previous = process.env.DSH_COOPER_MAILBOX_MAX_ROUNDS;
  process.env.DSH_COOPER_MAILBOX_MAX_ROUNDS = '2';
  try {
    const host = harness();
    const a = host.agent('A');
    const b = host.agent('B');
    apply(host.ctx);

    const first = JSON.parse(await call(host.tools, 'mailbox_send', a, {to: 'B', text: 'round 1 请修复并回复'}));
    const hop1 = JSON.parse(await call(host.tools, 'mailbox_reply', b, {requestId: first.requestId, text: 'fixed 1【请修复并回复】'}));
    assert.ok(hop1.continuationId, '第 1 轮仍可继续');

    const hop2 = JSON.parse(await call(host.tools, 'mailbox_reply', a, {requestId: hop1.continuationId, text: 'fixed 2【请修复并回复】'}));
    assert.equal(hop2.continuationId, undefined, '达到上限后不再产生新请求');
    assert.match(noticeOf(b), /"type":"reply"/);
  } finally {
    if (previous === undefined) delete process.env.DSH_COOPER_MAILBOX_MAX_ROUNDS;
    else process.env.DSH_COOPER_MAILBOX_MAX_ROUNDS = previous;
  }
});
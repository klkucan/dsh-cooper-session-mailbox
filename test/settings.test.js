import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {apply} from '../index.js';

const BOARD = '/dsh-cooper-session-mailbox.board';

/** Fresh host context rooted at `dir`; a second call simulates a DSH restart. */
function boot(dir) {
  process.env.DSH_COOPER_MAILBOX_DIR = dir;
  delete process.env.DSH_COOPER_MAILBOX_MAX_ROUNDS;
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
  apply(ctx);
  return routes.get(BOARD);
}

async function board(route, body) {
  const res = {statusCode: 200, headers: {}, setHeader() {}, end(text) { this.body = text; }};
  const req = body === undefined
    ? {method: 'GET'}
    : {method: 'POST', async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); }};
  await route.handler(req, res);
  return {status: res.statusCode, body: JSON.parse(res.body)};
}

test('轮次上限可以在看板里改，并且重启后保留', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-settings-'));

  let route = boot(dir);
  assert.equal((await board(route)).body.settings.maxRounds, 12, '默认 12 轮');

  const saved = await board(route, {action: 'setMaxRounds', value: 5});
  assert.equal(saved.status, 200);
  assert.equal((await board(route)).body.settings.maxRounds, 5);

  route = boot(dir);
  assert.equal((await board(route)).body.settings.maxRounds, 5, '重启后按文件恢复');
});

test('非法的轮次上限被拒绝', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-settings-bad-'));
  const route = boot(dir);

  for (const value of [0, -3, 1001, 'abc']) {
    const res = await board(route, {action: 'setMaxRounds', value});
    assert.equal(res.status, 400, `${value} 应被拒绝`);
  }
  assert.equal((await board(route)).body.settings.maxRounds, 12, '拒绝后保持原值');
});
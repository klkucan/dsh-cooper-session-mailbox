import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createMailbox} from '../mailbox.js';

test('persistence creates folders, stores request, lists and reads after recreation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mailbox-'));
  const seen = [];
  const first = createMailbox({dir, deliver: async (...args) => seen.push(args)});
  first.join('B', first.open('A'));
  const sent = await first.send('A', 'persist me');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['done', 'expired', 'inbox']);
  assert.equal(first.list('B').length, 1);
  assert.equal(first.read(sent.requestId).text, 'persist me');
  const second = createMailbox({dir, deliver: async () => {}});
  assert.equal(second.read(sent.requestId).status, 'delivered');
  assert.equal(seen.length, 1);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('sender or recipient can delete a persisted message', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mailbox-delete-'))
  const box = createMailbox({dir, deliver: async () => true})
  box.register('A', 'Alice', async () => true)
  box.register('B', 'Bob', async () => true)
  const sent = await box.send('A', 'B', 'remove me')
  assert.equal(box.remove('A', sent.requestId).deleted, true)
  assert.equal(box.read(sent.requestId).delete, true)
  assert.equal(box.restore(sent.requestId).restored, true)
  assert.equal(box.read(sent.requestId).delete, false)
  box.remove('A', sent.requestId)
  assert.equal(box.purge(sent.requestId).purged, true)
  assert.throws(() => box.read(sent.requestId), /Message not found/)
})

test('done moves persisted message to done and who reports registered online sessions', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mailbox-'));
  const box = createMailbox({dir, deliver: async () => {}});
  const unregister = box.register('A', 'Alpha', async () => {});
  assert.deepEqual(box.who(), [{id: 'A', name: 'Alpha', online: true}]);
  box.join('B', box.open('A'));
  const {requestId} = await box.send('A', 'finish me');
  const done = box.done('B', requestId);
  assert.equal(done.status, 'done');
  assert.equal(box.list('B').length, 0);
  assert.equal(box.list('B', 'done').length, 1);
  unregister();
  assert.deepEqual(box.who(), []);
  fs.rmSync(dir, {recursive: true, force: true});
});

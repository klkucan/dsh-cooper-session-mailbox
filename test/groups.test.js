import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ROOM, DEFAULT_ROOM_NAME, autoGroupName, decorateMessage, docInfoFor, docIssueFor,
  emptyGroupState, findConflict, isMember, liveGroupsOf, liveRooms, membersOf, nameHistoryWith,
  nameKey, normalizeGroupState, normalizeOutgoingRef, resolveMessageRef, resolveOwnGroup,
  resolveReplyGroup, resolveSendGroup, validateGroupName,
} from '../group-model.js';

test('名称键与名称校验：trim/大小写唯一，拒绝 Windows 非法与保留名', () => {
  assert.equal(nameKey('  Release Team  '), 'release team');
  assert.equal(validateGroupName('  发布准备  '), null);
  assert.equal(validateGroupName('CONSOLE'), null);
  for (const bad of ['', '   ', 'a'.repeat(41), 'a\nb', 'a\tb', 'a<b', 'a>b', 'a:b', 'a"b', 'a/b', 'a\\b', 'a|b', 'a?b', 'a*b', 'name.', '.', '..', 'CON', 'con.txt', 'con .log', 'COM1', 'LPT9', 'NUL.tar']) {
    assert.notEqual(validateGroupName(bad), null, `${JSON.stringify(bad)} 应非法`);
  }
  assert.equal([...'📦'.repeat(40)].length, 40, '长度按码点计算，不应按 UTF-16 单元截断');
  assert.equal(validateGroupName('📦'.repeat(40)), null);
  assert.match(validateGroupName('a/b'), /不能包含/);
});

test('冲突与自动命名覆盖存活和归档组', () => {
  const state = normalizeGroupState({
    version: 2, seq: 2,
    rooms: [
      {id: 'default', name: '默认对话组'},
      {id: 'room-1', name: 'RELEASE'},
      {id: 'room-2', name: '归档组', deletedAt: '2026-01-01T00:00:00.000Z'},
    ],
    memberships: {},
  }).state;
  assert.equal(findConflict(state.rooms, ' release ').id, 'room-1');
  assert.equal(findConflict(state.rooms, 'release', 'room-1'), null);
  assert.equal(findConflict(state.rooms, '归档组').id, 'room-2', '归档名称仍占位');
  assert.equal(findConflict(state.rooms, '新组'), null);
  assert.equal(autoGroupName(state.rooms), '对话组 1', '自动名考虑手工改名的组');
  state.rooms.push({id: 'room-3', name: '对话组 1', nameHistory: ['对话组 1'], docRoots: []});
  assert.equal(autoGroupName(state.rooms), '对话组 2');
  state.rooms.push({id: 'room-4', name: '对话组 2', nameHistory: ['对话组 2'], docRoots: []});
  assert.equal(autoGroupName(state.rooms), '对话组 3', '不能重新使用已归档的名称');
});

test('名称历史保留新旧名，docIssue 优先报告非法名', () => {
  assert.deepEqual(nameHistoryWith({nameHistory: ['旧组', '中间']}, '中间'), ['旧组', '中间']);
  assert.deepEqual(nameHistoryWith({nameHistory: ['旧组']}, ' 新组 '), ['旧组', ' 新组 ']);
  const rooms = [
    {id: 'default', name: DEFAULT_ROOM_NAME},
    {id: 'room-1', name: 'Same'},
    {id: 'room-2', name: ' same '},
    {id: 'room-3', name: 'bad/name'},
  ];
  assert.equal(docIssueFor(rooms[1], rooms).code, 'duplicate-name');
  assert.equal(docIssueFor(rooms[3], rooms).code, 'invalid-name', '同时非法又重名时优先 invalid-name');
  assert.equal(docInfoFor(rooms[1], rooms).docDir, null);
  assert.match(docInfoFor(rooms[1], rooms).docIssue.message, /请先改名/);
  assert.deepEqual(docInfoFor({id: 'room-4', name: ' 发布准备 '}, [...rooms, {id: 'room-4', name: ' 发布准备 '}]), {docDir: 'Mailbox/发布准备/', docIssue: null});
});

test('v1 迁移：保留原 id/名称/次序，分配成员与未分组语义，缺失 default 会补上', () => {
  const v1 = {
    version: 1, seq: 2,
    rooms: [
      {id: 'room-1', name: 'Same'},
      {id: 'room-2', name: 'same'},
      {id: 'room-3', name: 'bad/name'},
    ],
    assignments: {A: 'room-1', B: 'room-2', C: 'deleted-in-v1', D: 'room-3'},
    ungrouped: ['E', 'F', 'E'],
  };
  const {state, changed} = normalizeGroupState(v1);
  assert.equal(changed, true);
  assert.equal(state.version, 2);
  assert.equal(state.rooms[0].id, DEFAULT_ROOM, '缺失的 default 补在首位');
  assert.equal(state.rooms[0].name, DEFAULT_ROOM_NAME);
  assert.deepEqual(state.rooms.slice(1).map(r => r.name), ['Same', 'same', 'bad/name']);
  assert.deepEqual(state.rooms.map(r => r.nameHistory[r.nameHistory.length - 1]), state.rooms.map(r => r.name));
  assert.equal(state.seq, 3, 'seq 至少为最大 room-N');
  assert.deepEqual(state.memberships.A, ['room-1']);
  assert.deepEqual(state.memberships.B, ['room-2']);
  assert.deepEqual(state.memberships.C, [], '指向 v1 已删除组的 assignment 不崩溃，成为未分组');
  assert.deepEqual(state.memberships.E, []);
  assert.equal(state.memberships.F !== undefined, true);
  assert.equal(docIssueFor(state.rooms[1], state.rooms).code, 'duplicate-name');
  assert.equal(docIssueFor(state.rooms[3], state.rooms).code, 'invalid-name');
  const again = normalizeGroupState(state);
  assert.equal(again.changed, false, '迁移后再次读取应幂等');
  assert.deepEqual(again.state, state);
});

test('v1 迁移保留默认组自定义名称，不从 seq 或带缺省字段的错误输入崩溃', () => {
  const {state} = normalizeGroupState({version: 1, rooms: [{id: 'default', name: '团队默认'}, {id: 'room-7', name: 'X'}], assignments: {A: 'default'}, ungrouped: []});
  assert.equal(state.rooms[0].name, '团队默认');
  assert.deepEqual(state.memberships, {A: ['default']});
  assert.equal(state.seq, 7);
  const safe = normalizeGroupState(null);
  assert.equal(safe.changed, false);
  assert.deepEqual(safe.state, emptyGroupState());
});

test('v2 规范化：清理已归档/未知成员 id、去重、补齐 nameHistory 并重算 seq', () => {
  const raw = {
    version: 2, seq: 1,
    rooms: [
      {id: 'default', name: '默认对话组', nameHistory: ['旧默认', '默认对话组'], docRoots: ['C:/a', 'C:/a']},
      {id: 'room-2', name: '团队', nameHistory: [], docRoots: []},
      {id: 'room-3', name: '已归档', nameHistory: ['已归档'], docRoots: [], deletedAt: '2026-01-01T00:00:00.000Z'},
    ],
    memberships: {A: ['room-2', 'room-2', 'room-3', 'missing', 'default'], B: [], C: ['room-3']},
  };
  const {state, changed} = normalizeGroupState(raw);
  assert.equal(changed, true);
  assert.equal(state.seq, 3);
  assert.deepEqual(state.memberships.A, ['room-2', 'default'], '只保留存活、去重并保持数组顺序');
  assert.deepEqual(state.memberships.B, [], '显式空数组成员保持空');
  assert.deepEqual(state.memberships.C, [], '只有归档归属时成为空数组');
  assert.deepEqual(state.rooms[0].docRoots, ['C:/a']);
  assert.deepEqual(state.rooms[1].nameHistory, ['团队']);
  assert.equal(state.rooms[2].deletedAt, '2026-01-01T00:00:00.000Z');
  assert.equal(normalizeGroupState(state).changed, false);
});

test('多组成员纯函数：liveGroupsOf/membersOf/isMember 只看存活组', () => {
  const {state} = normalizeGroupState({
    version: 2, seq: 3,
    rooms: [
      {id: 'default', name: '默认对话组', nameHistory: ['默认对话组'], docRoots: []},
      {id: 'room-1', name: 'G1', nameHistory: ['G1'], docRoots: []},
      {id: 'room-2', name: 'G2', nameHistory: ['G2'], docRoots: []},
      {id: 'room-3', name: '旧组', nameHistory: ['旧组'], docRoots: [], deletedAt: '2026-01-01T00:00:00.000Z'},
    ],
    memberships: {A: ['default', 'room-1'], B: ['room-1', 'room-2'], C: ['room-2', 'room-3']},
  });
  assert.deepEqual(liveGroupsOf(state, 'A').map(r => r.id), ['default', 'room-1']);
  assert.deepEqual(liveGroupsOf(state, 'B').map(r => r.id), ['room-1', 'room-2']);
  assert.equal(isMember(state, 'A', 'room-1'), true);
  assert.equal(isMember(state, 'A', 'room-2'), false);
  assert.deepEqual(membersOf(state, 'room-1'), ['A', 'B']);
  assert.deepEqual(liveRooms(state).map(r => r.id), ['default', 'room-1', 'room-2']);
  assert.equal(liveGroupsOf(state, 'NOPE').length, 0);
});

test('resolveOwnGroup：id 优先、名称忽略大小写/空白，并拒绝不是自己的组', () => {
  const {state} = normalizeGroupState({
    version: 2, seq: 3,
    rooms: [
      {id: 'default', name: '默认对话组', nameHistory: ['默认对话组'], docRoots: []},
      {id: 'room-1', name: 'G1', nameHistory: ['G1'], docRoots: []},
      {id: 'room-2', name: 'G2', nameHistory: ['G2'], docRoots: []},
      {id: 'room-3', name: 'G3', nameHistory: ['G3'], docRoots: [], deletedAt: '2026-01-01T00:00:00.000Z'},
    ],
    memberships: {A: ['default', 'room-1'], B: ['room-1', 'room-2']},
  });
  assert.equal(resolveOwnGroup(state, 'A', 'room-1').room.id, 'room-1');
  assert.equal(resolveOwnGroup(state, 'A', ' g1 ').room.id, 'room-1');
  assert.equal(resolveOwnGroup(state, 'A', 'G2').ok, false);
  assert.equal(resolveOwnGroup(state, 'A', 'room-3').ok, false);
  assert.equal(resolveOwnGroup(state, 'A', '').ok, false);
  assert.equal(resolveOwnGroup(state, 'A', 1).ok, false);
});

function routingState() {
  return normalizeGroupState({
    version: 2, seq: 2,
    rooms: [
      {id: 'default', name: '默认对话组', nameHistory: ['默认对话组'], docRoots: []},
      {id: 'room-1', name: 'G1', nameHistory: ['G1'], docRoots: []},
      {id: 'room-2', name: 'G2', nameHistory: ['G2'], docRoots: []},
      {id: 'room-3', name: '旧组', nameHistory: ['旧组'], docRoots: [], deletedAt: '2026-01-01T00:00:00.000Z'},
    ],
    memberships: {A: ['room-1'], B: ['room-1', 'room-2'], C: ['room-2'], D: ['room-1', 'room-2'], U: [], X: ['room-3']},
  }).state;
}

test('resolveSendGroup：广播必须唯一或显式 group，歧义时零写入由调用方保证', () => {
  const state = routingState();
  const a = resolveSendGroup(state, 'A', {});
  assert.equal(a.ok, true);
  assert.equal(a.room.id, 'room-1');
  assert.equal(a.broadcast, true);
  assert.equal(resolveSendGroup(state, 'B', {}).ok, false, 'B 属于两个组，不能默认广播');
  assert.match(resolveSendGroup(state, 'B', {}).error, /G1 \(room-1\).*G2 \(room-2\)/);
  const explicit = resolveSendGroup(state, 'B', {group: ' g2 '});
  assert.equal(explicit.ok, true);
  assert.equal(explicit.room.id, 'room-2');
  assert.equal(resolveSendGroup(state, 'B', {group: 'room-1'}).room.id, 'room-1');
  assert.equal(resolveSendGroup(state, 'B', {group: 'G1'}).room.id, 'room-1');
  assert.equal(resolveSendGroup(state, 'B', {group: 'Gmissing'}).ok, false);
  assert.equal(resolveSendGroup(state, 'X', {group: 'G2'}).ok, false);
  assert.equal(resolveSendGroup(state, 'X', {}).ok, false, '归档组成员不是存活组成员');
  assert.equal(resolveSendGroup(state, 'U', {}).ok, false);
  assert.equal(resolveSendGroup(state, 'B', {to: '*', group: 'room-2'}).broadcast, true);
  assert.equal(resolveSendGroup(state, 'B', {to: 'group', group: 'room-2'}).broadcast, true);
  assert.equal(resolveSendGroup(state, 'B', {to: '', group: 'room-2'}).broadcast, true);
});

test('resolveSendGroup：直发搜共有组/显式组，离线 id 可用，重名显示名需拒绝', () => {
  const state = routingState();
  const oneShared = resolveSendGroup(state, 'A', {to: 'B'});
  assert.equal(oneShared.ok, true);
  assert.equal(oneShared.broadcast, false);
  assert.equal(oneShared.room.id, 'room-1');
  assert.equal(oneShared.targetId, 'B');

  assert.equal(resolveSendGroup(state, 'A', {to: 'C'}).ok, false, 'A 与 C 没有共有存活组');
  assert.equal(resolveSendGroup(state, 'A', {to: 'B', group: 'G2'}).ok, false, '不能指定自己不属于的组');
  assert.equal(resolveSendGroup(state, 'B', {to: 'C'}).room.id, 'room-2');
  assert.equal(resolveSendGroup(state, 'B', {to: 'D'}).ok, false, 'B 与 D 共有两个组，必须传 group');
  assert.match(resolveSendGroup(state, 'B', {to: 'D'}).error, /G1 \(room-1\).*G2 \(room-2\)/);
  assert.equal(resolveSendGroup(state, 'B', {to: 'D', group: 'G2'}).room.id, 'room-2');
  assert.equal(resolveSendGroup(state, 'B', {to: 'A', group: 'room-1'}).room.id, 'room-1');
  assert.equal(resolveSendGroup(state, 'B', {to: 'C', group: 'G1'}).ok, false, 'C 不在 G1');
  assert.equal(resolveSendGroup(state, 'B', {to: 'U'}).ok, false, '未分组不可达');
  assert.equal(resolveSendGroup(state, 'B', {to: 'nobody'}).ok, false);

  const names = [{id: 'B', name: '同名'}, {id: 'D', name: '同名'}, {id: 'C', name: 'C 显示名'}];
  const ambiguous = resolveSendGroup(state, 'B', {to: '同名', onlineNames: names});
  assert.equal(ambiguous.ok, false);
  assert.match(ambiguous.error, /B.*D/);
  assert.equal(resolveSendGroup(state, 'B', {to: 'C 显示名', onlineNames: names, group: 'G2'}).targetId, 'C');
});

test('resolveReplyGroup：请求自带 room 优先并校验双方仍在组内，旧请求仅在唯一共有组回退', () => {
  const state = routingState();
  const request = {id: 'r1', from: 'A', to: 'B', room: 'room-1'};
  assert.equal(resolveReplyGroup(state, 'B', request).room.id, 'room-1');
  assert.equal(resolveReplyGroup(state, 'B', request, 'G1').room.id, 'room-1');
  assert.equal(resolveReplyGroup(state, 'B', request, 'G2').ok, false, '不能把已有组的请求改到另一组');
  assert.equal(resolveReplyGroup(state, 'C', request).ok, false, 'C 不是 room-1 的成员');
  assert.equal(resolveReplyGroup(state, 'A', {...request, from: 'C'}).ok, false, '请求发起者已不在组内');
  assert.equal(resolveReplyGroup(state, 'B', {...request, room: 'room-3'}).ok, false, '归档组请求不能回复');
  assert.equal(resolveReplyGroup(state, 'B', {...request, room: 'room-gone'}).ok, false, '未知组请求不能回复');
  assert.equal(resolveReplyGroup(state, 'B', {...request, from: 'C'}).ok, false, '发起者已离开组时不能回复');

  const legacy = {id: 'r0', from: 'A', to: 'B', room: ''};
  assert.equal(resolveReplyGroup(state, 'B', legacy).room.id, 'room-1', '双方唯一共有存活组时自动回退');
  const oldMany = {id: 'r2', from: 'D', to: 'B', room: ''};
  assert.equal(resolveReplyGroup(state, 'B', oldMany).ok, false);
  assert.match(resolveReplyGroup(state, 'B', oldMany).error, /G1 \(room-1\).*G2 \(room-2\)/);
  assert.equal(resolveReplyGroup(state, 'B', oldMany, 'G2').room.id, 'room-2');
  const oldNone = {id: 'r3', from: 'C', to: 'A', room: ''};
  assert.equal(resolveReplyGroup(state, 'A', oldNone).ok, false);
});

test('读取消息时按该组历史名解析 ref，并按存活/归档/未知/无组派生字段', () => {
  const rooms = [
    {id: 'default', name: DEFAULT_ROOM_NAME, nameHistory: [DEFAULT_ROOM_NAME], docRoots: []},
    {id: 'room-1', name: '新组', nameHistory: ['旧组', '新组'], docRoots: []},
    {id: 'room-2', name: '已删组', nameHistory: ['已删组'], docRoots: [], deletedAt: '2026-01-01T00:00:00.000Z'},
  ];
  const state = {version: 2, seq: 2, rooms, memberships: {}};
  const live = decorateMessage(state, {id: 'm1', room: 'room-1', ref: 'Mailbox/旧组/sub/报告.md'});
  assert.equal(live.roomName, '新组');
  assert.equal(live.roomDeleted, false);
  assert.equal(live.docDir, 'Mailbox/新组/');
  assert.equal(live.docIssue, null);
  assert.equal(live.ref, 'Mailbox/新组/sub/报告.md');
  assert.equal(live.refOriginal, 'Mailbox/旧组/sub/报告.md');
  assert.deepEqual(resolveMessageRef(state, 'room-1', 'Mailbox/其他/x.md'), {ref: 'Mailbox/其他/x.md'});
  assert.deepEqual(resolveMessageRef(state, '', 'Mailbox/旧组/x.md'), {ref: 'Mailbox/旧组/x.md'});
  assert.deepEqual(resolveMessageRef(state, 'room-1', 'Mailbox/旧组/../escape.md'), {ref: 'Mailbox/旧组/../escape.md'}, '读取时不规范化越界引用');
  assert.equal(decorateMessage(state, {id: 'm2', room: 'room-2', ref: 'mailbox\\已删组\\a.md'}).roomDeleted, true);
  assert.equal(decorateMessage(state, {id: 'm2', room: 'room-2', ref: 'mailbox\\已删组\\a.md'}).ref, 'Mailbox/已删组/a.md');
  const unknown = decorateMessage(state, {id: 'm3', room: 'room-gone'});
  assert.deepEqual([unknown.roomName, unknown.roomDeleted, unknown.docDir], [null, true, null]);
  const old = decorateMessage(state, {id: 'm4'});
  assert.deepEqual([old.room, old.roomName, old.roomDeleted, old.docDir], ['', null, false, null]);
  const dup = normalizeGroupState({version: 2, rooms: [{id: 'default', name: DEFAULT_ROOM_NAME, nameHistory: [DEFAULT_ROOM_NAME], docRoots: []}, {id: 'room-1', name: '同名', nameHistory: ['同名'], docRoots: []}, {id: 'room-2', name: '同名', nameHistory: ['同名'], docRoots: []}], memberships: {}}).state;
  const same = decorateMessage(dup, {id: 'm5', room: 'room-1'});
  assert.equal(same.docDir, null);
  assert.equal(same.docIssue.code, 'duplicate-name');
});

test('发送前只允许当前/历史组目录内的 Mailbox 引用，旧名规范化为当前名', () => {
  const unique = {id: 'room-1', name: '新组', nameHistory: ['旧组', '新组'], docRoots: []};
  const rooms = [{id: 'default', name: DEFAULT_ROOM_NAME, nameHistory: [DEFAULT_ROOM_NAME], docRoots: []}, unique];
  assert.deepEqual(normalizeOutgoingRef('Mailbox/旧组/a/b.md', unique, rooms), {ok: true, ref: 'Mailbox/新组/a/b.md'});
  assert.deepEqual(normalizeOutgoingRef('mailbox\\新组\\a.md', unique, rooms), {ok: true, ref: 'Mailbox/新组/a.md'});
  assert.deepEqual(normalizeOutgoingRef('src/report.md', unique, rooms), {ok: true, ref: 'src/report.md'});
  assert.deepEqual(normalizeOutgoingRef('', unique, rooms), {ok: true, ref: ''});
  assert.equal(normalizeOutgoingRef('Mailbox/a.md', unique, rooms).ok, false);
  assert.equal(normalizeOutgoingRef('Mailbox/别的组/a.md', unique, rooms).ok, false);
  assert.equal(normalizeOutgoingRef('Mailbox/旧组/', unique, rooms).ok, false);
  assert.equal(normalizeOutgoingRef('Mailbox/新组/../escape.md', unique, rooms).ok, false);
  assert.equal(normalizeOutgoingRef('Mailbox/新组/sub/../../escape.md', unique, rooms).ok, false);
  assert.equal(normalizeOutgoingRef('Mailbox/新组/./report.md', unique, rooms).ok, false);
  assert.equal(normalizeOutgoingRef('Mailbox/新组/.. /report.md', unique, rooms).ok, false);
  const invalid = {id: 'room-9', name: 'bad/name', nameHistory: ['bad/name'], docRoots: []};
  assert.equal(normalizeOutgoingRef('Mailbox/bad/name/a.md', invalid, [...rooms, invalid]).ok, false);
  assert.equal(normalizeOutgoingRef('src/ok.md', invalid, [...rooms, invalid]).ok, true, '普通 ref 不受文档目录限制');
  const dupRoom = {id: 'room-8', name: '同名', nameHistory: ['同名'], docRoots: []};
  assert.equal(normalizeOutgoingRef('Mailbox/同名/a.md', dupRoom, [...rooms, dupRoom, {id: 'room-7', name: '同名', nameHistory: ['同名']}]).ok, false);
});

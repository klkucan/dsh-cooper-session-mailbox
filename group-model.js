// Pure group/membership/document helpers shared by the Host plugin and its tests.

export const DEFAULT_ROOM = 'default';
export const DEFAULT_ROOM_NAME = '默认对话组';
export const MAX_GROUP_NAME_LENGTH = 40;

const RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  ...Array.from({ length: 9 }, (_, index) => `COM${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `LPT${index + 1}`),
]);

/** Case/whitespace-insensitive key used only for name uniqueness and directory lookup. */
export function nameKey(value) {
  return String(value ?? '').trim().toLowerCase();
}

/** Return null for a valid group/folder name, otherwise a user-readable message. */
export function validateGroupName(value) {
  if (typeof value !== 'string') return '组名必须是字符串。';
  const name = value.trim();
  const length = [...name].length;
  if (length === 0) return '组名不能为空。';
  if (length > MAX_GROUP_NAME_LENGTH) return `组名不能超过 ${MAX_GROUP_NAME_LENGTH} 个字符。`;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) return '组名不能包含控制字符。';
  if (/[<>:"/\\|?*]/.test(name)) return '组名不能包含 < > : " / \\ | ? * 这些字符。';
  if (name.endsWith('.')) return '组名不能以点号结尾。';
  if (name === '.' || name === '..') return '组名不能是 . 或 ..。';
  const base = name.split('.')[0].replace(/[ .]+$/u, '').toUpperCase();
  if (RESERVED_NAMES.has(base)) return '组名不能使用 Windows 保留设备名。';
  return null;
}

/** Find a conflicting room (live or archived) other than exceptRoomId. */
export function findConflict(rooms, name, exceptRoomId = null) {
  const key = nameKey(name);
  return (Array.isArray(rooms) ? rooms : []).find(room => room.id !== exceptRoomId && nameKey(room.name) === key) || null;
}

/** Smallest unused automatic label, considering live and archived names. */
export function autoGroupName(rooms) {
  for (let serial = 1; ; serial += 1) {
    const candidate = `对话组 ${serial}`;
    if (!findConflict(rooms, candidate)) return candidate;
  }
}

/** Return the complete (deduplicated) name history with newName appended last. */
export function nameHistoryWith(room, newName) {
  const key = nameKey(newName);
  const history = Array.isArray(room?.nameHistory) ? room.nameHistory.filter(name => typeof name === 'string') : [];
  return [...history.filter(name => nameKey(name) !== key), newName];
}

/** null when the room's name may be used for its document folder, otherwise an issue object. */
export function docIssueFor(room, rooms) {
  if (!room) return null;
  if (validateGroupName(room.name) !== null) {
    return { code: 'invalid-name', message: '组名不能用作文件夹名，请先改名启用文档目录。' };
  }
  if (findConflict(rooms, room.name, room.id)) {
    return { code: 'duplicate-name', message: '组名与其他组重名，请先改名启用文档目录。' };
  }
  return null;
}

/** Derived document directory and issue (never stored in groups.json). */
export function docInfoFor(room, rooms) {
  const docIssue = docIssueFor(room, rooms);
  return {
    docDir: docIssue ? null : `Mailbox/${String(room.name).trim()}/`,
    docIssue,
  };
}

/** Value-only state with the one default room and no memberships. */
export function emptyGroupState() {
  return {
    version: 2,
    seq: 0,
    rooms: [{ id: DEFAULT_ROOM, name: DEFAULT_ROOM_NAME, nameHistory: [DEFAULT_ROOM_NAME], docRoots: [] }],
    memberships: {},
  };
}

function uniqueStrings(value) {
  const out = [];
  if (!Array.isArray(value)) return out;
  for (const item of value) {
    if (typeof item !== 'string' || out.includes(item)) continue;
    out.push(item);
  }
  return out;
}

/**
 * Read v1 or v2 data into the canonical v2 shape. `changed` is true when the input should be
 * written back (migration or lightweight v2 normalization). Pure and idempotent.
 */
export function normalizeGroupState(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { state: emptyGroupState(), changed: false };
  }
  const isV2 = input.version === 2;
  const rawRooms = Array.isArray(input.rooms) ? input.rooms : [];
  const rooms = [];
  const seen = new Set();
  for (const raw of rawRooms) {
    if (!raw || typeof raw.id !== 'string' || !raw.id || seen.has(raw.id)) continue;
    seen.add(raw.id);
    const name = typeof raw.name === 'string' ? raw.name : String(raw.name ?? '');
    if (!isV2) {
      rooms.push({ id: raw.id, name, nameHistory: [name], docRoots: [] });
      continue;
    }
    const history = Array.isArray(raw.nameHistory) ? raw.nameHistory.filter(value => typeof value === 'string') : [];
    const recorded = { id: raw.id, name, nameHistory: nameHistoryWith({ nameHistory: history }, name), docRoots: uniqueStrings(raw.docRoots) };
    if (raw.id !== DEFAULT_ROOM && typeof raw.deletedAt === 'string' && raw.deletedAt) recorded.deletedAt = raw.deletedAt;
    rooms.push(recorded);
  }
  if (!rooms.some(room => room.id === DEFAULT_ROOM)) {
    rooms.unshift({ id: DEFAULT_ROOM, name: DEFAULT_ROOM_NAME, nameHistory: [DEFAULT_ROOM_NAME], docRoots: [] });
    seen.add(DEFAULT_ROOM);
  }
  // The default room is always the first room in the canonical order.
  rooms.sort((left, right) => Number(right.id === DEFAULT_ROOM) - Number(left.id === DEFAULT_ROOM));

  let seq = Math.max(0, Math.floor(Number(input.seq) || 0));
  for (const room of rooms) {
    const serial = /^room-(\d+)$/.exec(room.id);
    if (serial) seq = Math.max(seq, Number(serial[1]));
  }

  const memberships = {};
  if (!isV2) {
    for (const [sessionId, roomId] of Object.entries(input.assignments && typeof input.assignments === 'object' ? input.assignments : {})) {
      memberships[sessionId] = rooms.some(room => room.id === roomId) ? [roomId] : [];
    }
    for (const sessionId of Array.isArray(input.ungrouped) ? input.ungrouped : []) {
      if (typeof sessionId === 'string') memberships[sessionId] = [];
    }
  } else {
    const liveIds = new Set(rooms.filter(room => !room.deletedAt).map(room => room.id));
    for (const [sessionId, ids] of Object.entries(input.memberships && typeof input.memberships === 'object' ? input.memberships : {})) {
      memberships[sessionId] = uniqueStrings(ids).filter(roomId => liveIds.has(roomId));
    }
  }

  const state = { version: 2, seq, rooms, memberships };
  return { state, changed: JSON.stringify(state) !== JSON.stringify(input) };
}

export function roomById(state, roomId) {
  return state.rooms.find(room => room.id === roomId) || null;
}

export function liveRoomById(state, roomId) {
  const room = roomById(state, roomId);
  return room && !room.deletedAt ? room : null;
}

export function liveRooms(state) {
  return state.rooms.filter(room => !room.deletedAt);
}

export function liveGroupsOf(state, sessionId) {
  const ids = Array.isArray(state.memberships[sessionId]) ? state.memberships[sessionId] : [];
  return [...new Set(ids)].map(roomId => liveRoomById(state, roomId)).filter(Boolean);
}

export function liveRoomIdsOf(state, sessionId) {
  return liveGroupsOf(state, sessionId).map(room => room.id);
}

export function isMember(state, sessionId, roomId) {
  const ids = state.memberships[sessionId];
  return Array.isArray(ids) && ids.includes(roomId);
}

export function membersOf(state, roomId) {
  return Object.keys(state.memberships).filter(sessionId => isMember(state, sessionId, roomId));
}

const candidateList = rooms => rooms.map(room => `${room.name} (${room.id})`).join(', ');
const failure = error => ({ ok: false, error });

/** Resolve an explicit group argument among the caller's current live groups. */
export function resolveOwnGroup(state, sessionId, groupArg) {
  if (typeof groupArg !== 'string') return failure('The group argument must be a string.');
  const token = groupArg.trim();
  if (!token) return failure('The group argument is empty. Pass a group name or id.');
  const own = liveGroupsOf(state, sessionId);
  const byId = own.find(room => room.id === token);
  if (byId) return { ok: true, room: byId };
  const key = nameKey(token);
  const matches = own.filter(room => nameKey(room.name) === key);
  if (matches.length === 1) return { ok: true, room: matches[0] };
  if (matches.length > 1) {
    return failure(`Multiple of your conversation groups are named "${token}": ${candidateList(matches)}. Pass the group id in the group field.`);
  }
  const known = roomById(state, token);
  if (known) {
    return failure(known.deletedAt
      ? `Conversation group "${token}" has been deleted and cannot be used.`
      : `You are not a member of conversation group "${token}".`);
  }
  return failure(`You are not in a live conversation group named "${token}".`);
}

/**
 * Resolve which one group a send belongs to (broadcast or direct). `onlineNames` contains
 * `{id, name}` for currently enrolled sessions; ids may also target offline saved members.
 */
export function resolveSendGroup(state, senderId, options = {}) {
  const rawGroup = options.group;
  if (rawGroup !== undefined && rawGroup !== null && typeof rawGroup !== 'string') {
    return failure('The group argument must be a string.');
  }
  const groupToken = typeof rawGroup === 'string' ? rawGroup.trim() : '';
  let explicit = null;
  if (groupToken) {
    const own = resolveOwnGroup(state, senderId, groupToken);
    if (!own.ok) return own;
    explicit = own.room;
  }
  const ownGroups = liveGroupsOf(state, senderId);
  const to = options.to;
  const broadcast = to === undefined || to === null || to === '' || to === '*' || to === 'group';

  if (broadcast) {
    if (explicit) return { ok: true, room: explicit, broadcast: true };
    if (ownGroups.length === 0) return failure('This session is not in any live conversation group; pick one in the Mailbox dashboard.');
    if (ownGroups.length > 1) {
      return failure(`This session is in multiple conversation groups: ${candidateList(ownGroups)}. Pass group to choose one.`);
    }
    return { ok: true, room: ownGroups[0], broadcast: true };
  }

  const scope = explicit ? [explicit] : ownGroups;
  if (scope.length === 0) return failure('This session is not in any live conversation group; pick one in the Mailbox dashboard.');
  const toText = String(to);
  let targetId = scope.map(room => membersOf(state, room.id)).flat().find(id => id === toText) || null;
  if (!targetId) {
    const names = Array.isArray(options.onlineNames) ? options.onlineNames : [];
    const matches = [...new Set(names
      .filter(entry => entry && typeof entry.id === 'string' && entry.name === toText && scope.some(room => isMember(state, entry.id, room.id)))
      .map(entry => entry.id))];
    if (matches.length > 1) {
      return failure(`Multiple sessions are named "${toText}": ${matches.join(', ')}. Use the session id instead.`);
    }
    if (matches.length === 1) targetId = matches[0];
  }
  if (!targetId) {
    return failure(explicit
      ? `No session named or identified as "${toText}" is in conversation group "${explicit.name}" (${explicit.id}).`
      : `No session named or identified as "${toText}" is in any of your live conversation groups.`);
  }
  if (explicit) return { ok: true, room: explicit, targetId, broadcast: false };
  const shared = ownGroups.filter(room => isMember(state, targetId, room.id));
  if (shared.length === 0) return failure(`You and "${toText}" do not share any live conversation group.`);
  if (shared.length > 1) {
    return failure(`You and "${toText}" share multiple live conversation groups: ${candidateList(shared)}. Pass group to choose one.`);
  }
  return { ok: true, room: shared[0], targetId, broadcast: false };
}

/** Resolve the group for a reply, preferring the request's own room and falling back for old messages. */
export function resolveReplyGroup(state, replierId, request, groupArg) {
  if (groupArg !== undefined && groupArg !== null && typeof groupArg !== 'string') {
    return failure('The group argument must be a string.');
  }
  const token = typeof groupArg === 'string' ? groupArg.trim() : '';
  let explicit = null;
  if (token) {
    const own = resolveOwnGroup(state, replierId, token);
    if (!own.ok) return own;
    explicit = own.room;
  }
  const requestRoomId = typeof request?.room === 'string' ? request.room : '';
  if (requestRoomId) {
    const room = liveRoomById(state, requestRoomId);
    if (!room) return failure(`The request's conversation group (${requestRoomId}) is no longer active, so it cannot be answered.`);
    if (!isMember(state, replierId, room.id)) {
      return failure(`You are no longer a member of the request's conversation group "${room.name}" (${room.id}).`);
    }
    if (!isMember(state, request.from, room.id)) {
      return failure(`The request's sender is no longer in conversation group "${room.name}" (${room.id}), so the request cannot be answered.`);
    }
    if (explicit && explicit.id !== room.id) {
      return failure(`This request belongs to conversation group "${room.name}" (${room.id}); a reply cannot be moved to another group.`);
    }
    return { ok: true, room };
  }
  const senderGroups = liveGroupsOf(state, request?.from);
  const candidates = liveGroupsOf(state, replierId).filter(room => senderGroups.some(other => other.id === room.id));
  if (explicit) {
    const selected = candidates.find(room => room.id === explicit.id);
    if (!selected) return failure(`Conversation group "${explicit.name}" (${explicit.id}) is not a live group you share with the request's sender.`);
    return { ok: true, room: selected };
  }
  if (candidates.length === 0) return failure("You and the request's sender do not share any live conversation group, so this old request cannot be answered.");
  if (candidates.length > 1) {
    return failure(`You and the request's sender share multiple live conversation groups: ${candidateList(candidates)}. Pass group to choose one.`);
  }
  return { ok: true, room: candidates[0] };
}

// A document reference must stay inside the group folder. Besides '.' and '..', reject
// components that Windows would normalise to one of them through trailing dots/spaces.
function hasUnsafeMailboxTail(tail) {
  if (!tail) return true;
  return tail.split('/').some(part => {
    const stripped = part.replace(/[ .]+$/u, '');
    return stripped === '' || stripped === '.' || stripped === '..';
  });
}

/** Parse Mailbox/<dir>/<file> references; returns null when the value is not a Mailbox path. */
export function parseMailboxRef(ref) {
  if (typeof ref !== 'string') return null;
  const match = /^mailbox[\\/]/i.exec(ref);
  if (!match) return null;
  const rest = ref.slice(match[0].length);
  const parts = rest.split(/[\\/]+/).filter(Boolean);
  const dir = parts.shift() || '';
  return { dir, tail: parts.join('/') };
}

/**
 * Reading rule: use only the group of the message to map old directory names to the current
 * name. Never rewrites the stored message.
 */
export function resolveMessageRef(state, roomId, ref) {
  const parsed = parseMailboxRef(ref);
  if (!parsed) return { ref };
  const room = typeof roomId === 'string' && roomId ? roomById(state, roomId) : null;
  if (!room) return { ref };
  const key = nameKey(parsed.dir);
  const names = [room.name, ...(Array.isArray(room.nameHistory) ? room.nameHistory : [])];
  if (!parsed.dir || !parsed.tail || hasUnsafeMailboxTail(parsed.tail) || !names.some(name => nameKey(name) === key)) return { ref };
  const canonical = `Mailbox/${String(room.name).trim()}/${parsed.tail}`;
  return canonical === ref ? { ref } : { ref: canonical, refOriginal: ref };
}

/**
 * Writing rule: a Mailbox/... ref is allowed only inside the chosen group's enabled document
 * folder (current or historical name); old names are stored as the current canonical path.
 */
export function normalizeOutgoingRef(ref, room, rooms) {
  if (typeof ref !== 'string' || ref === '') return { ok: true, ref: typeof ref === 'string' ? ref : '' };
  const parsed = parseMailboxRef(ref);
  if (!parsed) return { ok: true, ref };
  const issue = docIssueFor(room, rooms);
  if (issue) {
    return failure(`This group's name cannot be used as a document folder yet (${issue.code}); 请先改名启用该组文档目录，不能使用 Mailbox/ 引用。`);
  }
  if (!parsed.dir || !parsed.tail) {
    return failure('A Mailbox ref must point to a file inside Mailbox/<current group name>/; root-level Mailbox refs are not allowed.');
  }
  if (hasUnsafeMailboxTail(parsed.tail)) {
    return failure('A Mailbox ref must stay inside Mailbox/<current group name>/; "." and ".." path segments are not allowed.');
  }
  const names = [room.name, ...(Array.isArray(room.nameHistory) ? room.nameHistory : [])];
  if (!names.some(name => nameKey(name) === nameKey(parsed.dir))) {
    return failure(`Mailbox ref "${ref}" must point inside this group's document folder (${docInfoFor(room, rooms).docDir}).`);
  }
  return { ok: true, ref: `Mailbox/${String(room.name).trim()}/${parsed.tail}` };
}

/** Add the derived message fields without modifying the stored message object. */
export function decorateMessage(state, message) {
  const roomId = typeof message?.room === 'string' ? message.room : '';
  let roomName = null;
  let roomDeleted = false;
  let docDir = null;
  let docIssue = null;
  if (roomId) {
    const room = roomById(state, roomId);
    if (room) {
      roomName = room.name;
      roomDeleted = Boolean(room.deletedAt);
      ({ docDir, docIssue } = docInfoFor(room, state.rooms));
    } else {
      roomDeleted = true;
    }
  }
  const resolved = resolveMessageRef(state, roomId, message?.ref);
  const decorated = { ...message, room: roomId, roomName, roomDeleted, docDir, docIssue };
  if ('ref' in (message || {}) || 'ref' in resolved) decorated.ref = resolved.ref;
  if (resolved.refOriginal !== undefined) decorated.refOriginal = resolved.refOriginal;
  return decorated;
}

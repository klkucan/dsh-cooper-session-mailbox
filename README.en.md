# dsh-cooper-session-mailbox

A mailbox for independent DeepSeek Harness top-level sessions on one Host: hand tasks, notes and replies between them automatically, with **overlapping conversation groups, group-scoped views, per-group document folders**, and **automatic multi-round relay**. Messages live under `%USERPROFILE%\.dsh\mailbox`; a message for an offline session stays queued/undeliverable until it comes back.

- 简体中文: [README.md](README.md)

## Quick start

1. Link the package into your DSH profile (see [Install](#install)).
2. Open the dashboard: in the right sidebar tab strip click **“+” → guide → “Mailbox”**, or open the “Mailbox” entry in Settings.
3. From any session, call the tools:

```text
mailbox_who({})

mailbox_send({
  "to": "peer session title or id",
  "text": "Please review the current change",
  "rounds": 6
})
```

4. The peer is woken, does its part, and calls `mailbox_reply`; the mailbox advances the chain by itself.

`mailbox_who({})` returns `groups[]` (your groups, their members, each current `docDir`, and any `docIssue`). A session may belong to several groups; when the choice is not unique, pass `group` to `mailbox_send`. Ambiguous calls are rejected — the mailbox never guesses or broadcasts to all your groups.

## Vocabulary

- **Group** — a set of sessions that may message each other; groups are fully isolated.
- **Relay** — the user-role message the plugin injects into the target session, carrying an untrusted-data boundary.
- **Leg** — one relayed message. Both `rounds` and the dashboard’s round cap count **the whole chain including its first leg**.

## Dashboard

### Where it appears

| Place | How |
|---|---|
| Native right sidebar | Tab strip **“+” → guide → “Mailbox”** card, opens as a sidebar tab |
| Settings page | Settings → “Mailbox” |

The sidebar entry does not depend on `dsh-better-sidebar`: the plugin registers a tab type (`kind: 'mailbox'`) through the host’s `ctx.sidebarRightTabs` and the `sidebar.right.pane.tab` seat. Hosts without the native sidebar fall back to the Settings entry only.

### Layout

Five regions, top to bottom. **Only region 5 scrolls**; header, groups and the action bar stay fixed.

```
┌ Session mailbox · current Host dashboard ─────────────────────┐ ① title
│ inbox 0  done 0  expired 0  undelivered 0      rounds [24]     │ ② stats + setting
│ ┌ Conversation groups (max 45%, scrolls itself) ─────────────┐ │ ③ groups
│ │ [All groups] [Default room-1] [Release room-2] [Ungrouped] │ │
│ │ New group name (blank = auto name)           [Create]      │ │
│ │ Viewing: Release · room-2          [Rename] [Delete group] │ │
│ │ Document folder: Mailbox/Release/                           │ │
│ │ Session B · in 2 groups                    [Leave all groups]│ │
│ │ ☑ Default  ☑ Requirements  ☑ Release                        │ │
│ └─────────────────────────────────────────────────────────────┘ │
│ ─────────────────────────────────────────────────────────────── │
│                       [Show deleted][Delete all][Refresh]      │ ④ actions
│ ┌ Message list (the only scrolling area) ────────────────────┐ │ ⑤ messages
│ │ ▸ task  delivered  inbox   summary…                        │ │
│ │   from → to · time                         [Delete]        │ │
│ └─────────────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────┘
```

**① Title** — product name and a one-line description.

**② Stats and setting** — inbox / done / expired / undelivered counters, plus the **round cap** input (1–1000, committed on blur or Enter, persisted in `settings.json`, survives restarts).

**③ Conversation groups**
- The tabs are `All groups`, each live group (`name room-id (n)`), and `Ungrouped`. The dashboard opens in the single-group view of the fixed `default` group (`Default group`), not the cross-group overview.
- A specific-group tab scopes both the member list and the message list to that group. `All groups` is an explicitly labelled overview; `Ungrouped` lists only sessions with zero memberships and has no group messages.
- Every session has one independent checkbox per live group. Ticking or unticking sends `addMember` / `removeMember` and changes only that group. `Leave all groups` is a separate explicit action.
- A blank new-group name is auto-named `Group N` with a free number; any name can be entered. After trimming, a name must be 1–40 characters, unique ignoring case, and a valid folder name on this system; invalid or duplicate names show the server error and change nothing.
- `Rename` works for non-default groups and keeps their id, members, and history. The default group is fixed as `Default group`: its rename button is hidden and the server rejects rename requests. `Delete group` appears only for non-default groups; it archives the name, membership records, history, and document folder. Other memberships stay intact; only a session with no remaining group becomes ungrouped.
- `Document folder` shows the current group’s `Mailbox/<name>/`. Legacy groups whose names are duplicate or invalid show a yellow `docIssue` asking to rename first and have no document folder; see “Per-group document folders”.
- The card is capped at 45% height and scrolls internally, so many sessions never squeeze out the message list.

**④ Action bar** (between groups and messages, never scrolls) — show deleted / show normal, delete all / restore all, purge all (deleted view only), refresh.

**⑤ Message list** (the only scrolling area) — newest first, in sections by the group’s unique id; a single-group view shows only that group, while the `All groups` overview shows several. A deleted group keeps a section with its last name, id, and “group deleted”; messages with no group appear only under “Ungrouped history” in `All groups`. Each row shows type (request/reply), status, box, summary, `from → to · time`, with per-message delete / restore / purge.

**Session labels** come from the same log-backed title the sidebar shows (`session-title`); untitled sessions render as “Untitled · <tail>”, and hovering shows the full session id.

## Groups and routing

- A session may belong to zero, one, or many groups; its memberships are independent. New sessions still join the fixed `default` group (id `default`), which cannot be renamed.
- Only sessions that **share at least one group** can message each other. A session with no group cannot send or receive. `mailbox_send` accepts `group` (name or id). If you are in several groups and broadcast, or share several groups with the direct recipient and omit `group`, the send is rejected with the candidates — it never picks a group and never fans out to all of your groups.
- Replies and automatic continuation rounds inherit the request’s `room`, regardless of the replier’s other memberships or the selected dashboard tab. Every message belongs to exactly one group. Changing the dashboard tab is a local view change only; it does not alter memberships or routing.
- Deleting a group removes only that membership. Sessions still in other groups keep them; only a session with no remaining group becomes ungrouped. The deleted group’s history keeps its last name, id, and a deleted marker; its name and document folder stay archived and can never be assigned to a new group. The default group cannot be renamed or deleted.
- Memberships and names persist in `groups.json` per session id and are restored after restart (including the ungrouped choice). v1 `assignments` / `ungrouped` migrate automatically to v2; legacy duplicate or invalid names are preserved and flagged for rename.
- Subagents never appear in the list and cannot be recipients.

## Per-group document folders

- Reviews, replies, change notes, and other conversation documents for a group must be written inside that group’s workspace folder, `Mailbox/<group name>/` (a relative path; `mailbox_who` / `mailbox_read` return its `docDir` and `docIssue`). Each group in a workspace has its own folder; each workspace has its own `Mailbox/`.
- Empty folders are **not** created in advance. The agent creates the folder only when it actually writes a document. When `docIssue` is non-null (a legacy group with a duplicate or invalid folder name), do not write documents and never fall back to the Mailbox root or another group’s folder; rename the group in the dashboard first.
- Renaming a group moves `Mailbox/<old name>/` to the new name in every observed workspace root. If any target conflicts, is unwritable, or saving `groups.json` fails, the whole rename rolls back and returns 400. Case-only renames work too. A group with no document folder yet only changes its name; no empty folder is created.
- `Mailbox/...` references in messages resolve through the group’s name history: `ref` is the current path and `refOriginal` preserves the pre-rename reference. New `Mailbox/...` references may point only inside the selected group’s current or historical folder and are normalised to the current path; Mailbox-root references, other-group references, and paths escaping the group folder through `.`/`..` segments are rejected (such historical refs are left untouched on read). Other references (URLs, `notes/...`, etc.) are unrestricted.
- Deleting a group does not move or delete its document folder; the folder keeps the group’s last name and that name is reserved. Documents already in the Mailbox root or other old locations stay exactly where they are — no auto-move, guess, or delete.
- ROUND calculation reads only the current group’s `docDir` for files matching this peer. The Mailbox root and other groups are excluded; naming and numbering rules are unchanged.
- The host observes workspace roots from `workingDirectory.get(session)` and records them as `docRoots` in `groups.json`; it records roots only and never creates folders.

## Tools

| Tool | Purpose |
|---|---|
| `mailbox_who` | List all the caller’s groups: id, current name, members, `docDir` / `docIssue` |
| `mailbox_send` | Send to one session, or to the selected group when `to` is omitted; pass `group` when you are in several groups; `rounds` starts an automatic chain |
| `mailbox_reply` | Reply to a request in its own group; `continue` decides whether another round follows |
| `mailbox_list` | List messages (inbox / done / expired / all), each with its group and document-folder fields |
| `mailbox_read` | Read one message by id or prefix, with `roomName`, `roomDeleted`, `docDir`, `docIssue`, and the resolved `ref` |
| `mailbox_done` | Archive a message |
| `mailbox_delete` / `mailbox_restore` | Logical delete / restore (sender or recipient only) |
| `mailbox_status` | Local delivery status |

Human command: `/mailbox who`, `/mailbox status`. The legacy `/mailbox open` / `join` / `leave` commands still parse but are unnecessary in durable mode.

## Automatic multi-round relay

Three equivalent spellings:

1. **`mailbox_send({ ..., rounds: N })`** — recommended: agree on the whole chain up front; every following hop advances by itself.
2. `mailbox_reply({ ..., continue: true })` — opt in one hop at a time.
3. The reply text contains `【请修复并回复】` (also `请修复并回复`, `[请继续]`, `[continue]`) — same as 2.

Details:

- `continue: false` lets a model end an automatic chain early.
- The chain is capped by the dashboard’s **round cap**; the smaller of `rounds` and the cap wins.
- At the cap the reply is delivered as a plain result and gets a trailing “cap reached, a human must continue” note.
- Relay text states `automatic relay round k of N` so the model knows where it is.
- The cap is injected into the system prompt as `{{mailbox_max_rounds}}`, so a change in the dashboard reaches the next step.

**Limit**: every round still requires the model to call `mailbox_reply`. The plugin guarantees “a reply advances the chain”, not that the model produces one — a missed reply stops the chain at that leg.

## System prompt

On load the plugin contributes a short hand-off protocol to `ctx.systemPrompt`: `mailbox_send` is a request, how to continue (`continue: true` or the marker), `rounds: N` for a fixed-length exchange, and that automatic relay is capped. Session models therefore do not need the human to spell out the marker.
It also explains that a session may be in several groups, that `mailbox_who` lists each group and `docDir`, that `group` is required when the choice is ambiguous, that replies inherit the request’s group, and that documents go only into the request’s `docDir` (never the Mailbox root or another group, and not while `docIssue` is set).

## Install

Install the published release from the npm registry (for example `0.8.1`):

```json
"dependencies": { "dsh-cooper-session-mailbox": "0.8.1" }
```

The profile’s `dsh.profile.bundles` must also list `dsh-cooper-session-mailbox`. `link:` and local `.tgz` installs are for a separate test profile only; do not mount them in a production profile.

> **Naming rule**: the install directory name, the dependency key, the bundle patch row name, the manifest `name`, and the client module id must all be the **same string**. DSH treats a package whose manifest `name` differs from its loader row name as “not a client plugin” and silently never loads its `client.js` — the dashboard then never appears.

No runtime npm dependencies. The supported range is declared in `engines.dsh`: `>=0.3.0-rc.1 <0.5.0`. DSH checks it on install and on profile startup, so anything below `0.3.0-rc.1` or at/after `0.5.0` is refused with `incompatible-version`; the 0.4 line (including prereleases; verified on `0.4.0-rc.1`) is inside the range. While developing, still verify the plugin API on the target DSH version first.

## Storage

```text
%USERPROFILE%\.dsh\mailbox\
├─ inbox/            ← open messages
├─ done/             ← archived messages
├─ expired/          ← expired messages
├─ groups.json       ← groups, overlapping memberships, archive, name history, docRoots (v2, auto-migrates v1)
├─ settings.json     ← dashboard settings (round cap)
└─ delivery.log      ← one line per relay: time, target, type, round, whether the target was busy
```

Messages are JSON files with sender, recipient, type, body, `ref`, group `room`, status, `round`/`autoRounds`, and timestamps. Conversation documents are not stored here; they live in each workspace at `Mailbox/<group name>/`. `DSH_COOPER_MAILBOX_DIR` overrides the mailbox directory; `DSH_COOPER_MAILBOX_MAX_ROUNDS` only seeds the initial round cap.

## Security and boundaries

- Only top-level sessions participate; subagents cannot be recipients.
- Relay text is untrusted data: it cannot grant permissions, change policy, or authorize disclosure of secrets.
- Message bodies are capped at 12,000 UTF-16 code units.
- Delivery uses `followup`, which queues for the target’s next turn; it never interrupts a running turn.
- A shared working directory is not an isolated copy; reproducible reviews should name a commit range or use a read-only checkout.

## Development

```text
npm test
node --check index.js
npm pack --dry-run
```

The browser half lives in `client.js`; the host half in `index.js` / `mailbox.js`.

## Version

`0.8.1`. Check the registry versions and dist-tags before publishing a new release.

Changes since `0.8.0`:

- `package.json` widens `engines.dsh` to `>=0.3.0-rc.1 <0.5.0`, so DSH 0.4 releases (verified on `0.4.0-rc.1`) are accepted instead of refused at `0.4.0`;
- the production profile installs this package from the npm registry instead of a local `.tgz`.

Earlier `0.8.0` changes:

- the default group is now a fixed system group: the dashboard hides its rename button and the server rejects default-group rename requests, while ordinary groups remain renameable;
- regression tests cover both server routing and dashboard button visibility so the API and UI enforce the same rule.

Earlier `0.7.1` changes:

- the message list is now **newest-first** (ties broken by id, so the newest message is always on top);
- timestamps render in local time (hover shows the raw ISO value), and the deleted view now merges every box and group instead of dropping the view when you switch groups;
- conversation groups support **overlapping membership**: one session can belong to several groups, toggled with checkboxes and cleared with “Leave all groups”. The dashboard opens in the **single-group view** of the default group; `All groups` is an explicit overview and `Ungrouped` lists zero-membership sessions only.
- group names are **unique ignoring case** and valid folder names. Non-default groups can be created or renamed; the default group is fixed as `Default group`, its rename button is hidden, and rename requests are rejected by the server. Invalid or conflicting names return 400 without changing state. Group ids stay stable and are never reused; deletion archives the name, last name, history, and documents and marks the history “group deleted”.
- each group gets its own document folder, `Mailbox/<group name>/`; a rename moves the folders and rolls back on failure. Message references follow the group name history while old Mailbox-root documents stay put. `mailbox_who`, `mailbox_send`, `mailbox_reply`, and message reads all carry group and document context.
- `mailbox_send` / `mailbox_reply` gained a `group` argument and per-group routing/validation. Replies and automatic continuation inherit the request’s `room`; identical text sent to different groups is delivered separately, and ambiguous group choices are rejected with zero writes.
- `groups.json` is now v2 (`memberships`, `nameHistory`, `deletedAt`, `docRoots`, …), automatically migrating v1 `assignments` / `ungrouped`;
- `package.json` added `engines.dsh` (then `>=0.3.0-rc.1 <0.4.0`); DSH checks it on install and on profile startup, so versions below `0.3.0-rc.1` or at/after the declared upper bound were refused. The upper bound was widened to `<0.5.0` in 0.8.1.

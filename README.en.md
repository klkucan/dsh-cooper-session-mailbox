# dsh-cooper-session-mailbox

A mailbox for independent DeepSeek Harness top-level sessions on one Host: hand tasks, notes and replies between them automatically, with **conversation groups** and **automatic multi-round relay**. Messages live under `%USERPROFILE%\.dsh\mailbox`; a message for an offline session stays queued/undeliverable until it comes back.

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
┌ Session mailbox  · current Host dashboard ─────────────┐ ① title
│ inbox 0  done 0  expired 0  undelivered 0   rounds [24]│ ② stats + setting
│ ┌ Conversation groups (max 45%, scrolls itself) ─────┐ │ ③ groups
│ │ (Default 2) (Group 1 3) (Ungrouped 1)  ＋           │ │
│ │ session A                                     [▾]   │ │
│ │ session B                                     [▾]   │ │
│ │ current: Group 1              [Delete group]        │ │
│ └─────────────────────────────────────────────────────┘ │
│ ─────────────────────────────────────────────────────── │
│                       [Show deleted][Delete all][Refresh]│ ④ actions
│ ┌ Message list (the only scrolling area) ─────────────┐ │ ⑤ messages
│ │ ▸ task  delivered  inbox   summary…                 │ │
│ │   from → to · time                       [Delete]   │ │
│ └─────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────┘
```

**① Title** — product name and a one-line description.

**② Stats and setting** — inbox / done / expired / undelivered counters, plus the **round cap** input (1–1000, committed on blur or Enter, persisted in `settings.json`, survives restarts).

**③ Conversation groups**
- Tabs: `Default (n)`, `Group N (n)`, `Ungrouped (n)`; the number is that group’s live session count.
- The active tab lists **only that group’s** sessions.
- A per-session dropdown moves it to another group or to “Ungrouped”.
- **＋** creates an empty group and switches to it; the default name reuses the **smallest free number**.
- On a non-default tab a **Delete group** button appears; members fall back to “Ungrouped”.
- The card is capped at 45% height and scrolls internally, so many sessions never squeeze out the message list.

**④ Action bar** (between groups and messages, never scrolls) — show deleted / show normal, delete all / restore all, purge all (deleted view only), refresh.

**⑤ Message list** (the only scrolling area) — type (request/reply), status, box, summary, `from → to · time`, with per-message delete / restore / purge.

**Session labels** come from the same log-backed title the sidebar shows (`session-title`); untitled sessions render as “Untitled · <tail>”, and hovering shows the full session id.

## Groups and routing

- A session belongs to at most one group; new sessions join the **default group** automatically.
- Only sessions **in the same group** can message each other; a cross-group send fails loudly.
- “Ungrouped” means out of the mailbox: it can neither send nor receive.
- Groups and membership persist in `groups.json` keyed by session id and are restored after a restart (including “Ungrouped”).
- Deleting a group moves its members to “Ungrouped”; the default group cannot be deleted.
- Subagents never appear in the list and cannot be recipients.

## Tools

| Tool | Purpose |
|---|---|
| `mailbox_who` | Show the caller’s group and members |
| `mailbox_send` | Send to one session, or the whole group when `to` is omitted; `rounds` starts an automatic chain |
| `mailbox_reply` | Reply to a request; `continue` decides whether another round follows |
| `mailbox_list` | List messages (inbox / done / expired / all) |
| `mailbox_read` | Read one message by id or prefix |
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

## Install

Link the checkout into the profile instead of naming a registry version:

```json
"dependencies": { "dsh-cooper-session-mailbox": "link:C:/path/to/dsh-cooper-session-mailbox" }
```

The profile’s `dsh.profile.bundles` must also list `dsh-cooper-session-mailbox`.

> **Naming rule**: the install directory name, the dependency key, the bundle patch row name, the manifest `name`, and the client module id must all be the **same string**. DSH treats a package whose manifest `name` differs from its loader row name as “not a client plugin” and silently never loads its `client.js` — the dashboard then never appears.

No runtime npm dependencies, no `engines.dsh` restriction; still verify the plugin API on the target DSH version first.

## Storage

```text
%USERPROFILE%\.dsh\mailbox\
├─ inbox/            ← open messages
├─ done/             ← archived messages
├─ expired/          ← expired messages
├─ groups.json       ← conversation groups and membership
├─ settings.json     ← dashboard settings (round cap)
└─ delivery.log      ← one line per relay: time, target, type, round, whether the target was busy
```

`DSH_COOPER_MAILBOX_DIR` overrides the directory; `DSH_COOPER_MAILBOX_MAX_ROUNDS` only seeds the initial round cap.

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

`0.3.0`, pinned locally and not bumped by routine changes.
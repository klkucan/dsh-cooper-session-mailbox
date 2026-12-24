# Prevent Default Group Rename Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans or superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** Prevent the built-in `default` conversation group from being renamed in both the dashboard and server API, while keeping ordinary group renaming unchanged.

**Architecture:** Add a server-side guard in `index.js` as the authoritative rule, add a dashboard condition in `client.js` so the default group has no rename button, and add regression coverage in existing group/dashboard tests. Restore the current profile’s default group name to `默认对话组` after code verification.

**Tech Stack:** Node.js ESM, built-in `node:test`, React-style plugin client, DSH local `.tgz` packaging.

**Spec:** User-approved design in conversation: default group cannot be renamed; ordinary groups can; server and UI both enforce it.

## Global Constraints

- Do not change npm package version or publish.
- Preserve existing ordinary-group rename behavior and document-directory rollback semantics.
- Use test-first development: each production change must follow a failing regression test.
- Reinstall only the local development `.tgz` package after verification.

## Review Focus

- Direct API rename of `default` must fail, not merely hide the button (test in `test/groups.test.js`).
- Dashboard must omit `名称修改` for the default group but retain it for non-default groups (test in `test/client.test.js`).
- The current default group name must be restored to `默认对话组` in the live profile after the fix.

---

### Task 1: Enforce the default-group rename rule

**Files:**
- Modify: `index.js`
- Test: `test/groups.test.js`

**Interfaces:**
- Existing `renameRoom(roomId, newName)` remains the public internal operation.
- New behavior: `renameRoom('default', ...)` throws `默认对话组不能改名。` before validation or directory moves.

- [ ] **Step 1: Write the failing test**
  Add a test that loads the host with a persisted default group and asserts a `renameRoom` action for `default` returns an error, leaves the default name unchanged, and does not alter its document directory. Keep an existing ordinary-group rename assertion to prove the non-default path remains supported.

- [ ] **Step 2: Run the focused test and verify it fails**
  Run: `node --test test/groups.test.js`
  Expected: the new default-rename assertion fails because the current implementation accepts the rename.

- [ ] **Step 3: Implement the minimal server guard**
  In `index.js`, inside `renameRoom(roomId, newName)`, add the `roomId === DEFAULT_ROOM` rejection immediately after the non-empty id check and before name validation/directory planning. Use the same wording as the existing delete guard style: `默认对话组不能改名。`.

- [ ] **Step 4: Run the focused test and verify it passes**
  Run: `node --test test/groups.test.js`
  Expected: PASS, including ordinary-group rename and rollback cases.

### Task 2: Hide the rename control for the default group

**Files:**
- Modify: `client.js`
- Test: `test/client.test.js`

**Interfaces:**
- `Board` continues rendering the group toolbar for the active room.
- For `activeRoom.id === 'default'`, render no `名称修改` button; for every other live room, retain the existing button and handler.

- [ ] **Step 1: Write the failing test**
  Add a dashboard test that builds the board with `tab: 'default'` and asserts no button has text `名称修改`; update/retain the non-default test asserting that the button exists.

- [ ] **Step 2: Run the focused test and verify it fails**
  Run: `node --test test/client.test.js`
  Expected: the new default-toolbar assertion fails because the button is currently rendered for all active rooms.

- [ ] **Step 3: Implement the minimal conditional rendering**
  Wrap the existing `名称修改` button in `activeRoom.id !== 'default' ? ... : null`. Leave the delete button’s existing non-default condition unchanged.

- [ ] **Step 4: Run the focused test and verify it passes**
  Run: `node --test test/client.test.js`
  Expected: PASS, with rename still available for `room-9`/ordinary rooms.

### Task 3: Verify, package, reinstall, and restore live profile data

**Files:**
- No source changes expected.
- Local artifact: `.dev/dsh-cooper-session-mailbox-0.7.1.tgz` (ignored development artifact).

- [ ] **Step 1: Run the full suite and static checks**
  Run: `node --test` and `node --check client.js; node --check index.js; git diff --check`.
  Expected: all tests pass; syntax checks pass; only pre-existing line-ending warnings are acceptable.

- [ ] **Step 2: Package the local test bundle**
  Run: `npm run pack:dev`.
  Expected: `.dev/dsh-cooper-session-mailbox-0.7.1.tgz` is created successfully.

- [ ] **Step 3: Replace the installed local bundle**
  Remove and reinstall `dsh-cooper-session-mailbox` through the DSH plugin manager using the local `.tgz`; verify the operation reports `application: applied` and bundle version `0.7.1`.

- [ ] **Step 4: Restore the default group name in the live profile**
  Use the dashboard/API to set the built-in default group back to `默认对话组` only if the server guard is not yet active; after installation, verify the default tab is named `默认对话组`, has no `名称修改` button, and an ordinary group still has the button.

- [ ] **Step 5: Report verification**
  Include test count, package path, installed version, and the UI result. Do not commit, push, or publish.

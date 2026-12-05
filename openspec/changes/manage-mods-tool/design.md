# Design

## Context

See `proposal.md`. The existing Minecraft Mod Manager (`frontend/src/widgets/instance/ModManager.vue`, `daemon/src/service/mod_service.ts`) scans `mods`/`plugins` folders for jars and is gated to Minecraft types in `ManagerBtns.vue`. The new "Manage Mods" tool is a separate, game-agnostic feature that sits beside it and only appears when a handler is registered for the instance type.

## Goals / Non-Goals

**Goals:**

- Game-agnostic mod management UI: list, enable/disable checkbox, server/client/both dropdown, add/delete.
- Per-game handler boundary; tool hidden when no handler exists for the instance type.
- Terreria reference handler (Mods folder + `.tmod` + `enabled.json`).
- Copyable, no-login mod pack download link (client + both mods), high-compression zip, auto-refreshed on change.
- Reuse existing Ant Design styling; minimal new CSS.

**Non-Goals:**

- Modify or replace the existing Minecraft Mod Manager.
- 7z binary dependency (zip via Node zlib is the portable output).
- User accounts/login for the pack download link (link is unguessable/short-lived, no auth required).
- Persisting mod metadata in a database (mods are files on disk).

## Decisions

### 1. Handler interface and registry

A `ModHandler` interface (daemon) exposes:

- `listMods(instance) -> ModEntry[]` where `ModEntry = { name, file, enabled, type: "server"|"client"|"both", size, mtime }`
- `setEnabled(instance, file, enabled) -> void`
- `addMod(instance, fileBuffer, fileName) -> void`
- `deleteMod(instance, file) -> void`
- `buildPackLink(instance) -> { url, fileName }` (returns a download URL + file name)
- `supports(instance) -> boolean`

A `ModHandlerRegistry` maps `instance.config.type -> ModHandler`. Handlers register themselves at module load. The registry exposes `getHandler(type)` and `hasHandler(type)`.

The frontend discovers handler support via a new daemon route `instance/mods/manage/capabilities` (returns `{ supported: boolean }`) before rendering the button/page.

### 2. Terreria handler

Conventions:
- Server root Mods folder: `<server root>/Mods/`
- Mod files: `<name>.tmod`
- Enabled list: `Mods/enabled.json` = JSON array of mod names with `.tmod` removed
- `setEnabled`: add/remove the name from `enabled.json`; disabled mods keep their file on disk (no `.deleted` rename for server mods since enabled.json is the source of truth). Client-only mods are never written to `enabled.json`.
- `addMod`: write the `.tmod` file to `Mods/`; if `type` is `server` or `both`, append to `enabled.json`; if `client`, do not.
- `deleteMod`: remove the `.tmod` file and remove from `enabled.json`.
- `buildPackLink`: zip all `.tmod` files where type is `client` or `both` (regardless of enabled state) into a pack.

The daemon exposes a config flag so an operator can point the handler at a custom Terreria server root if needed; by default it uses `instance.absoluteCwdPath()`.

### 3. Daemon routes

All under `instance/mods/manage/*`, gated by instance ownership in the panel:

- `GET .../capabilities?instanceUuid=&daemonId=` -> `{ supported: boolean }`
- `GET .../list?instanceUuid=&daemonId=` -> `{ mods: ModEntry[] }`
- `POST .../toggle` body `{ instanceUuid, daemonId, file, enabled }`
- `POST .../add` body `{ instanceUuid, daemonId, file (base64), fileName, type }`
- `POST .../delete` body `{ instanceUuid, daemonId, file }`
- `GET .../pack?instanceUuid=&daemonId=` -> generates zip, returns `{ downloadUrl, fileName }`

File validation: only `file` basename allowed (no `..`, no path separators), confined to the handler's mod folder.

### 4. Panel routes

`POST /mod/manage/list`, `POST /mod/manage/toggle`, `POST /mod/manage/add`, `POST /mod/manage/delete`, `GET /mod/manage/pack`, `GET /mod/manage/capabilities` — all proxy to daemon via `RemoteRequest`, with instance-ownership and `canFileManager` permission checks consistent with existing mod routes.

The pack endpoint streams the generated zip to the client (or returns a signed/short-lived URL served by the panel). Simplest robust approach: panel generates the zip via daemon, writes to a temp file under `panel/data/`, returns a download URL served by a static route that requires no session auth but uses an unguessable token + short TTL.

### 5. Frontend

- New component `frontend/src/widgets/instance/ManageMods.vue`:
  - Ant Design `a-table` with columns: checkbox (enabled), name, type dropdown (server/client/both), actions (delete).
  - "Add mod" button opens a file upload dialog (reuse `UploadFileDialog` pattern) sending `type` classification.
  - "Copy pack link" button copies `buildPackLink` URL to clipboard (reuse `CopyButton`).
  - Table refreshes automatically after any mutation.
- New route `/instances/terminal/manage-mods` in `frontend/src/config/router.ts`.
- Register `InstanceManageMods` in `frontend/src/config/index.ts` LAYOUT_CARD_TYPES.
- Add button in `ManagerBtns.vue` conditionally: only when `hasHandler(type)` and file-manager permission. Reuse `UsbOutlined`-like icon and `InnerCard` styling.
- i18n keys added to `languages/en_US.json`; no `npm run i18n` rewrite of existing keys.

### 6. Security

- All file names validated (basename only, no traversal).
- Pack download URL is unguessable + short TTL; no login required by design (matches requirement).
- Instance ownership enforced at the panel for every route.
- No unvalidated input into shell/path operations.

## Risks / Trade-offs

- [Handler registry is global singleton] -> acceptable for single daemon process; document registration.
- [Zip packing in panel may be memory heavy for many large mods] -> stream zip to temp file; cap pack size documented.
- [Terreria `enabled.json` is the source of truth] -> concurrent edits could race; last-write-wins acceptable for a management tool.

## Migration Plan

1. Add handler interface + registry + Terreria handler in daemon; add daemon routes.
2. Add panel routes + pack download serving.
3. Add frontend component, route, card registration, ManagerBtns button, i18n keys.
4. Run daemon + panel + frontend test suites and type-check/lint.
5. Archive the change.

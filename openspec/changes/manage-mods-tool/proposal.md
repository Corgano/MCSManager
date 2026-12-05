# Proposal

## Why

MCSManager already has a Minecraft-only Mod Manager, but it is hard-wired to jar/mods+plugins folders and Minecraft instance types. There is no way to manage mods for other games (e.g. Terraria), no per-game handler boundary, no server/client/both mod classification, and no one-click mod pack download link for clients.

Users want a generic "Manage Mods" tool in the instance terminal manage-instance pane that:
- lists installed mods with an enabled/disabled checkbox,
- lets each mod be classified as server / client / both,
- lets the user add or delete a mod,
- only appears when a handler exists for the instance's game,
- delegates all game-specific file logic to a per-game handler,
- and offers a copyable, no-login download link for a mod pack (client-only + both mods) that refreshes whenever the mod set changes.

## What Changes

### Backend (daemon)
- Add a `ModHandler` interface (list, enable/disable, add, delete, pack-link) and a handler registry keyed by instance game type.
- Add a `TerreriaHandler` implementing the Terraria convention: `<server root>/Mods/` holds `.tmod` files, `/Mods/enabled.json` lists enabled server/both mod names (`.tmod` stripped), client-only mods are never added to `enabled.json`.
- Add daemon routes `instance/mods/manage/{list,toggle,delete,add,pack}` gated by instance ownership.
- The "Manage Mods" button is hidden when no handler is registered for the instance type.

### Panel (Koa)
- Add panel routes `POST /mod/manage/*` proxying to the daemon, with instance-ownership and file-manager permission checks.
- Add a mod pack download endpoint returning a high-compression `.zip` (7z is not a runtime dependency; zip is the portable fallback).

### Frontend (Vue)
- Add `frontend/src/widgets/instance/ManageMods.vue` reusing Ant Design table/button/dropdown/styling with minimal new CSS.
- Add a route `/instances/terminal/manage-mods`.
- Add the "Manage Mods" button to `ManagerBtns.vue`, gated on handler existence for the instance type.
- Add i18n keys.

### Languages
- Add English source strings to `languages/en_US.json`.

## Capabilities

### New Capabilities

- `manage-mods`: Generic per-game mod management UI with enable/disable, server/client/both classification, add/delete, and mod pack download link.
- `terreria-mods`: Terraria-specific handler (Mods folder + enabled.json).

### Modified Capabilities

- None (existing Minecraft Mod Manager is untouched).

## Impact

- Affected areas: `daemon/src/service/`, `daemon/src/routers/Instance_router.ts`, `panel/src/app/routers/mod_manager_router.ts`, `frontend/src/widgets/instance/`, `frontend/src/config/router.ts`, `frontend/src/config/index.ts`, `languages/en_US.json`.
- New persisted data: none (mods are files on disk; `enabled.json` is the Terreria handler's own format).
- Backend API changes: new `instance/mods/manage/*` daemon routes + `POST /mod/manage/*` panel routes.
- No dependency additions (zip via Node `zlib`/`fs`; no 7z binary required).
- Frontend only: new component, new route, new button condition, new i18n keys.

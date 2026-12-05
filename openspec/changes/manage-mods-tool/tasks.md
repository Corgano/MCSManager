# Tasks

## 1. Daemon mod handler framework

- [ ] 1.1 Add `daemon/src/service/mod_handler.ts` with `ModHandler` interface, `ModHandlerRegistry`, and `ModEntry` type; register a no-op base; verify with `cd daemon && npm test`.
- [ ] 1.2 Add `daemon/src/service/terreria_handler.ts` implementing Mods folder + `.tmod` + `enabled.json` conventions; register it for a terreria instance type; verify with `cd daemon && npm test`.
- [ ] 1.3 Add daemon routes `instance/mods/manage/{capabilities,list,toggle,add,delete,pack}` in `Instance_router.ts` with path validation; verify with `cd daemon && npm test && npm run test:integration`.

## 2. Panel mod manage routes

- [ ] 2.1 Add panel routes `POST /mod/manage/{list,toggle,add,delete}` and `GET /mod/manage/{capabilities,pack}` proxying to daemon with ownership + file-manager permission checks; verify with `cd panel && npm test`.
- [ ] 2.2 Add mod pack zip generation + short-lived unguessable download URL serving; verify with `cd panel && npm test`.

## 3. Frontend Manage Mods UI

- [ ] 3.1 Add `frontend/src/widgets/instance/ManageMods.vue` (table with enabled checkbox, type dropdown, add/delete, copy pack link) reusing Ant Design styling; verify with `cd frontend && npm run type-check && npm test`.
- [ ] 3.2 Add route `/instances/terminal/manage-mods` and register `InstanceManageMods` card in `config/index.ts`; verify with `cd frontend && npm run type-check && npm test`.
- [ ] 3.3 Add "Manage Mods" button to `ManagerBtns.vue` gated on handler capability + file-manager permission; verify with `cd frontend && npm run type-check && npm test`.
- [ ] 3.4 Add i18n keys to `languages/en_US.json`; verify with `cd frontend && npm run type-check && npm test`.

## 4. Full validation

- [ ] 4.1 Run `cd daemon && npm test && npm run test:integration`, `cd panel && npm test`, `cd frontend && npm run type-check && npm run lint && npm test`.
- [ ] 4.2 Review final diff for unrelated changes; archive the change.

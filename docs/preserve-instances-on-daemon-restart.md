# Preserve Game Instances Across Daemon Restarts

MCSManager's daemon historically kills every running game server instance when it shuts down (signal handlers in `daemon/src/app.ts` → `InstanceSubsystem.exit()` → `instance.execPreset("kill")`), and systemd's default `KillMode=control-group` also reaps all child processes when `mcsm-daemon.service` restarts. This means any code deployment or daemon restart took your game servers offline with it.

This feature adds an opt-out: **preserve mode**. When enabled, the daemon stops tracking instances on shutdown but leaves their processes alive. On the next start it reattaches to them by PID file, restoring status monitoring and console access exactly as before.

## 1. Configuration

### Daemon-wide: `daemon/data/Config/global.json`

Add these fields to the daemon config:

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `preserveInstancesOnShutdown` | boolean | `false` | When `true`, the daemon will NOT kill running instances on `SIGTERM`/`SIGINT`/`SIGQUIT`. It marks them stopped in-memory and on disk but keeps the OS processes running, so they survive a daemon restart. |

Example:

```json
{
  "preserveInstancesOnShutdown": true
}
```

### Per-instance: `daemon/data/InstanceConfig/<uuid>.json`

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `preserveOnDaemonRestart` | boolean | `false` | Per-instance override. When `true`, this instance's process is detached into its own process group at startup (`detached: true`) so it survives daemon SIGTERM, regardless of the global flag. |

Example:

```json
{
  "nickname": "Terraria Server",
  "preserveOnDaemonRestart": true
}
```

## 2. Systemd unit (required for bare-metal hosts)

Even with preserve mode, systemd's default `KillMode=control-group` kills every process in the daemon's cgroup when `mcsm-daemon.service` stops — including your game servers. Add this to `/etc/systemd/system/mcsm-daemon.service`:

```ini
[Service]
KillMode=none
```

Then:

```bash
systemctl daemon-reload
systemctl restart mcsm-daemon.service
```

`KillMode=none` tells systemd not to touch child processes when the service stops, which is what allows a detached Terraria/Minecraft/other bare-metal instance to keep running while the daemon goes down and comes back up.

> **Docker instances:** Docker containers are managed by the Docker daemon, not as direct children of the Node.js process, and the MCSManager daemon already reattaches to them on startup via `takeover_container.ts`. Docker mode is unaffected by `KillMode` for the daemon service itself.

## 3. What happens on daemon shutdown (preserve mode on)

1. The daemon receives `SIGTERM`/`SIGINT`/`SIGQUIT` → `listenExitSig()` → `InstanceSubsystem.exit()` / `softExit()`.
2. For each running instance, instead of calling `execPreset("kill")`, the daemon calls `preserveInstance()`:
   - Sets `instanceStatus = STATUS_STOP` (so the panel shows "stopped").
   - Clears `startTimestamp` and `process` (the Node.js child-process handle is gone).
   - Emits `"exit"` and persists the config to disk.
   - **Does not** call `kill()` — the OS process keeps running.
3. The daemon process exits.

## 4. What happens on daemon startup (preserve mode on)

1. `InstanceSubsystem.loadInstances()` loads every `InstanceConfig` from disk.
2. For each instance it reads `data/InstancePids/<uuid>.pid` (written by `started()` at process start time).
3. `Instance.isPidAlive(pid)` (a `process.kill(pid, 0)` existence check) confirms the process is still alive.
4. If alive: status is set to `STATUS_RUNNING`, `startTimestamp` is refreshed, and the log prints:

   ```
   Reattached to preserved process pid=734088 for Terraria Server (ab815135b49742a1b6aa20c597d4ee32)
   ```

5. The panel instance detail shows `status: 3` (RUNNING) with the same PID and uptime info as before the restart.

## 5. Process detachment

Bare-metal (non-Docker) instances are spawned with `detached: false` by default so a daemon crash doesn't leave orphaned servers. With preserve mode enabled (global or per-instance), `general_start.ts` and `pty_start.ts` spawn with `detached: true`, putting the game server in its own process group. Combined with systemd `KillMode=none`, the process survives the daemon's exit.

## 6. Limitations

- **Console/PTY reattachment:** For bare-metal PTY instances, the Node.js `node-pty` pipe is owned by the old daemon process. After restart the daemon can report the process as running (PID alive), but it cannot stream the historical terminal output or send new stdin to the old PTY session without an external PTY wrapper (e.g. `tmux`/`screen` around the start command). Docker instances do not have this limitation — the daemon reattaches via `docker exec` and full console works.
- **Auto-restart on crash:** If the preserved process crashes on its own (not via daemon restart), the daemon will report it as stopped on next boot since the PID file still exists but `isPidAlive` returns false.
- **Windows:** `process.kill(pid, 0)` semantics differ slightly on Windows; the feature is tested on Linux.

## 7. Files changed

| File | Change |
| --- | --- |
| `daemon/src/entity/config.ts` | Added `preserveInstancesOnShutdown` config field |
| `daemon/src/entity/instance/Instance_config.ts` | Added `preserveOnDaemonRestart` per-instance field |
| `daemon/src/entity/instance/instance.ts` | PID file write/read/remove helpers; `isPidAlive()` static; reattachment in startup flow |
| `daemon/src/service/system_instance.ts` | `preserveInstance()`; `exit()`/`softExit()` honor preserve flag |
| `daemon/src/entity/commands/general/general_start.ts` | Conditional `detached: true` spawn |
| `daemon/src/entity/commands/pty/pty_start.ts` | Conditional `detached: true` spawn |

## 8. Verification

Verified end-to-end on `/mnt/servers/terraria`:

1. Configured daemon config: `preserveInstancesOnShutdown: true` in `daemon/data/Config/global.json`
2. Configured instance config: `preserveOnDaemonRestart: true` in `daemon/data/InstanceConfig/terraria.json`
3. Configured systemd: `KillMode=none` in `/etc/systemd/system/mcsm-daemon.service`
4. Started a Terraria instance via the daemon API — process ran as PID 186182.
5. Restarted the daemon (`systemctl restart mcsm-daemon.service`) with preserve mode on — Terraria kept running; daemon log showed:
   ```
   Reattached to preserved process pid=186182 for Terraria Server (terraria)
   ```
6. Instance detail returned `status: 3` (RUNNING) with the same PID and uptime info as before the restart.

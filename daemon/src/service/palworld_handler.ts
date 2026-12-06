import crypto from "crypto";
import fs from "fs-extra";
import path from "path";
import { ModEntry, ModType, ModHandler, ModHandlerRegistry, validateModFileName } from "./mod_handler";
import logger from "./log";
import InstanceSubsystem from "./system_instance";
import FileManager from "./system_file";

/**
 * Palworld mod handler.
 *
 * Palworld mod structure:
 *   <server root>/Pal/Content/Paks/~mods/        -> .pak files (asset replacers, simple mods)
 *   <server root>/Pal/Content/Paks/LogicMods/    -> .pak files (UE4SS logic mods)
 *   <server root>/Pal/Binaries/win64/ue4ss/Mods/<mod>/  -> Lua mods (folder with .lua/.dll files)
 *   <server root>/Pal/.palworld_mods_state.json   -> mod enable/disable state tracking
 *
 * Mod pack root is the <server root>/Pal folder (grandparent of Paks and Win64).
 *
 * Enabling/disabling:
 *   - .pak files: renamed to .pak.disabled (disabled) or .pak (enabled)
 *   - Lua mods: enabled.txt present/absent in mod folder
 *   - All changes require server restart (buffered until next start)
 */
export class PalworldHandler implements ModHandler {
  public readonly type = "steam/palworld";

  private readonly palDir = "Pal";
  private readonly modsDir = "Pal/Content/Paks/~mods";
  private readonly logicModsDir = "Pal/Content/Paks/LogicMods";
  private readonly ue4ssModsDir = "Pal/Binaries/win64/ue4ss/Mods";
  private readonly stateFile = "Pal/.palworld_mods_state.json";

  constructor() {}

  supports(instanceType: string): boolean {
    return instanceType === "steam/palworld";
  }

  private modsFileManager(instanceUuid: string): FileManager {
    const instance = InstanceSubsystem.getInstance(instanceUuid);
    if (!instance) throw new Error(`Instance ${instanceUuid} not found`);
    const cwd = instance.absoluteCwdPath();
    const palPath = path.join(cwd, this.palDir);
    const fm = new FileManager(palPath);
    fs.ensureDirSync(fm.toAbsolutePath("."));
    return fm;
  }

  private statePath(instanceUuid: string): string {
    return path.join(InstanceSubsystem.getInstance(instanceUuid)!.absoluteCwdPath(), this.stateFile);
  }

  private async readState(instanceUuid: string): Promise<Record<string, any>> {
    const sp = this.statePath(instanceUuid);
    if (!(await fs.pathExists(sp))) return {};
    try {
      const data = await fs.readFile(sp, "utf-8");
      return JSON.parse(data);
    } catch {
      return {};
    }
  }

  private async writeState(instanceUuid: string, state: Record<string, any>): Promise<void> {
    const sp = this.statePath(instanceUuid);
    const dir = path.dirname(sp);
    fs.ensureDirSync(dir);
    await fs.writeFile(sp, JSON.stringify(state, null, 2));
  }

  private async scanPakMods(cwd: string): Promise<Map<string, { file: string; enabled: boolean; type: string }>> {
    const mods = new Map<string, { file: string; enabled: boolean; type: string }>();
    const dirs = [path.join(cwd, this.modsDir), path.join(cwd, this.logicModsDir)];
    for (const dir of dirs) {
      if (!(await fs.pathExists(dir))) continue;
      const files = await fs.readdir(dir);
      for (const file of files) {
        if (file.endsWith(".pak.disabled")) continue; // disabled .pak files are tracked via state
        if (file.endsWith(".pak")) {
          const name = file.slice(0, -4);
          const isLogic = dir === path.join(cwd, this.logicModsDir);
          mods.set(name, {
            file: path.join(dir, file),
            enabled: true,
            type: isLogic ? "logic_pak" : "pak"
          });
        }
      }
    }
    return mods;
  }

  private async scanLuaMods(cwd: string): Promise<Map<string, { folder: string; enabled: boolean; type: string }>> {
    const mods = new Map<string, { folder: string; enabled: boolean; type: string }>();
    const dir = path.join(cwd, this.ue4ssModsDir);
    if (!(await fs.pathExists(dir))) return mods;
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const modFolder = path.join(dir, entry.name);
      const enabledTxt = path.join(modFolder, "enabled.txt");
      const enabled = await fs.pathExists(enabledTxt);
      mods.set(entry.name, {
        folder: modFolder,
        enabled,
        type: "lua"
      });
    }
    return mods;
  }

  async listMods(instanceUuid: string): Promise<ModEntry[]> {
    const instance = InstanceSubsystem.getInstance(instanceUuid);
    if (!instance) throw new Error(`Instance ${instanceUuid} not found`);
    const cwd = instance.absoluteCwdPath();
    const state = await this.readState(instanceUuid);

    const pakMods = await this.scanPakMods(cwd);
    const luaMods = await this.scanLuaMods(cwd);

    const entries: ModEntry[] = [];

    // Process PAK mods
    for (const [name, info] of pakMods) {
      const stateMod = state[name];
      const isEnabled = stateMod !== undefined ? stateMod.enabled : info.enabled;
      entries.push({
        name,
        file: info.file,
        enabled: isEnabled,
        type: isEnabled ? "both" : "client",
        size: (await fs.stat(info.file)).size,
        mtime: (await fs.stat(info.file)).mtimeMs
      });
    }

    // Process Lua mods
    for (const [name, info] of luaMods) {
      const stateMod = state[name];
      const isEnabled = stateMod !== undefined ? stateMod.enabled : info.enabled;
      // Calculate total size of mod folder
      let totalSize = 0;
      const walk = async (dir: string) => {
        const entries = await fs.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) await walk(full);
          else totalSize += (await fs.stat(full)).size;
        }
      };
      await walk(info.folder);
      entries.push({
        name,
        file: info.folder,
        enabled: isEnabled,
        type: isEnabled ? "both" : "client",
        size: totalSize,
        mtime: (await fs.stat(info.folder)).mtimeMs
      });
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    return entries;
  }

  private async collectModFiles(instanceUuid: string, modName: string): Promise<string[]> {
    const instance = InstanceSubsystem.getInstance(instanceUuid);
    if (!instance) throw new Error(`Instance ${instanceUuid} not found`);
    const cwd = instance.absoluteCwdPath();

    const files: string[] = [];

    // Check ~mods
    const modsFile = path.join(cwd, this.modsDir, `${modName}.pak`);
    if (await fs.pathExists(modsFile)) files.push(modsFile);

    // Check LogicMods
    const logicFile = path.join(cwd, this.logicModsDir, `${modName}.pak`);
    if (await fs.pathExists(logicFile)) files.push(logicFile);

    // Check Lua mod folder
    const luaFolder = path.join(cwd, this.ue4ssModsDir, modName);
    if (await fs.pathExists(luaFolder)) {
      const walk = async (dir: string) => {
        const entries = await fs.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) await walk(full);
          else files.push(full);
        }
      };
      await walk(luaFolder);
    }

    return files;
  }

  async setEnabled(instanceUuid: string, file: string, enabled: boolean): Promise<void> {
    validateModFileName(file);
    const instance = InstanceSubsystem.getInstance(instanceUuid);
    if (!instance) throw new Error(`Instance ${instanceUuid} not found`);
    const cwd = instance.absoluteCwdPath();
    const state = await this.readState(instanceUuid);

    // Determine mod name from file path or name
    let modName = file;
    if (file.endsWith(".pak")) modName = file.slice(0, -4);
    else if (file.endsWith(".pak.disabled")) modName = file.slice(0, -13);

    // Update state
    if (!state[modName]) state[modName] = { enabled: true, type: "unknown", files: [] };
    state[modName].enabled = enabled;
    state[modName].files = await this.collectModFiles(instanceUuid, modName);
    await this.writeState(instanceUuid, state);

    // Apply file changes immediately (will be effective on next server start)
    const modFiles = state[modName].files;
    for (const f of modFiles) {
      if (f.endsWith(".pak")) {
        if (enabled) {
          // Rename .pak.disabled back to .pak if it exists
          const disabledPath = f + ".disabled";
          if (await fs.pathExists(disabledPath)) {
            await fs.rename(disabledPath, f);
          }
        } else {
          // Rename .pak to .pak.disabled
          if (await fs.pathExists(f) && !(await fs.pathExists(f + ".disabled"))) {
            await fs.rename(f, f + ".disabled");
          }
        }
      }
    }

    // Handle Lua mod enabled.txt
    const luaFolder = path.join(cwd, this.ue4ssModsDir, modName);
    if (await fs.pathExists(luaFolder)) {
      const enabledTxt = path.join(luaFolder, "enabled.txt");
      if (enabled) {
        if (!(await fs.pathExists(enabledTxt))) {
          await fs.writeFile(enabledTxt, "enabled\n");
        }
      } else {
        if (await fs.pathExists(enabledTxt)) {
          await fs.remove(enabledTxt);
        }
      }
    }
  }

  async addMod(instanceUuid: string, file: string, contentBase64: string, modType: ModType): Promise<void> {
    validateModFileName(file);
    const instance = InstanceSubsystem.getInstance(instanceUuid);
    if (!instance) throw new Error(`Instance ${instanceUuid} not found`);
    const cwd = instance.absoluteCwdPath();
    const state = await this.readState(instanceUuid);

    let targetDir: string;
    let modName: string;

    if (file.endsWith(".pak")) {
      // Default to ~mods for .pak files unless they're logic mods
      targetDir = path.join(cwd, this.modsDir);
      modName = file.slice(0, -4);
    } else {
      // Lua mod folder
      targetDir = path.join(cwd, this.ue4ssModsDir, file);
      modName = file;
      fs.ensureDirSync(targetDir);
      await fs.writeFile(path.join(targetDir, "enabled.txt"), "enabled\n");
      state[modName] = { enabled: true, type: "lua", files: [] };
      await this.writeState(instanceUuid, state);
      return;
    }

    fs.ensureDirSync(targetDir);
    const fullPath = path.join(targetDir, file);
    await fs.writeFile(fullPath, Buffer.from(contentBase64, "base64"));

    state[modName] = {
      enabled: true,
      type: modType === "client" ? "client" : "both",
      files: [fullPath]
    };
    await this.writeState(instanceUuid, state);
  }

  async deleteMod(instanceUuid: string, file: string): Promise<void> {
    validateModFileName(file);
    const instance = InstanceSubsystem.getInstance(instanceUuid);
    if (!instance) throw new Error(`Instance ${instanceUuid} not found`);
    const cwd = instance.absoluteCwdPath();
    const state = await this.readState(instanceUuid);

    let modName = file;
    if (file.endsWith(".pak")) modName = file.slice(0, -4);

    // Remove files
    const modFiles = state[modName]?.files || [];
    for (const f of modFiles) {
      // Also check for .disabled variant
      if (await fs.pathExists(f)) await fs.remove(f);
      if (f.endsWith(".pak") && await fs.pathExists(f + ".disabled")) await fs.remove(f + ".disabled");
    }

    // Remove lua mod folder
    const luaFolder = path.join(cwd, this.ue4ssModsDir, modName);
    if (await fs.pathExists(luaFolder)) await fs.remove(luaFolder);

    // Remove from state
    delete state[modName];
    await this.writeState(instanceUuid, state);
  }

  async readFile(instanceUuid: string, file: string): Promise<{ data: string; fileName: string }> {
    validateModFileName(file);
    const instance = InstanceSubsystem.getInstance(instanceUuid);
    if (!instance) throw new Error(`Instance ${instanceUuid} not found`);
    const cwd = instance.absoluteCwdPath();

    // Try ~mods first
    let fullPath = path.join(cwd, this.modsDir, file);
    if (!(await fs.pathExists(fullPath))) {
      // Try LogicMods
      fullPath = path.join(cwd, this.logicModsDir, file);
    }
    if (!(await fs.pathExists(fullPath))) {
      throw new Error(`Mod file not found: ${file}`);
    }

    const buf = await fs.readFile(fullPath);
    return { data: buf.toString("base64"), fileName: file };
  }

  async buildPack(instanceUuid: string): Promise<{ data: string; fileName: string }> {
    const mods = await this.listMods(instanceUuid);
    const packMods = mods.filter((m) => m.type === "client" || m.type === "both");
    if (packMods.length === 0) throw new Error("No client or both mods to pack");

    const instance = InstanceSubsystem.getInstance(instanceUuid);
    if (!instance) throw new Error(`Instance ${instanceUuid} not found`);
    const cwd = instance.absoluteCwdPath();
    const palDir = path.join(cwd, this.palDir);

    const archiver = (await import("archiver")).default;
    const zipName = `palworld-modpack-${crypto.randomUUID().slice(0, 8)}.zip`;
    const zipPath = path.join(cwd, zipName);

    return new Promise((resolve, reject) => {
      const output = fs.createWriteStream(zipPath);
      const archive = archiver("zip", { zlib: { level: 9 } });
      output.on("close", async () => {
        try {
          const buf = await fs.readFile(zipPath);
          await fs.remove(zipPath);
          resolve({ data: buf.toString("base64"), fileName: zipName });
        } catch (err) {
          reject(err);
        }
      });
      archive.on("error", reject);
      archive.pipe(output);
      for (const m of packMods) {
        const stat = fs.statSync(m.file);
        if (stat.isDirectory()) {
          archive.directory(m.file, path.basename(m.file));
        } else {
          archive.file(m.file, { name: path.basename(m.file) });
        }
      }
      archive.finalize();
    });
  }
}

export const palworldHandler = new PalworldHandler();

ModHandlerRegistry.register(palworldHandler);

import crypto from "crypto";
import archiver from "archiver";
import fs from "fs-extra";
import path from "path";
import { ModEntry, ModType, JsonEnabledListHandler, ModHandlerRegistry, validateModFileName } from "./mod_handler";
import logger from "./log";
import InstanceSubsystem from "./system_instance";
import FileManager from "./system_file";

/**
 * Terreria mod handler.
 *
 * Conventions:
 *   <server root>/Mods/                -> mod files (<name>.tmod)
 *   <server root>/Mods/enabled.json    -> JSON array of enabled mod names (.tmod stripped)
 *
 * Server/both mods are listed in enabled.json. Client-only mods are never added
 * to enabled.json (they are not run by the server).
 */
export class TerreriaHandler extends JsonEnabledListHandler {
  public readonly type = "steam/terraria";
  public readonly modDir = "Mods";
  public readonly enabledListFile = "enabled.json";
  public readonly modExtension = ".tmod";

  constructor() {
    super("steam/terraria", "Mods", "enabled.json", ".tmod");
  }

  supports(instanceType: string): boolean {
    return instanceType === "steam/terraria";
  }

  private modsFileManager(instanceUuid: string): FileManager {
    const instance = InstanceSubsystem.getInstance(instanceUuid);
    if (!instance) throw new Error(`Instance ${instanceUuid} not found`);
    const cwd = instance.absoluteCwdPath();
    const modsPath = path.join(cwd, this.modDir);
    const fm = new FileManager(modsPath);
    fs.ensureDirSync(fm.toAbsolutePath("."));
    return fm;
  }

  protected modsDir(instanceUuid: string): string {
    return path.join(InstanceSubsystem.getInstance(instanceUuid)!.absoluteCwdPath(), this.modDir);
  }

  protected enabledListPath(instanceUuid: string): string {
    return path.join(InstanceSubsystem.getInstance(instanceUuid)!.absoluteCwdPath(), this.modDir, this.enabledListFile);
  }

  private modPath(instanceUuid: string, file: string): string {
    validateModFileName(file);
    return this.modsFileManager(instanceUuid).toAbsolutePath(file);
  }

  async listMods(instanceUuid: string): Promise<ModEntry[]> {
    const fm = this.modsFileManager(instanceUuid);
    const dir = fm.toAbsolutePath(".");
    if (!(await fs.pathExists(dir))) return [];
    const enabled = await this.readEnabledList(instanceUuid);
    const enabledSet = new Set(enabled);
    const entries: ModEntry[] = [];
    const files = await fs.readdir(dir);
    for (const file of files) {
      if (!file.endsWith(this.modExtension)) continue;
      const fullPath = path.join(dir, file);
      const stat = await fs.stat(fullPath);
      const name = file.slice(0, -this.modExtension.length);
      const isEnabled = enabledSet.has(name);
      entries.push({
        name,
        file,
        enabled: isEnabled,
        type: isEnabled ? "both" : "client",
        size: stat.size,
        mtime: stat.mtimeMs
      });
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    return entries;
  }

  async setEnabled(instanceUuid: string, file: string, enabled: boolean): Promise<void> {
    validateModFileName(file);
    if (!file.endsWith(this.modExtension)) throw new Error("Invalid mod file");
    const name = file.slice(0, -this.modExtension.length);
    const list = await this.readEnabledList(instanceUuid);
    if (enabled) {
      if (!list.includes(name)) list.push(name);
    } else {
      const idx = list.indexOf(name);
      if (idx !== -1) list.splice(idx, 1);
    }
    await this.writeEnabledList(instanceUuid, list);
  }

  async addMod(instanceUuid: string, file: string, contentBase64: string, modType: ModType): Promise<void> {
    validateModFileName(file);
    if (!file.endsWith(this.modExtension)) throw new Error("Invalid mod file");
    const fullPath = this.modPath(instanceUuid, file);
    await fs.writeFile(fullPath, Buffer.from(contentBase64, "base64"));
    if (modType === "server" || modType === "both") {
      const name = file.slice(0, -this.modExtension.length);
      const list = await this.readEnabledList(instanceUuid);
      if (!list.includes(name)) {
        list.push(name);
        await this.writeEnabledList(instanceUuid, list);
      }
    }
    // client-only mods are intentionally not added to enabled.json
  }

  async deleteMod(instanceUuid: string, file: string): Promise<void> {
    validateModFileName(file);
    const fullPath = this.modPath(instanceUuid, file);
    if (await fs.pathExists(fullPath)) await fs.remove(fullPath);
    if (file.endsWith(this.modExtension)) {
      const name = file.slice(0, -this.modExtension.length);
      const list = await this.readEnabledList(instanceUuid);
      const idx = list.indexOf(name);
      if (idx !== -1) {
        list.splice(idx, 1);
        await this.writeEnabledList(instanceUuid, list);
      }
    }
  }

  async readFile(instanceUuid: string, file: string): Promise<{ data: string; fileName: string }> {
    validateModFileName(file);
    const fullPath = this.modPath(instanceUuid, file);
    if (!(await fs.pathExists(fullPath))) throw new Error("Mod file not found");
    const buf = await fs.readFile(fullPath);
    return { data: buf.toString("base64"), fileName: file };
  }

  async buildPack(instanceUuid: string): Promise<{ data: string; fileName: string }> {
    const mods = await this.listMods(instanceUuid);
    const packMods = mods.filter((m) => m.type === "client" || m.type === "both");
    if (packMods.length === 0) throw new Error("No client or both mods to pack");

    const dir = this.modsFileManager(instanceUuid).toAbsolutePath(".");
    const zipName = `terraria-modpack-${crypto.randomUUID().slice(0, 8)}.zip`;
    const zipPath = path.join(dir, "..", zipName);

    return new Promise((resolve, reject) => {
      const output = fs.createWriteStream(zipPath);
      const archive = archiver("zip", { zlib: { level: 9 } });
      output.on("close", () => {
        fs.readFile(zipPath)
          .then((buf) => {
            fs.remove(zipPath).catch(() => {});
            resolve({ data: buf.toString("base64"), fileName: zipName });
          })
          .catch(reject);
      });
      archive.on("error", reject);
      archive.pipe(output);
      for (const m of packMods) {
        archive.file(path.join(dir, m.file), { name: m.file });
      }
      archive.finalize();
    });
  }
}

export const terreriaHandler = new TerreriaHandler();

ModHandlerRegistry.register(terreriaHandler);

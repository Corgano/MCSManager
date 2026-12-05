import crypto from "crypto";
import fs from "fs-extra";
import archiver from "archiver";
import path from "path";
import { resolveMCDRServerRoot } from "./mcdr_service";
import logger from "./log";
import InstanceSubsystem from "./system_instance";
import FileManager from "./system_file";

export type ModType = "server" | "client" | "both";

export interface ModEntry {
  name: string;
  file: string;
  enabled: boolean;
  type: ModType;
  size: number;
  mtime: number;
}

export interface ModHandler {
  /** Game type this handler handles, e.g. "terraria", "minecraft/java". */
  readonly type: string;
  /** Whether this handler supports the given instance. */
  supports(instanceType: string): boolean;
  /** List installed mods for the instance. */
  listMods(instanceUuid: string): Promise<ModEntry[]>;
  /** Enable or disable a mod. */
  setEnabled(instanceUuid: string, file: string, enabled: boolean): Promise<void>;
  /** Add a mod file (base64 content) with a classification. */
  addMod(instanceUuid: string, file: string, contentBase64: string, modType: ModType): Promise<void>;
  /** Delete a mod file. */
  deleteMod(instanceUuid: string, file: string): Promise<void>;
  /** Read a single mod file's base64 content (for pack building cross-node). */
  readFile(instanceUuid: string, file: string): Promise<{ data: string; fileName: string }>;
  /** Build a mod pack zip of client+both mods and return a downloadable buffer base64. */
  buildPack(instanceUuid: string): Promise<{ data: string; fileName: string }>;
}

const handlers = new Map<string, ModHandler>();

export class ModHandlerRegistry {
  static register(handler: ModHandler) {
    handlers.set(handler.type, handler);
    logger.info(`[ModHandlerRegistry] Registered mod handler: ${handler.type}`);
  }

  static get(type: string): ModHandler | undefined {
    return handlers.get(type);
  }

  static has(type: string): boolean {
    return handlers.has(type);
  }

  static list(): string[] {
    return Array.from(handlers.keys());
  }
}

/** Validate a mod file name is a safe basename (no traversal, no separators). */
export function validateModFileName(file: string): void {
  if (!file || file.length === 0) throw new Error("Invalid mod file name");
  if (file !== path.basename(file)) throw new Error("Invalid mod file name");
  if (/[\\/]/.test(file)) throw new Error("Invalid mod file name");
  if (file === "." || file === "..") throw new Error("Invalid mod file name");
  const disabled = ['"', "'", "?", "|", "&", "<", ">", "\0"];
  for (const ch of disabled) {
    if (file.includes(ch)) throw new Error("Invalid mod file name");
  }
}

function instanceCwd(instanceUuid: string): string {
  const instance = InstanceSubsystem.getInstance(instanceUuid);
  if (!instance) throw new Error(`Instance ${instanceUuid} not found`);
  return instance.absoluteCwdPath();
}

function fileManagerFor(instanceUuid: string, subDir?: string): FileManager {
  const cwd = instanceCwd(instanceUuid);
  const root = resolveMCDRServerRoot("universal", cwd) ?? cwd;
  const fileManager = new FileManager(root);
  if (subDir) {
    const abs = fileManager.toAbsolutePath(subDir);
    fs.ensureDirSync(abs);
  }
  return fileManager;
}

function modFilePath(instanceUuid: string, modDir: string, file: string): string {
  validateModFileName(file);
  const fm = fileManagerFor(instanceUuid);
  return fm.toAbsolutePath(path.join(modDir, file));
}

/**
 * Base handler for games whose mods live in a single folder as individual files
 * with an enabled-list JSON file (e.g. Terraria .tmod + enabled.json).
 */
export abstract class JsonEnabledListHandler implements ModHandler {
  constructor(
    public readonly type: string,
    protected readonly modDir: string,
    protected readonly enabledListFile: string,
    protected readonly modExtension: string
  ) {}

  supports(instanceType: string): boolean {
    return instanceType === this.type;
  }

  protected root(instanceUuid: string): string {
    return instanceCwd(instanceUuid);
  }

  protected modsDir(instanceUuid: string): string {
    const fm = fileManagerFor(instanceUuid, this.modDir);
    return fm.toAbsolutePath(".");
  }

  protected enabledListPath(instanceUuid: string): string {
    const fm = fileManagerFor(instanceUuid, this.modDir);
    return fm.toAbsolutePath(this.enabledListFile);
  }

  protected async readEnabledList(instanceUuid: string): Promise<string[]> {
    const p = this.enabledListPath(instanceUuid);
    if (!(await fs.pathExists(p))) return [];
    try {
      const content = await fs.readFile(p, "utf-8");
      const arr = JSON.parse(content);
      if (!Array.isArray(arr)) return [];
      return arr.filter((x) => typeof x === "string").map(String);
    } catch {
      return [];
    }
  }

  protected async writeEnabledList(instanceUuid: string, names: string[]): Promise<void> {
    const p = this.enabledListPath(instanceUuid);
    const dir = path.dirname(p);
    await fs.ensureDir(dir);
    await fs.writeFile(p, JSON.stringify(names, null, 2), "utf-8");
  }

  abstract listMods(instanceUuid: string): Promise<ModEntry[]>;
  abstract setEnabled(instanceUuid: string, file: string, enabled: boolean): Promise<void>;
  abstract addMod(instanceUuid: string, file: string, contentBase64: string, modType: ModType): Promise<void>;
  abstract deleteMod(instanceUuid: string, file: string): Promise<void>;
  abstract readFile(instanceUuid: string, file: string): Promise<{ data: string; fileName: string }>;
  abstract buildPack(instanceUuid: string): Promise<{ data: string; fileName: string }>;
}

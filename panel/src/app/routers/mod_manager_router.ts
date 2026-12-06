import Router from "@koa/router";
import { ROLE } from "../entity/user";
import { $t } from "../i18n";
import { requestConcurrencyLimiter, speedLimit } from "../middleware/limit";
import permission from "../middleware/permission";
import validator from "../middleware/validator";
import { modManagerService } from "../service/mod_manager_service";
import { getUserPermission, getUserUuid } from "../service/passport_service";
import { isHaveInstanceByUuid } from "../service/permission_service";
import RemoteRequest from "../service/remote_command";
import RemoteServiceSubsystem from "../service/remote_service";
import { systemConfig } from "../setting";
import { checkSafeUrl } from "../utils/url";
import crypto from "crypto";
import https from "https";
import http from "http";
import AdmZip from "adm-zip";

const router = new Router({ prefix: "/mod" });

// Short-lived, unguessable mod-pack download links (no login required by design).
// Keyed by a random token; value holds the zip buffer, file name and expiry.
interface PackEntry {
  data: Buffer;
  fileName: string;
  expiry: number;
}
const modPacks = new Map<string, PackEntry>();
const PACK_TTL_MS = 10 * 60 * 1000; // 10 minutes

setInterval(() => {
  const now = Date.now();
  for (const [token, entry] of modPacks.entries()) {
    if (now > entry.expiry) modPacks.delete(token);
  }
}, 60 * 1000);

function requireInstanceOwnership(ctx: any, daemonId: string, instanceUuid: string): boolean {
  const userUuid = getUserUuid(ctx);
  if (!isHaveInstanceByUuid(userUuid, daemonId, instanceUuid)) {
    ctx.status = 403;
    ctx.body = $t("TXT_CODE_permission.forbiddenInstance");
    return true;
  }
  return false;
}

// Permission check middleware
router.use(async (ctx, next) => {
  if (
    ctx.path === "/mod/mc_versions" ||
    ctx.path === "/mod/search" ||
    ctx.path === "/mod/info" ||
    ctx.path === "/mod/batch_info"
  ) {
    return await next();
  }

  const userUuid = getUserUuid(ctx);

  // Check global file manager setting
  if (systemConfig?.canFileManager === false && getUserPermission(ctx) < 10) {
    ctx.status = 403;
    ctx.body = $t("TXT_CODE_router.file.off");
    return;
  }

  // Handlers read `daemonId`/`uuid` from the query string or the request body
  // depending on the route, so BOTH sources must be validated. Otherwise a
  // user could put an owned instance in one source and the target instance in
  // the other to bypass the ownership check.
  const targets: Array<[string, string]> = [];
  const queryDaemonId = ctx.query.daemonId ? String(ctx.query.daemonId) : "";
  const queryInstanceUuid = ctx.query.uuid ? String(ctx.query.uuid) : "";
  const bodyDaemonId = ctx.request.body?.daemonId ? String(ctx.request.body.daemonId) : "";
  const bodyInstanceUuid = ctx.request.body?.uuid ? String(ctx.request.body.uuid) : "";
  if (queryDaemonId || queryInstanceUuid) {
    targets.push([queryDaemonId, queryInstanceUuid]);
  }
  if (bodyDaemonId || bodyInstanceUuid) {
    targets.push([bodyDaemonId, bodyInstanceUuid]);
  }

  if (targets.length === 0) {
    await next();
    return;
  }

  for (const [daemonId, instanceUuid] of targets) {
    if (!isHaveInstanceByUuid(userUuid, daemonId, instanceUuid)) {
      ctx.status = 403;
      ctx.body = $t("TXT_CODE_permission.forbiddenInstance");
      return;
    }
  }
  await next();
});

router.get("/mc_versions", speedLimit(0.5), permission({ level: ROLE.USER }), async (ctx) => {
  try {
    const result = await modManagerService.getMinecraftVersions();
    ctx.body = result;
  } catch (err) {
    ctx.body = err;
  }
});

router.get(
  "/list",
  speedLimit(0.5),
  permission({ level: ROLE.USER }),
  validator({
    query: { daemonId: String, uuid: String }
  }),
  async (ctx) => {
    try {
      const daemonId = String(ctx.query.daemonId);
      const instanceUuid = String(ctx.query.uuid);
      const page = Math.max(1, Number(ctx.query.page) || 1);
      const pageSize = Math.min(50, Math.max(1, Number(ctx.query.pageSize) || 50));
      const folder = ctx.query.folder ? String(ctx.query.folder) : undefined;
      const search = ctx.query.search ? String(ctx.query.search) : undefined;
      const remoteService = RemoteServiceSubsystem.getInstance(daemonId);
      const result = await new RemoteRequest(remoteService).request("instance/mods/list", {
        instanceUuid,
        page,
        pageSize,
        folder: folder || "",
        search: search || ""
      });
      ctx.body = result;
    } catch (err) {
      ctx.body = err;
    }
  }
);

router.get(
  "/info",
  speedLimit(0.5),
  permission({ level: ROLE.USER }),
  validator({
    query: { hash: String }
  }),

  async (ctx) => {
    try {
      const hash = String(ctx.query.hash);
      const result = await modManagerService.getInfoByHash(hash);
      ctx.body = result;
    } catch (err) {
      ctx.body = err;
    }
  }
);

router.get(
  "/search",
  permission({ level: ROLE.USER }),
  requestConcurrencyLimiter("mod_manager:search"),
  async (ctx) => {
    try {
      const query = String(ctx.query.query || "");
      const offset = Number(ctx.query.offset) || 0;
      const limit = Number(ctx.query.limit) || 20;
      const source = String(ctx.query.source || "all");
      const version = String(ctx.query.version || "");
      const type = String(ctx.query.type || "all");
      const loader = String(ctx.query.loader || "all");
      const environment = String(ctx.query.environment || "all");

      if (offset < 0 || offset > 100000) {
        throw new Error("Offset must be between 0 and 100000");
      }
      if (limit < 1 || limit > 50) {
        throw new Error("Limit must be between 1 and 50");
      }

      const result = await modManagerService.searchProjects(query, offset, limit, {
        source,
        version,
        type,
        loader,
        environment
      });
      ctx.body = result;
    } catch (err) {
      ctx.body = err;
    }
  }
);

router.get(
  "/versions",
  speedLimit(1),
  permission({ level: ROLE.USER }),
  validator({
    query: { projectId: String, source: String }
  }),
  async (ctx) => {
    try {
      const projectId = String(ctx.query.projectId);
      const source = String(ctx.query.source || "Modrinth");
      const result = await modManagerService.getProjectVersions(projectId, source);
      ctx.body = result;
    } catch (err) {
      ctx.body = err;
    }
  }
);

router.post(
  "/download",
  permission({ level: ROLE.USER }),
  speedLimit(5),
  requestConcurrencyLimiter("mod_manager:download"),
  validator({
    body: {
      daemonId: String,
      uuid: String,
      url: String,
      fileName: String,
      projectType: String
    }
  }),
  async (ctx) => {
    try {
      const { daemonId, uuid, url, fileName, projectType, fallbackUrl, extraInfo, oldFileName } =
        ctx.request.body;

      // Validate URL to prevent SSRF attacks
      if (!(await checkSafeUrl(url))) {
        ctx.status = 400;
        ctx.body = new Error("Invalid or unsafe URL");
        return;
      }

      // Validate fallbackUrl if provided
      if (fallbackUrl && !(await checkSafeUrl(fallbackUrl))) {
        ctx.status = 400;
        ctx.body = new Error("Invalid or unsafe fallback URL");
        return;
      }

      const remoteService = RemoteServiceSubsystem.getInstance(daemonId);
      const result = await new RemoteRequest(remoteService).request("instance/mods/install", {
        instanceUuid: uuid,
        url,
        fileName,
        type: projectType,
        fallbackUrl,
        oldFileName,
        extraInfo
      });
      ctx.body = result;
    } catch (err) {
      ctx.body = err;
    }
  }
);

router.post(
  "/stop_transfer",
  speedLimit(1),
  permission({ level: ROLE.USER }),
  validator({
    body: { daemonId: String, uuid: String, fileName: String, type: String }
  }),
  async (ctx) => {
    try {
      const { daemonId, uuid, fileName, type, uploadId } = ctx.request.body;
      const remoteService = RemoteServiceSubsystem.getInstance(daemonId);
      if (type === "download") {
        const result = await new RemoteRequest(remoteService).request(
          "file/download_from_url_stop",
          {
            instanceUuid: uuid,
            fileName
          }
        );
        ctx.body = result;
      } else {
        // Upload stop is handled by deleting the file or specific upload task
        const result = await new RemoteRequest(remoteService).request("file/delete", {
          instanceUuid: uuid,
          targets: [fileName]
        });
        ctx.body = result;
      }
    } catch (err) {
      ctx.body = err;
    }
  }
);

router.get(
  "/config_files",
  speedLimit(0.5),
  permission({ level: ROLE.USER }),
  validator({
    query: { daemonId: String, uuid: String, modId: String, type: String, fileName: String }
  }),
  async (ctx) => {
    try {
      const { daemonId, uuid, modId, type, fileName } = ctx.query;
      const remoteService = RemoteServiceSubsystem.getInstance(String(daemonId));
      const result = await new RemoteRequest(remoteService).request("instance/mods/config_files", {
        instanceUuid: uuid,
        modId,
        type,
        fileName
      });
      ctx.body = result;
    } catch (err) {
      ctx.body = err;
    }
  }
);

router.post(
  "/toggle",
  speedLimit(0.5),
  permission({ level: ROLE.USER }),
  validator({
    body: { daemonId: String, uuid: String, fileName: String }
  }),
  async (ctx) => {
    try {
      const { daemonId, uuid, fileName } = ctx.request.body;
      const remoteService = RemoteServiceSubsystem.getInstance(daemonId);
      const result = await new RemoteRequest(remoteService).request("instance/mods/toggle", {
        instanceUuid: uuid,
        fileName
      });
      ctx.body = result;
    } catch (err) {
      ctx.body = err;
    }
  }
);

router.post(
  "/delete",
  speedLimit(1),
  permission({ level: ROLE.USER }),
  validator({
    body: { daemonId: String, uuid: String, fileName: String }
  }),
  async (ctx) => {
    try {
      const { daemonId, uuid, fileName } = ctx.request.body;
      const remoteService = RemoteServiceSubsystem.getInstance(daemonId);
      const result = await new RemoteRequest(remoteService).request("instance/mods/delete", {
        instanceUuid: uuid,
        fileName
      });
      ctx.body = result;
    } catch (err) {
      ctx.body = err;
    }
  }
);

router.post(
  "/batch_info",
  speedLimit(0.1),
  permission({ level: ROLE.USER }),
  validator({
    body: { hashes: Array }
  }),
  async (ctx) => {
    try {
      const hashes = ctx.request.body.hashes as string[];
      const result = await modManagerService.getInfosByHashes(hashes);
      ctx.body = result;
    } catch (err) {
      ctx.body = err;
    }
  }
);

// ---------- Manage Mods (per-game handler) ----------

async function proxyModManage(ctx: any, event: string, data: any): Promise<any> {
  const { daemonId, uuid } = data;
  if (!daemonId || !uuid) {
    ctx.status = 400;
    ctx.body = new Error("daemonId and uuid are required");
    return;
  }
  if (requireInstanceOwnership(ctx, daemonId, uuid)) return;
  const remoteService = RemoteServiceSubsystem.getInstance(daemonId);
  return await new RemoteRequest(remoteService).request(event, { ...data, instanceUuid: uuid });
}

router.get(
  "/manage/capabilities",
  speedLimit(0.5),
  permission({ level: ROLE.USER }),
  validator({
    query: { daemonId: String, uuid: String }
  }),
  async (ctx) => {
    try {
      const daemonId = String(ctx.query.daemonId);
      const uuid = String(ctx.query.uuid);
      if (requireInstanceOwnership(ctx, daemonId, uuid)) return;
      const remoteService = RemoteServiceSubsystem.getInstance(daemonId);
      const result = await new RemoteRequest(remoteService).request(
        "instance/mods/manage/capabilities",
        { instanceUuid: uuid }
      );
      ctx.body = result;
    } catch (err) {
      ctx.body = err;
    }
  }
);

router.get(
  "/manage/list",
  speedLimit(0.5),
  permission({ level: ROLE.USER }),
  validator({
    query: { daemonId: String, uuid: String }
  }),
  async (ctx) => {
    try {
      const result = await proxyModManage(ctx, "instance/mods/manage/list", {
        daemonId: String(ctx.query.daemonId),
        uuid: String(ctx.query.uuid)
      });
      ctx.body = result;
    } catch (err) {
      ctx.body = err;
    }
  }
);

router.post(
  "/manage/toggle",
  speedLimit(0.5),
  permission({ level: ROLE.USER }),
  validator({
    body: { daemonId: String, uuid: String, file: String, enabled: Boolean }
  }),
  async (ctx) => {
    try {
      const result = await proxyModManage(ctx, "instance/mods/manage/toggle", {
        daemonId: ctx.request.body.daemonId,
        uuid: ctx.request.body.uuid,
        file: ctx.request.body.file,
        enabled: ctx.request.body.enabled
      });
      ctx.body = result;
    } catch (err) {
      ctx.body = err;
    }
  }
);

router.post(
  "/manage/add",
  speedLimit(5),
  permission({ level: ROLE.USER }),
  validator({
    body: { daemonId: String, uuid: String, file: String, content: String, type: String }
  }),
  async (ctx) => {
    try {
      const result = await proxyModManage(ctx, "instance/mods/manage/add", {
        daemonId: ctx.request.body.daemonId,
        uuid: ctx.request.body.uuid,
        file: ctx.request.body.file,
        content: ctx.request.body.content,
        type: ctx.request.body.type
      });
      ctx.body = result;
    } catch (err) {
      ctx.body = err;
    }
  }
);

router.post(
  "/manage/delete",
  speedLimit(1),
  permission({ level: ROLE.USER }),
  validator({
    body: { daemonId: String, uuid: String, file: String }
  }),
  async (ctx) => {
    try {
      const result = await proxyModManage(ctx, "instance/mods/manage/delete", {
        daemonId: ctx.request.body.daemonId,
        uuid: ctx.request.body.uuid,
        file: ctx.request.body.file
      });
      ctx.body = result;
    } catch (err) {
      ctx.body = err;
    }
  }
);

router.post(
  "/manage/pack",
  speedLimit(5),
  permission({ level: ROLE.USER }),
  validator({
    body: { daemonId: String, uuid: String }
  }),
  async (ctx) => {
    try {
      const { daemonId, uuid } = ctx.request.body;
      if (requireInstanceOwnership(ctx, daemonId, uuid)) return;
      const remoteService = RemoteServiceSubsystem.getInstance(daemonId);
      const pack = await new RemoteRequest(remoteService).request(
        "instance/mods/manage/pack",
        { instanceUuid: uuid }
      );
      const token = crypto.randomBytes(16).toString("hex");
      modPacks.set(token, {
        data: Buffer.from(pack.data, "base64"),
        fileName: pack.fileName,
        expiry: Date.now() + PACK_TTL_MS
      });
      ctx.body = { url: `/mod/manage/pack/download/${token}`, fileName: pack.fileName };
    } catch (err) {
      ctx.body = err;
    }
  }
);

// Shareable, login-free mod pack download.
router.get(
  "/manage/pack/download/:token",
  speedLimit(1),
  async (ctx) => {
    const { token } = ctx.params;
    const entry = modPacks.get(token);
    if (!entry || Date.now() > entry.expiry) {
      modPacks.delete(token);
      ctx.status = 404;
      ctx.body = $t("TXT_CODE_router.file.off");
      return;
    }
    // Shareable link: reusable until it expires (no login required by design).
    ctx.set("Content-Type", "application/zip");
    ctx.set("Content-Disposition", `attachment; filename="${entry.fileName}"`);
    ctx.set("Cache-Control", "no-store");
    ctx.body = entry.data;
  }
);

// Add a mod from a URL (supports .tmod direct or .zip with .tmod inside).
router.post(
  "/manage/add-url",
  speedLimit(5),
  permission({ level: ROLE.USER }),
  validator({
    body: { daemonId: String, uuid: String, url: String, type: String }
  }),
  async (ctx) => {
    try {
      const { daemonId, uuid, url, type } = ctx.request.body;
      if (requireInstanceOwnership(ctx, daemonId, uuid)) return;

      // Validate URL safety
      if (!checkSafeUrl(url)) {
        ctx.status = 400;
        ctx.body = new Error("Unsafe URL");
        return;
      }

      const modType = type === "server" ? "server" : type === "client" ? "client" : "both";

      // Download the file
      const buffer = await downloadUrl(url);
      const fileName = url.split("/").pop() || "mod.tmod";
      const isZip = buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;

      const remoteService = RemoteServiceSubsystem.getInstance(daemonId);
      const added: string[] = [];

      if (isZip) {
        const zip = new AdmZip(buffer);
        const entries = zip.getEntries();
        let tmodFound = false;
        for (const entry of entries) {
          if (entry.name.endsWith(".tmod")) {
            const baseName = entry.name.split("/").pop() || entry.name;
            const content = entry.getData().toString("base64");
            await new RemoteRequest(remoteService).request(
              "instance/mods/manage/add",
              { instanceUuid: uuid, file: baseName, content, type: modType }
            );
            added.push(baseName);
            tmodFound = true;
          }
        }
        if (!tmodFound) {
          ctx.status = 400;
          ctx.body = new Error("No .tmod files found in ZIP archive");
          return;
        }
      } else if (fileName.endsWith(".tmod")) {
        await new RemoteRequest(remoteService).request(
          "instance/mods/manage/add",
          { instanceUuid: uuid, file: fileName, content: buffer.toString("base64"), type: modType }
        );
        added.push(fileName);
      } else {
        ctx.status = 400;
        ctx.body = new Error("URL must point to a .tmod or .zip file");
        return;
      }

      ctx.body = { success: true, added, count: added.length };
    } catch (err) {
      ctx.body = err;
    }
  }
);

// Download a URL and return its Buffer.
async function downloadUrl(urlStr: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(urlStr);
    const client = urlObj.protocol === "https:" ? https : http;
    const req = client.get(urlObj, (res) => {
      if (res.statusCode! >= 300 && res.statusCode! < 400 && res.headers.location) {
        resolve(downloadUrl(res.headers.location));
        return;
      }
      if (res.statusCode! >= 400) {
        reject(new Error(`HTTP ${res.statusCode}: ${res.statusMessage}`));
        return;
      }
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve(Buffer.concat(chunks)));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.setTimeout(30000, () => {
      req.destroy(new Error("Request timed out"));
    });
  });
}

export default router;

/**
 * server/service.mjs — Async build runner, SSE log broadcaster, local FDE KB auto-importer,
 * and REST API handler for the fde-kb-builder DSH plugin.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  BUILDER_ROOT,
  auditKb,
  initManifest,
  inspectKbDir,
  resolveKbDir,
  stripOuterQuotes,
} from "./audit.mjs";

const DEFAULT_DATA_DIR = path.join(os.homedir(), ".dsh", "fde-kb-builder");
const DEFAULT_FDE_KB_HOME = path.join(os.homedir(), ".dsh", "fde-kb");
const CLI_ENTRY = path.join(BUILDER_ROOT, "bin", "fde-kb-build.mjs");
const MAX_LOG_LINES = 500;
const MAX_HISTORY = 12;

function readPkgVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(BUILDER_ROOT, "package.json"), "utf8")).version || "0.3.0";
  } catch {
    return "0.3.0";
  }
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function sendJson(res, status, body) {
  if (res.headersSent) return;
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(body));
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("无效的 JSON 请求体"));
      }
    });
    req.on("error", reject);
  });
}

function normalizeId(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

export function createBuilderService({
  dataDir = DEFAULT_DATA_DIR,
  fdeKbHome = DEFAULT_FDE_KB_HOME,
} = {}) {
  const historyFile = path.join(dataDir, "history.json");
  const version = readPkgVersion();
  const jobs = new Map();
  const childProcs = new Map();
  const sseClients = new Set();
  let activeJobId = null;

  function loadHistory() {
    try {
      if (fs.existsSync(historyFile)) {
        const parsed = JSON.parse(fs.readFileSync(historyFile, "utf8"));
        if (Array.isArray(parsed.recent)) return parsed.recent;
      }
    } catch {}
    return [];
  }

  function recordHistory(entry) {
    try {
      const list = loadHistory().filter((x) => x.sourceDir !== entry.sourceDir);
      list.unshift({ ...entry, updatedAt: new Date().toISOString() });
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(historyFile, JSON.stringify({ recent: list.slice(0, MAX_HISTORY) }, null, 2), "utf8");
    } catch {}
  }

  function broadcast(evt) {
    const line = `data: ${JSON.stringify(evt)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(line);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function publicJob(job) {
    if (!job) return null;
    return {
      id: job.id,
      status: job.status,
      sourceDir: job.sourceDir,
      options: job.options,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      error: job.error,
      result: job.result,
      logs: job.logs,
    };
  }

  /**
   * Install a compiled KB Pack directly into local dsh-plugin-fde-kb (~/.dsh/fde-kb).
   * Preserves .prev backup and updates config.json using dsh-plugin-fde-kb's exact schema.
   */
  function importPackToFdeKb(packDirInput) {
    const packDir = path.resolve(stripOuterQuotes(packDirInput));
    const manifestPath = path.join(packDir, "kb.manifest.json");
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`成品包目录缺少 kb.manifest.json：${packDir}`);
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const id = normalizeId(manifest.id);
    if (!id) throw new Error("kb.manifest.json 缺少合法的 id");

    const siteRel = manifest.artifacts?.site || "site";
    const chunksRel = manifest.artifacts?.chunks || "rag/chunks.jsonl";
    if (!fs.existsSync(path.join(packDir, siteRel, "index.html"))) {
      throw new Error(`成品包缺少 ${siteRel}/index.html（请勿开启 --index-only）`);
    }
    if (!fs.existsSync(path.join(packDir, chunksRel))) {
      throw new Error(`成品包缺少 ${chunksRel}`);
    }

    const packsDir = path.join(fdeKbHome, "packs");
    const configFile = path.join(fdeKbHome, "config.json");
    fs.mkdirSync(packsDir, { recursive: true });

    const destDir = path.join(packsDir, id);
    const stagingDir = path.join(packsDir, `${id}.staging-${Date.now()}`);
    const backupDir = path.join(packsDir, `${id}.prev`);

    copyDirRecursive(packDir, stagingDir);
    if (fs.existsSync(destDir)) {
      fs.rmSync(backupDir, { recursive: true, force: true });
      fs.renameSync(destDir, backupDir);
    }
    fs.renameSync(stagingDir, destDir);

    let cfg = { version: 2, feeds: [], kbs: [] };
    if (fs.existsSync(configFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(configFile, "utf8"));
        if (parsed && Array.isArray(parsed.kbs)) {
          cfg = { version: 2, feeds: [], ...parsed };
        }
      } catch {}
    }

    const record = {
      id,
      path: destDir,
      enabled: true,
      source: { kind: "builder", location: packDir },
      installedAt: new Date().toISOString(),
    };
    const idx = cfg.kbs.findIndex((k) => normalizeId(k.id) === id);
    if (idx >= 0) {
      cfg.kbs[idx] = { ...cfg.kbs[idx], ...record, enabled: cfg.kbs[idx].enabled !== false };
    } else {
      cfg.kbs.push(record);
    }
    fs.mkdirSync(path.dirname(configFile), { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2), "utf8");

    return {
      id,
      name: manifest.name || id,
      version: manifest.version || "0.1.0",
      installedPath: destDir,
      configFile,
      docCount: manifest.docCount || 0,
      chunkCount: manifest.chunkCount || 0,
    };
  }

  function startBuild({
    sourceDir: rawSourceDir,
    outDir = "",
    createTar = true,
    indexOnly = false,
    skipMermaidCheck = false,
    autoImport = false,
  } = {}) {
    if (activeJobId) {
      const running = jobs.get(activeJobId);
      if (running && running.status === "running") {
        throw new Error(`已有构建任务正在运行（${running.id}：${running.sourceDir}），请等待完成或先取消`);
      }
    }

    const sourceDir = resolveKbDir(rawSourceDir);
    const resolvedOutDir = stripOuterQuotes(outDir)
      ? path.resolve(stripOuterQuotes(outDir))
      : path.join(sourceDir, "dist", "pack");

    const id = `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const job = {
      id,
      status: "running",
      sourceDir,
      options: { outDir: resolvedOutDir, createTar: Boolean(createTar), indexOnly: Boolean(indexOnly), skipMermaidCheck: Boolean(skipMermaidCheck), autoImport: Boolean(autoImport) },
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      result: null,
      logs: [],
      _donePromise: null,
    };
    jobs.set(id, job);
    activeJobId = id;

    const pushLog = (text, stream = "stdout") => {
      const cleaned = String(text || "").replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "");
      for (const line of cleaned.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const entry = { ts: new Date().toISOString(), stream, line };
        job.logs.push(entry);
        if (job.logs.length > MAX_LOG_LINES) job.logs.shift();
        broadcast({ type: "job:log", jobId: id, entry });
      }
    };

    const cliArgs = [CLI_ENTRY, sourceDir, "--out", resolvedOutDir];
    if (createTar) cliArgs.push("--tar");
    if (indexOnly) cliArgs.push("--index-only");
    if (skipMermaidCheck) cliArgs.push("--skip-mermaid-check");

    pushLog(`[builder] Starting: node bin/fde-kb-build.mjs ${sourceDir}${createTar ? " --tar" : ""}${indexOnly ? " --index-only" : ""}`);
    broadcast({ type: "job:update", job: publicJob(job) });

    job._donePromise = new Promise((resolve) => {
      const child = spawn(process.execPath, cliArgs, {
        cwd: BUILDER_ROOT,
        env: { ...process.env, FORCE_COLOR: "0" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      childProcs.set(id, child);

      child.stdout.on("data", (chunk) => pushLog(chunk.toString("utf8"), "stdout"));
      child.stderr.on("data", (chunk) => pushLog(chunk.toString("utf8"), "stderr"));

      child.on("error", (err) => {
        childProcs.delete(id);
        if (activeJobId === id) activeJobId = null;
        job.status = "failed";
        job.error = err?.message || String(err);
        job.finishedAt = new Date().toISOString();
        pushLog(`[builder] Spawn error: ${job.error}`, "stderr");
        broadcast({ type: "job:update", job: publicJob(job) });
        resolve(publicJob(job));
      });

      child.on("close", (code, signal) => {
        childProcs.delete(id);
        if (activeJobId === id) activeJobId = null;
        if (job.status === "cancelled") {
          job.finishedAt = new Date().toISOString();
          broadcast({ type: "job:update", job: publicJob(job) });
          return resolve(publicJob(job));
        }

        if (code !== 0) {
          job.status = "failed";
          job.error = signal ? `进程被信号终止（${signal}）` : `编译失败，退出码 ${code}`;
          job.finishedAt = new Date().toISOString();
          broadcast({ type: "job:update", job: publicJob(job) });
          return resolve(publicJob(job));
        }

        try {
          const manifestPath = path.join(resolvedOutDir, "kb.manifest.json");
          const manifest = fs.existsSync(manifestPath)
            ? JSON.parse(fs.readFileSync(manifestPath, "utf8"))
            : null;
          let archivePath = null;
          let archiveSize = 0;
          let archiveSha256 = null;

          if (createTar && manifest?.id) {
            const candidate = path.join(
              path.dirname(resolvedOutDir),
              `${manifest.id}-kb-v${manifest.version || "0.1.0"}.tar.gz`
            );
            if (fs.existsSync(candidate)) {
              archivePath = candidate;
              archiveSize = fs.statSync(candidate).size;
              archiveSha256 = sha256File(candidate);
            }
          }

          let imported = null;
          if (autoImport && !indexOnly) {
            pushLog(`[builder] Auto-importing compiled pack into local FDE KB (${fdeKbHome})...`);
            imported = importPackToFdeKb(resolvedOutDir);
            pushLog(`[builder] Imported "${imported.name}" (${imported.id} v${imported.version}) -> ${imported.installedPath}`);
          }

          job.status = "succeeded";
          job.result = {
            packDir: resolvedOutDir,
            manifest,
            archivePath,
            archiveSize,
            archiveSha256,
            imported,
          };
          job.finishedAt = new Date().toISOString();
          recordHistory({
            sourceDir,
            kbId: manifest?.id || path.basename(sourceDir),
            name: manifest?.name || path.basename(sourceDir),
            version: manifest?.version || "0.1.0",
            docCount: manifest?.docCount || 0,
            archivePath,
            packDir: resolvedOutDir,
          });
        } catch (err) {
          job.status = "failed";
          job.error = err?.message || String(err);
          job.finishedAt = new Date().toISOString();
          pushLog(`[builder] Post-build error: ${job.error}`, "stderr");
        }

        broadcast({ type: "job:update", job: publicJob(job) });
        resolve(publicJob(job));
      });
    });

    return { job: publicJob(job), done: job._donePromise };
  }

  async function runBuildAndWait(opts) {
    const { done } = startBuild(opts);
    return await done;
  }

  function cancelJob(id) {
    const job = jobs.get(id);
    if (!job) throw new Error(`任务不存在：${id}`);
    if (job.status !== "running") return publicJob(job);
    job.status = "cancelled";
    job.error = "已由用户取消";
    const child = childProcs.get(id);
    if (child) {
      try {
        child.kill("SIGTERM");
      } catch {}
    }
    if (activeJobId === id) activeJobId = null;
    broadcast({ type: "job:update", job: publicJob(job) });
    return publicJob(job);
  }

  function getStatus() {
    const activeJob = activeJobId ? publicJob(jobs.get(activeJobId)) : null;
    const recentJobs = [...jobs.values()].slice(-10).reverse().map(publicJob);
    return {
      version,
      builderRoot: BUILDER_ROOT,
      fdeKbHome,
      hasFdeKbInstalled: fs.existsSync(path.join(fdeKbHome, "config.json")),
      activeJob,
      recentJobs,
      recentProjects: loadHistory(),
    };
  }

  function start() {}

  function stop() {
    for (const [id, child] of childProcs.entries()) {
      try {
        child.kill("SIGTERM");
      } catch {}
      childProcs.delete(id);
    }
    for (const res of sseClients) {
      try {
        res.end();
      } catch {}
    }
    sseClients.clear();
  }

  async function handle(req, res, { subPath, method }) {
    if (subPath === "/api/status" && method === "GET") {
      return sendJson(res, 200, { ok: true, ...getStatus() });
    }

    if (subPath === "/api/events" && method === "GET") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      res.write(`data: ${JSON.stringify({ type: "ready", status: getStatus() })}\n\n`);
      sseClients.add(res);
      req.on("close", () => sseClients.delete(res));
      return;
    }

    if (subPath === "/api/inspect" && method === "POST") {
      try {
        const body = await readJsonBody(req);
        const info = inspectKbDir(body.sourceDir);
        return sendJson(res, 200, { ok: true, info });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err?.message || String(err) });
      }
    }

    if (subPath === "/api/audit" && method === "POST") {
      try {
        const body = await readJsonBody(req);
        const report = await auditKb(body.sourceDir, {
          fixSafe: Boolean(body.fixSafe),
          dryRun: Boolean(body.dryRun),
          checkMermaid: body.checkMermaid !== false,
        });
        return sendJson(res, 200, { ok: true, report });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err?.message || String(err) });
      }
    }

    if (subPath === "/api/init" && method === "POST") {
      try {
        const body = await readJsonBody(req);
        const result = initManifest(body.sourceDir, {
          id: body.id,
          name: body.name,
          shortName: body.shortName,
          version: body.version,
          description: body.description,
          icon: body.icon,
          accent: body.accent,
          audience: body.audience,
          exclude: body.exclude,
          chapters: body.chapters,
          writeGitignore: Boolean(body.writeGitignore),
          dryRun: Boolean(body.dryRun),
        });
        return sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err?.message || String(err) });
      }
    }

    if (subPath === "/api/build" && method === "POST") {
      try {
        const body = await readJsonBody(req);
        const { job } = startBuild({
          sourceDir: body.sourceDir,
          outDir: body.outDir,
          createTar: body.createTar !== false,
          indexOnly: Boolean(body.indexOnly),
          skipMermaidCheck: Boolean(body.skipMermaidCheck),
          autoImport: Boolean(body.autoImport),
        });
        return sendJson(res, 202, { ok: true, job });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err?.message || String(err) });
      }
    }

    if (subPath.startsWith("/api/jobs/") && method === "GET") {
      const id = decodeURIComponent(subPath.slice("/api/jobs/".length));
      const job = jobs.get(id);
      if (!job) return sendJson(res, 404, { ok: false, error: `任务不存在：${id}` });
      return sendJson(res, 200, { ok: true, job: publicJob(job) });
    }

    if (subPath.startsWith("/api/jobs/") && subPath.endsWith("/cancel") && method === "POST") {
      const id = decodeURIComponent(subPath.slice("/api/jobs/".length, -"/cancel".length));
      try {
        return sendJson(res, 200, { ok: true, job: cancelJob(id) });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err?.message || String(err) });
      }
    }

    if (subPath === "/api/import" && method === "POST") {
      try {
        const body = await readJsonBody(req);
        const imported = importPackToFdeKb(body.packDir);
        return sendJson(res, 200, { ok: true, imported });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err?.message || String(err) });
      }
    }

    return sendJson(res, 404, { ok: false, error: "not_found" });
  }

  return {
    start,
    stop,
    handle,
    inspectKbDir,
    auditKb,
    initManifest,
    startBuild,
    runBuildAndWait,
    cancelJob,
    importPackToFdeKb,
    getJob: (id) => publicJob(jobs.get(id)),
    getStatus,
  };
}

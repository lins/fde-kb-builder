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
import {
  extractPublicBundle,
  generateIssuerKeypair,
  inspectLicense,
  loadEncryptPublicKey,
  loadMasterKey,
  readFkbHeader,
  signLicense,
} from "./fkb-crypto.mjs";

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
  const cryptoConfigFile = path.join(dataDir, "crypto.json");
  const defaultKeysDir = path.join(dataDir, "keys");
  const version = readPkgVersion();
  const jobs = new Map();
  const childProcs = new Map();
  const sseClients = new Set();
  let activeJobId = null;

  function loadCryptoConfig() {
    try {
      if (fs.existsSync(cryptoConfigFile)) {
        const parsed = JSON.parse(fs.readFileSync(cryptoConfigFile, "utf8"));
        if (parsed && typeof parsed === "object") return parsed;
      }
    } catch {}
    return { encryptPubPath: "", masterKeyPath: "" };
  }

  function saveCryptoConfig(patch) {
    const next = { ...loadCryptoConfig(), ...patch, updatedAt: new Date().toISOString() };
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(cryptoConfigFile, JSON.stringify(next, null, 2), "utf8");
    return next;
  }

  function getCryptoStatus() {
    const cfg = loadCryptoConfig();
    let pubInfo = null;
    let publicBundle = null;
    if (cfg.encryptPubPath && fs.existsSync(cfg.encryptPubPath)) {
      try {
        const raw = fs.readFileSync(cfg.encryptPubPath, "utf8").trim();
        pubInfo = loadEncryptPublicKey(raw);
        if (raw.startsWith("{")) {
          const parsed = JSON.parse(raw);
          if (parsed.encPublicKeyPem && parsed.signPublicKeyPem) {
            publicBundle = extractPublicBundle(parsed);
          }
        }
      } catch {}
    }

    let masterInfo = null;
    if (cfg.masterKeyPath && fs.existsSync(cfg.masterKeyPath)) {
      try {
        const master = loadMasterKey(cfg.masterKeyPath);
        masterInfo = {
          issuerName: master.issuerName || "FDE KB Issuer",
          keyId: master.keyId,
          signKeyId: master.signKeyId,
          createdAt: master.createdAt || "",
          masterKeyPath: cfg.masterKeyPath,
        };
        if (!publicBundle) publicBundle = extractPublicBundle(master);
        if (!pubInfo) pubInfo = { encPublicKeyPem: master.encPublicKeyPem, keyId: master.keyId };
      } catch {}
    }

    return {
      hasEncryptPub: Boolean(pubInfo),
      encryptPubKeyId: pubInfo?.keyId || "",
      encryptPubPath: cfg.encryptPubPath || "",
      hasMasterKey: Boolean(masterInfo),
      masterInfo,
      publicBundle,
    };
  }

  function setEncryptPublicKey(rawOrPath) {
    const parsed = loadEncryptPublicKey(rawOrPath);
    const trimmed = stripOuterQuotes(rawOrPath);
    fs.mkdirSync(defaultKeysDir, { recursive: true });
    const savedPubPath = path.join(defaultKeysDir, "author-encrypt-public.json");
    let contentToWrite = "";
    if (trimmed.startsWith("{")) {
      const obj = JSON.parse(trimmed);
      contentToWrite = JSON.stringify(
        obj.signPublicKeyPem ? extractPublicBundle(obj) : { keyId: parsed.keyId, encPublicKeyPem: parsed.encPublicKeyPem },
        null,
        2
      );
    } else if (!trimmed.includes("BEGIN PUBLIC KEY") && fs.existsSync(trimmed)) {
      const raw = fs.readFileSync(trimmed, "utf8").trim();
      if (raw.startsWith("{")) {
        const obj = JSON.parse(raw);
        contentToWrite = JSON.stringify(
          obj.signPublicKeyPem ? extractPublicBundle(obj) : { keyId: parsed.keyId, encPublicKeyPem: parsed.encPublicKeyPem },
          null,
          2
        );
      } else {
        contentToWrite = JSON.stringify({ keyId: parsed.keyId, encPublicKeyPem: parsed.encPublicKeyPem }, null, 2);
      }
    } else {
      contentToWrite = JSON.stringify({ keyId: parsed.keyId, encPublicKeyPem: parsed.encPublicKeyPem }, null, 2);
    }
    fs.writeFileSync(savedPubPath, contentToWrite, "utf8");
    saveCryptoConfig({ encryptPubPath: savedPubPath });
    return getCryptoStatus();
  }

  function initAdminMasterKey({ issuerName = "FDE KB Issuer", outDir = "", force = false } = {}) {
    const targetDir = stripOuterQuotes(outDir) ? path.resolve(stripOuterQuotes(outDir)) : defaultKeysDir;
    fs.mkdirSync(targetDir, { recursive: true });
    const masterPath = path.join(targetDir, "issuer-master.key.json");
    const pubPath = path.join(targetDir, "issuer-public.json");
    if (fs.existsSync(masterPath) && !force) {
      throw new Error(`主私钥文件已存在（${masterPath}），为防覆盖已阻止。如需加载请使用「加载已有主私钥」`);
    }
    const { master, pub } = generateIssuerKeypair({ issuerName });
    fs.writeFileSync(masterPath, JSON.stringify(master, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.writeFileSync(pubPath, JSON.stringify(pub, null, 2), "utf8");
    fs.writeFileSync(path.join(targetDir, "encrypt-public.pem"), pub.encPublicKeyPem, "utf8");
    fs.writeFileSync(path.join(targetDir, "verify-public.pem"), pub.signPublicKeyPem, "utf8");
    saveCryptoConfig({ masterKeyPath: masterPath, encryptPubPath: pubPath });
    return {
      masterKeyPath: masterPath,
      publicBundlePath: pubPath,
      status: getCryptoStatus(),
    };
  }

  function loadAdminMasterKey(masterPathInput) {
    const p = path.resolve(stripOuterQuotes(masterPathInput));
    if (!fs.existsSync(p)) throw new Error(`找不到主私钥文件：${p}`);
    const master = loadMasterKey(p);
    const pub = extractPublicBundle(master);
    fs.mkdirSync(defaultKeysDir, { recursive: true });
    const pubPath = path.join(defaultKeysDir, "issuer-public.json");
    fs.writeFileSync(pubPath, JSON.stringify(pub, null, 2), "utf8");
    saveCryptoConfig({ masterKeyPath: p, encryptPubPath: pubPath });
    return getCryptoStatus();
  }

  function signAdminLicense({ user, org = "", machineCode, kbs = "*", days = 90, epoch = 1, note = "", outDir = "" } = {}) {
    const cfg = loadCryptoConfig();
    if (!cfg.masterKeyPath || !fs.existsSync(cfg.masterKeyPath)) {
      throw new Error("本机未加载管理员主私钥（issuer-master.key.json），无法签发离线授权");
    }
    const lic = signLicense(cfg.masterKeyPath, { user, org, machineCode, kbs, days, epoch, note });
    const safeUser = String(user || "user").replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g, "_");
    const fileName = `${safeUser}-${lic.payload.machineCode.slice(-4)}-${lic.payload.expiresAt.slice(0, 10)}.lic`;
    const saveDir = stripOuterQuotes(outDir) ? path.resolve(stripOuterQuotes(outDir)) : path.join(dataDir, "issued-licenses");
    fs.mkdirSync(saveDir, { recursive: true });
    const filePath = path.join(saveDir, fileName);
    fs.writeFileSync(filePath, JSON.stringify(lic, null, 2), "utf8");
    return {
      fileName,
      filePath,
      license: lic,
      summary: inspectLicense(lic),
    };
  }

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
    encrypt = false,
    encryptPub = "",
    epoch = 1,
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

    let resolvedEncryptPubPath = "";
    if (encrypt) {
      const directPub = stripOuterQuotes(encryptPub);
      if (directPub) {
        if (directPub.startsWith("{") || directPub.includes("BEGIN PUBLIC KEY")) {
          const st = setEncryptPublicKey(directPub);
          resolvedEncryptPubPath = st.encryptPubPath;
        } else {
          loadEncryptPublicKey(directPub);
          resolvedEncryptPubPath = path.resolve(directPub);
        }
      } else {
        const st = getCryptoStatus();
        if (!st.hasEncryptPub || !st.encryptPubPath) {
          throw new Error("勾选了加密导出 .fkb，但尚未配置公开加密公钥（请在「🔐 密钥与授权」中导入 issuer-public.json）");
        }
        resolvedEncryptPubPath = st.encryptPubPath;
      }
    }

    const id = `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const job = {
      id,
      status: "running",
      sourceDir,
      options: {
        outDir: resolvedOutDir,
        createTar: Boolean(createTar),
        indexOnly: Boolean(indexOnly),
        skipMermaidCheck: Boolean(skipMermaidCheck),
        autoImport: Boolean(autoImport),
        encrypt: Boolean(encrypt),
        epoch: Math.max(1, Number(epoch) || 1),
      },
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
    if (encrypt && resolvedEncryptPubPath) {
      cliArgs.push("--encrypt", "--encrypt-pub", resolvedEncryptPubPath, "--epoch", String(job.options.epoch));
    }

    pushLog(
      `[builder] Starting: node bin/fde-kb-build.mjs ${sourceDir}${createTar ? " --tar" : ""}${encrypt ? ` --encrypt --epoch ${job.options.epoch}` : ""}${indexOnly ? " --index-only" : ""}`
    );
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
          let fkbPath = null;
          let fkbSize = 0;
          let fkbSha256 = null;
          let fkbKeyId = null;
          let fkbEpoch = null;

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

          if (encrypt && manifest?.id) {
            const fkbCandidate = path.join(
              path.dirname(resolvedOutDir),
              `${manifest.id}-kb-v${manifest.version || "0.1.0"}.fkb`
            );
            if (fs.existsSync(fkbCandidate)) {
              fkbPath = fkbCandidate;
              fkbSize = fs.statSync(fkbCandidate).size;
              fkbSha256 = sha256File(fkbCandidate);
              try {
                const { header } = readFkbHeader(fkbCandidate);
                fkbKeyId = header.keyId;
                fkbEpoch = header.epoch;
              } catch {}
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
            fkbPath,
            fkbSize,
            fkbSha256,
            fkbKeyId,
            fkbEpoch,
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
      crypto: getCryptoStatus(),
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
          encrypt: Boolean(body.encrypt),
          encryptPub: body.encryptPub || "",
          epoch: body.epoch || 1,
        });
        return sendJson(res, 202, { ok: true, job });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err?.message || String(err) });
      }
    }

    if (subPath === "/api/crypto/status" && method === "GET") {
      return sendJson(res, 200, { ok: true, crypto: getCryptoStatus() });
    }

    if (subPath === "/api/crypto/set-pub" && method === "POST") {
      try {
        const body = await readJsonBody(req);
        const cryptoStatus = setEncryptPublicKey(body.publicKey || body.path || "");
        return sendJson(res, 200, { ok: true, crypto: cryptoStatus });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err?.message || String(err) });
      }
    }

    if (subPath === "/api/crypto/init-master" && method === "POST") {
      try {
        const body = await readJsonBody(req);
        const out = initAdminMasterKey({
          issuerName: body.issuerName || "FDE KB Issuer",
          outDir: body.outDir || "",
          force: Boolean(body.force),
        });
        return sendJson(res, 200, { ok: true, ...out });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err?.message || String(err) });
      }
    }

    if (subPath === "/api/crypto/load-master" && method === "POST") {
      try {
        const body = await readJsonBody(req);
        const cryptoStatus = loadAdminMasterKey(body.masterKeyPath || "");
        return sendJson(res, 200, { ok: true, crypto: cryptoStatus });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err?.message || String(err) });
      }
    }

    if (subPath === "/api/crypto/sign-license" && method === "POST") {
      try {
        const body = await readJsonBody(req);
        const out = signAdminLicense({
          user: body.user,
          org: body.org,
          machineCode: body.machineCode,
          kbs: body.kbs,
          days: body.days,
          epoch: body.epoch,
          note: body.note,
          outDir: body.outDir,
        });
        return sendJson(res, 200, { ok: true, ...out });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err?.message || String(err) });
      }
    }

    if (subPath === "/api/crypto/inspect-license" && method === "POST") {
      try {
        const body = await readJsonBody(req);
        const info = inspectLicense(body.license || body.path || "");
        return sendJson(res, 200, { ok: true, info });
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
    getCryptoStatus,
    setEncryptPublicKey,
    initAdminMasterKey,
    loadAdminMasterKey,
    signAdminLicense,
    getJob: (id) => publicJob(jobs.get(id)),
    getStatus,
  };
}

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { inspectKbDir, auditKb, initManifest } from "../server/audit.mjs";
import { createBuilderService } from "../server/service.mjs";
import { ownerAdmission } from "../server/auth.mjs";
import { apply as applyPlugin, name as pluginName } from "../index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function createSampleKb(rootDir) {
  fs.mkdirSync(path.join(rootDir, "01-入门"), { recursive: true });
  fs.mkdirSync(path.join(rootDir, "草稿目录"), { recursive: true });
  fs.writeFileSync(path.join(rootDir, "草稿目录", "tmp.md"), "# draft\n", "utf8");
  fs.writeFileSync(
    path.join(rootDir, "01-入门", "01-中文指南.md"),
    `\ufeff---
title: 中文快速指南
难度: 入门
标签: [DPI, 测试]
---
# 中文快速指南

## 概述
| Cmd | Desc |
| --- | --- |
| \`cat /proc/<pid> | grep vm\` | pipe test |

\`\`\`objectivec
@interface Foo
\`\`\`

\`\`\`mermaid
graph TD
  subgraph 数据面服务（高性能要求）
    A[Hello<br/>"Check"] -->|/c/{id}/o| B{Message Type == 0xFF (G-PDU)?}
  end
\`\`\`
`,
    "utf8"
  );
}

test("Pure-Node inspectKbDir, auditKb (--fix-safe), and initManifest repair Markdown & Mermaid 11 to zero P0 errors", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fde-kb-builder-audit-"));
  try {
    createSampleKb(tmp);

    const info = inspectKbDir(tmp);
    assert.equal(info.layout, "nested");
    assert.equal(info.hasManifest, false);
    assert.equal(info.chapterDirs.length, 1);
    assert.equal(info.noiseDirs.length, 1);

    // Initialize manifest excluding noise dir
    const initRes = initManifest(tmp, {
      id: "sample-cn",
      name: "中文测试知识库",
      shortName: "中文测试",
      icon: "book",
      accent: "teal",
      writeGitignore: true,
    });
    assert.equal(initRes.manifest.id, "sample-cn");
    assert.ok(fs.existsSync(path.join(tmp, "kb.manifest.json")));
    assert.ok(fs.existsSync(path.join(tmp, ".gitignore")));

    // Audit before fix catches BOM, table pipe, objectivec alias, and broken Mermaid
    const before = await auditKb(tmp, { fixSafe: false });
    assert.ok(before.summary.p0 > 0, "should catch P0 issues before fix");
    assert.equal(before.mermaid.failedCount, 1);

    // Safe auto-fix resolves all mechanical + Mermaid 11 issues
    const after = await auditKb(tmp, { fixSafe: true });
    assert.equal(after.summary.p0, 0, `expected 0 P0 after fixSafe, got: ${JSON.stringify(after.findings)}`);
    assert.equal(after.mermaid.passed, 1);
    assert.equal(after.mermaid.failedCount, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Builder HTTP service compiles KB in background child process, exports UTF-8 PAX .tar.gz, and auto-imports into FDE KB", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fde-kb-builder-svc-"));
  const kbDir = path.join(tmp, "kb-src");
  const dataDir = path.join(tmp, "builder-data");
  const fdeKbHome = path.join(tmp, "fde-kb-home");

  createSampleKb(kbDir);
  initManifest(kbDir, { id: "sample-cn", name: "中文测试知识库", shortName: "中文测试", version: "1.0.0" });
  await auditKb(kbDir, { fixSafe: true });

  const service = createBuilderService({ dataDir, fdeKbHome });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    service.handle(req, res, { subPath: url.pathname, url, method: req.method || "GET" });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const st = await (await fetch(`${base}/api/status`)).json();
    assert.equal(st.ok, true);
    assert.equal(st.hasFdeKbInstalled, false);

    // Trigger full build + tar + autoImport
    const startRes = await (
      await fetch(`${base}/api/build`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceDir: kbDir, createTar: true, autoImport: true }),
      })
    ).json();
    assert.equal(startRes.ok, true);
    const jobId = startRes.job.id;

    // Poll until finished
    let job = startRes.job;
    const deadline = Date.now() + 120_000;
    while (job.status === "running" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 250));
      const poll = await (await fetch(`${base}/api/jobs/${encodeURIComponent(jobId)}`)).json();
      job = poll.job;
    }

    assert.equal(job.status, "succeeded", `build failed: ${job.error}\n${(job.logs || []).map((l) => l.line).join("\n")}`);
    assert.ok(job.result.archivePath && fs.existsSync(job.result.archivePath));
    assert.match(job.result.archiveSha256, /^[0-9a-f]{64}$/);
    assert.equal(job.result.imported.id, "sample-cn");
    assert.ok(fs.existsSync(path.join(fdeKbHome, "packs", "sample-cn", "site", "index.html")));
    assert.ok(fs.existsSync(path.join(fdeKbHome, "packs", "sample-cn", "rag", "docs", "01-入门", "01-中文指南.md")));

    const cfg = JSON.parse(fs.readFileSync(path.join(fdeKbHome, "config.json"), "utf8"));
    assert.equal(cfg.kbs.length, 1);
    assert.equal(cfg.kbs[0].id, "sample-cn");

    // Re-importing creates .prev backup cleanly
    const imp2 = await (
      await fetch(`${base}/api/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packDir: job.result.packDir }),
      })
    ).json();
    assert.equal(imp2.ok, true);
    assert.ok(fs.existsSync(path.join(fdeKbHome, "packs", "sample-cn.prev", "kb.manifest.json")));
  } finally {
    service.stop();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("DSH plugin entrypoint registers HTTP routes, 4 agent tools, systemPrompt, and valid client.js bundle", () => {
  assert.equal(pluginName, "fde-kb-builder");

  const registeredRoutes = [];
  const registeredTools = [];
  const promptSections = [];
  const disposers = [];

  const mockCtx = {
    logger: { warn() {} },
    effect(fn) {
      const d = fn();
      if (typeof d === "function") disposers.push(d);
    },
    inject(deps, fn) {
      const sub = {
        effect: (f) => {
          const d = f();
          if (typeof d === "function") disposers.push(d);
        },
        connection: {},
        webServer: {
          register(route) {
            registeredRoutes.push(route);
            return () => {};
          },
        },
        tools: {
          register(tool) {
            registeredTools.push(tool.name);
          },
        },
        systemPrompt: {
          section(sec) {
            promptSections.push(sec.name);
          },
        },
      };
      fn(sub);
    },
  };

  applyPlugin(mockCtx, {});
  for (const d of disposers) d();

  assert.equal(registeredRoutes.length, 1);
  assert.equal(registeredRoutes[0].path, "/fde-kb-builder");
  assert.equal(registeredRoutes[0].auth, "required");
  assert.deepEqual(registeredTools.sort(), [
    "fde_kb_builder_audit",
    "fde_kb_builder_build",
    "fde_kb_builder_init",
    "fde_kb_builder_inspect",
  ]);
  assert.deepEqual(promptSections, ["fde-kb-builder"]);

  // Verify ownerAdmission fail-closed contract
  const req = { headers: { host: "127.0.0.1:3080" } };
  assert.deepEqual(ownerAdmission(null, req, { principal: { kind: "owner" } }), { ok: true });
  assert.deepEqual(ownerAdmission(null, req, { principal: { kind: "guest" } }), { ok: false, status: 403 });
  assert.deepEqual(ownerAdmission(null, req), { ok: false, status: 403 });

  // Verify client.js parses cleanly and loads via __ModuleLoader__
  const clientSrc = fs.readFileSync(path.join(ROOT, "client.js"), "utf8");
  let loaded = null;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(mod) {
          loaded = mod;
        },
      },
    },
  };
  vm.runInNewContext(clientSrc, sandbox);
  assert.equal(loaded.id, "fde-kb-builder");
  assert.equal(typeof loaded.factory, "function");
});

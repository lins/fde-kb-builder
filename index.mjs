/**
 * fde-kb-builder — DSH Host Plugin Entry (Cordis plugin, dual-mode with CLI).
 *
 * Provides:
 * 1. HTTP prefix /fde-kb-builder/* (REST API + SSE real-time build log stream).
 * 2. DeepSeek Agent tools for end-to-end KB preprocessing & packaging:
 *    - fde_kb_builder_inspect : survey a Markdown KB folder (layout, manifest, noise)
 *    - fde_kb_builder_audit   : Markdown/Link/Vue/Shiki + real Mermaid 11 audit & safe auto-fix
 *    - fde_kb_builder_init    : scaffold or update kb.manifest.json (+ optional .gitignore)
 *    - fde_kb_builder_build   : compile VitePress + RAG + UTF-8 PAX .tar.gz (+ optional auto-import to FDE KB)
 * 3. System prompt guidance teaching DeepSeek the standard prep -> build -> deliver workflow.
 */
import { createBuilderService } from "./server/service.mjs";
import { ownerAdmission } from "./server/auth.mjs";

export const name = "fde-kb-builder";

const ROUTE_PREFIX = "/fde-kb-builder";

const AGENT_PROMPT = `<fde_kb_builder>
You have access to the local FDE Knowledge Base Builder plugin to audit, fix, scaffold, compile, and package Markdown knowledge bases into self-contained FDE KB Packs (.tar.gz) for the "FDE 知识库" plugin:
- fde_kb_builder_inspect: Survey a local Markdown KB folder (nested chapter dirs or flat numbered .md files, existing kb.manifest.json, and noise directories/drafts).
- fde_kb_builder_audit: Run pure-Node Markdown, link, Vue SFC, Shiki language, and real Mermaid 11 grammar checks; pass fixSafe=true to auto-repair UTF-8 BOM, table inline-code pipes, Shiki aliases, and verified Mermaid 11 syntax issues.
- fde_kb_builder_init: Create or update kb.manifest.json (and optional .gitignore) with id, name, shortName, version, icon, accent, exclude, and optional chapters grouping for flat KBs.
- fde_kb_builder_build: Compile a KB directory into dist/pack (VitePress static site + RAG index + cleaned docs) and a cross-platform UTF-8 PAX .tar.gz archive; pass autoImport=true when the user wants it immediately installed into the local "FDE 知识库" plugin.

Workflow:
1. Run fde_kb_builder_inspect and fde_kb_builder_audit (with fixSafe=true if needed) before building.
2. Ensure kb.manifest.json exists and excludes noise directories/draft files (call fde_kb_builder_init if missing).
3. Run fde_kb_builder_build with createTar=true (and autoImport=true only when the user asks to import/preview directly in DeepSeek Harness).
4. Report the output .tar.gz path, size, SHA256, doc/chunk counts, and any remaining warnings.
</fde_kb_builder>`;

function renderToolResult(_args, value) {
  return [
    {
      type: "text",
      text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
    },
  ];
}

function sendJson(res, status, body) {
  try {
    if (res.headersSent) {
      res.end();
      return;
    }
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  } catch {
    /* socket closed */
  }
}

export function apply(ctx, config = {}) {
  const service = createBuilderService({
    dataDir: config.dataDir,
    fdeKbHome: config.fdeKbHome,
  });

  ctx.effect(() => {
    service.start();
    return () => service.stop();
  }, "fde-kb-builder: service lifetime");

  // 1. Mount HTTP API + SSE log stream on DSH webServer
  ctx.inject(["connection", "webServer"], (webCtx) => {
    webCtx.effect(
      () =>
        webCtx.webServer.register({
          kind: "prefix",
          path: ROUTE_PREFIX,
          auth: "required",
          handler: async (req, res, peer) => {
            const admission = ownerAdmission(webCtx.connection, req, peer);
            if (!admission.ok) {
              if (admission.error) {
                ctx.logger?.warn?.(
                  `[fde-kb-builder] admission error: ${String(admission.error?.message || admission.error)}`
                );
              }
              sendJson(res, admission.status, { ok: false, error: "unauthorized" });
              return;
            }
            let url;
            try {
              url = new URL(req.url || "/", "http://localhost");
            } catch {
              sendJson(res, 400, { ok: false, error: "invalid-url" });
              return;
            }
            const subPath = url.pathname.slice(ROUTE_PREFIX.length) || "/";
            try {
              await service.handle(req, res, {
                subPath,
                url,
                method: req.method || "GET",
              });
            } catch (error) {
              ctx.logger?.warn?.(`[fde-kb-builder] request error: ${String(error?.message || error)}`);
              sendJson(res, 500, { ok: false, error: String(error?.message || error) });
            }
          },
        }),
      "fde-kb-builder: HTTP & SSE routes"
    );
  });

  // 2. Register DeepSeek Agent tools
  ctx.inject(["tools"], (toolCtx) => {
    toolCtx.tools.register({
      name: "fde_kb_builder_inspect",
      description:
        "Inspect a local Markdown knowledge base directory: detect nested vs flat layout, chapters, existing kb.manifest.json, and noise files/directories.",
      parameters: {
        type: "object",
        properties: {
          sourceDir: {
            type: "string",
            description: "Absolute path to the Markdown knowledge base root directory.",
          },
        },
        required: ["sourceDir"],
      },
      output: { schema: {}, render: renderToolResult },
      execute: async (args) => service.inspectKbDir(args.sourceDir),
    });

    toolCtx.tools.register({
      name: "fde_kb_builder_audit",
      description:
        "Audit a Markdown knowledge base for broken links, Vue/VitePress syntax conflicts, Shiki language issues, and real Mermaid 11 grammar errors. Optionally apply safe mechanical & Mermaid auto-fixes.",
      parameters: {
        type: "object",
        properties: {
          sourceDir: {
            type: "string",
            description: "Absolute path to the Markdown knowledge base root directory.",
          },
          fixSafe: {
            type: "boolean",
            description: "Apply verified safe mechanical fixes (BOM, table code pipes, Shiki aliases, Mermaid 11 syntax). Default false.",
          },
          dryRun: {
            type: "boolean",
            description: "Preview fixSafe changes without writing files. Default false.",
          },
          checkMermaid: {
            type: "boolean",
            description: "Run real Mermaid 11 parser validation in Node.js. Default true.",
          },
        },
        required: ["sourceDir"],
      },
      output: { schema: {}, render: renderToolResult },
      execute: async (args) =>
        service.auditKb(args.sourceDir, {
          fixSafe: Boolean(args?.fixSafe),
          dryRun: Boolean(args?.dryRun),
          checkMermaid: args?.checkMermaid !== false,
        }),
    });

    toolCtx.tools.register({
      name: "fde_kb_builder_init",
      description:
        "Create or update kb.manifest.json (and optional .gitignore) for a Markdown knowledge base directory.",
      parameters: {
        type: "object",
        properties: {
          sourceDir: { type: "string", description: "Absolute path to the Markdown KB root directory." },
          id: { type: "string", description: "Lowercase KB identifier (e.g. 'dpi', 'reverse', 'ontology')." },
          name: { type: "string", description: "Display name of the knowledge base." },
          shortName: { type: "string", description: "Short display name shown in tiles and navbar." },
          version: { type: "string", description: "SemVer version (default '1.0.0')." },
          description: { type: "string", description: "One-sentence summary of the knowledge base." },
          icon: { type: "string", enum: ["book", "network", "microscope"], description: "Hub tile icon." },
          accent: {
            type: "string",
            enum: ["blue", "purple", "green", "amber", "rose", "teal"],
            description: "Hub tile accent theme.",
          },
          exclude: {
            type: "array",
            items: { type: "string" },
            description: "Optional exclude glob patterns for noise directories or draft files.",
          },
          chapters: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                docs: { type: "array", items: { type: "string" } },
              },
              required: ["name", "docs"],
            },
            description: "Optional explicit chapter groups for flat root-level Markdown knowledge bases.",
          },
          writeGitignore: { type: "boolean", description: "Also write/append .gitignore rules. Default false." },
          dryRun: { type: "boolean", description: "Preview generated manifest without writing. Default false." },
        },
        required: ["sourceDir"],
      },
      output: { schema: {}, render: renderToolResult },
      execute: async (args) => service.initManifest(args.sourceDir, args),
    });

    toolCtx.tools.register({
      name: "fde_kb_builder_build",
      description:
        "Compile a Markdown knowledge base into a self-contained FDE KB Pack (VitePress static site + RAG index + cleaned docs) and UTF-8 PAX .tar.gz archive. Optionally auto-import directly into local 'FDE 知识库'.",
      parameters: {
        type: "object",
        properties: {
          sourceDir: { type: "string", description: "Absolute path to the Markdown KB root directory." },
          outDir: { type: "string", description: "Optional output pack directory (default <sourceDir>/dist/pack)." },
          createTar: { type: "boolean", description: "Create cross-platform UTF-8 PAX .tar.gz archive. Default true." },
          indexOnly: { type: "boolean", description: "Only build RAG index & manifest (skip VitePress build). Default false." },
          skipMermaidCheck: { type: "boolean", description: "Skip Mermaid 11 pre-validation gate. Default false." },
          autoImport: {
            type: "boolean",
            description: "Automatically install the compiled pack into local dsh-plugin-fde-kb (~/.dsh/fde-kb). Default false.",
          },
        },
        required: ["sourceDir"],
      },
      output: { schema: {}, render: renderToolResult },
      execute: async (args) => {
        const job = await service.runBuildAndWait({
          sourceDir: args.sourceDir,
          outDir: args?.outDir || "",
          createTar: args?.createTar !== false,
          indexOnly: Boolean(args?.indexOnly),
          skipMermaidCheck: Boolean(args?.skipMermaidCheck),
          autoImport: Boolean(args?.autoImport),
        });
        return {
          status: job.status,
          error: job.error,
          result: job.result,
          tailLogs: (job.logs || []).slice(-30).map((l) => l.line),
        };
      },
    });
  });

  // 3. Inject system prompt guidance
  ctx.inject(["systemPrompt"], (promptCtx) => {
    if (typeof promptCtx.systemPrompt?.section === "function") {
      promptCtx.systemPrompt.section({
        name: "fde-kb-builder",
        order: 882,
        text: AGENT_PROMPT,
        interpolate: false,
      });
    }
  });
}

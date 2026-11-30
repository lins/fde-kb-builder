#!/usr/bin/env node
/**
 * mermaid_check.mjs — Real Mermaid 11.x grammar pre-render validator & safe auto-fixer
 * running in pure Node.js (zero headless browser / zero extra deps).
 *
 * Uses the EXACT `mermaid` package installed in `fde-kb-builder` so VitePress's
 * runtime Mermaid parser never throws red syntax-error boxes in the browser.
 *
 * Usage:
 *   node mermaid_check.mjs <kb-dir> [--builder-dir <dir>] [--fix-safe] [--dry-run] [--json] [--strict]
 */
import fs from "node:fs";
import path from "node:path";
import module from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DEFAULT_EXCLUDES = new Set([
  ".git",
  ".obsidian",
  ".agents",
  ".claude",
  ".workbuddy",
  ".vitepress",
  "node_modules",
  "dist",
  "归档",
  "tools",
  "kb-intro-video",
]);

function installDomShim() {
  const hookCode = `
export async function load(url, context, nextLoad) {
  if (url.includes("dompurify")) {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        export default {
          isSupported: true,
          sanitize: (s) => typeof s === "string" ? s : String(s ?? ""),
          addHook: () => {},
          removeHook: () => {},
          removeAllHooks: () => {},
          setConfig: () => {},
          clearConfig: () => {},
        };
      \`,
    };
  }
  return nextLoad(url, context);
}
`;
  module.register("data:text/javascript;base64," + Buffer.from(hookCode).toString("base64"));

  if (typeof globalThis.window === "undefined") globalThis.window = globalThis;
  globalThis.window.addEventListener = globalThis.window.addEventListener || (() => {});
  globalThis.window.removeEventListener = globalThis.window.removeEventListener || (() => {});
  if (typeof globalThis.document === "undefined") {
    const makeEl = () => ({
      setAttribute() {},
      getAttribute() { return ""; },
      appendChild(c) { return c; },
      removeChild() {},
      remove() {},
      style: {},
      classList: { add() {}, remove() {}, contains() { return false; } },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      getBBox() { return { x: 0, y: 0, width: 100, height: 20 }; },
      getBoundingClientRect() {
        return { x: 0, y: 0, width: 100, height: 20, top: 0, left: 0, right: 100, bottom: 20 };
      },
      innerHTML: "",
      textContent: "",
    });
    globalThis.document = {
      nodeType: 9,
      createElement: makeEl,
      createElementNS: makeEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      head: makeEl(),
      body: makeEl(),
      documentElement: makeEl(),
    };
  }
}

export function locateMermaidCore(customBuilderDir) {
  const candidates = [
    customBuilderDir,
    process.env.FDE_KB_BUILDER_DIR,
    path.resolve(__dirname, "..", "..", ".."),
    path.resolve(process.cwd(), "fde-kb-builder"),
    path.resolve(process.cwd(), "..", "fde-kb-builder"),
  ].filter(Boolean);

  for (const dir of candidates) {
    const core = path.join(dir, "node_modules", "mermaid", "dist", "mermaid.core.mjs");
    if (fs.existsSync(core)) return core;
  }
  return null;
}

let cachedMermaid = null;
export async function loadMermaid(customBuilderDir) {
  if (cachedMermaid) return cachedMermaid;
  const corePath = locateMermaidCore(customBuilderDir);
  if (!corePath) {
    throw new Error(
      "Cannot locate fde-kb-builder/node_modules/mermaid/dist/mermaid.core.mjs. Pass --builder-dir <path> or set FDE_KB_BUILDER_DIR."
    );
  }
  installDomShim();
  const mod = await import(pathToFileURL(corePath).href);
  const mermaid = mod.default || mod;
  mermaid.initialize({ startOnLoad: false, suppressErrorRendering: true });
  cachedMermaid = mermaid;
  return mermaid;
}

function loadManifestExcludes(kbRoot) {
  const extra = new Set();
  const mf = path.join(kbRoot, "kb.manifest.json");
  if (fs.existsSync(mf)) {
    try {
      const data = JSON.parse(fs.readFileSync(mf, "utf8"));
      for (const pat of data.exclude || []) {
        const top = String(pat).split("/")[0].replace(/\*+$/, "");
        if (top) extra.add(top);
      }
    } catch {}
  }
  return extra;
}

export function extractMermaidBlocks(kbRoot) {
  const extraExcludes = loadManifestExcludes(kbRoot);
  const blocks = [];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (DEFAULT_EXCLUDES.has(entry.name) || extraExcludes.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        const rel = path.relative(kbRoot, full).replace(/\\/g, "/");
        const raw = fs.readFileSync(full, "utf8");
        const lines = raw.split(/\r?\n/);
        let inF = false, fc = "", fl = 0, isMmd = false, startLine = 0, buf = [];
        for (let i = 0; i < lines.length; i++) {
          const m = lines[i].match(/^(\s*)(`{3,}|~{3,})(.*)$/);
          if (!inF) {
            if (m) {
              inF = true;
              fc = m[2][0];
              fl = m[2].length;
              const lang = m[3].trim().split(/\s+/)[0]?.toLowerCase() || "";
              isMmd = lang === "mermaid";
              startLine = i + 1;
              buf = [];
            }
          } else {
            if (m && m[2][0] === fc && m[2].length >= fl && m[3].trim() === "") {
              if (isMmd) {
                blocks.push({ full, rel, startLine, endLine: i + 1, code: buf.join("\n") });
              }
              inF = false;
              isMmd = false;
            } else if (isMmd) {
              buf.push(lines[i]);
            }
          }
        }
      }
    }
  }

  walk(kbRoot);
  return blocks;
}

/**
 * Safe deterministic repair for the 5 common Mermaid 11 flowchart syntax pitfalls:
 *  1. Unquoted subgraph titles containing Chinese/ASCII parens, colons, dots, slashes
 *  2. Node labels ([...], {...}) containing ASCII (), |, or inner double quotes
 *  3. Edge labels |...| containing (), {}, or inner quotes
 *  4. Missing `style` keyword before `NodeId fill:#...`
 *  5. Space typo in arrows (`-- >` -> `-->`)
 */
export function repairMermaidCode(code) {
  const lines = code.split(/\r?\n/);
  const firstNonEmpty = lines.find((l) => l.trim() && !l.trim().startsWith("%%"))?.trim() || "";
  if (!/^(graph|flowchart)\b/.test(firstNonEmpty)) {
    return code;
  }

  const fixedLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("%%") || /^(classDef|class|linkStyle|click|direction)\b/.test(trimmed)) {
      return line;
    }

    let out = line;

    // 1. Missing `style` keyword: `    T2 fill:#f3e5f5,stroke:#7b1fa2`
    const missingStyle = out.match(/^(\s*)([A-Za-z0-9_]+)\s+(fill:|stroke:|color:|stroke-width:)(.*)$/);
    if (missingStyle && missingStyle[2] !== "style") {
      return `${missingStyle[1]}style ${missingStyle[2]} ${missingStyle[3]}${missingStyle[4]}`;
    }

    // 2. Unquoted subgraph title with special/CJK punctuation: `subgraph 数据面服务（高性能要求）`
    const sg = out.match(/^(\s*subgraph\s+)(.+)$/);
    if (sg) {
      const rest = sg[2].trim();
      // Already quoted or uses id["Title"] syntax
      if (!rest.startsWith('"') && !/^[A-Za-z0-9_-]+\s*\[/.test(rest)) {
        if (/[()（）:：·、。/\\]/.test(rest)) {
          const cleanTitle = rest.replace(/"/g, "'");
          return `${sg[1]}"${cleanTitle}"`;
        }
      }
      return out;
    }

    // 3. Arrow space typo
    out = out.replace(/--\s+>/g, "-->");

    // 4. Edge labels `|...|` containing (), {}, or inner quotes
    out = out.replace(/(==>|-.->|-->|---|-\.-)\s*\|([^|\n"]+)\|/g, (full, arrow, label) => {
      if (/[(){}]/.test(label)) {
        return `${arrow}|"${label.trim()}"|`;
      }
      return full;
    });

    // 5. Diamond `{...}` node labels containing ASCII (), |, or inner double quotes
    out = out.replace(/(\b[A-Za-z0-9_]+)\{([^{}\n]+)\}/g, (full, id, label) => {
      if (label.startsWith('"') && label.endsWith('"')) return full;
      if (label.startsWith("{") && label.endsWith("}")) return full; // hexagon {{...}}
      if (/[()|"]/.test(label)) {
        const safe = label.replace(/"/g, "'");
        return `${id}{"${safe}"}`;
      }
      return full;
    });

    // 6. Rectangle `[...]` node labels containing ASCII (), |, or inner double quotes
    out = out.replace(/(\b[A-Za-z0-9_]+)\[([^[\]\n]+)\]/g, (full, id, label) => {
      if (label.startsWith('"') && label.endsWith('"')) return full;
      // Preserve cylinder [(...)], subroutine [[...]], parallelogram [/.../]
      if (
        (label.startsWith("(") && label.endsWith(")")) ||
        (label.startsWith("[") && label.endsWith("]")) ||
        (label.startsWith("/") && label.endsWith("/")) ||
        (label.startsWith("\\") && label.endsWith("\\"))
      ) {
        return full;
      }
      if (/[()|"]/.test(label)) {
        const safe = label.replace(/"/g, "'");
        return `${id}["${safe}"]`;
      }
      return full;
    });

    return out;
  });

  return fixedLines.join("\n");
}

export async function validateMermaidInKb(kbRoot, { builderDir, fixSafe = false, dryRun = false } = {}) {
  const mermaid = await loadMermaid(builderDir);
  const blocks = extractMermaidBlocks(kbRoot);
  const failures = [];
  const fixedItems = [];
  const filePatches = new Map();

  for (const b of blocks) {
    try {
      await mermaid.parse(b.code);
    } catch (err) {
      if (fixSafe) {
        const candidate = repairMermaidCode(b.code);
        if (candidate !== b.code) {
          try {
            await mermaid.parse(candidate);
            fixedItems.push({ rel: b.rel, line: b.startLine });
            if (!filePatches.has(b.full)) filePatches.set(b.full, []);
            filePatches.get(b.full).push({ startLine: b.startLine, endLine: b.endLine, newCode: candidate });
            continue;
          } catch {
            // Candidate still invalid -> fall through and report original error
          }
        }
      }
      failures.push({
        rel: b.rel,
        line: b.startLine,
        error: String(err?.message || err).split(/\r?\n/).slice(0, 3).join(" | "),
      });
    }
  }

  if (fixSafe && !dryRun && filePatches.size > 0) {
    for (const [filePath, patches] of filePatches.entries()) {
      const raw = fs.readFileSync(filePath, "utf8");
      const eol = raw.includes("\r\n") ? "\r\n" : "\n";
      const lines = raw.split(/\r?\n/);
      // Apply from bottom to top so line indices remain valid
      patches.sort((a, b) => b.startLine - a.startLine);
      for (const p of patches) {
        const bodyLines = p.newCode.split(/\r?\n/);
        lines.splice(p.startLine, p.endLine - p.startLine - 1, ...bodyLines);
      }
      fs.writeFileSync(filePath, lines.join(eol), "utf8");
    }
  }

  return {
    root: kbRoot,
    total: blocks.length,
    passed: blocks.length - failures.length,
    fixed: fixedItems,
    failures,
  };
}

// CLI entry
const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
})();

if (isMain) {
  const args = process.argv.slice(2);
  let kbDir = null;
  let builderDir = null;
  let fixSafe = false;
  let dryRun = false;
  let asJson = false;
  let strict = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--builder-dir" && args[i + 1]) builderDir = args[++i];
    else if (args[i] === "--fix-safe") fixSafe = true;
    else if (args[i] === "--dry-run") dryRun = true;
    else if (args[i] === "--json") asJson = true;
    else if (args[i] === "--strict") strict = true;
    else if (!args[i].startsWith("-")) kbDir = args[i];
  }

  if (!kbDir) {
    console.error("Usage: node mermaid_check.mjs <kb-dir> [--builder-dir <dir>] [--fix-safe] [--dry-run] [--json] [--strict]");
    process.exit(2);
  }

  const root = path.resolve(kbDir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    console.error(`Error: directory not found: ${root}`);
    process.exit(2);
  }

  const report = await validateMermaidInKb(root, { builderDir, fixSafe, dryRun });
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`=== Mermaid Real Parser Check: ${report.root} ===`);
    console.log(
      `Total: ${report.total} | Passed: ${report.passed} | Auto-fixed${dryRun ? " (dry-run)" : ""}: ${report.fixed.length} | Failed: ${report.failures.length}`
    );
    for (const fx of report.fixed) {
      console.log(`  [FIXED] ${fx.rel}:${fx.line}`);
    }
    for (const fl of report.failures) {
      console.log(`  [FAIL]  ${fl.rel}:${fl.line} | ${fl.error}`);
    }
  }

  if (strict && report.failures.length > 0) {
    process.exit(1);
  }
}

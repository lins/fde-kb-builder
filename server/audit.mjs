/**
 * server/audit.mjs — Pure Node.js Markdown / VitePress / Mermaid 11 auditor,
 * safe auto-fixer, and kb.manifest.json scaffolder (zero Python dependency).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateMermaidInKb } from "../skills/fde-kb-prep/scripts/mermaid_check.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const BUILDER_ROOT = path.resolve(__dirname, "..");

export const DEFAULT_EXCLUDE_DIRS = new Set([
  ".obsidian",
  ".git",
  ".agents",
  ".claude",
  "归档",
  "tools",
  "dist",
  "node_modules",
  ".vitepress",
  ".workbuddy",
]);

const ALLOWED_HTML_TAGS = new Set([
  "br", "hr", "img", "a", "sup", "sub", "details", "summary", "kbd", "mark",
  "table", "thead", "tbody", "tr", "th", "td", "code", "pre", "span", "div",
  "b", "i", "em", "strong", "u", "s", "del", "ins", "p", "ul", "ol", "li",
  "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "small", "abbr", "cite",
  "dl", "dt", "dd", "figure", "figcaption", "picture", "source", "video", "audio",
  "iframe", "svg", "path", "rect", "circle", "line", "text", "g",
]);

const SHIKI_KNOWN_LANGS = new Set([
  "", "text", "txt", "plain", "plaintext", "log", "ansi",
  "c", "cpp", "c#", "csharp", "cs", "objc", "objective-c", "swift",
  "java", "kotlin", "kt", "scala", "groovy", "dart",
  "python", "py", "javascript", "js", "jsx", "typescript", "ts", "tsx", "mjs", "cjs",
  "go", "rust", "rs", "ruby", "rb", "php", "perl", "lua", "r", "elixir", "erlang", "haskell",
  "bash", "sh", "shell", "zsh", "fish", "powershell", "ps", "ps1", "bat", "batch", "cmd", "dos",
  "json", "jsonc", "json5", "yaml", "yml", "toml", "ini", "properties", "dotenv", "env",
  "xml", "html", "htm", "css", "scss", "sass", "less", "vue", "svelte", "astro",
  "sql", "plsql", "graphql", "gql", "cypher", "sparql", "prisma",
  "markdown", "md", "mdx", "rst", "tex", "latex", "asciidoc",
  "makefile", "make", "cmake", "dockerfile", "docker", "nginx", "apache", "hcl", "terraform", "tf",
  "asm", "nasm", "riscv", "mips", "wasm", "llvm", "verilog", "vhdl",
  "diff", "patch", "http", "regex", "regexp", "csv", "tsv", "mermaid", "proto",
  "awk", "sed", "jq", "vim", "viml", "nix", "solidity", "vyper", "zig", "nim", "julia", "matlab",
]);

const SAFE_LANG_ALIASES = {
  objectivec: "objc",
  "c++": "cpp",
  golang: "go",
  shellscript: "bash",
};

const BUILDER_MAPPED_LANGS = new Set([
  "suricata", "snort", "cisco", "huawei", "h3c", "bpf", "wireshark",
  "pcap", "yara", "zeek", "protobuf", "gdb", "lldb", "smali",
]);

const P0_KEYS = new Set([
  "unclosed_frontmatter",
  "yaml_frontmatter_error",
  "unclosed_code_fence",
  "broken_relative_link",
  "broken_image_link",
  "table_unescaped_pipe_in_code",
  "vue_unknown_html_tag",
  "vue_mustache_syntax",
  "mermaid_runtime_parse_error",
]);

const P1_KEYS = new Set([
  "shiki_unsupported_lang",
  "shiki_alias_lang",
  "table_col_mismatch",
  "unmatched_inline_backticks",
  "heading_no_space",
  "suspicious_fence_close",
  "root_noise_unexcluded",
]);

const CHAPTER_RE = /^\d{2}-/;
const FENCE_RE = /^(\s*)(`{3,}|~{3,})(.*)$/;
const LINK_RE = /(!?)\[([^\]]*)\]\(([^)]+)\)/g;
const HTML_TAG_RE = /<(\/?)([A-Za-z][A-Za-z0-9_-]*)(?:\s[^<>]*?)?(\/?)>/g;

export function stripOuterQuotes(raw) {
  const s = String(raw || "").trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

export function resolveKbDir(rawInput) {
  const cleaned = stripOuterQuotes(rawInput);
  if (!cleaned) throw new Error("请提供知识库本地目录路径");
  const resolved = path.resolve(cleaned);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`目录不存在：${resolved}`);
  }
  return resolved;
}

function loadManifest(rootDir) {
  const manifestPath = path.join(rootDir, "kb.manifest.json");
  if (!fs.existsSync(manifestPath)) return { exists: false, manifest: null, extraExcludes: new Set() };
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const extraExcludes = new Set();
    for (const pat of manifest?.exclude || []) {
      const top = String(pat).split("/")[0].replace(/\*+$/, "");
      if (top) extraExcludes.add(top);
    }
    return { exists: true, manifest, extraExcludes };
  } catch (err) {
    return { exists: true, manifest: null, parseError: err?.message || String(err), extraExcludes: new Set() };
  }
}

function shouldExclude(relPosix, extraExcludes) {
  for (const part of relPosix.split("/")) {
    if (DEFAULT_EXCLUDE_DIRS.has(part) || extraExcludes.has(part)) return true;
  }
  return false;
}

function walkMarkdown(rootDir, extraExcludes) {
  const results = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, "/");
      if (shouldExclude(rel, extraExcludes)) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        results.push({ full, rel });
      }
    }
  }
  walk(rootDir);
  return results.sort((a, b) => a.rel.localeCompare(b.rel, "zh-CN", { numeric: true }));
}

function normalizeId(raw) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || "kb";
}

function countMdRecursive(dir) {
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (DEFAULT_EXCLUDE_DIRS.has(entry.name)) continue;
    if (entry.isDirectory()) count += countMdRecursive(full);
    else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) count++;
  }
  return count;
}

/**
 * Inspect a Markdown KB directory: detect layout (nested vs flat), existing manifest,
 * numbered chapters/docs, and potential noise directories/files.
 */
export function inspectKbDir(sourceDirInput) {
  const rootDir = resolveKbDir(sourceDirInput);
  const { exists: hasManifest, manifest, parseError, extraExcludes } = loadManifest(rootDir);

  const chapterDirs = [];
  const flatNumberedDocs = [];
  const noiseDirs = [];
  const rootDrafts = [];

  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true }))) {
    const name = entry.name;
    if (DEFAULT_EXCLUDE_DIRS.has(name) || name === ".github") continue;
    const full = path.join(rootDir, name);
    if (entry.isDirectory()) {
      const mdCount = countMdRecursive(full);
      if (CHAPTER_RE.test(name) && mdCount > 0) {
        chapterDirs.push({ name, count: mdCount });
      } else if (mdCount > 0 || name === "public") {
        noiseDirs.push({ name: `${name}/**`, mdCount });
      }
    } else if (entry.isFile() && name.toLowerCase().endsWith(".md")) {
      if (CHAPTER_RE.test(name)) {
        flatNumberedDocs.push(name);
      } else if (name.toLowerCase() !== "readme.md") {
        rootDrafts.push(name);
      }
    }
  }

  const mdFiles = walkMarkdown(rootDir, extraExcludes);
  const layout = chapterDirs.length > 0 ? "nested" : flatNumberedDocs.length > 0 ? "flat" : "custom";
  const baseName = path.basename(rootDir);

  const suggestedExclude = [
    ".agents/**",
    ".claude/**",
    ".obsidian/**",
    ".git/**",
    "dist/**",
    "node_modules/**",
    ".vitepress/**",
    ...noiseDirs.map((d) => d.name),
    ...rootDrafts,
  ];

  const suggestedManifest = manifest || {
    id: normalizeId(baseName),
    name: baseName,
    shortName: baseName,
    version: "1.0.0",
    description:
      layout === "nested"
        ? `${baseName}（${chapterDirs.length} 章 ${mdFiles.length} 篇）`
        : `${baseName}（共 ${flatNumberedDocs.length || mdFiles.length} 篇）`,
    icon: "book",
    accent: "blue",
    audience: ["FDE"],
    exclude: [...new Set(suggestedExclude)],
    ...(layout === "flat" && flatNumberedDocs.length > 0
      ? { chapters: [{ name: "全部章节", docs: flatNumberedDocs }] }
      : {}),
    artifacts: {
      site: "dist/pack/site",
      chunks: "dist/pack/rag/chunks.jsonl",
      catalog: "dist/pack/rag/catalog.json",
    },
  };

  return {
    rootDir,
    layout,
    hasManifest,
    manifestParseError: parseError || null,
    manifest,
    suggestedManifest,
    chapterDirs,
    flatNumberedDocs,
    noiseDirs,
    rootDrafts,
    docCount: mdFiles.length,
    hasExistingPack: fs.existsSync(path.join(rootDir, "dist", "pack", "kb.manifest.json")),
  };
}

function applySafeMarkdownFixes(rootDir, mdFiles, dryRun = false) {
  const changes = [];
  for (const { full, rel } of mdFiles) {
    const raw = fs.readFileSync(full, "utf8");
    const fileFixes = [];
    let text = raw;

    if (text.startsWith("\ufeff")) {
      text = text.slice(1);
      fileFixes.push("stripped UTF-8 BOM");
    }

    const lines = text.split(/(?<=\r?\n)/);
    const out = [];
    let inFence = false;
    let fc = "";
    let fl = 0;
    let pipeFixes = 0;
    let langFixes = 0;

    for (const line of lines) {
      const eol = line.endsWith("\r\n") ? "\r\n" : line.endsWith("\n") ? "\n" : "";
      let body = eol ? line.slice(0, -eol.length) : line;

      const m = body.match(FENCE_RE);
      if (m) {
        const [, indent, marker, rest] = m;
        const restTrim = rest.trim();
        if (!inFence) {
          inFence = true;
          fc = marker[0];
          fl = marker.length;
          const langToken = restTrim ? restTrim.split(/\s+/)[0].toLowerCase() : "";
          if (langToken && SAFE_LANG_ALIASES[langToken]) {
            const newLang = SAFE_LANG_ALIASES[langToken];
            const suffix = restTrim.slice(langToken.length);
            body = `${indent}${marker}${newLang}${suffix}`;
            langFixes++;
          }
          out.push(body + eol);
          continue;
        } else if (marker[0] === fc && marker.length >= fl && restTrim === "") {
          inFence = false;
          out.push(body + eol);
          continue;
        }
      }

      if (!inFence && body.trim().startsWith("|") && body.trim().slice(1).includes("|")) {
        body = body.replace(/`([^`]+)`/g, (whole, inner) => {
          const fixed = inner.replace(/(?<!\\)\|/g, "\\|");
          if (fixed !== inner) pipeFixes++;
          return `\`${fixed}\``;
        });
      }

      out.push(body + eol);
    }

    const newText = out.join("");
    if (pipeFixes > 0) fileFixes.push(`escaped ${pipeFixes} table inline-code pipe(s)`);
    if (langFixes > 0) fileFixes.push(`normalized ${langFixes} code fence language alias(es)`);

    if (newText !== raw) {
      changes.push({ file: rel, fixes: fileFixes });
      if (!dryRun) {
        fs.writeFileSync(full, newText, "utf8");
      }
    }
  }
  return changes;
}

/**
 * Audit a KB directory in pure Node.js (Markdown + links + Vue + real Mermaid 11 parser).
 * Optionally applies safe mechanical & verified Mermaid 11 fixes when fixSafe=true.
 */
export async function auditKb(
  sourceDirInput,
  { fixSafe = false, dryRun = false, checkMermaid = true } = {}
) {
  const rootDir = resolveKbDir(sourceDirInput);
  const { exists: hasManifest, manifest, extraExcludes } = loadManifest(rootDir);
  const mdFiles = walkMarkdown(rootDir, extraExcludes);

  let appliedMarkdownFixes = [];
  if (fixSafe) {
    appliedMarkdownFixes = applySafeMarkdownFixes(rootDir, mdFiles, dryRun);
  }

  let mermaidReport = null;
  if (checkMermaid) {
    mermaidReport = await validateMermaidInKb(rootDir, {
      builderDir: BUILDER_ROOT,
      fixSafe,
      dryRun,
    });
  }

  const issues = {};
  const addIssue = (key, file, line, detail) => {
    if (!issues[key]) issues[key] = [];
    issues[key].push({ file, line, detail });
  };

  const chapterDirs = [];
  const hasManifestChapters = Array.isArray(manifest?.chapters) && manifest.chapters.length > 0;
  const manifestChapterDocs = new Set();
  if (hasManifestChapters) {
    for (const ch of manifest.chapters) {
      for (const d of ch?.docs || []) manifestChapterDocs.add(d.endsWith(".md") ? d : `${d}.md`);
    }
  }

  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const name = entry.name;
    if (DEFAULT_EXCLUDE_DIRS.has(name) || extraExcludes.has(name) || name === ".github") continue;
    if (entry.isDirectory()) {
      if (CHAPTER_RE.test(name)) {
        chapterDirs.push(name);
      } else {
        const cnt = countMdRecursive(path.join(rootDir, name));
        if (cnt > 0) {
          addIssue("root_noise_unexcluded", `${name}/`, 0, `非章节目录含 ${cnt} 篇 .md，尚未加入 exclude`);
        }
      }
    } else if (entry.isFile() && name.toLowerCase().endsWith(".md") && name.toLowerCase() !== "readme.md") {
      if (!hasManifestChapters && !CHAPTER_RE.test(name)) {
        addIssue("root_noise_unexcluded", name, 0, "根目录散落 .md 文件，建议加入 exclude 或归入章节");
      } else if (hasManifestChapters && !manifestChapterDocs.has(name)) {
        addIssue("root_noise_unexcluded", name, 0, "根目录 .md 未归入 manifest.chapters 也未加入 exclude");
      }
    }
  }

  let frontmatterPresent = 0;
  let untypedCodeFences = 0;

  for (const { full, rel } of mdFiles) {
    let raw = fs.readFileSync(full, "utf8");
    if (raw.startsWith("\ufeff")) {
      addIssue("utf8_bom", rel, 1, "文件包含 UTF-8 BOM");
      raw = raw.slice(1);
    }

    const lines = raw.split(/\r?\n/);
    let bodyStart = 0;
    if (raw.startsWith("---")) {
      const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
      if (!fmMatch) {
        addIssue("unclosed_frontmatter", rel, 1, "以 --- 开头但缺少闭合 ---");
      } else {
        frontmatterPresent++;
        bodyStart = raw.slice(0, fmMatch[0].length).split(/\r?\n/).length - 1;
      }
    }

    let inFence = false;
    let fc = "";
    let fl = 0;
    let fenceStart = 0;
    let inTable = false;
    let tableCols = 0;

    for (let idx = bodyStart; idx < lines.length; idx++) {
      const ln = idx + 1;
      const line = lines[idx];
      const mf = line.match(FENCE_RE);
      if (mf) {
        const marker = mf[2];
        const rest = mf[3].trim();
        if (!inFence) {
          inFence = true;
          fc = marker[0];
          fl = marker.length;
          fenceStart = ln;
          inTable = false;
          const lang = rest ? rest.split(/\s+/)[0].toLowerCase() : "";
          if (!lang) {
            untypedCodeFences++;
          } else if (SAFE_LANG_ALIASES[lang]) {
            addIssue("shiki_alias_lang", rel, ln, `\`\`\`${lang} -> 建议改为 \`\`\`${SAFE_LANG_ALIASES[lang]}`);
          } else if (!SHIKI_KNOWN_LANGS.has(lang) && !BUILDER_MAPPED_LANGS.has(lang)) {
            addIssue("shiki_unsupported_lang", rel, ln, `VitePress/Shiki 可能未内置语言 '${lang}'`);
          }
          continue;
        } else if (marker[0] === fc && marker.length >= fl && rest === "") {
          inFence = false;
          continue;
        } else if (marker[0] === fc && marker.length >= fl && rest !== "") {
          addIssue("suspicious_fence_close", rel, ln, `代码块内疑似闭合围栏后有多余字符：${line.trim().slice(0, 60)}`);
        }
      }

      if (inFence) continue;

      const mh = line.match(/^(#{1,6})(\s*)(.*)$/);
      if (mh && !mh[2] && mh[3] && !mh[3].startsWith("#")) {
        addIssue("heading_no_space", rel, ln, line.slice(0, 60));
      }

      const cleanBt = line.replace(/\\`/g, "");
      const btCount = (cleanBt.match(/`/g) || []).length;
      if (btCount % 2 === 1) {
        addIssue("unmatched_inline_backticks", rel, ln, line.trim().slice(0, 80));
      }

      const st = line.trim();
      if (st.startsWith("|") && st.slice(1).includes("|")) {
        for (const cm of line.matchAll(/`([^`]+)`/g)) {
          if (/(?<!\\)\|/.test(cm[1])) {
            addIssue("table_unescaped_pipe_in_code", rel, ln, cm[0].slice(0, 80));
          }
        }
        if (st.endsWith("|") && st.length > 2) {
          const noCode = st.replace(/`[^`]*`/g, "X");
          const cols = (noCode.match(/(?<!\\)\|/g) || []).length - 1;
          if (!inTable) {
            inTable = true;
            tableCols = cols;
          } else if (cols !== tableCols) {
            addIssue("table_col_mismatch", rel, ln, `期望 ${tableCols} 列，实际 ${cols} 列`);
          }
        }
      } else {
        inTable = false;
      }

      const noCode = line.replace(/`[^`]*`/g, "");
      const noComment = noCode.replace(/<!--.*?-->/g, "");
      const noAutolink = noComment.replace(/<(?:https?:\/\/[^>]+|[^>\s]+@[^>\s]+)>/g, "");

      if (/\{\{.*?\}\}/.test(noAutolink)) {
        addIssue("vue_mustache_syntax", rel, ln, noAutolink.trim().slice(0, 80));
      }

      for (const hm of noAutolink.matchAll(HTML_TAG_RE)) {
        const tag = hm[2].toLowerCase();
        if (!ALLOWED_HTML_TAGS.has(tag)) {
          addIssue("vue_unknown_html_tag", rel, ln, `<${hm[1]}${hm[2]}> 可能被 Vue 当作组件解析`);
        }
      }

      for (const lm of noCode.matchAll(LINK_RE)) {
        const isImg = lm[1] === "!";
        const rawHref = lm[3].trim().split(/\s+/)[0].replace(/^<|>$/g, "");
        if (!rawHref || /^(?:https?:|mailto:|tel:|#|data:|javascript:)/i.test(rawHref)) continue;
        const cleanHref = decodeURIComponent(rawHref.split("#")[0].split("?")[0]);
        if (!cleanHref) continue;
        const target = cleanHref.startsWith("/")
          ? path.join(rootDir, cleanHref.slice(1))
          : path.resolve(path.dirname(full), cleanHref);
        const candidates = [target, `${target}.md`, path.join(target, "index.md"), path.join(target, "README.md")];
        if (!candidates.some((c) => fs.existsSync(c))) {
          addIssue(isImg ? "broken_image_link" : "broken_relative_link", rel, ln, `链接目标不存在：${rawHref}`);
        }
      }
    }

    if (inFence) {
      addIssue("unclosed_code_fence", rel, fenceStart, "代码块未闭合");
    }
  }

  if (mermaidReport) {
    for (const fl of mermaidReport.failures) {
      addIssue("mermaid_runtime_parse_error", fl.rel, fl.line, fl.error);
    }
  }

  let p0Count = 0;
  let p1Count = 0;
  let p2Count = 0;
  const findings = [];
  for (const [key, items] of Object.entries(issues)) {
    const level = P0_KEYS.has(key) ? "P0" : P1_KEYS.has(key) ? "P1" : "P2";
    if (level === "P0") p0Count += items.length;
    else if (level === "P1") p1Count += items.length;
    else p2Count += items.length;
    findings.push({ key, level, count: items.length, items: items.slice(0, 50) });
  }
  findings.sort((a, b) => a.level.localeCompare(b.level) || b.count - a.count);

  return {
    rootDir,
    hasManifest,
    docCount: mdFiles.length,
    chapterCount: hasManifestChapters ? manifest.chapters.length : chapterDirs.length,
    frontmatterPresent,
    untypedCodeFences,
    mermaid: mermaidReport
      ? {
          total: mermaidReport.total,
          passed: mermaidReport.passed,
          fixedCount: mermaidReport.fixed.length,
          failedCount: mermaidReport.failures.length,
          fixed: mermaidReport.fixed,
        }
      : null,
    summary: { p0: p0Count, p1: p1Count, p2: p2Count, ok: p0Count === 0 },
    appliedFixes: {
      markdown: appliedMarkdownFixes,
      mermaid: mermaidReport ? mermaidReport.fixed : [],
    },
    findings,
  };
}

/**
 * Create or update kb.manifest.json (and optional .gitignore) in pure Node.js.
 */
export function initManifest(
  sourceDirInput,
  {
    id,
    name,
    shortName,
    version = "1.0.0",
    description,
    icon = "book",
    accent = "blue",
    audience,
    exclude,
    chapters,
    writeGitignore = false,
    dryRun = false,
  } = {}
) {
  const info = inspectKbDir(sourceDirInput);
  const base = info.manifest || info.suggestedManifest;

  const finalManifest = {
    id: normalizeId(id || base.id || path.basename(info.rootDir)),
    name: String(name || base.name || path.basename(info.rootDir)).trim(),
    shortName: String(shortName || name || base.shortName || base.name || path.basename(info.rootDir)).trim(),
    version: String(version || base.version || "1.0.0").trim(),
    description: String(description ?? base.description ?? "").trim(),
    icon: ["book", "network", "microscope"].includes(icon) ? icon : base.icon || "book",
    accent: ["blue", "purple", "green", "amber", "rose", "teal"].includes(accent) ? accent : base.accent || "blue",
    audience: Array.isArray(audience) && audience.length > 0 ? audience : base.audience || ["FDE"],
    exclude: Array.isArray(exclude) ? exclude : base.exclude || info.suggestedManifest.exclude,
    ...(Array.isArray(chapters) && chapters.length > 0
      ? { chapters }
      : Array.isArray(base.chapters) && base.chapters.length > 0
        ? { chapters: base.chapters }
        : {}),
    artifacts: {
      site: "dist/pack/site",
      chunks: "dist/pack/rag/chunks.jsonl",
      catalog: "dist/pack/rag/catalog.json",
    },
  };

  const manifestPath = path.join(info.rootDir, "kb.manifest.json");
  const written = [];

  if (!dryRun) {
    fs.writeFileSync(manifestPath, JSON.stringify(finalManifest, null, 2) + "\n", "utf8");
    written.push(manifestPath);

    if (writeGitignore) {
      const giPath = path.join(info.rootDir, ".gitignore");
      const rules = ["dist/", ".vitepress/cache/", ".vitepress/dist/", "node_modules/"];
      const existing = fs.existsSync(giPath) ? fs.readFileSync(giPath, "utf8") : "";
      const missing = rules.filter((r) => !existing.includes(r));
      if (missing.length > 0 || !fs.existsSync(giPath)) {
        const next = (existing ? existing.replace(/\s*$/, "\n\n") : "") + "# FDE KB Builder outputs\n" + missing.join("\n") + "\n";
        fs.writeFileSync(giPath, next, "utf8");
        written.push(giPath);
      }
    }
  }

  return {
    rootDir: info.rootDir,
    manifestPath,
    manifest: finalManifest,
    dryRun,
    written,
  };
}

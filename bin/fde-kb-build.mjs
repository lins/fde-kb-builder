#!/usr/bin/env node
/**
 * fde-kb-builder — Standalone FDE Knowledge Base Publisher CLI
 *
 * Usage:
 *   node bin/fde-kb-build.mjs <kb-source-dir> [--out <pack-dir>] [--tar] [--index-only]
 *
 * Outputs a 100% self-contained KB Pack:
 *   <pack-dir>/
 *     ├── kb.manifest.json       (normalized manifest with formatVersion=1, stats, builtAt)
 *     ├── site/                  (compiled VitePress + Mermaid static site)
 *     └── rag/
 *         ├── catalog.json       (chapters, doc list, difficulties, topTags)
 *         ├── chunks.jsonl       (semantic chunks with breadcrumb headers)
 *         └── docs/              (cleaned markdown copies for DeepSeek fde_kb_read)
 *
 * With --tar, also writes <id>-kb-v<version>.tar.gz alongside <pack-dir>.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateMermaidInKb } from "../skills/fde-kb-prep/scripts/mermaid_check.mjs";
import { createEncryptedFkb } from "../server/fkb-crypto.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILDER_ROOT = path.resolve(__dirname, "..");

const DEFAULT_EXCLUDE_DIRS = new Set([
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

const ALLOWED_HTML_TAGS = new Set(["br", "hr", "sub", "sup", "kbd"]);

function parseFrontmatter(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { fm: {}, body: raw };
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    fm[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return { fm, body: raw.slice(m[0].length) };
}

function parseTags(rawTags) {
  if (!rawTags) return [];
  return rawTags
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split(",")
    .map((s) => s.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

function extractTitle(fm, body, fallbackName) {
  if (fm.title) return fm.title.replace(/^["']|["']$/g, "").trim();
  const h1 = body.match(/^#\s+(.+)$/m);
  if (h1) return h1[1].trim();
  return fallbackName.replace(/^\d+-/, "").replace(/\.md$/i, "");
}

function shouldExclude(relPosix, extraExcludeDirs) {
  for (const part of relPosix.split("/")) {
    if (DEFAULT_EXCLUDE_DIRS.has(part) || extraExcludeDirs.has(part)) return true;
  }
  return false;
}

function walkMarkdown(rootDir, extraExcludeDirs) {
  const results = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, "/");
      if (shouldExclude(rel, extraExcludeDirs)) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        results.push({ full, rel });
      }
    }
  }
  walk(rootDir);
  return results.sort((a, b) => a.rel.localeCompare(b.rel, "zh-CN", { numeric: true }));
}

function stripXrefComments(md) {
  return md.replace(/<!--\s*\/?xref:(?:prereq|related)\s*-->\r?\n?/g, "");
}

function chunkDocument(manifest, docMeta, body) {
  const cleaned = stripXrefComments(body);
  const lines = cleaned.split(/\r?\n/);
  const sections = [];
  let inFence = false;
  let fenceMarker = "";
  let currentHeading = "概述";
  let buf = [];

  const flush = () => {
    const text = buf.join("\n").trim();
    if (!text) return;
    sections.push({ heading: currentHeading, text });
    buf = [];
  };

  for (const line of lines) {
    const fm = line.match(/^\s*(`{3,}|~{3,})/);
    if (fm) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fm[1][0];
      } else if (line.trim().startsWith(fenceMarker.repeat(3))) {
        inFence = false;
      }
      buf.push(line);
      continue;
    }
    if (!inFence) {
      const h2 = line.match(/^##\s+(.+)$/);
      if (h2) {
        flush();
        currentHeading = h2[1].trim();
        buf.push(line);
        continue;
      }
      const h3 = line.match(/^###\s+(.+)$/);
      if (h3 && buf.join("\n").length > 1800) {
        flush();
        currentHeading = `${currentHeading.split(" > ")[0]} > ${h3[1].trim()}`;
        buf.push(line);
        continue;
      }
    }
    buf.push(line);
  }
  flush();

  const chunks = [];
  sections.forEach((sec, idx) => {
    if (/^(相关文档|参考链接)$/.test(sec.heading) && sec.text.length < 400) return;
    const header = `[知识库: ${manifest.name} | 文档: ${docMeta.title} (${docMeta.rel}) | 小节: ${sec.heading} | 难度: ${docMeta.difficulty || "通用"} | 标签: ${docMeta.tags.join(", ")}]`;
    chunks.push({
      id: `${manifest.id}:${docMeta.rel}#${idx}`,
      kbId: manifest.id,
      kbName: manifest.name,
      rel: docMeta.rel,
      urlPath: docMeta.urlPath,
      chapter: docMeta.chapter,
      title: docMeta.title,
      heading: sec.heading,
      difficulty: docMeta.difficulty || "",
      tags: docMeta.tags,
      content: `${header}\n${sec.text}`,
      raw: sec.text,
    });
  });
  return chunks;
}

function sanitizeForVitePress(raw) {
  const { fm, body } = parseFrontmatter(raw);
  const lines = body.split(/\r?\n/);
  const out = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (const line of lines) {
    const m = line.match(/^(\s*)(`{3,}|~{3,})(.*)$/);
    if (!inFence) {
      if (m) {
        inFence = true;
        const indent = m[1];
        const fence = m[2];
        fenceChar = fence[0];
        fenceLen = fence.length;
        const lang = m[3].trim();
        if (lang && /^objectivec$/i.test(lang)) {
          out.push(`${indent}${fence}objc`);
        } else if (
          lang &&
          /^(suricata|snort|cisco|huawei|h3c|bpf|wireshark|pcap|yara|zeek|protobuf|gdb|lldb|smali)$/i.test(lang)
        ) {
          out.push(`${indent}${fence}text`);
        } else {
          out.push(line);
        }
        continue;
      }
      const isTableRow = line.trim().startsWith("|");
      const parts = line.split(/(`[^`]*`)/g);
      const safe = parts
        .map((part, i) => {
          if (i % 2 === 1) {
            return isTableRow ? part.replace(/(?<!\\)\|/g, "\\|") : part;
          }
          let s = part;
          s = s.replace(/\{\{/g, "&#123;&#123;").replace(/\}\}/g, "&#125;&#125;");
          s = s.replace(/<(\/?)([A-Za-z\u4e00-\u9fff_][^<>]*?)>/g, (full, slash, inner) => {
            if (inner.startsWith("!--") || /^https?:\/\//i.test(inner)) return full;
            const tagName = inner.split(/[\s/]/)[0].toLowerCase();
            if (ALLOWED_HTML_TAGS.has(tagName)) return full;
            return `&lt;${slash}${inner}&gt;`;
          });
          return s;
        })
        .join("");
      out.push(safe);
    } else {
      if (m && m[2][0] === fenceChar && m[2].length >= fenceLen && m[3].trim() === "") {
        inFence = false;
      }
      out.push(line);
    }
  }

  const vpFm = ["---"];
  if (fm.title) vpFm.push(`title: ${JSON.stringify(fm.title.replace(/^["']|["']$/g, ""))}`);
  if (fm["难度"]) vpFm.push(`difficulty: ${JSON.stringify(fm["难度"])}`);
  if (fm["章节"]) vpFm.push(`chapter: ${JSON.stringify(fm["章节"])}`);
  const tags = parseTags(fm["标签"]);
  if (tags.length) vpFm.push(`tags: ${JSON.stringify(tags)}`);
  vpFm.push("---\n");

  let finalBody = out.join("\n");
  if (fm["难度"] || tags.length) {
    const badges = [];
    if (fm["难度"]) badges.push(`<span class="fde-badge fde-diff">${fm["难度"]}</span>`);
    for (const t of tags) badges.push(`<span class="fde-badge fde-tag">${t}</span>`);
    finalBody = finalBody.replace(
      /^(#\s+.+)$/m,
      `$1\n\n<div class="fde-meta-bar">${badges.join("")}</div>`
    );
  }
  return vpFm.join("\n") + finalBody;
}

function buildSidebar(docs, manifestChapters = null) {
  if (Array.isArray(manifestChapters) && manifestChapters.length > 0) {
    const byRel = new Map(docs.map((d) => [d.rel, d]));
    const used = new Set();
    const groups = [];
    for (const ch of manifestChapters) {
      if (!ch || !ch.name || !Array.isArray(ch.docs)) continue;
      const items = [];
      for (const entry of ch.docs) {
        const rel = entry.endsWith(".md") ? entry : `${entry}.md`;
        const doc = byRel.get(rel);
        if (!doc) continue;
        used.add(rel);
        items.push({ text: doc.title, link: "/" + doc.rel.replace(/\.md$/i, "") });
      }
      if (items.length > 0) groups.push({ text: ch.name, collapsed: false, items });
    }
    const leftovers = docs
      .filter((d) => !used.has(d.rel) && d.rel.toLowerCase() !== "readme.md" && d.rel.toLowerCase() !== "index.md")
      .map((d) => ({ text: d.title, link: "/" + d.rel.replace(/\.md$/i, "") }));
    if (leftovers.length > 0) groups.push({ text: "其他文档", collapsed: true, items: leftovers });
    return groups;
  }

  const hasNested = docs.some((d) => d.rel.includes("/"));
  if (!hasNested) {
    const items = docs
      .filter((d) => d.rel.toLowerCase() !== "readme.md" && d.rel.toLowerCase() !== "index.md")
      .map((d) => ({ text: d.title, link: "/" + d.rel.replace(/\.md$/i, "") }));
    return items.length > 0 ? [{ text: "全部文档", collapsed: false, items }] : [];
  }

  const root = { children: new Map(), items: [] };
  for (const d of docs) {
    if (!d.rel.includes("/")) continue;
    const segments = d.rel.split("/");
    let node = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      if (!node.children.has(seg)) node.children.set(seg, { name: seg, children: new Map(), items: [] });
      node = node.children.get(seg);
    }
    node.items.push({ text: d.title, link: "/" + d.rel.replace(/\.md$/i, "") });
  }

  function toVpItems(node, depth = 0) {
    const combined = [
      ...[...node.children.values()].map((dir) => ({
        sortKey: dir.name,
        entry: { text: dir.name, collapsed: depth >= 1, items: toVpItems(dir, depth + 1) },
      })),
      ...node.items.map((item) => ({ sortKey: path.basename(item.link), entry: item })),
    ].sort((a, b) => a.sortKey.localeCompare(b.sortKey, "zh-CN", { numeric: true }));
    return combined.map((c) => c.entry);
  }
  return toVpItems(root, 0);
}

function generateHomeIndex(manifest, docs, chapters) {
  const hasNested = docs.some((d) => d.rel.includes("/"));
  const firstChapterDoc = chapters[0]
    ? docs.find((d) => d.rel === chapters[0].firstDoc)
    : docs.find((d) => d.rel.includes("/")) || docs[0];
  const overviewDoc = hasNested
    ? docs.find((d) => !d.rel.includes("/") && d.rel.toLowerCase() !== "readme.md" && d.rel.toLowerCase() !== "index.md")
    : null;
  const startLink = firstChapterDoc ? "/" + firstChapterDoc.rel.replace(/\.md$/i, "") : "/README";
  const overviewLink = overviewDoc ? "/" + overviewDoc.rel.replace(/\.md$/i, "") : null;
  const featureBlocks = chapters.slice(0, 18).map((ch) => ({
    title: ch.name,
    details: `共 ${ch.count} 篇文档 · ${ch.sampleTitles.slice(0, 3).join("、")}`,
    link: "/" + ch.firstDoc.replace(/\.md$/i, ""),
  }));

  const actionsLines = [
    `    - theme: brand\n      text: 开始阅读\n      link: ${JSON.stringify(startLink)}`,
    ...(overviewLink && overviewLink !== startLink
      ? [`    - theme: alt\n      text: 知识库综述\n      link: ${JSON.stringify(overviewLink)}`]
      : []),
  ];

  const featuresSection =
    featureBlocks.length > 0
      ? `features:\n${featureBlocks
          .map(
            (f) =>
              `  - title: ${JSON.stringify(f.title)}\n    details: ${JSON.stringify(f.details)}\n    link: ${JSON.stringify(f.link)}`
          )
          .join("\n")}\n`
      : "";

  return `---
layout: home
title: ${JSON.stringify(manifest.name)}
hero:
  name: ${JSON.stringify(manifest.shortName || manifest.name)}
  text: ${JSON.stringify(manifest.name)}
  tagline: ${JSON.stringify(manifest.description || "")}
  actions:
${actionsLines.join("\n")}
${featuresSection}---
`;
}

function formatPaxRecord(key, value) {
  const body = Buffer.from(` ${key}=${value}\n`, "utf8");
  let len = body.length + 1;
  while (true) {
    const prefix = Buffer.from(String(len), "ascii");
    const total = prefix.length + body.length;
    if (total === len) return Buffer.concat([prefix, body]);
    len = total;
  }
}

function truncateUtf8(str, maxBytes) {
  const buf = Buffer.from(str, "utf8");
  if (buf.length <= maxBytes) return buf;
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return buf.subarray(0, end);
}

function buildTarHeader({ name, size, mtimeSec, typeflag, mode }) {
  const header = Buffer.alloc(512, 0);
  truncateUtf8(name, 99).copy(header, 0);
  header.write(mode.toString(8).padStart(7, "0") + "\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(size.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  header.write(Math.max(0, Math.floor(mtimeSec)).toString(8).padStart(11, "0") + "\0", 136, 12, "ascii");
  header.fill(0x20, 148, 156); // checksum placeholder spaces
  header.write(typeflag, 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i];
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return header;
}

/**
 * Create a POSIX.1-2001 PAX .tar.gz archive in pure Node.js (zero external deps).
 * Always emits UTF-8 PAX `path=` extended headers for non-ASCII or long paths so
 * Windows built-in bsdtar (CP936/GBK), 7-Zip, macOS tar, and Linux tar all unpack
 * CJK filenames cleanly without mojibake.
 */
export async function createPaxTarGz(sourceDir, archivePath) {
  const entries = [];
  function walk(dir, relPrefix) {
    const dirents = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name, "en"));
    for (const d of dirents) {
      const full = path.join(dir, d.name);
      const rel = relPrefix ? `${relPrefix}/${d.name}` : d.name;
      const st = fs.lstatSync(full);
      if (st.isDirectory()) {
        entries.push({ full, tarPath: `./${rel}/`, isDir: true, size: 0, mtimeSec: st.mtimeMs / 1000 });
        walk(full, rel);
      } else if (st.isFile()) {
        entries.push({ full, tarPath: `./${rel}`, isDir: false, size: st.size, mtimeSec: st.mtimeMs / 1000 });
      }
    }
  }
  walk(sourceDir, "");

  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(archivePath);
    const gzip = zlib.createGzip({ level: 6 });
    out.on("error", reject);
    gzip.on("error", reject);
    out.on("finish", resolve);
    gzip.pipe(out);

    const writePadded = (buf) => {
      if (buf.length > 0) gzip.write(buf);
      const rem = buf.length % 512;
      if (rem !== 0) gzip.write(Buffer.alloc(512 - rem, 0));
    };

    let paxSeq = 0;
    for (const entry of entries) {
      const pathBytes = Buffer.byteLength(entry.tarPath, "utf8");
      const needsPax = pathBytes > 99 || /[^\x20-\x7e]/.test(entry.tarPath) || entry.size > 0o77777777777;
      if (needsPax) {
        const recs = [formatPaxRecord("path", entry.tarPath)];
        if (entry.size > 0o77777777777) recs.push(formatPaxRecord("size", String(entry.size)));
        const paxData = Buffer.concat(recs);
        const paxHeader = buildTarHeader({
          name: `PaxHeaders.0/${++paxSeq}`,
          size: paxData.length,
          mtimeSec: entry.mtimeSec,
          typeflag: "x",
          mode: 0o644,
        });
        gzip.write(paxHeader);
        writePadded(paxData);
      }

      const header = buildTarHeader({
        name: entry.tarPath,
        size: entry.size > 0o77777777777 ? 0 : entry.size,
        mtimeSec: entry.mtimeSec,
        typeflag: entry.isDir ? "5" : "0",
        mode: entry.isDir ? 0o755 : 0o644,
      });
      gzip.write(header);
      if (!entry.isDir && entry.size > 0) {
        writePadded(fs.readFileSync(entry.full));
      }
    }

    // End-of-archive marker: two 512-byte zero blocks
    gzip.write(Buffer.alloc(1024, 0));
    gzip.end();
  });
}

export async function buildPack(
  sourceDirInput,
  {
    outDir: customOutDir,
    createTar = false,
    indexOnly = false,
    skipMermaidCheck = false,
    encrypt = false,
    encryptPub = "",
    epoch = 1,
  } = {}
) {
  const sourceDir = path.resolve(sourceDirInput);
  if (!fs.existsSync(sourceDir)) throw new Error(`Source KB directory not found: ${sourceDir}`);

  if (!indexOnly && !skipMermaidCheck) {
    console.log(`[fde-kb-builder] Pre-validating Mermaid diagrams with real Mermaid parser...`);
    const mmd = await validateMermaidInKb(sourceDir, { builderDir: BUILDER_ROOT });
    if (mmd.failures.length > 0) {
      for (const fl of mmd.failures.slice(0, 20)) {
        console.error(`  [MERMAID FAIL] ${fl.rel}:${fl.line} | ${fl.error}`);
      }
      throw new Error(
        `Mermaid syntax validation failed (${mmd.failures.length}/${mmd.total} broken diagram(s)). Run "node skills/fde-kb-prep/scripts/mermaid_check.mjs <kb-dir> --fix-safe" to repair before building, or pass --skip-mermaid-check.`
      );
    }
    console.log(`[fde-kb-builder] Mermaid check passed (${mmd.total}/${mmd.total} diagrams valid)`);
  }

  const manifestPath = path.join(sourceDir, "kb.manifest.json");
  const baseName = path.basename(sourceDir);
  const rawManifest = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    : {
        id: baseName.toLowerCase().replace(/[^a-z0-9_-]+/g, "-"),
        name: baseName,
        shortName: baseName,
        version: "0.1.0",
        description: `${baseName} 知识库`,
        icon: "book",
        accent: "blue",
      };

  const extraExclude = new Set();
  for (const pat of rawManifest.exclude || []) {
    const top = String(pat).split("/")[0].replace(/\*+$/, "");
    if (top) extraExclude.add(top);
  }

  const packDir = path.resolve(customOutDir || path.join(sourceDir, "dist", "pack"));
  const ragDir = path.join(packDir, "rag");
  const ragDocsDir = path.join(ragDir, "docs");
  const siteOutDir = path.join(packDir, "site");

  fs.mkdirSync(ragDocsDir, { recursive: true });

  console.log(`[fde-kb-builder] Packaging "${rawManifest.name}" (${sourceDir}) -> ${packDir}`);
  const mdFiles = walkMarkdown(sourceDir, extraExclude);
  const manifestChapters = Array.isArray(rawManifest.chapters) && rawManifest.chapters.length > 0 ? rawManifest.chapters : null;
  const docChapterLookup = new Map();
  if (manifestChapters) {
    for (const ch of manifestChapters) {
      if (!ch || !ch.name || !Array.isArray(ch.docs)) continue;
      for (const entry of ch.docs) {
        const rel = entry.endsWith(".md") ? entry : `${entry}.md`;
        docChapterLookup.set(rel, ch.name);
      }
    }
  }
  const hasNestedDocs = mdFiles.some((f) => f.rel.includes("/"));

  const docs = [];
  const allChunks = [];
  const chapterMap = new Map();
  const diffCounts = {};
  const tagCounts = {};

  for (const { full, rel } of mdFiles) {
    const raw = fs.readFileSync(full, "utf8");
    const { fm, body } = parseFrontmatter(raw);
    const title = extractTitle(fm, body, path.basename(rel));
    const difficulty = fm["难度"] || "";
    const tags = parseTags(fm["标签"]);
    const chapter = docChapterLookup.get(rel) || (rel.includes("/") ? rel.split("/")[0] : hasNestedDocs ? "(总览)" : "全部文档");
    const urlPath = rel.toLowerCase() === "readme.md" ? "" : rel.replace(/\.md$/i, ".html");

    const docMeta = { rel, urlPath, chapter, title, difficulty, tags };
    docs.push(docMeta);

    const includeInChapterStats = manifestChapters
      ? docChapterLookup.has(rel)
      : hasNestedDocs
        ? rel.includes("/")
        : rel.toLowerCase() !== "readme.md" && rel.toLowerCase() !== "index.md";

    if (includeInChapterStats) {
      if (!chapterMap.has(chapter)) {
        chapterMap.set(chapter, { name: chapter, count: 0, firstDoc: rel, sampleTitles: [] });
      }
      const ch = chapterMap.get(chapter);
      ch.count += 1;
      if (ch.sampleTitles.length < 4) ch.sampleTitles.push(title);
      if (difficulty) diffCounts[difficulty] = (diffCounts[difficulty] || 0) + 1;
      for (const t of tags) tagCounts[t] = (tagCounts[t] || 0) + 1;
    }

    // Write cleaned self-contained markdown into pack/rag/docs/<rel>
    const cleanDocDest = path.join(ragDocsDir, rel);
    fs.mkdirSync(path.dirname(cleanDocDest), { recursive: true });
    fs.writeFileSync(cleanDocDest, stripXrefComments(raw), "utf8");

    allChunks.push(...chunkDocument(rawManifest, docMeta, body));
  }

  let chapters;
  if (manifestChapters) {
    const docsByRel = new Map(docs.map((d) => [d.rel, d]));
    chapters = [];
    for (const mc of manifestChapters) {
      if (!mc || !mc.name || !Array.isArray(mc.docs)) continue;
      const matched = mc.docs
        .map((e) => docsByRel.get(e.endsWith(".md") ? e : `${e}.md`))
        .filter(Boolean);
      if (matched.length === 0) continue;
      chapters.push({
        name: mc.name,
        count: matched.length,
        firstDoc: matched[0].rel,
        sampleTitles: matched.slice(0, 4).map((d) => d.title),
      });
    }
  } else {
    chapters = [...chapterMap.values()].sort((a, b) =>
      a.name.localeCompare(b.name, "zh-CN", { numeric: true })
    );
  }
  const topTags = Object.entries(tagCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 40)
    .map(([tag, count]) => ({ tag, count }));

  const builtAt = new Date().toISOString();
  const docCount = manifestChapters
    ? docs.filter((d) => docChapterLookup.has(d.rel)).length || docs.length
    : docs.filter((d) => d.rel.includes("/")).length || docs.length;

  // Write rag/chunks.jsonl & rag/catalog.json
  fs.writeFileSync(
    path.join(ragDir, "chunks.jsonl"),
    allChunks.map((c) => JSON.stringify(c)).join("\n") + "\n",
    "utf8"
  );

  const catalog = {
    formatVersion: 1,
    id: rawManifest.id,
    name: rawManifest.name,
    shortName: rawManifest.shortName || rawManifest.name,
    version: rawManifest.version || "0.1.0",
    description: rawManifest.description || "",
    icon: rawManifest.icon || "book",
    accent: rawManifest.accent || "blue",
    audience: rawManifest.audience || ["FDE"],
    builtAt,
    docCount,
    totalFiles: docs.length,
    chunkCount: allChunks.length,
    difficulties: diffCounts,
    topTags,
    chapters,
    docs,
  };
  fs.writeFileSync(path.join(ragDir, "catalog.json"), JSON.stringify(catalog, null, 2), "utf8");

  // Write normalized self-contained pack/kb.manifest.json
  const packManifest = {
    formatVersion: 1,
    id: rawManifest.id,
    name: rawManifest.name,
    shortName: rawManifest.shortName || rawManifest.name,
    version: rawManifest.version || "0.1.0",
    description: rawManifest.description || "",
    icon: rawManifest.icon || "book",
    accent: rawManifest.accent || "blue",
    audience: rawManifest.audience || ["FDE"],
    builtAt,
    docCount,
    chunkCount: allChunks.length,
    artifacts: {
      site: "site",
      chunks: "rag/chunks.jsonl",
      catalog: "rag/catalog.json",
      docs: "rag/docs",
    },
  };
  fs.writeFileSync(path.join(packDir, "kb.manifest.json"), JSON.stringify(packManifest, null, 2), "utf8");
  console.log(`[fde-kb-builder] Wrote RAG index (${docCount} docs, ${allChunks.length} chunks, self-contained docs/)`);

  // Build VitePress static site into pack/site/
  if (!indexOnly) {
    const stageRoot = path.join(BUILDER_ROOT, ".build-cache", rawManifest.id);
    fs.rmSync(stageRoot, { recursive: true, force: true });
    fs.mkdirSync(path.join(stageRoot, ".vitepress", "theme"), { recursive: true });

    for (const { full, rel } of mdFiles) {
      const dest = path.join(stageRoot, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, sanitizeForVitePress(fs.readFileSync(full, "utf8")), "utf8");
    }
    fs.writeFileSync(path.join(stageRoot, "index.md"), generateHomeIndex(rawManifest, docs, chapters), "utf8");

    const themeJs = `import DefaultTheme from "vitepress/theme";
import "./custom.css";
const KB_ID = ${JSON.stringify(rawManifest.id)};
const BASE = ${JSON.stringify(`/fde-kb/site/${rawManifest.id}/`)};
function notifyParent() {
  if (typeof window === "undefined" || window.parent === window) return;
  const pathname = decodeURIComponent(window.location.pathname);
  const rel = pathname.startsWith(BASE) ? pathname.slice(BASE.length) : pathname.replace(/^\\//, "");
  const title = (document.querySelector(".vp-doc h1")?.textContent || document.title || "").trim();
  window.parent.postMessage({ type: "fde-kb:route", kbId: KB_ID, urlPath: rel, hash: decodeURIComponent(window.location.hash || ""), title }, "*");
}
export default {
  extends: DefaultTheme,
  enhanceApp({ router }) {
    if (typeof window === "undefined") return;
    window.addEventListener("message", (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "fde-kb:theme") {
        const dark = msg.theme === "dark";
        document.documentElement.classList.toggle("dark", dark);
        try { localStorage.setItem("vitepress-theme-appearance", dark ? "dark" : "light"); } catch {}
      } else if (msg.type === "fde-kb:navigate" && typeof msg.target === "string") {
        router.go(msg.target.startsWith("/") ? msg.target : BASE + msg.target);
      }
    });
    router.onAfterRouteChange = () => setTimeout(notifyParent, 30);
    window.addEventListener("load", () => {
      setTimeout(notifyParent, 60);
      if (window.parent !== window) window.parent.postMessage({ type: "fde-kb:ready", kbId: KB_ID }, "*");
    });
  },
};
`;
    fs.writeFileSync(path.join(stageRoot, ".vitepress", "theme", "index.js"), themeJs, "utf8");

    const customCss = `.fde-meta-bar { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0 20px; }
.fde-badge { display: inline-flex; align-items: center; padding: 2px 9px; border-radius: 999px; font-size: 12px; font-weight: 500; line-height: 1.5; }
.fde-diff { background: var(--vp-c-brand-soft); color: var(--vp-c-brand-1); }
.fde-tag { background: var(--vp-c-bg-soft); color: var(--vp-c-text-2); border: 1px solid var(--vp-c-divider); }
.mermaid { margin: 16px 0; text-align: center; }
`;
    fs.writeFileSync(path.join(stageRoot, ".vitepress", "theme", "custom.css"), customCss, "utf8");

    const sidebar = buildSidebar(docs, manifestChapters);
    const overviewDoc = hasNestedDocs
      ? docs.find((d) => !d.rel.includes("/") && d.rel.toLowerCase() !== "readme.md" && d.rel.toLowerCase() !== "index.md")
      : null;
    const navItems = [
      { text: "首页", link: "/" },
      ...(overviewDoc ? [{ text: overviewDoc.title || "全景综述", link: "/" + overviewDoc.rel.replace(/\.md$/i, "") }] : []),
      ...(chapters[0] ? [{ text: "开始学习", link: "/" + chapters[0].firstDoc.replace(/\.md$/i, "") }] : []),
    ];
    const configJs = `import { defineConfig } from "vitepress";
import { withMermaid } from "vitepress-plugin-mermaid";
export default withMermaid(defineConfig({
  lang: "zh-CN",
  title: ${JSON.stringify(rawManifest.shortName || rawManifest.name)},
  description: ${JSON.stringify(rawManifest.description || "")},
  base: ${JSON.stringify(`/fde-kb/site/${rawManifest.id}/`)},
  outDir: ${JSON.stringify(siteOutDir.replace(/\\/g, "/"))},
  ignoreDeadLinks: true,
  cleanUrls: false,
  themeConfig: {
    nav: ${JSON.stringify(navItems, null, 2)},
    sidebar: ${JSON.stringify(sidebar, null, 2)},
    search: { provider: "local", options: { translations: { button: { buttonText: "搜索本库", buttonAriaLabel: "搜索本库" }, modal: { noResultsText: "未找到相关内容", resetButtonTitle: "清除条件", footer: { selectText: "选择", navigateText: "切换", closeText: "关闭" } } } } },
    outline: { level: [2, 3], label: "本页目录" },
    docFooter: { prev: "上一篇", next: "下一篇" },
    darkModeSwitchLabel: "主题",
    sidebarMenuLabel: "目录",
    returnToTopLabel: "回到顶部",
  },
  mermaid: { theme: "neutral" },
}));
`;
    fs.writeFileSync(path.join(stageRoot, ".vitepress", "config.mjs"), configJs, "utf8");

    console.log(`[fde-kb-builder] Compiling VitePress site -> ${siteOutDir}...`);
    const vpEntry = path.join(BUILDER_ROOT, "node_modules", "vitepress", "bin", "vitepress.js");
    const vpEnv = { ...process.env, NODE_OPTIONS: "--max-old-space-size=4096" };
    const res = fs.existsSync(vpEntry)
      ? spawnSync(process.execPath, [vpEntry, "build", stageRoot], {
          cwd: BUILDER_ROOT,
          stdio: "inherit",
          env: vpEnv,
        })
      : spawnSync(
          path.join(BUILDER_ROOT, "node_modules", ".bin", process.platform === "win32" ? "vitepress.cmd" : "vitepress"),
          ["build", stageRoot],
          {
            cwd: BUILDER_ROOT,
            stdio: "inherit",
            shell: process.platform === "win32",
            env: vpEnv,
          }
        );
    if (res.status !== 0) throw new Error(`VitePress build failed with exit code ${res.status}`);
  }

  let archivePath = null;
  if (createTar) {
    const archiveName = `${rawManifest.id}-kb-v${rawManifest.version || "0.1.0"}.tar.gz`;
    archivePath = path.join(path.dirname(packDir), archiveName);
    console.log(`[fde-kb-builder] Creating UTF-8 PAX archive -> ${archivePath}...`);
    await createPaxTarGz(packDir, archivePath);
  }

  let fkbInfo = null;
  if (encrypt) {
    if (!encryptPub) {
      throw new Error("启用 --encrypt 时必须通过 --encrypt-pub 提供公开加密公钥（issuer-public.json 或 RSA PEM）");
    }
    const fkbName = `${rawManifest.id}-kb-v${rawManifest.version || "0.1.0"}.fkb`;
    const fkbPath = path.join(path.dirname(packDir), fkbName);
    console.log(`[fde-kb-builder] Encrypting single-file .fkb container -> ${fkbPath}...`);
    fkbInfo = createEncryptedFkb(packDir, fkbPath, encryptPub, { epoch: Number(epoch) || 1 });
    console.log(
      `[fde-kb-builder] Encrypted .fkb ready (keyId=${fkbInfo.keyId}, epoch=${fkbInfo.epoch}, files=${fkbInfo.fileCount})`
    );
  }

  console.log(`[fde-kb-builder] Done! Pack ready at: ${packDir}`);
  return { packDir, archivePath, fkbPath: fkbInfo?.outputPath || null, fkbInfo, manifest: packManifest };
}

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
  let sourceDir = null;
  let outDir = null;
  let createTar = false;
  let indexOnly = false;
  let skipMermaidCheck = false;
  let encrypt = false;
  let encryptPub = "";
  let epoch = 1;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--out" && args[i + 1]) {
      outDir = args[++i];
    } else if (args[i] === "--tar") {
      createTar = true;
    } else if (args[i] === "--index-only") {
      indexOnly = true;
    } else if (args[i] === "--skip-mermaid-check") {
      skipMermaidCheck = true;
    } else if (args[i] === "--encrypt") {
      encrypt = true;
    } else if ((args[i] === "--encrypt-pub" || args[i] === "--pub") && args[i + 1]) {
      encryptPub = args[++i];
      encrypt = true;
    } else if (args[i] === "--epoch" && args[i + 1]) {
      epoch = Number(args[++i]) || 1;
    } else if (!args[i].startsWith("-")) {
      sourceDir = args[i];
    }
  }
  if (!sourceDir) {
    console.error(
      "Usage: node bin/fde-kb-build.mjs <kb-source-dir> [--out <pack-dir>] [--tar] [--encrypt --encrypt-pub <issuer-public.json>] [--epoch 1] [--index-only] [--skip-mermaid-check]"
    );
    process.exit(1);
  }
  await buildPack(sourceDir, { outDir, createTar, indexOnly, skipMermaidCheck, encrypt, encryptPub, epoch });
}

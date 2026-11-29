---
name: fde-kb-prep
description: >-
  Preprocess, audit, fix, and scaffold a Markdown knowledge base so that
  fde-kb-builder can compile it cleanly with zero errors or warnings into a
  self-contained FDE KB Pack (.tar.gz) for DeepSeek Harness (dsh-plugin-fde-kb).
  Use this skill whenever preparing a new or existing Markdown knowledge base
  directory for VitePress compilation, checking Markdown/Mermaid/link/Shiki
  syntax issues, generating kb.manifest.json / .gitignore / CI workflows, or
  packaging a KB archive.
---

# FDE Knowledge Base Preprocessing & Release Prep (`fde-kb-prep`)

Follow this standardized 6-step runbook to turn any raw Markdown knowledge base
into a clean, zero-warning FDE KB Pack ready for `fde-kb-builder` and
`dsh-plugin-fde-kb`.

> **Core Principle**: Keep `fde-kb-builder` a pure, read-only compiler. All
> source auditing, link repair, syntax fixes, noise exclusion, and manifest
> scaffolding happen in this preprocessing workflow before building.

## Prerequisites & Conventions

- Builder CLI path: `<fde-kb-builder>/bin/fde-kb-build.mjs`
  (locate `fde-kb-builder` in the user's workspace or via `$FDE_KB_BUILDER_DIR`).
- Reference specifications (load only when needed):
  - Manifest & plugin visual schema: [manifest-schema.md](./references/manifest-schema.md)
  - VitePress / Vue SFC / Mermaid / Shiki pitfalls: [vitepress-pitfalls.md](./references/vitepress-pitfalls.md)

---

## Step 1: Audit & Directory Survey

Run the deterministic audit script against the target KB directory first:

```bash
python "<skill_dir>/scripts/kb_audit.py" "<kb_dir>"
```

Use `--json` if you need machine-readable output, or `--strict` for CI gating
(exits non-zero on any P0 error).

Inspect the report for:
1. **Chapter layout**: numbered chapter dirs (`00-xx` .. `NN-xx`) and total doc count.
2. **Root noise**: non-KB directories (`.agents/`, `.claude/`, video/demo folders)
   or draft Markdown files at the root that must be excluded before building.
3. **P0 / P1 / P2 findings**: broken links, unclosed code fences, table pipe
   escapes, raw HTML/mustache Vue conflicts, Mermaid v11 pitfalls, Shiki
   unsupported language tags, and bare `$...$` expressions.

---

## Step 2: Apply Safe Mechanical & Mermaid Pre-Render Auto-Fixes

> **CRITICAL**: `vitepress-plugin-mermaid` only URL-encodes Mermaid source into `<Mermaid graph="...">` at build time and does **not** parse diagrams until the browser mounts them. Always run real Mermaid 11.x grammar validation (`mermaid_check.mjs`) before building!

Preview and apply safe mechanical + Mermaid 11 fixes:

```bash
# 1. Preview Markdown + Mermaid 11 auto-fixes
python "<skill_dir>/scripts/kb_audit.py" "<kb_dir>" --fix-safe --dry-run

# 2. Apply safe fixes (BOM, table code |, Shiki aliases, and verified Mermaid 11 fixes)
python "<skill_dir>/scripts/kb_audit.py" "<kb_dir>" --fix-safe

# 3. Standalone real Mermaid 11.x pre-render gate (runs exact fde-kb-builder Mermaid parser in Node)
node "<skill_dir>/scripts/mermaid_check.mjs" "<kb_dir>" --fix-safe --strict
```

`mermaid_check.mjs --fix-safe` only writes back repairs that pass `mermaid.parse()` after fixing (covers unquoted `subgraph` CJK/ASCII punctuation, `{...}`/`[...]` ASCII parens & pipes, `|...|` edge parens/braces, inner double quotes, and missing `style` keywords).

---

## Step 3: Resolve Semantic Issues Manually

Never blindly regex-replace semantic content. Fix each remaining P0/P1 item by
reading the surrounding context:

- **Broken relative links (`broken_relative_link` / `broken_image_link`)**:
  Verify the actual target filename/directory in the KB and update both the path
  and link label to match.
- **Vue SFC conflicts (`vue_unknown_html_tag`, `vue_mustache_syntax`)**:
  Wrap placeholders like `<IP>`, `<pid>`, `{{var}}` in inline backticks (`` `<IP>` ``)
  or escape them as HTML entities.
- **Mermaid v11 syntax (`mermaid_*`)**:
  Quote node labels containing `()`, `[]`, `{}`, `:`, or `"` (e.g. `A["Label (Info)"]`).
  See [vitepress-pitfalls.md](./references/vitepress-pitfalls.md).
- **Unsupported Shiki languages (`shiki_unsupported_lang`)**:
  - Real languages with aliases (`objectivec` → `objc`, `c++` → `cpp`): normalize in source.
  - Niche/DSL languages (`gdb`, `lldb`, `smali`, `suricata`, `wireshark`, etc.):
    either rely on `fde-kb-builder`'s fallback map or label as `text` / `asm`.
- **Bare `$...$` pairs (`bare_latex_dollar`)**:
  Wrap register/shell expressions like `$0-$31` or `$sp ($29)` in backticks so
  KaTeX-enabled Markdown renderers do not misparse them as math.

Re-run `kb_audit.py "<kb_dir>" --strict` and confirm **0 P0 errors**.

---

## Step 4: Scaffold Manifest, `.gitignore`, and CI Workflow

If the KB lacks `kb.manifest.json`, `.gitignore`, or `.github/workflows/ci-release.yml`,
preview with `kb_init.py --dry-run` first:

```bash
python "<skill_dir>/scripts/kb_init.py" "<kb_dir>" \
  --id "<kb-id>" \
  --name "<KB Display Name>" \
  --short-name "<Short Name>" \
  --icon "<book|network|microscope>" \
  --accent "<blue|purple|green|amber|rose|teal>" \
  --write-gitignore \
  --write-ci \
  --dry-run
```

Verify the generated `exclude` list covers every detected noise directory and
draft file (see [manifest-schema.md](./references/manifest-schema.md)), then
re-run without `--dry-run`.

---

## Step 5: Real Compilation Gate (`fde-kb-builder`)

Run the real build and archive export:

```bash
node "<builder_dir>/bin/fde-kb-build.mjs" "<kb_dir>" --tar
```

### Acceptance Criteria (All Must Pass)
1. Exit code `0` with **0 VitePress / Vue SFC errors**.
2. **0 Shiki `language '...' is not loaded` warnings** in build output.
3. Reported `docCount` matches the exact number of intended KB Markdown files
   (no leaked `.agents/` or draft files).
4. Generated `<kb_dir>/dist/<id>-kb-v<version>.tar.gz` contains `./kb.manifest.json`,
   `./site/index.html`, and `./rag/{catalog.json,chunks.jsonl,docs/}`.

---

## Step 6: Deliver (and Optional GitHub Release)

1. Report the exact paths and SHA256 hash of `<id>-kb-v<version>.tar.gz` and
   `<kb_dir>/dist/pack`.
2. **Do NOT auto-import** into local DeepSeek Harness unless the user explicitly
   asks; otherwise give the one-line import path for the plugin Hub's **「+ 导入知识库」**.
3. Only create/push a GitHub repository (always `--private` by default unless
   told otherwise) and publish a GitHub Release when requested by the user.

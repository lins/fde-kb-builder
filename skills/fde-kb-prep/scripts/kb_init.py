#!/usr/bin/env python3
"""
kb_init.py — Scaffold kb.manifest.json, .gitignore, and GitHub Actions ci-release.yml
for an FDE knowledge base repository.

Usage:
  python kb_init.py <kb_dir> --id <id> --name <name> [--short-name <short>]
                    [--version 1.0.0] [--icon book|network|microscope]
                    [--accent blue|purple|green|amber|rose|teal]
                    [--write-gitignore] [--write-ci] [--dry-run] [--force]
"""

import argparse
import json
import re
import sys
from pathlib import Path

VALID_ICONS = {"book", "network", "microscope"}
VALID_ACCENTS = {"blue", "amber", "green", "purple", "rose", "teal"}
CHAPTER_RE = re.compile(r"^\d{2}-")

BASE_EXCLUDES = [
    ".agents/**",
    ".claude/**",
    ".obsidian/**",
    ".git/**",
    "dist/**",
    "node_modules/**",
    ".vitepress/**",
]

BASE_GITIGNORE = [
    ".agents/",
    ".claude/",
    "dist/",
    "node_modules/",
    ".vitepress/",
]

CI_TEMPLATE = """name: {short_name} KB Quality Gate & Release

on:
  push:
    branches: [main, master]
    tags: ["v*"]
  pull_request:
  workflow_dispatch:

permissions:
  contents: write

jobs:
  lint:
    name: Quality Gate (links & markdown syntax)
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: "3.11"
      - name: Check relative links and code fences
        run: |
          python - <<'PY'
          import re, sys
          from pathlib import Path
          from urllib.parse import unquote

          root = Path(".")
          md_files = sorted(
              f for d in root.iterdir()
              if d.is_dir() and re.match(r"^\\d{{2}}-", d.name)
              for f in d.rglob("*.md")
          )
          errors = []
          link_re = re.compile(r"!?\\[[^\\]]*\\]\\(([^)]+)\\)")
          for f in md_files:
              rel = f.as_posix()
              lines = f.read_text(encoding="utf-8").splitlines()
              in_f, fc, fl = False, "", 0
              for idx, line in enumerate(lines, 1):
                  m = re.match(r"^\\s*(`{{3,}}|~{{3,}})(.*)$", line)
                  if m:
                      if not in_f:
                          in_f, fc, fl = True, m.group(1)[0], len(m.group(1))
                      elif m.group(1)[0] == fc and len(m.group(1)) >= fl and m.group(2).strip() == "":
                          in_f = False
                      continue
                  if in_f:
                      continue
                  no_code = re.sub(r"`[^`]*`", "", line)
                  for lm in link_re.finditer(no_code):
                      target = lm.group(1).strip().split()[0].strip("<>")
                      if not target or target.startswith(("http://", "https://", "mailto:", "#", "data:")):
                          continue
                      p = unquote(target.split("#")[0].split("?")[0])
                      if not p:
                          continue
                      res = (root / p.lstrip("/")) if p.startswith("/") else (f.parent / p).resolve()
                      if not res.exists() and not res.with_suffix(".md").exists():
                          errors.append(f"{{rel}}:{{idx}} broken link -> {{target}}")
              if in_f:
                  errors.append(f"{{rel}} unclosed code fence")
          print(f"Checked {{len(md_files)}} chapter markdown files, errors={{len(errors)}}")
          for e in errors:
              print("ERROR:", e)
          sys.exit(1 if errors else 0)
          PY

  release-pack:
    name: Build & Publish KB Pack (.tar.gz)
    needs: lint
    if: startsWith(github.ref, 'refs/tags/v') || github.event_name == 'workflow_dispatch'
    runs-on: ubuntu-latest
    steps:
      - name: Checkout KB Source
        uses: actions/checkout@v4
        with:
          path: kb-src

      # 若 {builder_repo} 为私有仓库，请在仓库 Settings -> Secrets 添加拥有 repo 权限的 BUILDER_TOKEN
      - name: Checkout fde-kb-builder
        uses: actions/checkout@v4
        with:
          repository: {builder_repo}
          path: builder
          token: ${{{{ secrets.BUILDER_TOKEN || github.token }}}}

      - uses: pnpm/action-setup@v4
        with:
          version: 10

      - uses: actions/setup-node@v4
        with:
          node-version: "22"
          cache: "pnpm"
          cache-dependency-path: builder/pnpm-lock.yaml

      - name: Install builder dependencies
        working-directory: builder
        run: pnpm install --frozen-lockfile

      - name: Build self-contained KB Pack & archive
        working-directory: builder
        run: node bin/fde-kb-build.mjs ../kb-src --tar

      - name: Publish GitHub Release
        if: startsWith(github.ref, 'refs/tags/v')
        env:
          GH_TOKEN: ${{{{ github.token }}}}
          GH_REPO: ${{{{ github.repository }}}}
        run: |
          TAG="${{GITHUB_REF_NAME}}"
          ARCHIVE=$(ls kb-src/dist/*.tar.gz | head -n 1)
          gh release create "$TAG" "$ARCHIVE" \\
            --title "{short_name} $TAG" \\
            --notes "自动构建的自包含 FDE KB Pack（含 VitePress 静态站 + RAG 语义索引与原文），可直接在 DeepSeek Harness 的 FDE 知识库插件中导入。" \\
            || gh release upload "$TAG" "$ARCHIVE" --clobber
"""


def detect_layout(root: Path):
    chapters = []
    extra_dirs = []
    root_drafts = []
    doc_count = 0

    for entry in sorted(root.iterdir(), key=lambda p: p.name):
        name = entry.name
        if name in {".git", ".obsidian", ".agents", ".claude", "dist", "node_modules", ".vitepress", ".github"}:
            continue
        if entry.is_dir():
            if CHAPTER_RE.match(name):
                chapters.append(name)
                doc_count += sum(1 for _ in entry.rglob("*.md"))
            else:
                if any(entry.rglob("*.md")) or name in {"tools", "归档"}:
                    extra_dirs.append(f"{name}/**")
        elif entry.is_file() and entry.suffix.lower() == ".md" and name.lower() != "readme.md":
            root_drafts.append(name)

    return chapters, doc_count, extra_dirs, root_drafts


def main():
    parser = argparse.ArgumentParser(description="Scaffold kb.manifest.json, .gitignore, and CI workflow.")
    parser.add_argument("kb_dir", help="Knowledge base root directory")
    parser.add_argument("--id", required=True, help="Lowercase KB id (e.g. dpi, reverse, ops)")
    parser.add_argument("--name", required=True, help="Full display name")
    parser.add_argument("--short-name", help="Short tile name (defaults to --name)")
    parser.add_argument("--version", default="1.0.0", help="SemVer version (default: 1.0.0)")
    parser.add_argument("--description", help="One-line KB description")
    parser.add_argument("--icon", default="book", choices=sorted(VALID_ICONS), help="Hub icon")
    parser.add_argument("--accent", default="blue", choices=sorted(VALID_ACCENTS), help="Hub accent color")
    parser.add_argument("--audience", default="FDE", help="Comma-separated audience tags")
    parser.add_argument("--builder-repo", default="lins/fde-kb-builder", help="Builder GitHub repo for CI")
    parser.add_argument("--write-gitignore", action="store_true", help="Create or update .gitignore")
    parser.add_argument("--write-ci", action="store_true", help="Create .github/workflows/ci-release.yml")
    parser.add_argument("--dry-run", action="store_true", help="Preview outputs without writing files")
    parser.add_argument("--force", action="store_true", help="Overwrite existing kb.manifest.json / CI file")
    args = parser.parse_args()

    if not re.match(r"^[a-z0-9][a-z0-9_-]*$", args.id):
        print(f"Error: invalid --id '{args.id}' (use lowercase letters, digits, '-' or '_')", file=sys.stderr)
        sys.exit(2)

    root = Path(args.kb_dir).resolve()
    if not root.is_dir():
        print(f"Error: directory not found: {root}", file=sys.stderr)
        sys.exit(2)

    chapters, doc_count, extra_dirs, root_drafts = detect_layout(root)
    short_name = args.short_name or args.name
    description = args.description or f"面向 FDE 工程师的 {args.name}（{len(chapters)} 章 {doc_count} 篇）。"

    excludes = []
    for item in BASE_EXCLUDES + extra_dirs + root_drafts:
        if item not in excludes:
            excludes.append(item)

    manifest = {
        "id": args.id,
        "name": args.name,
        "shortName": short_name,
        "version": args.version,
        "description": description,
        "icon": args.icon,
        "accent": args.accent,
        "audience": [s.strip() for s in args.audience.split(",") if s.strip()],
        "exclude": excludes,
        "artifacts": {
            "site": "dist/pack/site",
            "chunks": "dist/pack/rag/chunks.jsonl",
            "catalog": "dist/pack/rag/catalog.json",
        },
    }

    manifest_path = root / "kb.manifest.json"
    manifest_json = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"

    print(f"=== kb_init ({'DRY-RUN' if args.dry_run else 'WRITE'}) -> {root} ===")
    print(f"Detected: {len(chapters)} chapter(s), {doc_count} doc(s)")
    if extra_dirs or root_drafts:
        print(f"Auto-excluded noise: {extra_dirs + root_drafts}")

    if args.dry_run:
        print("\n--- kb.manifest.json ---")
        print(manifest_json)
    else:
        if manifest_path.exists() and not args.force:
            print(f"[SKIP] {manifest_path} already exists (pass --force to overwrite)")
        else:
            manifest_path.write_text(manifest_json, encoding="utf-8")
            print(f"[WROTE] {manifest_path}")

    if args.write_gitignore:
        gi_path = root / ".gitignore"
        existing = gi_path.read_text(encoding="utf-8").splitlines() if gi_path.exists() else []
        existing_set = {l.strip() for l in existing if l.strip()}
        additions = [e for e in BASE_GITIGNORE if e not in existing_set]
        if args.dry_run:
            print(f"--- .gitignore additions: {additions} ---")
        elif additions:
            merged = existing + ([""] if existing and existing[-1].strip() else []) + additions
            gi_path.write_text("\n".join(merged) + "\n", encoding="utf-8")
            print(f"[UPDATED] {gi_path} (+{len(additions)} entries)")
        else:
            print(f"[OK] {gi_path} already covers standard ignores")

    if args.write_ci:
        ci_path = root / ".github" / "workflows" / "ci-release.yml"
        ci_content = CI_TEMPLATE.format(short_name=short_name, builder_repo=args.builder_repo)
        if args.dry_run:
            print(f"--- would write {ci_path} ({len(ci_content)} bytes) ---")
        elif ci_path.exists() and not args.force:
            print(f"[SKIP] {ci_path} already exists (pass --force to overwrite)")
        else:
            ci_path.parent.mkdir(parents=True, exist_ok=True)
            ci_path.write_text(ci_content, encoding="utf-8")
            print(f"[WROTE] {ci_path}")


if __name__ == "__main__":
    main()

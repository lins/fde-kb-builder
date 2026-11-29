#!/usr/bin/env python3
"""
kb_audit.py — Deterministic Markdown / VitePress / Mermaid / Link auditor & safe auto-fixer
for FDE knowledge bases built with fde-kb-builder.

Usage:
  python kb_audit.py <kb_dir> [--json] [--strict] [--fix-safe] [--dry-run]
"""

import argparse
import json
import re
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import unquote

DEFAULT_EXCLUDE_DIRS = {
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
}

ALLOWED_HTML_TAGS = {
    "br", "hr", "img", "a", "sup", "sub", "details", "summary", "kbd", "mark",
    "table", "thead", "tbody", "tr", "th", "td", "code", "pre", "span", "div",
    "b", "i", "em", "strong", "u", "s", "del", "ins", "p", "ul", "ol", "li",
    "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "small", "abbr", "cite",
    "dl", "dt", "dd", "figure", "figcaption", "picture", "source", "video", "audio",
    "iframe", "svg", "path", "rect", "circle", "line", "text", "g",
}

# Canonical languages supported by VitePress / Shiki out of the box
SHIKI_KNOWN_LANGS = {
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
}

# Safe canonical alias rewrites (--fix-safe)
SAFE_LANG_ALIASES = {
    "objectivec": "objc",
    "c++": "cpp",
    "golang": "go",
    "shellscript": "bash",
}

# Languages automatically mapped to 'text' by fde-kb-builder >= 0.1.1
BUILDER_MAPPED_LANGS = {
    "suricata", "snort", "cisco", "huawei", "h3c", "bpf", "wireshark",
    "pcap", "yara", "zeek", "protobuf", "gdb", "lldb", "smali",
}

VALID_MERMAID_STARTS = (
    "graph", "flowchart", "sequenceDiagram", "classDiagram", "stateDiagram",
    "erDiagram", "gantt", "pie", "gitGraph", "mindmap", "timeline", "quadrantChart",
    "requirementDiagram", "C4Context", "C4Container", "C4Component", "C4Dynamic",
    "C4Deployment", "sankey-beta", "xychart-beta", "block-beta", "packet-beta",
    "kanban", "architecture-beta", "journey", "zenuml", "%%",
)

P0_KEYS = {
    "encoding_error",
    "unclosed_frontmatter",
    "yaml_frontmatter_error",
    "unclosed_code_fence",
    "broken_relative_link",
    "broken_image_link",
    "table_unescaped_pipe_in_code",
    "vue_unknown_html_tag",
    "vue_mustache_syntax",
    "mermaid_empty",
    "mermaid_unknown_diagram_type",
    "mermaid_unquoted_special_in_label",
    "mermaid_subgraph_special_chars",
    "mermaid_edge_label_special_chars",
    "mermaid_missing_style_keyword",
    "mermaid_arrow_space_typo",
    "mermaid_runtime_parse_error",
}

P1_KEYS = {
    "shiki_unsupported_lang",
    "shiki_alias_lang",
    "table_col_mismatch",
    "unmatched_inline_backticks",
    "heading_no_space",
    "suspicious_fence_close",
    "root_noise_unexcluded",
    "bare_latex_dollar",
}

FRONTMATTER_RE = re.compile(r"\A---\r?\n(.*?)\r?\n---(?:\r?\n|\Z)", re.S)
LINK_RE = re.compile(r"(!?)\[([^\]]*)\]\(([^)]+)\)")
HTML_TAG_RE = re.compile(r"<(/?)([A-Za-z][A-Za-z0-9_-]*)(?:\s[^<>]*?)?(/?)>")
MUSTACHE_RE = re.compile(r"\{\{.*?\}\}")
FENCE_RE = re.compile(r"^(\s*)(`{3,}|~{3,})(.*)$")
CHAPTER_RE = re.compile(r"^\d{2}-")


def load_manifest_excludes(root: Path):
    manifest_path = root / "kb.manifest.json"
    extra = set()
    has_manifest = manifest_path.exists()
    if has_manifest:
        try:
            data = json.loads(manifest_path.read_text(encoding="utf-8"))
            for pat in data.get("exclude", []):
                top = str(pat).split("/")[0].rstrip("*")
                if top:
                    extra.add(top)
        except Exception:
            pass
    return has_manifest, extra


def should_exclude(rel_posix: str, extra_excludes: set) -> bool:
    for part in rel_posix.split("/"):
        if part in DEFAULT_EXCLUDE_DIRS or part in extra_excludes:
            return True
    return False


def strip_inline_code(line: str) -> str:
    return re.sub(r"`[^`]*`", "", line)


def check_frontmatter_syntax(fm_text: str):
    try:
        import yaml  # type: ignore
        parsed = yaml.safe_load(fm_text)
        if parsed is not None and not isinstance(parsed, dict):
            return f"Frontmatter root must be mapping, got {type(parsed).__name__}"
        return None
    except ImportError:
        for i, line in enumerate(fm_text.splitlines(), 1):
            s = line.strip()
            if not s or s.startswith("#") or s.startswith("- "):
                continue
            if ":" not in s and not line.startswith((" ", "\t")):
                return f"Line {i} in frontmatter missing ':' -> {s[:50]}"
        return None
    except Exception as exc:
        return str(exc).splitlines()[0]


def apply_safe_fixes(root: Path, md_files: list, dry_run: bool = False):
    changes = []
    for f in md_files:
        rel = f.relative_to(root).as_posix()
        try:
            raw = f.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue

        file_fixes = []
        text = raw

        # 1. Strip UTF-8 BOM
        if text.startswith("\ufeff"):
            text = text[1:]
            file_fixes.append("stripped UTF-8 BOM")

        lines = text.splitlines(keepends=True)
        out = []
        in_fence = False
        fc = ""
        fl = 0
        pipe_fixes = 0
        lang_fixes = 0

        for line in lines:
            eol = "\r\n" if line.endswith("\r\n") else ("\n" if line.endswith("\n") else "")
            body = line[:-len(eol)] if eol else line

            m = FENCE_RE.match(body)
            if m:
                indent, marker, rest = m.group(1), m.group(2), m.group(3)
                rest_stripped = rest.strip()
                if not in_fence:
                    in_fence = True
                    fc = marker[0]
                    fl = len(marker)
                    lang_token = rest_stripped.split()[0].lower() if rest_stripped else ""
                    if lang_token in SAFE_LANG_ALIASES:
                        new_lang = SAFE_LANG_ALIASES[lang_token]
                        # Preserve any trailing info string after the first token
                        suffix = rest_stripped[len(lang_token):]
                        body = f"{indent}{marker}{new_lang}{suffix}"
                        lang_fixes += 1
                    out.append(body + eol)
                    continue
                elif marker[0] == fc and len(marker) >= fl and rest_stripped == "":
                    in_fence = False
                    out.append(body + eol)
                    continue

            if not in_fence and body.strip().startswith("|") and "|" in body.strip()[1:]:
                def _esc_pipe(match):
                    nonlocal pipe_fixes
                    inner = match.group(1)
                    fixed = re.sub(r"(?<!\\)\|", r"\\|", inner)
                    if fixed != inner:
                        pipe_fixes += 1
                    return f"`{fixed}`"

                body = re.sub(r"`([^`]+)`", _esc_pipe, body)

            out.append(body + eol)

        new_text = "".join(out)
        if pipe_fixes:
            file_fixes.append(f"escaped {pipe_fixes} table inline-code pipe(s)")
        if lang_fixes:
            file_fixes.append(f"normalized {lang_fixes} code fence language alias(es)")

        if new_text != raw:
            changes.append({"file": rel, "fixes": file_fixes})
            if not dry_run:
                f.write_text(new_text, encoding="utf-8")

    return changes


def audit_kb(root: Path, include_all_non_excluded: bool = True):
    has_manifest, extra_excludes = load_manifest_excludes(root)
    issues = defaultdict(list)

    # Detect root noise (non-chapter directories with .md files & root draft .md files)
    chapters = []
    for entry in sorted(root.iterdir(), key=lambda p: p.name):
        if entry.name in DEFAULT_EXCLUDE_DIRS or entry.name in extra_excludes:
            continue
        if entry.is_dir():
            if CHAPTER_RE.match(entry.name):
                chapters.append(entry.name)
            else:
                nested_mds = list(entry.rglob("*.md"))
                if nested_mds:
                    issues["root_noise_unexcluded"].append(
                        (entry.name + "/", 0, f"Non-chapter directory with {len(nested_mds)} .md file(s) not in exclude")
                    )
        elif entry.is_file() and entry.suffix.lower() == ".md" and entry.name.lower() != "readme.md":
            issues["root_noise_unexcluded"].append(
                (entry.name, 0, "Root-level .md file (draft/notes?) not in exclude")
            )

    # Collect target Markdown files (same walk logic as fde-kb-builder)
    md_files = []
    for p in sorted(root.rglob("*.md")):
        rel = p.relative_to(root).as_posix()
        if should_exclude(rel, extra_excludes):
            continue
        # If there are numbered chapters, skip unexcluded non-chapter noise dirs in detailed lint
        # only when include_all_non_excluded is False
        if not include_all_non_excluded and chapters:
            top = rel.split("/")[0]
            if "/" in rel and not CHAPTER_RE.match(top):
                continue
        md_files.append(p)

    stats = {
        "hasManifest": has_manifest,
        "chapters": chapters,
        "chapterCount": len(chapters),
        "docCount": len(md_files),
        "frontmatterPresent": 0,
        "frontmatterMissing": 0,
        "mermaidBlocks": 0,
        "untypedCodeFences": 0,
        "headingJumps": 0,
        "fenceLangs": Counter(),
    }

    mermaid_blocks = []

    for f in md_files:
        rel = f.relative_to(root).as_posix()
        try:
            raw = f.read_text(encoding="utf-8")
        except UnicodeDecodeError as exc:
            issues["encoding_error"].append((rel, 0, str(exc)))
            continue

        if raw.startswith("\ufeff"):
            issues["utf8_bom"].append((rel, 1, "Has UTF-8 BOM"))
            raw = raw[1:]

        lines = raw.splitlines()
        body_start = 0

        if raw.startswith("---"):
            m = FRONTMATTER_RE.match(raw)
            if not m:
                issues["unclosed_frontmatter"].append((rel, 1, "Starts with --- but missing closing ---"))
            else:
                stats["frontmatterPresent"] += 1
                err = check_frontmatter_syntax(m.group(1))
                if err:
                    issues["yaml_frontmatter_error"].append((rel, 1, err))
                body_start = raw[: m.end()].count("\n")
        else:
            stats["frontmatterMissing"] += 1

        in_fence = False
        fc = ""
        fl = 0
        fence_lang = ""
        fence_start = 0
        mermaid_buf = []
        has_h1 = False
        prev_h_level = 0
        in_table = False
        table_cols = 0

        for idx in range(body_start, len(lines)):
            ln = idx + 1
            line = lines[idx]

            mf = FENCE_RE.match(line)
            if mf:
                marker, rest = mf.group(2), mf.group(3).strip()
                if not in_fence:
                    in_fence = True
                    fc = marker[0]
                    fl = len(marker)
                    fence_lang = rest.split()[0].lower() if rest else ""
                    fence_start = ln
                    in_table = False
                    stats["fenceLangs"][fence_lang or "(none)"] += 1
                    if not fence_lang:
                        stats["untypedCodeFences"] += 1
                    elif fence_lang in SAFE_LANG_ALIASES:
                        issues["shiki_alias_lang"].append(
                            (rel, ln, f"```{fence_lang} -> use ```{SAFE_LANG_ALIASES[fence_lang]}")
                        )
                    elif fence_lang not in SHIKI_KNOWN_LANGS and fence_lang not in BUILDER_MAPPED_LANGS:
                        issues["shiki_unsupported_lang"].append(
                            (rel, ln, f"Language '{fence_lang}' may not be loaded by VitePress/Shiki")
                        )
                    if fence_lang == "mermaid":
                        mermaid_buf = []
                    continue
                else:
                    if marker[0] == fc and len(marker) >= fl and rest == "":
                        if fence_lang == "mermaid":
                            mermaid_blocks.append((rel, fence_start, "\n".join(mermaid_buf)))
                        in_fence = False
                        fence_lang = ""
                        continue
                    elif marker[0] == fc and len(marker) >= fl and rest != "":
                        issues["suspicious_fence_close"].append(
                            (rel, ln, f"Fence marker inside open fence has trailing text: {line.strip()[:60]}")
                        )

            if in_fence:
                if fence_lang == "mermaid":
                    mermaid_buf.append(line)
                continue

            # Headings
            mh = re.match(r"^(#{1,6})(\s*)(.*)$", line)
            if mh:
                hashes, sp, title = mh.group(1), mh.group(2), mh.group(3)
                if not sp and title:
                    issues["heading_no_space"].append((rel, ln, line[:60]))
                lvl = len(hashes)
                if lvl == 1:
                    has_h1 = True
                if prev_h_level > 0 and lvl > prev_h_level + 1:
                    stats["headingJumps"] += 1
                prev_h_level = lvl

            # Unmatched inline backticks
            clean_bt = re.sub(r"\\`", "", line)
            if clean_bt.count("`") % 2 == 1:
                issues["unmatched_inline_backticks"].append((rel, ln, line.strip()[:80]))

            # Table checks
            st = line.strip()
            if st.startswith("|") and "|" in st[1:]:
                for cm in re.finditer(r"`([^`]+)`", line):
                    if re.search(r"(?<!\\)\|", cm.group(1)):
                        issues["table_unescaped_pipe_in_code"].append((rel, ln, cm.group(0)[:80]))
                if st.endswith("|") and len(st) > 2:
                    no_c = re.sub(r"`[^`]*`", "X", st)
                    cols = len(re.findall(r"(?<!\\)\|", no_c)) - 1
                    if not in_table:
                        in_table = True
                        table_cols = cols
                    elif cols != table_cols:
                        issues["table_col_mismatch"].append(
                            (rel, ln, f"expected {table_cols} cols, got {cols}: {st[:60]}")
                        )
            else:
                in_table = False

            # Vue / VitePress checks outside inline code
            no_code = strip_inline_code(line)
            no_comment = re.sub(r"<!--.*?-->", "", no_code)
            no_autolink = re.sub(r"<(?:https?://[^>]+|[^>\s]+@[^>\s]+)>", "", no_comment)
            for hm in HTML_TAG_RE.finditer(no_autolink):
                tag = hm.group(2)
                if tag.lower() not in ALLOWED_HTML_TAGS:
                    issues["vue_unknown_html_tag"].append((rel, ln, hm.group(0)))

            mm = MUSTACHE_RE.search(no_comment)
            if mm:
                issues["vue_mustache_syntax"].append((rel, ln, mm.group(0)[:60]))

            # Unintended paired $token...$token (e.g. MIPS $0-$31, $sp ($29), prices $10-$20)
            # Distinguish from real LaTeX ($x+y$) where the closing $ is NOT followed by [A-Za-z0-9_].
            if re.search(r"(?<!\\)\$[A-Za-z0-9_][^$\n]{0,30}(?<!\\)\$[A-Za-z0-9_]", no_comment):
                issues["bare_latex_dollar"].append((rel, ln, line.strip()[:80]))

            # Relative links & images
            for lm in LINK_RE.finditer(no_comment):
                is_img, _, raw_target = lm.group(1), lm.group(2), lm.group(3).strip()
                target = raw_target.split()[0].strip("<>") if raw_target else ""
                if not target or target.startswith(("http://", "https://", "mailto:", "#", "data:")):
                    continue
                path_part = unquote(target.split("#")[0].split("?")[0])
                if not path_part:
                    continue
                resolved = (root / path_part.lstrip("/")) if path_part.startswith("/") else (f.parent / path_part).resolve()
                if not resolved.exists() and not resolved.with_suffix(".md").exists():
                    kind = "broken_image_link" if is_img else "broken_relative_link"
                    issues[kind].append((rel, ln, f"{raw_target} -> {path_part}"))

        if in_fence:
            issues["unclosed_code_fence"].append((rel, fence_start, f"Unclosed {fc * fl}{fence_lang}"))
        if not has_h1:
            issues["missing_h1"].append((rel, 1, "No # H1 heading"))

    # Audit Mermaid blocks
    stats["mermaidBlocks"] = len(mermaid_blocks)
    for rel, start_ln, code in mermaid_blocks:
        non_empty = [l.strip() for l in code.splitlines() if l.strip() and not l.strip().startswith("%%")]
        if not non_empty:
            issues["mermaid_empty"].append((rel, start_ln, "Empty mermaid block"))
            continue
        first = non_empty[0]
        if not any(first.startswith(k) for k in VALID_MERMAID_STARTS):
            issues["mermaid_unknown_diagram_type"].append((rel, start_ln, first[:60]))
        for offset, ml in enumerate(code.splitlines()):
            s = ml.strip()
            if not s or s.startswith("%%") or re.match(r"^(classDef|class|linkStyle|click|direction)\b", s):
                continue
            if first.startswith(("graph", "flowchart")):
                # 1. Missing `style` keyword: `T2 fill:#f9f,stroke:#333`
                ms = re.match(r"^([A-Za-z0-9_]+)\s+(fill:|stroke:|color:|stroke-width:)", s)
                if ms and ms.group(1) != "style":
                    issues["mermaid_missing_style_keyword"].append((rel, start_ln + offset, s[:70]))
                    continue
                # 2. Subgraph title unquoted with CJK/ASCII parens, colons, middle dots, slashes
                sg = re.match(r"^subgraph\s+(.+)$", s)
                if sg:
                    sg_rest = sg.group(1).strip()
                    if not sg_rest.startswith('"') and not re.match(r"^[A-Za-z0-9_-]+\s*\[", sg_rest):
                        if re.search(r"[()（）:：·、。/\\]", sg_rest):
                            issues["mermaid_subgraph_special_chars"].append((rel, start_ln + offset, s[:70]))
                    continue
                # 3. Edge labels |...| containing () or {}
                for em in re.finditer(r"(?:==>|-.->|-->|---|-\.-)\s*\|([^|\n\"]+)\|", s):
                    if re.search(r"[(){}]", em.group(1)):
                        issues["mermaid_edge_label_special_chars"].append((rel, start_ln + offset, em.group(0)[:70]))
                # 4. Diamond {...} node labels containing ASCII (), |, or inner quotes
                for dm in re.finditer(r"\b([A-Za-z0-9_]+)\{([^{}\n]+)\}", s):
                    dlbl = dm.group(2)
                    if (dlbl.startswith('"') and dlbl.endswith('"')) or (dlbl.startswith("{") and dlbl.endswith("}")):
                        continue
                    if any(ch in dlbl for ch in ("(", ")", "|", '"')):
                        issues["mermaid_unquoted_special_in_label"].append((rel, start_ln + offset, dm.group(0)[:70]))
                # 5. Rectangle [...] node labels containing ASCII (), |, or inner quotes
                for nm in re.finditer(r"\b([A-Za-z0-9_]+)\[([^[\]\n]+)\]", s):
                    lbl = nm.group(2)
                    if lbl.startswith('"') and lbl.endswith('"'):
                        continue
                    # Skip valid Mermaid cylinder database shape id[(Label)] / subroutine [[...]] / parallelogram [/.../]
                    if (lbl.startswith("(") and lbl.endswith(")")) or (lbl.startswith("[") and lbl.endswith("]")) or (lbl.startswith("/") and lbl.endswith("/")) or (lbl.startswith("\\") and lbl.endswith("\\")):
                        inner_lbl = lbl[1:-1]
                        if any(ch in inner_lbl for ch in ("(", ")", '"', "{", "}")):
                            issues["mermaid_unquoted_special_in_label"].append((rel, start_ln + offset, nm.group(0)[:70]))
                        continue
                    if any(ch in lbl for ch in ("(", ")", '"', "{", "}", "|")):
                        issues["mermaid_unquoted_special_in_label"].append((rel, start_ln + offset, nm.group(0)[:70]))
            if re.search(r"--\s+>", s):
                issues["mermaid_arrow_space_typo"].append((rel, start_ln + offset, s[:70]))

    p0_total = sum(len(issues[k]) for k in P0_KEYS if k in issues)
    p1_total = sum(len(issues[k]) for k in P1_KEYS if k in issues)
    p2_keys = [k for k in issues if k not in P0_KEYS and k not in P1_KEYS]
    p2_total = sum(len(issues[k]) for k in p2_keys)

    return {
        "root": str(root),
        "stats": {**stats, "fenceLangs": dict(stats["fenceLangs"].most_common(30))},
        "summary": {"p0": p0_total, "p1": p1_total, "p2": p2_total},
        "issues": {k: [{"file": f, "line": ln, "detail": d} for f, ln, d in v] for k, v in sorted(issues.items())},
        "mdFiles": md_files,
    }


def print_report(result: dict, max_per_kind: int = 15):
    st = result["stats"]
    sm = result["summary"]
    print(f"=== FDE KB Audit: {result['root']} ===")
    print(
        f"Manifest: {'present' if st['hasManifest'] else 'MISSING'} | "
        f"Chapters: {st['chapterCount']} | Docs: {st['docCount']} | "
        f"Mermaid: {st['mermaidBlocks']} | Frontmatter: {st['frontmatterPresent']}/{st['docCount']}"
    )
    print(
        f"Summary : P0(errors)={sm['p0']} | P1(warnings)={sm['p1']} | P2(info)={sm['p2']} | "
        f"untyped_fences={st['untypedCodeFences']} | heading_jumps={st['headingJumps']}"
    )

    def _dump(tier_name, keys):
        present = [k for k in sorted(keys) if k in result["issues"]]
        if not present:
            return
        print(f"\n--- {tier_name} ---")
        for k in present:
            items = result["issues"][k]
            print(f"  [{k}] ({len(items)})")
            for item in items[:max_per_kind]:
                loc = f"{item['file']}:{item['line']}" if item["line"] else item["file"]
                print(f"    - {loc} | {item['detail']}")
            if len(items) > max_per_kind:
                print(f"    ... and {len(items) - max_per_kind} more")

    _dump("P0 · Errors (must fix before build)", P0_KEYS)
    _dump("P1 · Warnings (fix or exclude)", P1_KEYS)
    p2_keys = set(result["issues"].keys()) - P0_KEYS - P1_KEYS
    _dump("P2 · Info", p2_keys)


def main():
    parser = argparse.ArgumentParser(description="Audit and safely preprocess an FDE Markdown knowledge base.")
    parser.add_argument("kb_dir", help="Path to the knowledge base root directory")
    parser.add_argument("--json", action="store_true", help="Output machine-readable JSON")
    parser.add_argument("--strict", action="store_true", help="Exit with code 1 if any P0 error is found")
    parser.add_argument("--fix-safe", action="store_true", help="Apply lossless mechanical fixes in place")
    parser.add_argument("--dry-run", action="store_true", help="Preview --fix-safe changes without writing files")
    parser.add_argument("--builder-dir", help="Path to fde-kb-builder for real Mermaid 11.x grammar check")
    parser.add_argument("--no-mermaid-engine", action="store_true", help="Skip Node/Mermaid real parser check")
    parser.add_argument("--max-items", type=int, default=15, help="Max items printed per issue category")
    args = parser.parse_args()

    root = Path(args.kb_dir).resolve()
    if not root.is_dir():
        print(f"Error: directory not found: {root}", file=sys.stderr)
        sys.exit(2)

    mmd_script = Path(__file__).resolve().parent / "mermaid_check.mjs"

    if args.fix_safe:
        pre = audit_kb(root)
        changes = apply_safe_fixes(root, pre["mdFiles"], dry_run=args.dry_run)
        mode = "DRY-RUN" if args.dry_run else "APPLIED"
        print(f"[kb_audit --fix-safe ({mode})] {len(changes)} file(s) affected:")
        for ch in changes:
            print(f"  - {ch['file']}: {', '.join(ch['fixes'])}")
        if not args.no_mermaid_engine and mmd_script.exists():
            cmd = ["node", str(mmd_script), str(root), "--fix-safe"]
            if args.dry_run:
                cmd.append("--dry-run")
            if args.builder_dir:
                cmd.extend(["--builder-dir", args.builder_dir])
            proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
            if proc.returncode == 0 and proc.stdout.strip():
                print(proc.stdout.strip())

    result = audit_kb(root)

    # Run real Mermaid 11.x parser (catches all browser runtime parse errors VitePress build skips!)
    if not args.no_mermaid_engine and result["stats"]["mermaidBlocks"] > 0 and mmd_script.exists():
        cmd = ["node", str(mmd_script), str(root), "--json"]
        if args.builder_dir:
            cmd.extend(["--builder-dir", args.builder_dir])
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
            if proc.returncode == 0 and proc.stdout.strip():
                mmd_report = json.loads(proc.stdout)
                if mmd_report.get("failures"):
                    result["issues"]["mermaid_runtime_parse_error"] = [
                        {"file": fl["rel"], "line": fl["line"], "detail": fl["error"]}
                        for fl in mmd_report["failures"]
                    ]
                    result["summary"]["p0"] += len(mmd_report["failures"])
        except Exception:
            pass

    payload = {k: v for k, v in result.items() if k != "mdFiles"}

    if args.json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        print_report(result, max_per_kind=args.max_items)

    if args.strict and result["summary"]["p0"] > 0:
        sys.exit(1)


if __name__ == "__main__":
    main()

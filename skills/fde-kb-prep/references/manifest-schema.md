# `kb.manifest.json` Schema Reference

Place `kb.manifest.json` at the root of every FDE knowledge base repository.

## Required & Recommended Fields

```json
{
  "id": "reverse",
  "name": "逆向工程与 DPI 流量解析知识库",
  "shortName": "逆向知识库",
  "version": "1.0.0",
  "description": "一句话说明知识库定位、覆盖章节与篇数。",
  "icon": "microscope",
  "accent": "purple",
  "audience": ["FDE", "逆向分析", "DPI研发"],
  "exclude": [
    ".agents/**",
    ".claude/**",
    ".obsidian/**",
    ".git/**",
    "dist/**",
    "node_modules/**",
    ".vitepress/**"
  ],
  "artifacts": {
    "site": "dist/pack/site",
    "chunks": "dist/pack/rag/chunks.jsonl",
    "catalog": "dist/pack/rag/catalog.json"
  }
}
```

## Field Constraints

| Field | Rule / Supported Values |
| :--- | :--- |
| `id` | Lowercase `[a-z0-9_-]+`, unique across installed KBs (e.g. `dpi`, `reverse`, `ops`). Used in archive filename `<id>-kb-v<version>.tar.gz` and site URL `/fde-kb/site/<id>/`. |
| `version` | SemVer (`1.0.0`), aligned with Git release tags (`v1.0.0`). |
| `icon` | Built-in icons rendered by `dsh-plugin-fde-kb`: `book` (default), `network`, `microscope`. |
| `accent` | Built-in Hub pastel tile themes: `blue`, `purple`, `green`, `amber`, `rose`, `teal`. |
| `exclude` | Top-level directory names or root filenames to skip during `fde-kb-builder` walk (e.g. `".agents/**"`, `"kb-intro-video/**"`, `"草稿.md"`). Note: `fde-kb-builder` matches each path segment against the first segment of every exclude pattern. |
| `audience` | Array of target roles shown as metadata in catalog and RAG search. |

## Output Pack Layout (`dist/pack/`)

When `fde-kb-builder` compiles a KB with `--tar`, it produces:
- `dist/pack/kb.manifest.json` (`formatVersion: 1`, `builtAt`, `docCount`, `chunkCount`)
- `dist/pack/site/` (compiled VitePress static HTML/JS/CSS)
- `dist/pack/rag/catalog.json` (chapters, doc list, difficulties, topTags)
- `dist/pack/rag/chunks.jsonl` (semantic chunks with breadcrumb headers)
- `dist/pack/rag/docs/` (cleaned Markdown copies read by DeepSeek `fde_kb_read`)
- `dist/<id>-kb-v<version>.tar.gz` (distributable offline archive)

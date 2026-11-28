# fde-kb-builder

FDE 知识库**独立构建与发布工具**（运行于文档作者本机或公司 CI/CD 流水线，与消费端插件 `dsh-plugin-fde-kb` 彻底解耦）。

## 快速开始

```bash
# 1. 安装依赖（推荐 pnpm，也支持 npm install）
pnpm install --frozen-lockfile

# 2. 编译并生成自包含成品目录 + .tar.gz 离线发布包
npm run build -- "/path/to/your-kb" --tar

# 3. 指定自定义输出目录
npm run build -- "/path/to/your-kb" --out "/path/to/releases/your-kb" --tar
```

## 标准成品包结构（KB Pack v1）

```text
<pack-dir>/
├── kb.manifest.json       # 元信息（id、名称、版本、描述、图标、色系、篇数）
├── site/                  # VitePress + Mermaid 编译后的纯静态网站
└── rag/
    ├── catalog.json       # 章节树、篇数、难度分布、受控标签统计
    ├── chunks.jsonl       # 语义切片索引（供 BM25 跨库检索）
    └── docs/              # 清洗后的 Markdown 原文（供 DeepSeek 离线直读）
```

产出的成品目录或 `.tar.gz` 压缩包可直接分发给 FDE 团队，在 DeepSeek Harness「FDE 知识库」插件中一键导入即可离线浏览与问答。

## 配套预处理 Skill：`fde-kb-prep`

仓库内置标准 Agent Skill（`skills/fde-kb-prep/`），用于在调用 `fde-kb-builder` 之前完成 Markdown 知识库的自动体检、安全修复、目录噪声隔离与 `kb.manifest.json` / CI 脚手架初始化：

```bash
# 1. 全量语法、断链、VitePress/Mermaid/Shiki 体检
python skills/fde-kb-prep/scripts/kb_audit.py "<kb-dir>"

# 2. 安全机械项自动修复（BOM、表格行内代码管道符、Shiki 语言别名）
python skills/fde-kb-prep/scripts/kb_audit.py "<kb-dir>" --fix-safe

# 3. 生成 kb.manifest.json / .gitignore / GitHub Actions 流水线
python skills/fde-kb-prep/scripts/kb_init.py "<kb-dir>" --id mykb --name "我的知识库" --write-gitignore --write-ci --dry-run
```

将 `skills/fde-kb-prep/` 复制到 `~/.agents/skills/fde-kb-prep/` 后，可在 Antigravity / Claude Code / Codex 等 Agent 中全局自动发现并调用。

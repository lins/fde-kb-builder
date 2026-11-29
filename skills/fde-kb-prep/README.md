# `fde-kb-prep` Skill 使用指南

`fde-kb-prep` 是配套 [`fde-kb-builder`](../../README.md) 的标准 Agent Skill，用于在调用 `fde-kb-builder` 打包之前，自动完成 Markdown 知识库的**语法体检、安全修复、目录噪声隔离、脚手架初始化与编译门禁验收**。

> 核心设计原则：`fde-kb-builder` 保持纯只读编译、不修改源文档；所有源码治理与准备工作统一由 `fde-kb-prep` 完成。

---

## 目录结构

```text
fde-kb-prep/
├── SKILL.md                          # Agent 读取的 6 步标准 SOP（含 frontmatter 触发条件）
├── README.md                         # 本使用说明（面向开发者与团队成员）
├── scripts/
│   ├── kb_audit.py                   # 零依赖 Python 体检 + --fix-safe 安全修复脚本（自动联动 mermaid_check.mjs）
│   ├── mermaid_check.mjs             # 纯 Node 真实 Mermaid 11.x 语法预检与自动修复器（零浏览器依赖）
│   └── kb_init.py                    # 一键生成 kb.manifest.json / .gitignore / ci-release.yml
└── references/
    ├── manifest-schema.md            # kb.manifest.json 字段与插件图标/配色规范
    └── vitepress-pitfalls.md         # VitePress / Vue SFC / Mermaid v11 / Shiki 踩坑速查
```

---

## 安装方式

### 方式 A：安装为本机全局 Skill（推荐，所有仓库通用）

- **macOS / Linux**：
  ```bash
  mkdir -p ~/.agents/skills
  cp -r /path/to/fde-kb-builder/skills/fde-kb-prep ~/.agents/skills/fde-kb-prep
  ```
- **Windows (PowerShell)**：
  ```powershell
  New-Item -ItemType Directory -Path "$HOME\.agents\skills" -Force | Out-Null
  Copy-Item -Recurse -Force "C:\path\to\fde-kb-builder\skills\fde-kb-prep" "$HOME\.agents\skills\fde-kb-prep"
  ```

### 方式 B：作为单项目 Skill 随知识库共享

将整个 `fde-kb-prep/` 目录复制到目标知识库的 `.agents/skills/fde-kb-prep/` 下即可（`fde-kb-builder` 默认排除 `.agents/`，不会把 Skill 文档打进知识库站点）。

---

## 在 Agent 中如何使用（自然语言触发）

安装完成后，在 Antigravity / Claude Code / Codex 等兼容 `.agents/skills` 的 Agent 中直接对话即可自动加载本 Skill：

- **仅做体检**：
  > 用 `fde-kb-prep` 检查 `/path/to/my-kb` 里面的 Markdown、Mermaid 和链接有没有问题
- **预处理并导出离线包**：
  > 用 `fde-kb-prep` 预处理 `/path/to/my-kb`，修好报错、补上 `kb.manifest.json`，再用 `fde-kb-builder` 导出 `.tar.gz`
- **为新库补齐 CI 脚手架**：
  > 用 `fde-kb-prep` 给 `/path/to/my-kb` 初始化 `kb.manifest.json`、`.gitignore` 和 GitHub Actions 发包流水线

---

## 独立命令行用法（仅需 Python 3.9+ 标准库）

### 1. `scripts/kb_audit.py` — 全量体检与安全修复

```bash
# 基本体检（按 P0 / P1 / P2 分级输出）
python scripts/kb_audit.py "/path/to/your-kb"

# CI 门禁模式（任意 P0 错误时返回退出码 1）
python scripts/kb_audit.py "/path/to/your-kb" --strict

# 预览可安全自动修复项（不改动文件）
python scripts/kb_audit.py "/path/to/your-kb" --fix-safe --dry-run

# 执行安全自动修复
python scripts/kb_audit.py "/path/to/your-kb" --fix-safe

# 输出 JSON 报告
python scripts/kb_audit.py "/path/to/your-kb" --json
```

#### 检查清单与自动修复边界

| 级别 | 检查项 | `--fix-safe` 行为 |
| :--- | :--- | :--- |
| **P0 错误** | 编码非 UTF-8、未闭合 Frontmatter/代码块、相对断链/断图、Vue 裸标签/`{{}}`、Mermaid v11 节点括号/箭头语法 | 需语义判断，仅报告精确 `file:line`，由人工或 Agent 结合上下文修复 |
| **P0 错误** | Markdown 表格内反引号代码中的未转义 `|`（会炸 VitePress Vue 编译） | **自动转义为 `\|`** |
| **P1 警告** | Shiki 语言别名（`objectivec` / `c++` / `golang` / `shellscript`） | **自动规范为 `objc` / `cpp` / `go` / `bash`** |
| **P1 警告** | 未支持的 Shiki DSL 语言、表格列数错位、未成对反引号、裸 `$token...$token`（如 MIPS `$0-$31`）、根目录未排除噪声目录/草稿 | 报告精确位置与处理建议 |
| **P2 提示** | UTF-8 BOM | **自动移除 BOM** |
| **P2 提示** | 缺少 H1、无语言标注代码块统计、Frontmatter 覆盖率、标题跳级统计 | 汇总统计 |

### 2. `scripts/mermaid_check.mjs` — 真实 Mermaid 11.x 渲染预检与自动修复

> **为什么必须单独预检 Mermaid**：`vitepress-plugin-mermaid` 在 `vitepress build` 阶段只把 Mermaid 源码 URL 编码塞进 Vue 组件，**构建期完全不解析语法**，坏图会直接打包进站点并在浏览器异步渲染时弹出红框或空白。

`mermaid_check.mjs` 直接在 Node.js 中加载 `fde-kb-builder` 同版本 `mermaid`（无需安装 Chrome/Playwright），几秒内用真实语法解析器扫描全库全部图表，并可对 5 类高频坏图执行**修复后二次 `mermaid.parse()` 校验**才落盘：

```bash
# 全库真实 Mermaid 11.x 语法预检（任意坏图返回退出码 1）
node scripts/mermaid_check.mjs "/path/to/your-kb" --strict

# 预览可自动修复的坏图（不改动原文件）
node scripts/mermaid_check.mjs "/path/to/your-kb" --fix-safe --dry-run

# 自动修复并二次验证通过后写回原文件
node scripts/mermaid_check.mjs "/path/to/your-kb" --fix-safe --strict
```

### 3. `scripts/kb_init.py` — 脚手架初始化

```bash
python scripts/kb_init.py "/path/to/your-kb" \
  --id reverse \
  --name "逆向工程与 DPI 流量解析知识库" \
  --short-name "逆向知识库" \
  --version 1.0.0 \
  --icon microscope \
  --accent purple \
  --audience "FDE,逆向分析,DPI研发" \
  --builder-repo lins/fde-kb-builder \
  --write-gitignore \
  --write-ci \
  --dry-run
```

确认预览输出无误后，去掉 `--dry-run` 即可写入文件（默认不覆盖已存在文件，需覆盖可加 `--force`）。

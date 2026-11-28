# fde-kb-builder

面向 FDE 知识库体系的**独立构建与发布工具**（运行于文档作者本机或 CI/CD 流水线），与运行态插件 [`dsh-plugin-fde-kb`](https://github.com/lins/dsh-plugin-fde-kb) 彻底解耦。

内置配套预处理 Skill **`fde-kb-prep`**（位于 [`skills/fde-kb-prep/`](./skills/fde-kb-prep/)），负责在编译前完成 Markdown 语法体检、安全修复、目录噪声隔离与工程脚手架初始化。

---

## 整体链路

```mermaid
flowchart LR
  KB["Markdown 知识库源码<br/>(dpi-kb / reverse-kb / ...)"]
  Prep["fde-kb-prep Skill<br/>体检 · 修复 · 初始化 manifest"]
  Builder["fde-kb-builder<br/>VitePress + Mermaid + RAG 切片"]
  Pack["自包含成品包<br/>dist/pack/ + xxx-kb-vX.Y.Z.tar.gz"]
  Plugin["dsh-plugin-fde-kb<br/>DeepSeek Harness 零依赖插件"]

  KB --> Prep --> Builder --> Pack --> Plugin
```

---

## 环境要求

| 组件 | 要求 | 说明 |
| :--- | :--- | :--- |
| **Node.js** | `>= 20.19.0`（推荐 `22 LTS`） | 运行 VitePress 构建 |
| **包管理器** | `pnpm`（推荐）或 `npm` | 安装 VitePress / Mermaid 构建依赖 |
| **系统 `tar`** | Windows 10/11、macOS、Linux 均自带 | 启用 `--tar` 导出 `.tar.gz` 归档 |
| **Python** | `>= 3.9`（仅标准库，无 pip 依赖） | 运行 `fde-kb-prep` Skill 体检与初始化脚本 |

---

## 快速开始

### 1. 安装构建器依赖

```bash
git clone https://github.com/lins/fde-kb-builder.git
cd fde-kb-builder
pnpm install --frozen-lockfile
# 若未安装 pnpm，也可使用 npm install
```

### 2. 编译并导出知识库成品包

```bash
# 编译并在 <kb-dir>/dist/ 下产出 pack/ 目录与 <id>-kb-v<version>.tar.gz
npm run build -- "/path/to/your-kb" --tar

# 自定义输出目录
npm run build -- "/path/to/your-kb" --out "/path/to/output/pack" --tar

# 仅生成 RAG 索引与清洗后原文（跳过 VitePress 静态站编译，适合快速验证）
npm run build -- "/path/to/your-kb" --index-only
```

### 3. 命令行参数说明

| 参数 | 说明 |
| :--- | :--- |
| `<kb-source-dir>` | 必填，Markdown 知识库根目录（建议包含 `kb.manifest.json`） |
| `--out <pack-dir>` | 可选，成品目录输出路径，默认 `<kb-source-dir>/dist/pack` |
| `--tar` | 可选，额外生成 `<id>-kb-v<version>.tar.gz` 离线分发归档 |
| `--index-only` | 可选，只产出 `kb.manifest.json` 和 `rag/`，跳过 VitePress 编译 |

---

## 标准成品包结构（KB Pack v1）

```text
<pack-dir>/
├── kb.manifest.json       # 元信息（id、名称、版本、描述、图标、色系、篇数、切片数）
├── site/                  # VitePress + Mermaid 编译后的纯静态网站（含本地全文搜索）
└── rag/
    ├── catalog.json       # 章节树、篇数、难度分布、受控标签统计
    ├── chunks.jsonl       # 语义切片索引（供 BM25 + CJK 跨库检索）
    └── docs/              # 清洗后的 Markdown 原文（供 DeepSeek 离线直读）
```

> 产出的 `pack/` 目录或 `.tar.gz` 离线压缩包均为 **100% 自包含**，可直接分发给 FDE 团队，在 DeepSeek Harness 的 **「FDE 知识库」** 插件中一键导入。

---

## 配套预处理 Skill：`fde-kb-prep` 完整用法

详细说明另见 [`skills/fde-kb-prep/README.md`](./skills/fde-kb-prep/README.md) 与 [`skills/fde-kb-prep/SKILL.md`](./skills/fde-kb-prep/SKILL.md)。

### 1. 安装到全局 Agent Skills（支持 Antigravity / Claude Code / Codex 等）

- **macOS / Linux**：
  ```bash
  mkdir -p ~/.agents/skills
  cp -r skills/fde-kb-prep ~/.agents/skills/fde-kb-prep
  ```
- **Windows (PowerShell)**：
  ```powershell
  New-Item -ItemType Directory -Path "$HOME\.agents\skills" -Force | Out-Null
  Copy-Item -Recurse -Force ".\skills\fde-kb-prep" "$HOME\.agents\skills\fde-kb-prep"
  ```

安装后，在**任意新知识库目录**中直接对 Agent 说：
- `用 fde-kb-prep 检查这个知识库有没有语法、断链或 VitePress 兼容问题`
- `用 fde-kb-prep 预处理 /path/to/my-kb，补齐 kb.manifest.json 并导出 .tar.gz`

Agent 会按 6 步 SOP 自动执行：**目录摸底 → 机械自动修 → 语义人工修 → 生成 manifest/CI → 真实 VitePress 零警告验收 → 输出 `.tar.gz` 与 SHA256**。

### 2. 直接在命令行独立运行脚本（无需 Agent 也能用）

#### ① 全量体检与安全自动修复（`kb_audit.py`）

```bash
# 查看结构化 P0 / P1 / P2 体检报告
python skills/fde-kb-prep/scripts/kb_audit.py "/path/to/your-kb"

# CI 严格门禁模式（存在任意 P0 错误则退出码为 1）
python skills/fde-kb-prep/scripts/kb_audit.py "/path/to/your-kb" --strict

# 预览可自动无损修复的项目（UTF-8 BOM、表格代码内未转义 |、Shiki 语言别名）
python skills/fde-kb-prep/scripts/kb_audit.py "/path/to/your-kb" --fix-safe --dry-run

# 执行安全自动修复
python skills/fde-kb-prep/scripts/kb_audit.py "/path/to/your-kb" --fix-safe

# 输出机器可读 JSON（方便接入外部流水线）
python skills/fde-kb-prep/scripts/kb_audit.py "/path/to/your-kb" --json
```

#### ② 一键初始化脚手架（`kb_init.py`）

自动扫描章节数、文档数、非章节噪声目录和根目录草稿，生成 `kb.manifest.json`、`.gitignore` 与 GitHub Actions 自动发包流水线：

```bash
# 先预览生成内容（不写入文件）
python skills/fde-kb-prep/scripts/kb_init.py "/path/to/your-kb" \
  --id ops \
  --name "FDE 运维排障知识库" \
  --short-name "运维知识库" \
  --icon book \
  --accent green \
  --write-gitignore \
  --write-ci \
  --dry-run

# 确认无误后正式写入（去掉 --dry-run）
python skills/fde-kb-prep/scripts/kb_init.py "/path/to/your-kb" \
  --id ops \
  --name "FDE 运维排障知识库" \
  --short-name "运维知识库" \
  --icon book \
  --accent green \
  --write-gitignore \
  --write-ci
```

支持的可视化字段：
- `--icon`：`book` | `network` | `microscope`
- `--accent`：`blue` | `purple` | `green` | `amber` | `rose` | `teal`

---

## 接入知识库仓库的 GitHub Actions 自动发布

在知识库仓库（如 `dpi-kb`、`reverse-kb`）中放入 `kb_init.py --write-ci` 生成的 `.github/workflows/ci-release.yml` 后，推送 `v*` 标签即可自动编译并发布 GitHub Release：

```bash
git tag -a v1.0.0 -m "Release v1.0.0"
git push origin v1.0.0
```

> **私有仓库跨仓拉取说明**：若 `lins/fde-kb-builder` 保持 Private，请在知识库仓库的 `Settings → Secrets and variables → Actions` 中添加一个对 `lins/fde-kb-builder` 具备 `Contents: Read-only` 权限的 PAT，命名为 **`BUILDER_TOKEN`**；或将 `fde-kb-builder` 设为 Public（不含业务数据）即可免配 Secret。

---

## 相关项目

| 仓库 | 定位 |
| :--- | :--- |
| [`lins/dsh-plugin-fde-kb`](https://github.com/lins/dsh-plugin-fde-kb) | DeepSeek Harness 零依赖多知识库运行态插件 |
| [`lins/dpi-kb`](https://github.com/lins/dpi-kb) | DPI 深度包检测 FDE 知识库（17 章 229 篇） |
| [`lins/reverse-kb`](https://github.com/lins/reverse-kb) | 逆向工程与 DPI 流量解析知识库（10 章 114 篇） |

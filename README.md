# fde-kb-builder

面向 FDE 知识库体系的**独立构建与发布工具**（**CLI / CI + DeepSeek Harness 插件双形态**），与运行态阅读插件 [`dsh-plugin-fde-kb`](https://github.com/lins/dsh-plugin-fde-kb) 彻底解耦。

- **作为 DeepSeek Harness 插件**：在左侧边栏提供 **「KB 构建器」** 可视化工作台，并向 DeepSeek 注册 4 个构建工具（`fde_kb_builder_inspect` / `audit` / `init` / `build`），支持纯 Node 预检修复（Windows 免 Python）、实时 SSE 日志、UTF-8 PAX `.tar.gz` 打包及**一键自动导入本机「FDE 知识库」**。
- **作为 CLI / CI 工具**：在作者机或 GitHub Actions 中命令行构建自包含成品包。
- **内置预处理 Skill `fde-kb-prep`**（位于 [`skills/fde-kb-prep/`](./skills/fde-kb-prep/)）：供 Antigravity / Claude Code / Codex 等 Agent 执行 6 步标准化体检、修复与发包。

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

### 方式一：作为 DeepSeek Harness 插件安装（推荐作者使用）

> 插件模式内置纯 Node.js 体检/初始化/构建引擎与实时 Web 工作台，**无需安装 Python**，编译后可直接一键导入本机 `dsh-plugin-fde-kb`。

```bash
# 本地开发/作者机安装（以当前仓库路径安装到 DSH）
git clone https://github.com/lins/fde-kb-builder.git
cd fde-kb-builder
pnpm install --frozen-lockfile
dsh plugin install /path/to/fde-kb-builder
```

安装重启 DSH 后：
- **可视化界面**：点击左侧边栏 **「KB 构建器」** → 粘贴本地 Markdown 目录 → 扫描体检/一键修复 → 编辑 `kb.manifest.json` → 一键编译打包并自动导入 **「FDE 知识库」**。
- **对话驱动**：直接在对话框对 DeepSeek 说：*「帮我把 `/path/to/我的知识库` 体检修复、编译并导入 FDE 知识库」*。

### 方式二：命令行 / CI 构建

#### 1. 安装构建器依赖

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
| `--encrypt --encrypt-pub <issuer-public.json>` | 可选，使用公开加密公钥额外生成单文件 AES-256-GCM 密文包 `<id>-kb-v<version>.fkb`（任意作者可用，无需管理员私钥） |
| `--epoch <N>` | 可选，密钥代数（默认 `1`），应急轮换时递增可阻断旧 `.lic` 打开新版 `.fkb` |
| `--index-only` | 可选，只产出 `kb.manifest.json` 和 `rag/`，跳过 VitePress 编译 |

---

## 离线加密打包（`.fkb`）与 PKI 权限分离（`.lic`）

采用标准 PKI 角色分离，**人人都可以装 `fde-kb-builder` 打加密包，但只有持有主私钥的管理员才能签发 `.lic`**：

1. **管理员初始化一次密钥**（主私钥 `issuer-master.key.json` 仅存管理员本机，绝勿入库/外传）：
   ```bash
   node bin/fde-kb-license.mjs init --out-dir ./my-issuer-keys --name "FDE Team"
   ```
   将生成的公开文件 **`issuer-public.json`** 分发给所有 KB 作者（并在 `dsh-plugin-fde-kb` 中用于构建团队分发版插件）。
2. **任意 KB 作者打包加密 `.fkb`**（在 DSH「KB 构建器」点右上角 **🔐 加密与授权** 粘贴 `issuer-public.json`，或用命令行）：
   ```bash
   npm run build -- "/path/to/your-kb" --encrypt --encrypt-pub /path/to/issuer-public.json
   # 或直接对已有成品目录加密：
   node bin/fde-kb-license.mjs encrypt /path/to/dist/pack --pub /path/to/issuer-public.json
   ```
3. **管理员为 FDE 机器签发一机一证 `.lic`**（支持在构建器 UI 可视化签发，或 CLI）：
   ```bash
   node bin/fde-kb-license.mjs sign \
     --master ./my-issuer-keys/issuer-master.key.json \
     --user "张三(FDE012)" \
     --machine "FDE-XXXX-XXXX-XXXX-XXXX" \
     --kbs "*" --days 90
   ```
   > 1 台设备只需 1 个 `.lic`：后续升级知识库版本或由其他作者新增知识库（`--kbs "*"`）均**无需重签 `.lic`**。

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

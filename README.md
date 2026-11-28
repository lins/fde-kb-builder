# fde-kb-builder

FDE 知识库**独立构建与发布工具**（运行于文档作者本机或公司 CI/CD 流水线，与消费端插件 `dsh-plugin-fde-kb` 彻底解耦）。

## 用法

```bash
# 编译并生成自包含成品目录 + .tar.gz 离线发布包
npm run build -- "D:\WorkSpace\DPI" --tar

# 指定自定义输出目录
npm run build -- "D:\WorkSpace\ReverseKB" --out "D:\Releases\reverse-kb" --tar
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

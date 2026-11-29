# VitePress, Vue SFC, Mermaid & Shiki Pitfalls

Common Markdown issues that render fine in plain editors (Typora/Obsidian/GitHub)
but break or warn during `fde-kb-builder` (VitePress 1.6 + Mermaid 11 + Shiki) builds.

## 1. Unescaped `|` Inside Inline Code in Markdown Tables (P0)

- **Symptom**: Vue SFC compiler error (`Element is missing end tag` or `Invalid end tag`) on a table line containing `` `cmd <pid> | grep foo` ``.
- **Cause**: `markdown-it` splits Markdown table cells on unescaped `|` *before* parsing backtick code spans, breaking the inline code span and exposing `<pid>` as raw HTML to Vue.
- **Fix**: Escape pipes inside inline code within table rows as `\|`, e.g. `` `cmd <pid> \| grep foo` ``. (`kb_audit.py --fix-safe` fixes this automatically, and `fde-kb-builder` also has a defensive sanitizer.)

## 2. Raw `<Tag>` and `{{ ... }}` Outside Code (P0)

- **Symptom**: VitePress fails with Vue template parse error or silently swallows text inside `<...>`.
- **Cause**: VitePress compiles every Markdown page into a Vue SFC. Non-HTML angle brackets (`<IP>`, `<username>`, `<0x12>`) or double braces (`{{payload}}`) outside backticks/fences are interpreted as Vue components or mustache interpolation.
- **Fix**: Wrap placeholders in backticks (`` `<IP>` ``, `` `{{payload}}` ``).

## 3. Indented Code Fences in Lists

- **Symptom**: A code block nested inside a numbered/bullet list (`   ```python`) may confuse naive line-start `^``` ` parsers.
- **Status**: `fde-kb-builder >= 0.1.1` supports indented fences (`^\s*(`{3,}|~{3,})`). Still verify closing fence indentation matches the opening fence.

## 4. Shiki Unsupported Language Identifiers (P1)

- **Symptom**: Build log spams `The language '...' is not loaded, falling back to 'txt' for syntax highlighting.`
- **Fix**:
  - Use Shiki canonical names: `objc` (not `objectivec`), `cpp` (not `c++`), `go` (not `golang`), `bash` (not `shellscript`).
  - `fde-kb-builder >= 0.1.1` automatically falls back `suricata`, `snort`, `cisco`, `huawei`, `h3c`, `bpf`, `wireshark`, `pcap`, `yara`, `zeek`, `protobuf`, `gdb`, `lldb`, `smali` to `text`. For any other custom DSL, label as `text` or add it to `fde-kb-builder`.

## 5. Mermaid v11 Strict Runtime Parsing (P0 — NOT Caught by `vitepress build`!)

- **Why build passes yet browser fails**: `vitepress-plugin-mermaid` compiles Mermaid blocks into `<Mermaid graph="...">` strings and parses them asynchronously in the browser via Mermaid 11.x (`mermaid.draw()`). Always run `scripts/mermaid_check.mjs --strict` (also enforced automatically inside `fde-kb-builder >= 0.2.0`).
- **The 5 real-world Mermaid 11 failure classes**:
  1. **Unquoted `subgraph` titles with CJK/ASCII punctuation** (`（）`, `()`, `：`, `·`, `、`, `/`):
     - Bad: `subgraph 数据面服务（高性能要求）`
     - Good: `subgraph "数据面服务（高性能要求）"`
     *(Note: CJK parens `（）` are valid inside regular node labels like `{类型（G-PDU）?}`, ONLY illegal in unquoted `subgraph` titles!)*
  2. **Diamond `{...}` or box `[...]` node labels with ASCII `()`**:
     - Bad: `MTCheck{Message Type == 0xFF (G-PDU)?}`
     - Good: `MTCheck{"Message Type == 0xFF (G-PDU)?"}`
  3. **Node labels containing bare pipe `|`**:
     - Bad: `Flags{E | S | PN 位是否置 1?}`
     - Good: `Flags{"E | S | PN 位是否置 1?"}`
  4. **Edge labels `|...|` containing `()` or `{}`**:
     - Bad: `A -->|到达链尾 (0x00)| B` or `A -->|/c/{id}/o| B`
     - Good: `A -->|"到达链尾 (0x00)"| B` and `A -->|"/c/{id}/o"| B`
  5. **Inner English double quotes inside labels, or missing `style` keyword**:
     - Bad: `A[检查<br/>"状态"]` / `T2 fill:#f3e5f5,stroke:#7b1fa2`
     - Good: `A["检查<br/>'状态'"]` / `style T2 fill:#f3e5f5,stroke:#7b1fa2`

## 6. Paired `$...$` in Prose or Tables (P1)

- **Symptom**: MIPS registers (`$0-$31`, `$a0-$a3`, `$sp ($29)`) or prices (`$100 ... $200`) render as garbled KaTeX math in math-enabled renderers.
- **Fix**: Wrap register/shell variables in inline code backticks (`` `$0-$31` ``).

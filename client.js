/**
 * fde-kb-builder — DeepSeek Harness Browser Half (Pure Runtime, Zero Build Deps).
 *
 * Visual KB Authoring Workbench:
 *  - Scan local Markdown KB directory (auto-strips Windows quotes + recent project chips)
 *  - Run pure-Node Markdown / Link / Vue / Shiki / Mermaid 11 audit & one-click safe auto-fix
 *  - Visually configure & save kb.manifest.json (nested or flat KB layout)
 *  - Compile VitePress + RAG + UTF-8 PAX .tar.gz in background child process with live SSE logs
 *  - One-click auto-import into local "FDE 知识库" plugin and jump straight to preview
 */
window.__ModuleLoader__.load({
  id: "fde-kb-builder",
  factory: (require) => {
    const React = require("react");
    const { useState, useEffect, useRef, useCallback, createElement: h } = React;

    const PLUGIN_ID = "fde-kb-builder";
    const PANEL_ID = "fde-kb-builder";
    const NS = "fde-kb-builder";

    const ZH_DICT = { panel: "KB 构建器" };
    const EN_DICT = { panel: "KB Builder" };

    const CSS = `
.fkb-b-root {
  height: 100%;
  width: 100%;
  display: flex;
  flex-direction: column;
  background: var(--bg-primary, #ffffff);
  color: var(--text-primary, #111827);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  overflow: hidden;
}
.dark .fkb-b-root, [data-theme="dark"] .fkb-b-root {
  background: var(--bg-primary, #111318);
  color: var(--text-primary, #f3f4f6);
}
.fkb-b-scroll { flex: 1; overflow-y: auto; padding: 26px 32px 48px; }
.fkb-b-wrap { max-width: 1120px; margin: 0 auto; display: flex; flex-direction: column; gap: 18px; }
.fkb-b-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.fkb-b-title { font-size: 21px; font-weight: 650; margin: 0; display: flex; align-items: center; gap: 10px; }
.fkb-b-sub { font-size: 13px; color: var(--text-secondary, #6b7280); margin-top: 3px; }
.fkb-b-badge {
  font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px;
  background: rgba(37, 99, 235, 0.1); color: #2563eb;
}
.dark .fkb-b-badge { background: rgba(59, 130, 246, 0.2); color: #93c5fd; }
.fkb-b-card {
  border: 1px solid var(--border-color, #e5e7eb);
  border-radius: 14px;
  background: var(--bg-secondary, #ffffff);
  padding: 18px 20px;
}
.dark .fkb-b-card, [data-theme="dark"] .fkb-b-card {
  border-color: #262b36;
  background: #171a22;
}
.fkb-b-card-head {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  margin-bottom: 14px; flex-wrap: wrap;
}
.fkb-b-card-title { font-size: 14.5px; font-weight: 650; margin: 0; display: flex; align-items: center; gap: 8px; }
.fkb-b-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.fkb-b-input, .fkb-b-select, .fkb-b-textarea {
  height: 36px; padding: 0 12px; border-radius: 9px;
  border: 1px solid var(--border-color, #d1d5db);
  background: var(--bg-primary, #ffffff); color: var(--text-primary, #111827);
  font-size: 13px; outline: none; box-sizing: border-box;
}
.fkb-b-textarea { height: auto; padding: 8px 12px; min-height: 64px; font-family: inherit; resize: vertical; }
.dark .fkb-b-input, .dark .fkb-b-select, .dark .fkb-b-textarea,
[data-theme="dark"] .fkb-b-input, [data-theme="dark"] .fkb-b-select, [data-theme="dark"] .fkb-b-textarea {
  border-color: #303746; background: #11141b; color: #f3f4f6;
}
.fkb-b-input:focus, .fkb-b-select:focus, .fkb-b-textarea:focus { border-color: #2563eb; }
.fkb-b-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  height: 34px; padding: 0 14px; border-radius: 9px; border: 1px solid var(--border-color, #d1d5db);
  background: var(--bg-primary, #ffffff); color: var(--text-primary, #374151);
  font-size: 13px; font-weight: 500; cursor: pointer; transition: all 0.15s;
}
.dark .fkb-b-btn, [data-theme="dark"] .fkb-b-btn {
  border-color: #303746; background: #1c202b; color: #e5e7eb;
}
.fkb-b-btn:hover:not(:disabled) { border-color: #60a5fa; color: #2563eb; }
.fkb-b-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.fkb-b-btn-primary {
  background: #2563eb; border-color: #2563eb; color: #ffffff;
}
.fkb-b-btn-primary:hover:not(:disabled) { background: #1d4ed8; border-color: #1d4ed8; color: #ffffff; }
.fkb-b-btn-danger { border-color: #fca5a5; color: #dc2626; }
.fkb-b-btn-danger:hover:not(:disabled) { background: #fef2f2; color: #b91c1c; }
.fkb-b-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.fkb-b-chip {
  font-size: 12px; padding: 4px 10px; border-radius: 999px;
  border: 1px solid var(--border-color, #e5e7eb);
  background: var(--bg-primary, #f9fafb); color: var(--text-secondary, #4b5563);
  cursor: pointer; transition: all 0.15s;
}
.dark .fkb-b-chip { border-color: #2b3140; background: #12151d; color: #9ca3af; }
.fkb-b-chip:hover { border-color: #60a5fa; color: #2563eb; }
.fkb-b-grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
@media (max-width: 860px) { .fkb-b-grid2 { grid-template-columns: 1fr; } }
.fkb-b-form { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 12px; }
.fkb-b-field { display: flex; flex-direction: column; gap: 4px; }
.fkb-b-field.full { grid-column: 1 / -1; }
.fkb-b-label { font-size: 12px; font-weight: 500; color: var(--text-secondary, #6b7280); }
.fkb-b-stat-row { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 12px; }
.fkb-b-stat {
  padding: 6px 11px; border-radius: 9px; font-size: 12.5px; font-weight: 550;
  background: var(--bg-primary, #f3f4f6); color: var(--text-primary, #1f2937);
}
.dark .fkb-b-stat { background: #11141c; color: #e5e7eb; }
.fkb-b-stat.ok { background: #dcfce7; color: #15803d; }
.fkb-b-stat.err { background: #fee2e2; color: #b91c1c; }
.fkb-b-stat.warn { background: #fef3c7; color: #b45309; }
.fkb-b-findings {
  max-height: 220px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px;
  font-size: 12px; margin-top: 8px;
}
.fkb-b-finding {
  padding: 7px 10px; border-radius: 8px; background: var(--bg-primary, #f9fafb);
  border: 1px solid var(--border-color, #e5e7eb);
}
.dark .fkb-b-finding { background: #11141c; border-color: #252a35; }
.fkb-b-log {
  background: #0f172a; color: #e2e8f0; border-radius: 10px; padding: 12px 14px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px; line-height: 1.55; max-height: 260px; overflow-y: auto;
  white-space: pre-wrap; word-break: break-word;
}
.fkb-b-log-err { color: #fca5a5; }
.fkb-b-notice {
  padding: 10px 14px; border-radius: 10px; font-size: 13px;
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
}
.fkb-b-notice.err { background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; }
.fkb-b-notice.ok { background: #f0fdf4; color: #166534; border: 1px solid #bbf7d0; }
.dark .fkb-b-notice.err { background: rgba(220, 38, 38, 0.14); color: #fca5a5; border-color: rgba(248, 113, 113, 0.3); }
.dark .fkb-b-notice.ok { background: rgba(22, 163, 74, 0.14); color: #86efac; border-color: rgba(74, 222, 128, 0.3); }
.fkb-b-check { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; cursor: pointer; user-select: none; }
.fkb-b-kv { font-size: 12.5px; display: grid; grid-template-columns: 96px 1fr; gap: 6px 10px; margin-top: 8px; }
.fkb-b-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; word-break: break-all; }
.fkb-b-mask { position: fixed; inset: 0; z-index: 9999; background: rgba(15, 23, 42, 0.55); display: flex; align-items: center; justify-content: center; padding: 20px; }
.fkb-b-modal { width: 580px; max-width: 100%; max-height: 88vh; overflow-y: auto; background: var(--bg-primary, #fff); color: var(--text-primary, #111827); border: 1px solid var(--border-color, #e5e7eb); border-radius: 14px; padding: 20px 22px; box-shadow: 0 24px 60px rgba(0,0,0,0.28); }
.dark .fkb-b-modal { background: var(--bg-secondary, #1a1d24); border-color: rgba(255,255,255,0.12); color: #f3f4f6; }
.fkb-b-tabs { display: flex; gap: 6px; margin: 12px 0 14px; border-bottom: 1px solid var(--border-color, #e5e7eb); padding-bottom: 8px; }
.fkb-b-tab { border: 1px solid transparent; background: transparent; color: var(--text-secondary, #6b7280); padding: 6px 12px; border-radius: 8px; font-size: 13px; cursor: pointer; font-weight: 500; }
.fkb-b-tab.active { background: #eff6ff; color: #1d4ed8; border-color: #bfdbfe; }
.dark .fkb-b-tab.active { background: rgba(37, 99, 235, 0.22); color: #93c5fd; border-color: rgba(147, 197, 253, 0.3); }
`;

    function injectStyles(id, css) {
      if (typeof document === "undefined") return () => {};
      let el = document.getElementById(id);
      if (!el) {
        el = document.createElement("style");
        el.id = id;
        document.head.appendChild(el);
      }
      el.textContent = css;
      return () => el?.remove();
    }

    function apiUrl(subPath) {
      return `fde-kb-builder${subPath}`;
    }

    async function apiJson(subPath, body, method) {
      const init = {
        method: method || (body !== undefined ? "POST" : "GET"),
        cache: "no-store",
        headers: {},
      };
      if (body !== undefined) {
        init.headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(body);
      }
      const res = await fetch(apiUrl(subPath), init);
      const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || `请求失败 (${res.status})`);
      }
      return data;
    }

    function formatBytes(n) {
      if (!n) return "-";
      if (n < 1024) return `${n} B`;
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
      return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    }

    function createBus() {
      const listeners = new Set();
      return {
        emit: (evt) => listeners.forEach((fn) => fn(evt)),
        subscribe: (fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
      };
    }

    function SidebarEntry({ size = 16 }) {
      return h(
        "svg",
        {
          width: size,
          height: size,
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.8,
          strokeLinecap: "round",
          strokeLinejoin: "round",
        },
        h("path", { d: "M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z" }),
        h("path", { d: "M12 12 4 7.5" }),
        h("path", { d: "M12 12l8-4.5" }),
        h("path", { d: "M12 12v9" })
      );
    }

    function downloadTextFile(filename, text) {
      const blob = new Blob([text], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function CryptoLicenseModal({ cryptoStatus, onClose, onUpdated, copyText }) {
      const [tab, setTab] = useState(cryptoStatus?.hasMasterKey ? "admin" : "author");
      const [pubInput, setPubInput] = useState("");
      const [issuerName, setIssuerName] = useState("FDE Team");
      const [masterPath, setMasterPath] = useState("");
      const [licUser, setLicUser] = useState("");
      const [licOrg, setLicOrg] = useState("");
      const [licMachine, setLicMachine] = useState("");
      const [licKbs, setLicKbs] = useState("*");
      const [licDays, setLicDays] = useState("90");
      const [licEpoch, setLicEpoch] = useState("1");
      const [issued, setIssued] = useState(null);
      const [busy, setBusy] = useState(false);
      const [msg, setMsg] = useState("");
      const [err, setErr] = useState("");

      const savePub = async () => {
        setBusy(true);
        setErr("");
        setMsg("");
        try {
          const res = await apiJson("/api/crypto/set-pub", { publicKey: pubInput });
          onUpdated(res.crypto);
          setPubInput("");
          setMsg(`已保存公开加密公钥（keyId=${res.crypto.encryptPubKeyId}），现在可以勾选「加密导出 .fkb」`);
        } catch (e) {
          setErr(e.message);
        } finally {
          setBusy(false);
        }
      };

      const initMaster = async () => {
        setBusy(true);
        setErr("");
        setMsg("");
        try {
          const res = await apiJson("/api/crypto/init-master", { issuerName });
          onUpdated(res.status);
          setMsg(`管理员主私钥已生成并保存在本机：${res.masterKeyPath}（请妥善离线备份，绝勿外传）`);
        } catch (e) {
          setErr(e.message);
        } finally {
          setBusy(false);
        }
      };

      const loadMaster = async () => {
        setBusy(true);
        setErr("");
        setMsg("");
        try {
          const res = await apiJson("/api/crypto/load-master", { masterKeyPath: masterPath });
          onUpdated(res.crypto);
          setMasterPath("");
          setMsg(`已加载管理员主私钥（keyId=${res.crypto.masterInfo?.keyId}）`);
        } catch (e) {
          setErr(e.message);
        } finally {
          setBusy(false);
        }
      };

      const doSign = async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr("");
        setMsg("");
        setIssued(null);
        try {
          const res = await apiJson("/api/crypto/sign-license", {
            user: licUser,
            org: licOrg,
            machineCode: licMachine,
            kbs: licKbs,
            days: Number(licDays) || 90,
            epoch: Number(licEpoch) || 1,
          });
          setIssued(res);
          setMsg(`已签发离线授权并保存至 ${res.filePath}`);
        } catch (error) {
          setErr(error.message);
        } finally {
          setBusy(false);
        }
      };

      return h(
        "div",
        { className: "fkb-b-mask", onClick: onClose },
        h(
          "div",
          { className: "fkb-b-modal", onClick: (e) => e.stopPropagation() },
          h(
            "div",
            { className: "fkb-b-row", style: { justifyContent: "space-between" } },
            h("h3", { style: { margin: 0, fontSize: 16.5 } }, "🔐 加密打包（.fkb）与离线授权（.lic）"),
            h("button", { className: "fkb-b-btn", style: { height: 28, fontSize: 12 }, onClick: onClose }, "关闭")
          ),
          h(
            "div",
            { className: "fkb-b-tabs" },
            h(
              "button",
              { className: `fkb-b-tab${tab === "author" ? " active" : ""}`, onClick: () => { setTab("author"); setErr(""); } },
              "1. 作者加密公钥（所有人可用）"
            ),
            h(
              "button",
              { className: `fkb-b-tab${tab === "admin" ? " active" : ""}`, onClick: () => { setTab("admin"); setErr(""); } },
              "2. 管理员签发 .lic（仅持有主私钥）"
            )
          ),
          err && h("div", { className: "fkb-b-notice err", style: { marginBottom: 10 } }, err),
          msg && h("div", { className: "fkb-b-notice ok", style: { marginBottom: 10 } }, msg),

          tab === "author"
            ? h(
                "div",
                null,
                h(
                  "p",
                  { style: { fontSize: 12.5, color: "#6b7280", margin: "0 0 10px", lineHeight: 1.55 } },
                  "任意知识库作者只需配置管理员公开的加密公钥（issuer-public.json 或 RSA PEM），即可把知识库编译为 AES-256-GCM 单文件密文包（.fkb）。作者不持有私钥，无法签发 .lic 也无法解密他人密文包。"
                ),
                h(
                  "div",
                  { className: "fkb-b-stat-row" },
                  h(
                    "span",
                    { className: `fkb-b-stat ${cryptoStatus?.hasEncryptPub ? "ok" : "warn"}` },
                    cryptoStatus?.hasEncryptPub
                      ? `已配置加密公钥 · keyId: ${cryptoStatus.encryptPubKeyId}`
                      : "尚未配置加密公钥"
                  )
                ),
                h(
                  "div",
                  { className: "fkb-b-field", style: { marginBottom: 10 } },
                  h("label", { className: "fkb-b-label" }, "粘贴 issuer-public.json 内容 / RSA 公钥 PEM / 或本地文件路径"),
                  h("textarea", {
                    className: "fkb-b-textarea fkb-b-mono",
                    style: { minHeight: 110 },
                    placeholder: "粘贴管理员分发的 issuer-public.json 全文，或粘贴本地文件路径",
                    value: pubInput,
                    onChange: (e) => setPubInput(e.target.value),
                  })
                ),
                h(
                  "div",
                  { className: "fkb-b-row", style: { justifyContent: "flex-end" } },
                  h(
                    "button",
                    { className: "fkb-b-btn fkb-b-btn-primary", disabled: busy || !pubInput.trim(), onClick: savePub },
                    busy ? "保存中..." : "保存加密公钥"
                  )
                )
              )
            : h(
                "div",
                null,
                !cryptoStatus?.hasMasterKey
                  ? h(
                      "div",
                      null,
                      h(
                        "p",
                        { style: { fontSize: 12.5, color: "#6b7280", margin: "0 0 12px", lineHeight: 1.55 } },
                        "本机尚未加载管理员主私钥（issuer-master.key.json）。仅由管理员在本机初始化一次主私钥并妥善离线保管，普通作者无需此步骤。"
                      ),
                      h(
                        "div",
                        { className: "fkb-b-card", style: { marginBottom: 12, padding: 14 } },
                        h("div", { style: { fontWeight: 600, fontSize: 13.5, marginBottom: 8 } }, "方式 A：首次初始化全新管理员主私钥"),
                        h(
                          "div",
                          { className: "fkb-b-row" },
                          h("input", {
                            className: "fkb-b-input",
                            style: { flex: 1 },
                            placeholder: "签发机构名称（如 FDE Team）",
                            value: issuerName,
                            onChange: (e) => setIssuerName(e.target.value),
                          }),
                          h(
                            "button",
                            { className: "fkb-b-btn fkb-b-btn-primary", disabled: busy, onClick: initMaster },
                            "生成主私钥"
                          )
                        )
                      ),
                      h(
                        "div",
                        { className: "fkb-b-card", style: { marginBottom: 0, padding: 14 } },
                        h("div", { style: { fontWeight: 600, fontSize: 13.5, marginBottom: 8 } }, "方式 B：加载本机已有的 issuer-master.key.json"),
                        h(
                          "div",
                          { className: "fkb-b-row" },
                          h("input", {
                            className: "fkb-b-input",
                            style: { flex: 1 },
                            placeholder: "粘贴本地 issuer-master.key.json 路径",
                            value: masterPath,
                            onChange: (e) => setMasterPath(e.target.value),
                          }),
                          h(
                            "button",
                            { className: "fkb-b-btn", disabled: busy || !masterPath.trim(), onClick: loadMaster },
                            "加载主私钥"
                          )
                        )
                      )
                    )
                  : h(
                      "div",
                      null,
                      h(
                        "div",
                        { className: "fkb-b-stat-row" },
                        h("span", { className: "fkb-b-stat ok" }, `管理员主私钥已就绪 · ${cryptoStatus.masterInfo.issuerName}`),
                        h("span", { className: "fkb-b-stat fkb-b-mono" }, `keyId: ${cryptoStatus.masterInfo.keyId}`),
                        cryptoStatus.publicBundle &&
                          h(
                            "button",
                            {
                              className: "fkb-b-chip",
                              onClick: () =>
                                downloadTextFile("issuer-public.json", JSON.stringify(cryptoStatus.publicBundle, null, 2)),
                            },
                            "下载公开公钥 (发给作者/打分发版)"
                          ),
                        cryptoStatus.publicBundle &&
                          h(
                            "button",
                            {
                              className: "fkb-b-chip",
                              onClick: () =>
                                copyText(JSON.stringify(cryptoStatus.publicBundle, null, 2), "公开公钥 JSON"),
                            },
                            "复制公钥 JSON"
                          )
                      ),
                      h(
                        "form",
                        { onSubmit: doSign, className: "fkb-b-form", style: { marginTop: 10 } },
                        h(
                          "div",
                          { className: "fkb-b-field" },
                          h("label", { className: "fkb-b-label" }, "使用人姓名/工号（显示于动态水印）*"),
                          h("input", {
                            className: "fkb-b-input",
                            required: true,
                            placeholder: "如：张三(FDE012)",
                            value: licUser,
                            onChange: (e) => setLicUser(e.target.value),
                          })
                        ),
                        h(
                          "div",
                          { className: "fkb-b-field" },
                          h("label", { className: "fkb-b-label" }, "部门/团队（可选）"),
                          h("input", {
                            className: "fkb-b-input",
                            placeholder: "如：华东交付组",
                            value: licOrg,
                            onChange: (e) => setLicOrg(e.target.value),
                          })
                        ),
                        h(
                          "div",
                          { className: "fkb-b-field full" },
                          h("label", { className: "fkb-b-label" }, "FDE 目标设备码（从阅读插件复制）*"),
                          h("input", {
                            className: "fkb-b-input fkb-b-mono",
                            required: true,
                            placeholder: "FDE-XXXX-XXXX-XXXX-XXXX",
                            value: licMachine,
                            onChange: (e) => setLicMachine(e.target.value),
                          })
                        ),
                        h(
                          "div",
                          { className: "fkb-b-field" },
                          h("label", { className: "fkb-b-label" }, "授权知识库（* 通配全部，或逗号分隔 ID）"),
                          h("input", {
                            className: "fkb-b-input fkb-b-mono",
                            value: licKbs,
                            onChange: (e) => setLicKbs(e.target.value),
                          })
                        ),
                        h(
                          "div",
                          { className: "fkb-b-field" },
                          h("label", { className: "fkb-b-label" }, "有效期（天） / 密钥代数 Epoch"),
                          h(
                            "div",
                            { className: "fkb-b-row" },
                            h("input", {
                              className: "fkb-b-input",
                              type: "number",
                              min: 1,
                              max: 3650,
                              style: { width: 96 },
                              value: licDays,
                              onChange: (e) => setLicDays(e.target.value),
                            }),
                            h("input", {
                              className: "fkb-b-input",
                              type: "number",
                              min: 1,
                              style: { width: 76 },
                              value: licEpoch,
                              onChange: (e) => setLicEpoch(e.target.value),
                              title: "密钥代数 Epoch（默认 1，应急轮换时递增）",
                            })
                          )
                        ),
                        h(
                          "div",
                          { className: "fkb-b-field full", style: { alignItems: "flex-end" } },
                          h(
                            "button",
                            { type: "submit", className: "fkb-b-btn fkb-b-btn-primary", disabled: busy },
                            busy ? "签发中..." : "签发离线 .lic 授权文件"
                          )
                        )
                      ),
                      issued &&
                        h(
                          "div",
                          { className: "fkb-b-card", style: { marginTop: 12, marginBottom: 0, padding: 12 } },
                          h(
                            "div",
                            { className: "fkb-b-row", style: { justifyContent: "space-between", marginBottom: 6 } },
                            h("strong", { style: { fontSize: 13 } }, `已签发：${issued.fileName}`),
                            h(
                              "button",
                              {
                                className: "fkb-b-btn fkb-b-btn-primary",
                                style: { height: 28, fontSize: 12 },
                                onClick: () =>
                                  downloadTextFile(issued.fileName, JSON.stringify(issued.license, null, 2)),
                              },
                              "下载 .lic 文件"
                            )
                          ),
                          h("div", { className: "fkb-b-mono", style: { fontSize: 11.5, color: "#6b7280" } }, `本地路径：${issued.filePath}`),
                          h(
                            "div",
                            { style: { fontSize: 12, color: "#6b7280", marginTop: 4 } },
                            `有效期至 ${issued.summary.expiresAt?.slice(0, 10)} · 授权库：${(issued.summary.kbs || []).join(", ")}`
                          )
                        )
                    )
              )
        )
      );
    }

    function BuilderPage({ ctx, bus }) {
      const [status, setStatus] = useState(null);
      const [sourceDir, setSourceDir] = useState("");
      const [info, setInfo] = useState(null);
      const [audit, setAudit] = useState(null);
      const [form, setForm] = useState({
        id: "",
        name: "",
        shortName: "",
        version: "1.0.0",
        description: "",
        icon: "book",
        accent: "blue",
        excludeText: "",
        writeGitignore: true,
      });
      const [createTar, setCreateTar] = useState(true);
      const [encryptFkb, setEncryptFkb] = useState(false);
      const [encryptEpoch, setEncryptEpoch] = useState("1");
      const [showCryptoModal, setShowCryptoModal] = useState(false);
      const [autoImport, setAutoImport] = useState(true);
      const [indexOnly, setIndexOnly] = useState(false);
      const [job, setJob] = useState(null);
      const [busy, setBusy] = useState("");
      const [err, setErr] = useState("");
      const [toast, setToast] = useState("");
      const logRef = useRef(null);

      const loadStatus = useCallback(async () => {
        try {
          const data = await apiJson("/api/status");
          setStatus(data);
          if (data.activeJob) setJob(data.activeJob);
          else if (!job && data.recentJobs?.length) setJob(data.recentJobs[0]);
          if (data.hasFdeKbInstalled === false) setAutoImport(false);
        } catch (e) {
          setErr(e.message);
        }
      }, []);

      useEffect(() => {
        loadStatus();
      }, [loadStatus]);

      useEffect(() => {
        return bus.subscribe((evt) => {
          if (evt.type === "job:update" && evt.job) {
            setJob(evt.job);
            if (evt.job.status !== "running") loadStatus();
          } else if (evt.type === "job:log" && evt.entry) {
            setJob((prev) => {
              if (!prev || prev.id !== evt.jobId) return prev;
              const logs = [...(prev.logs || []), evt.entry].slice(-500);
              return { ...prev, logs };
            });
          }
        });
      }, [bus, loadStatus]);

      useEffect(() => {
        if (logRef.current) {
          logRef.current.scrollTop = logRef.current.scrollHeight;
        }
      }, [job?.logs?.length]);

      const populateFormFromManifest = (m) => {
        if (!m) return;
        setForm({
          id: m.id || "",
          name: m.name || "",
          shortName: m.shortName || m.name || "",
          version: m.version || "1.0.0",
          description: m.description || "",
          icon: m.icon || "book",
          accent: m.accent || "blue",
          excludeText: (m.exclude || []).join("\n"),
          writeGitignore: true,
        });
      };

      const scanDir = async (dirOverride) => {
        const target = (dirOverride ?? sourceDir).trim();
        if (!target) {
          setErr("请先输入知识库本地目录路径");
          return;
        }
        setErr("");
        setToast("");
        setBusy("scan");
        try {
          const res = await apiJson("/api/inspect", { sourceDir: target });
          setSourceDir(res.info.rootDir);
          setInfo(res.info);
          populateFormFromManifest(res.info.manifest || res.info.suggestedManifest);
          const auditRes = await apiJson("/api/audit", { sourceDir: res.info.rootDir, fixSafe: false });
          setAudit(auditRes.report);
        } catch (e) {
          setErr(e.message);
        } finally {
          setBusy("");
        }
      };

      const runAudit = async (fixSafe) => {
        if (!sourceDir.trim()) return;
        setErr("");
        setToast("");
        setBusy(fixSafe ? "fix" : "audit");
        try {
          const res = await apiJson("/api/audit", { sourceDir, fixSafe });
          setAudit(res.report);
          if (fixSafe) {
            const mdCnt = res.report.appliedFixes?.markdown?.length || 0;
            const mmdCnt = res.report.appliedFixes?.mermaid?.length || 0;
            setToast(`安全自动修复完成：修改 ${mdCnt} 个 Markdown 文件，修复 ${mmdCnt} 张 Mermaid 图。`);
          }
        } catch (e) {
          setErr(e.message);
        } finally {
          setBusy("");
        }
      };

      const saveManifest = async () => {
        if (!sourceDir.trim()) return;
        setErr("");
        setToast("");
        setBusy("save");
        try {
          const exclude = form.excludeText
            .split(/[\r\n,]+/)
            .map((s) => s.trim())
            .filter(Boolean);
          const res = await apiJson("/api/init", {
            sourceDir,
            id: form.id,
            name: form.name,
            shortName: form.shortName,
            version: form.version,
            description: form.description,
            icon: form.icon,
            accent: form.accent,
            exclude,
            writeGitignore: form.writeGitignore,
          });
          setInfo((prev) => (prev ? { ...prev, hasManifest: true, manifest: res.manifest } : prev));
          setToast(`已写入 ${res.manifestPath}`);
          const auditRes = await apiJson("/api/audit", { sourceDir, fixSafe: false });
          setAudit(auditRes.report);
        } catch (e) {
          setErr(e.message);
        } finally {
          setBusy("");
        }
      };

      const startBuild = async () => {
        if (!sourceDir.trim()) {
          setErr("请先输入知识库目录路径");
          return;
        }
        setErr("");
        setToast("");
        setBusy("build");
        try {
          const res = await apiJson("/api/build", {
            sourceDir,
            createTar,
            indexOnly,
            autoImport: autoImport && !indexOnly,
            encrypt: encryptFkb,
            epoch: Number(encryptEpoch) || 1,
          });
          setJob(res.job);
        } catch (e) {
          setErr(e.message);
        } finally {
          setBusy("");
        }
      };

      const cancelBuild = async () => {
        if (!job || job.status !== "running") return;
        try {
          const res = await apiJson(`/api/jobs/${encodeURIComponent(job.id)}/cancel`, {});
          setJob(res.job);
        } catch (e) {
          setErr(e.message);
        }
      };

      const importBuiltPack = async (packDir) => {
        setErr("");
        setToast("");
        setBusy("import");
        try {
          const res = await apiJson("/api/import", { packDir });
          setToast(`已导入「${res.imported.name}」(${res.imported.id} v${res.imported.version}) 到本机 FDE 知识库`);
          loadStatus();
        } catch (e) {
          setErr(e.message);
        } finally {
          setBusy("");
        }
      };

      const openFdeKbPanel = () => {
        const layout = ctx.get?.("layout");
        if (typeof layout?.selectPanel === "function") layout.selectPanel("fde-kb");
      };

      const copyText = (val, label) => {
        if (!val) return;
        navigator.clipboard?.writeText(val).then(() => setToast(`已复制${label}`)).catch(() => {});
      };

      const isRunning = job?.status === "running";

      return h(
        "div",
        { className: "fkb-b-root" },
        h(
          "div",
          { className: "fkb-b-scroll" },
          h(
            "div",
            { className: "fkb-b-wrap" },

            // Header
            h(
              "div",
              { className: "fkb-b-head" },
              h(
                "div",
                null,
                h(
                  "h1",
                  { className: "fkb-b-title" },
                  "FDE 知识库构建器",
                  status?.version && h("span", { className: "fkb-b-badge" }, `v${status.version}`)
                ),
                h(
                  "div",
                  { className: "fkb-b-sub" },
                  "本地 Markdown 体检修复 · VitePress + Mermaid + RAG 编译 · UTF-8 跨平台 .tar.gz 打包与一键导入"
                )
              ),
              h(
                "div",
                { className: "fkb-b-row" },
                h(
                  "button",
                  { className: "fkb-b-btn", onClick: () => setShowCryptoModal(true) },
                  status?.crypto?.hasMasterKey
                    ? "🔐 密钥与签发 .lic"
                    : status?.crypto?.hasEncryptPub
                    ? `🔐 加密公钥 (${status.crypto.encryptPubKeyId.slice(0, 6)})`
                    : "🔐 加密与授权"
                ),
                h(
                  "button",
                  { className: "fkb-b-btn", onClick: openFdeKbPanel },
                  "打开「FDE 知识库」→"
                )
              )
            ),

            err &&
              h(
                "div",
                { className: "fkb-b-notice err" },
                h("span", null, err),
                h("button", { className: "fkb-b-btn", style: { height: 26, fontSize: 12 }, onClick: () => setErr("") }, "关闭")
              ),
            toast &&
              h(
                "div",
                { className: "fkb-b-notice ok" },
                h("span", null, toast),
                h("button", { className: "fkb-b-btn", style: { height: 26, fontSize: 12 }, onClick: () => setToast("") }, "知道了")
              ),

            // Source directory bar
            h(
              "div",
              { className: "fkb-b-card" },
              h(
                "div",
                { className: "fkb-b-card-head", style: { marginBottom: 10 } },
                h("h2", { className: "fkb-b-card-title" }, "1. 选择知识库源码目录"),
                info &&
                  h(
                    "span",
                    { className: "fkb-b-badge" },
                    info.layout === "nested"
                      ? `嵌套章节 · ${info.chapterDirs.length} 章 / ${info.docCount} 篇`
                      : info.layout === "flat"
                      ? `扁平目录 · ${info.docCount} 篇`
                      : `${info.docCount} 篇文档`
                  )
              ),
              h(
                "div",
                { className: "fkb-b-row" },
                h("input", {
                  className: "fkb-b-input",
                  style: { flex: 1, minWidth: 260 },
                  placeholder: "粘贴本地 Markdown 知识库目录路径（如 /path/to/my-kb 或 D:\\kb\\dpi-kb）",
                  value: sourceDir,
                  onChange: (e) => setSourceDir(e.target.value),
                  onKeyDown: (e) => e.key === "Enter" && scanDir(),
                }),
                h(
                  "button",
                  { className: "fkb-b-btn fkb-b-btn-primary", disabled: Boolean(busy), onClick: () => scanDir() },
                  busy === "scan" ? "扫描中..." : "扫描并体检"
                )
              ),
              (status?.recentProjects || []).length > 0 &&
                h(
                  "div",
                  { className: "fkb-b-chips" },
                  status.recentProjects.slice(0, 6).map((p) =>
                    h(
                      "button",
                      {
                        key: p.sourceDir,
                        className: "fkb-b-chip",
                        title: p.sourceDir,
                        onClick: () => {
                          setSourceDir(p.sourceDir);
                          scanDir(p.sourceDir);
                        },
                      },
                      `${p.name || p.kbId} (${p.docCount || 0} 篇)`
                    )
                  )
                )
            ),

            // Two-column: Audit + Manifest
            info &&
              h(
                "div",
                { className: "fkb-b-grid2" },

                // Audit panel
                h(
                  "div",
                  { className: "fkb-b-card" },
                  h(
                    "div",
                    { className: "fkb-b-card-head" },
                    h("h2", { className: "fkb-b-card-title" }, "2. 语法与 Mermaid 11 预检"),
                    h(
                      "div",
                      { className: "fkb-b-row" },
                      h(
                        "button",
                        { className: "fkb-b-btn", style: { height: 29, fontSize: 12 }, disabled: Boolean(busy), onClick: () => runAudit(false) },
                        busy === "audit" ? "检测中..." : "重新体检"
                      ),
                      h(
                        "button",
                        { className: "fkb-b-btn", style: { height: 29, fontSize: 12 }, disabled: Boolean(busy), onClick: () => runAudit(true) },
                        busy === "fix" ? "修复中..." : "一键安全修复"
                      )
                    )
                  ),
                  audit &&
                    h(
                      React.Fragment,
                      null,
                      h(
                        "div",
                        { className: "fkb-b-stat-row" },
                        h(
                          "span",
                          { className: `fkb-b-stat ${audit.summary.p0 === 0 ? "ok" : "err"}` },
                          `P0 错误: ${audit.summary.p0}`
                        ),
                        h(
                          "span",
                          { className: `fkb-b-stat ${audit.summary.p1 === 0 ? "ok" : "warn"}` },
                          `P1 警告: ${audit.summary.p1}`
                        ),
                        audit.mermaid &&
                          h(
                            "span",
                            { className: `fkb-b-stat ${audit.mermaid.failedCount === 0 ? "ok" : "err"}` },
                            `Mermaid: ${audit.mermaid.passed}/${audit.mermaid.total}`
                          ),
                        h("span", { className: "fkb-b-stat" }, `文档: ${audit.docCount} 篇`)
                      ),
                      audit.findings.length === 0
                        ? h("div", { style: { fontSize: 13, color: "#15803d" } }, "所有文档与 Mermaid 图均通过严格预检，可直接编译。")
                        : h(
                            "div",
                            { className: "fkb-b-findings" },
                            audit.findings.map((f) =>
                              h(
                                "div",
                                { key: f.key, className: "fkb-b-finding" },
                                h(
                                  "div",
                                  { style: { fontWeight: 600, marginBottom: 4 } },
                                  `[${f.level}] ${f.key} (${f.count})`
                                ),
                                f.items.slice(0, 5).map((it, i) =>
                                  h(
                                    "div",
                                    { key: i, className: "fkb-b-mono", style: { color: "#6b7280", marginTop: 2 } },
                                    `${it.file}${it.line ? `:${it.line}` : ""} — ${it.detail}`
                                  )
                                ),
                                f.count > 5 &&
                                  h("div", { style: { color: "#9ca3af", marginTop: 2 } }, `… 其余 ${f.count - 5} 项`)
                              )
                            )
                          )
                    )
                ),

                // Manifest editor
                h(
                  "div",
                  { className: "fkb-b-card" },
                  h(
                    "div",
                    { className: "fkb-b-card-head" },
                    h(
                      "h2",
                      { className: "fkb-b-card-title" },
                      "3. 清单配置 (kb.manifest.json)",
                      !info.hasManifest && h("span", { className: "fkb-b-badge", style: { background: "#fef3c7", color: "#b45309" } }, "未创建")
                    ),
                    h(
                      "button",
                      { className: "fkb-b-btn", style: { height: 29, fontSize: 12 }, disabled: Boolean(busy), onClick: saveManifest },
                      busy === "save" ? "保存中..." : "保存 manifest"
                    )
                  ),
                  h(
                    "div",
                    { className: "fkb-b-form" },
                    h(
                      "div",
                      { className: "fkb-b-field" },
                      h("label", { className: "fkb-b-label" }, "ID（小写英文）"),
                      h("input", {
                        className: "fkb-b-input",
                        value: form.id,
                        onChange: (e) => setForm({ ...form, id: e.target.value }),
                      })
                    ),
                    h(
                      "div",
                      { className: "fkb-b-field" },
                      h("label", { className: "fkb-b-label" }, "版本号"),
                      h("input", {
                        className: "fkb-b-input",
                        value: form.version,
                        onChange: (e) => setForm({ ...form, version: e.target.value }),
                      })
                    ),
                    h(
                      "div",
                      { className: "fkb-b-field" },
                      h("label", { className: "fkb-b-label" }, "知识库全称"),
                      h("input", {
                        className: "fkb-b-input",
                        value: form.name,
                        onChange: (e) => setForm({ ...form, name: e.target.value }),
                      })
                    ),
                    h(
                      "div",
                      { className: "fkb-b-field" },
                      h("label", { className: "fkb-b-label" }, "简称（导航/磁贴）"),
                      h("input", {
                        className: "fkb-b-input",
                        value: form.shortName,
                        onChange: (e) => setForm({ ...form, shortName: e.target.value }),
                      })
                    ),
                    h(
                      "div",
                      { className: "fkb-b-field" },
                      h("label", { className: "fkb-b-label" }, "图标"),
                      h(
                        "select",
                        {
                          className: "fkb-b-select",
                          value: form.icon,
                          onChange: (e) => setForm({ ...form, icon: e.target.value }),
                        },
                        h("option", { value: "book" }, "book（通用手册）"),
                        h("option", { value: "network" }, "network（网络/DPI）"),
                        h("option", { value: "microscope" }, "microscope（逆向/分析）")
                      )
                    ),
                    h(
                      "div",
                      { className: "fkb-b-field" },
                      h("label", { className: "fkb-b-label" }, "色系"),
                      h(
                        "select",
                        {
                          className: "fkb-b-select",
                          value: form.accent,
                          onChange: (e) => setForm({ ...form, accent: e.target.value }),
                        },
                        ["blue", "teal", "purple", "green", "amber", "rose"].map((c) =>
                          h("option", { key: c, value: c }, c)
                        )
                      )
                    ),
                    h(
                      "div",
                      { className: "fkb-b-field full" },
                      h("label", { className: "fkb-b-label" }, "简介"),
                      h("input", {
                        className: "fkb-b-input",
                        value: form.description,
                        onChange: (e) => setForm({ ...form, description: e.target.value }),
                      })
                    ),
                    h(
                      "div",
                      { className: "fkb-b-field full" },
                      h("label", { className: "fkb-b-label" }, "排除目录/文件（每行一项）"),
                      h("textarea", {
                        className: "fkb-b-textarea fkb-b-mono",
                        value: form.excludeText,
                        onChange: (e) => setForm({ ...form, excludeText: e.target.value }),
                      })
                    )
                  )
                )
              ),

            // Build & live logs card
            h(
              "div",
              { className: "fkb-b-card" },
              h(
                "div",
                { className: "fkb-b-card-head" },
                h("h2", { className: "fkb-b-card-title" }, "4. 编译打包与导入"),
                h(
                  "div",
                  { className: "fkb-b-row" },
                  isRunning
                    ? h(
                        "button",
                        { className: "fkb-b-btn fkb-b-btn-danger", onClick: cancelBuild },
                        "取消编译"
                      )
                    : h(
                        "button",
                        {
                          className: "fkb-b-btn fkb-b-btn-primary",
                          disabled: !sourceDir.trim() || Boolean(busy),
                          onClick: startBuild,
                        },
                        "开始编译打包"
                      )
                )
              ),
              h(
                "div",
                { className: "fkb-b-row", style: { marginBottom: 14, gap: 18 } },
                h(
                  "label",
                  { className: "fkb-b-check" },
                  h("input", {
                    type: "checkbox",
                    checked: createTar,
                    onChange: (e) => setCreateTar(e.target.checked),
                  }),
                  "导出 .tar.gz 明文包"
                ),
                h(
                  "label",
                  { className: "fkb-b-check" },
                  h("input", {
                    type: "checkbox",
                    checked: encryptFkb,
                    onChange: (e) => {
                      const next = e.target.checked;
                      if (next && !status?.crypto?.hasEncryptPub) {
                        setShowCryptoModal(true);
                      }
                      setEncryptFkb(next);
                    },
                  }),
                  status?.crypto?.hasEncryptPub
                    ? `加密导出 .fkb 密文包（keyId: ${status.crypto.encryptPubKeyId.slice(0, 8)}）`
                    : "加密导出 .fkb 密文包（需先配公钥）"
                ),
                encryptFkb &&
                  h(
                    "label",
                    { className: "fkb-b-check", title: "密钥代数（默认 1，应急轮换时递增）" },
                    "Epoch:",
                    h("input", {
                      className: "fkb-b-input",
                      type: "number",
                      min: 1,
                      style: { width: 64, height: 28, padding: "0 6px" },
                      value: encryptEpoch,
                      onChange: (e) => setEncryptEpoch(e.target.value),
                    })
                  ),
                h(
                  "label",
                  { className: "fkb-b-check" },
                  h("input", {
                    type: "checkbox",
                    checked: autoImport && !indexOnly,
                    disabled: indexOnly,
                    onChange: (e) => setAutoImport(e.target.checked),
                  }),
                  "编译后自动导入到本机「FDE 知识库」"
                ),
                h(
                  "label",
                  { className: "fkb-b-check" },
                  h("input", {
                    type: "checkbox",
                    checked: indexOnly,
                    onChange: (e) => setIndexOnly(e.target.checked),
                  }),
                  "仅生成 RAG 索引（跳过 VitePress）"
                )
              ),

              job &&
                h(
                  React.Fragment,
                  null,
                  h(
                    "div",
                    { className: "fkb-b-stat-row" },
                    h(
                      "span",
                      {
                        className: `fkb-b-stat ${
                          job.status === "succeeded" ? "ok" : job.status === "failed" ? "err" : "warn"
                        }`,
                      },
                      job.status === "running"
                        ? "编译中..."
                        : job.status === "succeeded"
                        ? "编译成功"
                        : job.status === "cancelled"
                        ? "已取消"
                        : `失败: ${job.error || ""}`
                    ),
                    h("span", { className: "fkb-b-stat fkb-b-mono" }, job.sourceDir)
                  ),
                  h(
                    "div",
                    { ref: logRef, className: "fkb-b-log" },
                    (job.logs || []).length === 0
                      ? "等待构建输出..."
                      : job.logs.map((entry, idx) =>
                          h(
                            "div",
                            { key: idx, className: entry.stream === "stderr" ? "fkb-b-log-err" : "" },
                            entry.line
                          )
                        )
                  ),
                  job.status === "succeeded" &&
                    job.result &&
                    h(
                      "div",
                      { style: { marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--border-color, #e5e7eb)" } },
                      h(
                        "div",
                        { className: "fkb-b-row", style: { justifyContent: "space-between", marginBottom: 6 } },
                        h(
                          "strong",
                          { style: { fontSize: 13.5 } },
                          `成品已就绪：${job.result.manifest?.name || ""} v${job.result.manifest?.version || ""}（${job.result.manifest?.docCount || 0} 篇 / ${job.result.manifest?.chunkCount || 0} 切片）`
                        ),
                        h(
                          "div",
                          { className: "fkb-b-row" },
                          !job.result.imported &&
                            !job.options?.indexOnly &&
                            h(
                              "button",
                              {
                                className: "fkb-b-btn",
                                style: { height: 29, fontSize: 12 },
                                disabled: Boolean(busy),
                                onClick: () => importBuiltPack(job.result.packDir),
                              },
                              "导入到 FDE 知识库"
                            ),
                          h(
                            "button",
                            {
                              className: "fkb-b-btn fkb-b-btn-primary",
                              style: { height: 29, fontSize: 12 },
                              onClick: openFdeKbPanel,
                            },
                            "去「FDE 知识库」查看 →"
                          )
                        )
                      ),
                      h(
                        "div",
                        { className: "fkb-b-kv" },
                        job.result.fkbPath &&
                          h(
                            React.Fragment,
                            null,
                            h("span", { className: "fkb-b-label" }, "加密包 .fkb"),
                            h(
                              "span",
                              { className: "fkb-b-mono" },
                              `${job.result.fkbPath} (${formatBytes(job.result.fkbSize)} · keyId=${job.result.fkbKeyId || "-"} · epoch=${job.result.fkbEpoch || 1}) `,
                              h(
                                "button",
                                {
                                  className: "fkb-b-chip",
                                  style: { marginLeft: 6 },
                                  onClick: () => copyText(job.result.fkbPath, "加密包路径"),
                                },
                                "复制路径"
                              )
                            ),
                            h("span", { className: "fkb-b-label" }, "FKB SHA256"),
                            h(
                              "span",
                              { className: "fkb-b-mono" },
                              job.result.fkbSha256 || "-",
                              job.result.fkbSha256 &&
                                h(
                                  "button",
                                  {
                                    className: "fkb-b-chip",
                                    style: { marginLeft: 6 },
                                    onClick: () => copyText(job.result.fkbSha256, "FKB SHA256"),
                                  },
                                  "复制"
                                )
                            )
                          ),
                        job.result.archivePath &&
                          h(
                            React.Fragment,
                            null,
                            h("span", { className: "fkb-b-label" }, "离线压缩包"),
                            h(
                              "span",
                              { className: "fkb-b-mono" },
                              `${job.result.archivePath} (${formatBytes(job.result.archiveSize)}) `,
                              h(
                                "button",
                                {
                                  className: "fkb-b-chip",
                                  style: { marginLeft: 6 },
                                  onClick: () => copyText(job.result.archivePath, "压缩包路径"),
                                },
                                "复制路径"
                              )
                            ),
                            h("span", { className: "fkb-b-label" }, "SHA256"),
                            h(
                              "span",
                              { className: "fkb-b-mono" },
                              job.result.archiveSha256 || "-",
                              job.result.archiveSha256 &&
                                h(
                                  "button",
                                  {
                                    className: "fkb-b-chip",
                                    style: { marginLeft: 6 },
                                    onClick: () => copyText(job.result.archiveSha256, "SHA256"),
                                  },
                                  "复制"
                                )
                            )
                          ),
                        h("span", { className: "fkb-b-label" }, "成品目录"),
                        h("span", { className: "fkb-b-mono" }, job.result.packDir),
                        job.result.imported &&
                          h(
                            React.Fragment,
                            null,
                            h("span", { className: "fkb-b-label" }, "自动导入"),
                            h(
                              "span",
                              { style: { color: "#15803d", fontWeight: 500 } },
                              `已安装至 ${job.result.imported.installedPath}`
                            )
                          )
                      )
                    )
                )
            )
          )
        ),
        showCryptoModal &&
          h(CryptoLicenseModal, {
            cryptoStatus: status?.crypto,
            onClose: () => setShowCryptoModal(false),
            onUpdated: (nextCrypto) => setStatus((prev) => (prev ? { ...prev, crypto: nextCrypto } : prev)),
            copyText,
          })
      );
    }

    function apply(ctx) {
      const bus = createBus();
      ctx.effect(() => injectStyles(`${PLUGIN_ID}-styles`, CSS), `${PLUGIN_ID}: styles`);

      const locale = ctx.get?.("locale") ?? ctx.locale;
      if (typeof locale?.register === "function") {
        ctx.effect(() => {
          const disp = locale.register(NS, { zh: ZH_DICT, en: EN_DICT });
          return typeof disp === "function" ? disp : () => disp?.dispose?.();
        }, `${PLUGIN_ID}: locale`);
      }

      const t = (key) => {
        try {
          const bound = locale?.bind?.(NS);
          if (typeof bound === "function") return bound(key) || ZH_DICT[key] || key;
        } catch {}
        return ZH_DICT[key] || key;
      };

      ctx.effect(() => {
        if (typeof EventSource === "undefined") return;
        const es = new EventSource(apiUrl("/api/events"));
        es.onmessage = (e) => {
          try {
            bus.emit(JSON.parse(e.data));
          } catch {}
        };
        return () => es.close();
      }, `${PLUGIN_ID}: sse`);

      const Page = () => h(BuilderPage, { ctx, bus });
      ctx.slots.inject("main", () =>
        ctx.slots.register({ name: "main", key: PANEL_ID, locale: NS, inject: () => ({}) }, Page)
      );
      ctx.slots.inject("sidebar.panellist", () =>
        ctx.slots.register(
          { name: "sidebar.panellist", id: PANEL_ID, order: 22, locale: NS, label: () => t("panel"), inject: () => ({}) },
          SidebarEntry
        )
      );
    }

    return {
      apply,
      inject: ["slots", "locale", "uiWorkspace", "layout"],
    };
  },
});

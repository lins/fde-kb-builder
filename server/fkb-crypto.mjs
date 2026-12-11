/**
 * fkb-crypto.mjs — Zero-dependency PKI & Encrypted Single-File KB Container (.fkb) engine.
 *
 * Security Architecture (PKI Role Separation):
 *  - Admin (sole holder of `issuer-master.key.json`):
 *      * Ed25519 keypair (`signPrivateKeyPem` / `signPublicKeyPem`) -> signs offline `.lic` files
 *      * RSA-2048-OAEP keypair (`encPrivateKeyPem` / `encPublicKeyPem`) -> decrypts `.fkb` pack keys
 *  - Any KB Author (`fde-kb-builder` users):
 *      * Only needs public `encPublicKeyPem` (`issuer-public.json` or `.pem`) to build encrypted `.fkb` packs.
 *      * CANNOT sign `.lic` files and CANNOT decrypt `.fkb` packs.
 *  - Field FDE (`dsh-plugin-fde-kb`):
 *      * Has pinned `signPublicKeyPem` + personal `.lic` (bound to hardware machineCode + expiry).
 *      * Unwraps `encPrivateKeyPem` in memory only, decrypts `.fkb` pages/chunks on demand with zero plaintext on disk.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execSync } from "node:child_process";

export const FKB_MAGIC = Buffer.from("FKB1", "ascii");
export const FKB_FORMAT = "fkb-v1";
export const LIC_FORMAT = "fde-kb-license-v1";
export const MASTER_KEY_FORMAT = "fde-kb-issuer-master-v1";
export const PUBLIC_KEY_FORMAT = "fde-kb-issuer-public-v1";

const WRAP_SALT = Buffer.from("fde-kb-lic-wrap-v1", "utf8");
const CLOCK_SALT = Buffer.from("fde-kb-clock-hwm-v1", "utf8");
const SKIP_GZIP_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".ico",
  ".woff",
  ".woff2",
  ".mp4",
  ".webm",
  ".gz",
  ".zip",
  ".br",
]);

/**
 * Deterministic canonical JSON stringify (recursively sorted keys) for signing & verification.
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

export function pemFingerprint(pem) {
  const normalized = String(pem || "").replace(/\r\n/g, "\n").trim();
  return crypto.createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 16);
}

/**
 * Generate a brand-new offline Issuer Master Key bundle (Admin ONLY).
 */
export function generateIssuerKeypair({ issuerName = "FDE KB Issuer" } = {}) {
  const signPair = crypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const encPair = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  const signKeyId = pemFingerprint(signPair.publicKey);
  const keyId = pemFingerprint(encPair.publicKey);
  const createdAt = new Date().toISOString();

  const master = {
    format: MASTER_KEY_FORMAT,
    issuerName: String(issuerName || "FDE KB Issuer").trim(),
    createdAt,
    keyId,
    signKeyId,
    signPublicKeyPem: signPair.publicKey,
    signPrivateKeyPem: signPair.privateKey,
    encPublicKeyPem: encPair.publicKey,
    encPrivateKeyPem: encPair.privateKey,
  };

  const pub = extractPublicBundle(master);
  return { master, pub };
}

export function extractPublicBundle(master) {
  if (!master || !master.encPublicKeyPem || !master.signPublicKeyPem) {
    throw new Error("无效的主密钥文件：缺少加密或验签公钥");
  }
  return {
    format: PUBLIC_KEY_FORMAT,
    issuerName: master.issuerName || "FDE KB Issuer",
    createdAt: master.createdAt || new Date().toISOString(),
    keyId: master.keyId || pemFingerprint(master.encPublicKeyPem),
    signKeyId: master.signKeyId || pemFingerprint(master.signPublicKeyPem),
    signPublicKeyPem: master.signPublicKeyPem,
    encPublicKeyPem: master.encPublicKeyPem,
  };
}

/**
 * Parse an encryption public key from either:
 *  - a path to `issuer-public.json`, `issuer-master.key.json`, or raw `.pem`
 *  - a raw JSON string or PEM string directly
 */
export function loadEncryptPublicKey(input) {
  let raw = String(input || "").trim();
  if (!raw) throw new Error("未提供加密公钥");
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    raw = raw.slice(1, -1).trim();
  }
  if (!raw.includes("BEGIN PUBLIC KEY") && !raw.startsWith("{") && fs.existsSync(raw)) {
    raw = fs.readFileSync(raw, "utf8").trim();
  }
  let encPublicKeyPem = "";
  let keyId = "";
  if (raw.startsWith("{")) {
    const parsed = JSON.parse(raw);
    encPublicKeyPem = String(parsed.encPublicKeyPem || "").trim();
    keyId = String(parsed.keyId || "").trim();
  } else if (raw.includes("BEGIN PUBLIC KEY")) {
    encPublicKeyPem = raw;
  }
  if (!encPublicKeyPem) {
    throw new Error("无法识别加密公钥（需提供 issuer-public.json、主密钥 JSON 或 RSA PEM 公钥）");
  }
  // Validate key object
  const keyObj = crypto.createPublicKey(encPublicKeyPem);
  if (keyObj.asymmetricKeyType !== "rsa") {
    throw new Error(`加密公钥类型错误：期望 RSA 公钥，实际为 ${keyObj.asymmetricKeyType}`);
  }
  return {
    encPublicKeyPem,
    keyId: keyId || pemFingerprint(encPublicKeyPem),
  };
}

export function loadMasterKey(input) {
  let raw = String(input || "").trim();
  if (!raw) throw new Error("未提供管理员主密钥路径");
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    raw = raw.slice(1, -1).trim();
  }
  if (!raw.startsWith("{") && fs.existsSync(raw)) {
    raw = fs.readFileSync(raw, "utf8").trim();
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("管理员主密钥文件不是合法 JSON");
  }
  if (
    !parsed ||
    !parsed.signPrivateKeyPem ||
    !parsed.signPublicKeyPem ||
    !parsed.encPrivateKeyPem ||
    !parsed.encPublicKeyPem
  ) {
    throw new Error("管理员主密钥文件缺少必要密钥字段（需要完整签发私钥与解密私钥）");
  }
  return {
    ...parsed,
    keyId: parsed.keyId || pemFingerprint(parsed.encPublicKeyPem),
    signKeyId: parsed.signKeyId || pemFingerprint(parsed.signPublicKeyPem),
  };
}

/**
 * Derive a 32-byte AES-256 wrapping key from (machineCode, licenseId).
 */
export function deriveMachineWrapKey(machineCode, licenseId) {
  const normCode = normalizeMachineCode(machineCode);
  return Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from(`${normCode}:${licenseId}`, "utf8"),
      WRAP_SALT,
      Buffer.from("wrap-enc-priv-v1", "utf8"),
      32
    )
  );
}

export function normalizeMachineCode(code) {
  return String(code || "").trim().toUpperCase();
}

/**
 * Sign an offline `.lic` license bound to a specific machineCode + user + expiry + allowed KBs.
 * Requires Admin's `issuer-master.key.json`.
 */
export function signLicense(
  masterInput,
  {
    user,
    org = "",
    machineCode,
    kbs = ["*"],
    days = 90,
    expiresAt = "",
    epoch = 1,
    note = "",
  } = {}
) {
  const master = typeof masterInput === "string" ? loadMasterKey(masterInput) : masterInput;
  const cleanUser = String(user || "").trim();
  if (!cleanUser) throw new Error("签发授权必须填写使用人姓名/工号（--user）");

  const normMachine = normalizeMachineCode(machineCode);
  if (!normMachine || (!/^FDE-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}$/.test(normMachine) && normMachine !== "*")) {
    throw new Error("设备码格式不正确（应为 FDE-XXXX-XXXX-XXXX-XXXX，请从插件界面复制）");
  }

  const kbList = (Array.isArray(kbs) ? kbs : String(kbs || "*").split(","))
    .map((s) => String(s || "").trim().toLowerCase())
    .filter(Boolean);
  if (kbList.length === 0) kbList.push("*");

  const now = new Date();
  const expDate = expiresAt
    ? new Date(expiresAt)
    : new Date(now.getTime() + Math.max(1, Number(days) || 90) * 86400 * 1000);
  if (Number.isNaN(expDate.getTime()) || expDate.getTime() <= now.getTime()) {
    throw new Error("无效的过期时间（必须晚于当前时间）");
  }

  const licenseId = `lic_${crypto.randomBytes(8).toString("hex")}`;
  const wrapKey = deriveMachineWrapKey(normMachine, licenseId);
  const iv = crypto.randomBytes(12);
  const aad = Buffer.from(`${licenseId}:${normMachine}`, "utf8");
  const cipher = crypto.createCipheriv("aes-256-gcm", wrapKey, iv);
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(Buffer.from(master.encPrivateKeyPem, "utf8")), cipher.final()]);
  const tag = cipher.getAuthTag();

  const payload = {
    licenseId,
    issuerName: master.issuerName || "FDE KB Issuer",
    keyId: master.keyId,
    signKeyId: master.signKeyId,
    user: cleanUser,
    org: String(org || "").trim(),
    machineCode: normMachine,
    kbs: [...new Set(kbList)],
    epoch: Math.max(1, Number(epoch) || 1),
    issuedAt: now.toISOString(),
    expiresAt: expDate.toISOString(),
    note: String(note || "").trim(),
    wrappedEncKey: {
      alg: "aes-256-gcm",
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
      ct: ct.toString("base64"),
    },
  };

  const signature = crypto
    .sign(null, Buffer.from(canonicalJson(payload), "utf8"), crypto.createPrivateKey(master.signPrivateKeyPem))
    .toString("base64");

  return {
    format: LIC_FORMAT,
    payload,
    signPublicKeyPem: master.signPublicKeyPem,
    signature,
  };
}

/**
 * Inspect an offline `.lic` without needing the private key or target machine.
 */
export function inspectLicense(licInput) {
  let lic = licInput;
  if (typeof licInput === "string") {
    const raw = fs.existsSync(licInput) ? fs.readFileSync(licInput, "utf8") : licInput;
    lic = JSON.parse(raw);
  }
  if (!lic || lic.format !== LIC_FORMAT || !lic.payload || !lic.signature) {
    throw new Error("不是合法的 .lic 授权文件");
  }
  const p = lic.payload;
  const sigValid = lic.signPublicKeyPem
    ? crypto.verify(
        null,
        Buffer.from(canonicalJson(p), "utf8"),
        crypto.createPublicKey(lic.signPublicKeyPem),
        Buffer.from(lic.signature, "base64")
      )
    : false;
  const expMs = Date.parse(p.expiresAt || "");
  const daysLeft = Number.isFinite(expMs) ? Math.ceil((expMs - Date.now()) / (86400 * 1000)) : 0;
  return {
    licenseId: p.licenseId,
    issuerName: p.issuerName || "",
    keyId: p.keyId,
    signKeyId: p.signKeyId,
    user: p.user,
    org: p.org || "",
    machineCode: p.machineCode,
    kbs: p.kbs || [],
    epoch: p.epoch || 1,
    issuedAt: p.issuedAt,
    expiresAt: p.expiresAt,
    note: p.note || "",
    daysLeft,
    expired: !Number.isFinite(expMs) || Date.now() > expMs,
    selfSignatureValid: sigValid,
  };
}

/**
 * Collect deterministic hardware-bound machine code (FDE-XXXX-XXXX-XXXX-XXXX).
 */
export function getMachineIdentity({ testOverride = "" } = {}) {
  const override = String(testOverride || "").trim();
  let rawSignal = "";
  if (override) {
    rawSignal = `override:${override}`;
  } else {
    const parts = [process.platform, os.arch()];
    try {
      if (process.platform === "win32") {
        let guid = "";
        try {
          const out = execSync(
            'reg query "HKLM\\SOFTWARE\\Microsoft\\Cryptography" /v MachineGuid',
            { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }
          );
          const m = out.match(/MachineGuid\s+REG_SZ\s+([^\r\n]+)/i);
          if (m) guid = m[1].trim();
        } catch {}
        if (guid) parts.push(`win-guid:${guid}`);
      } else if (process.platform === "darwin") {
        try {
          const out = execSync('ioreg -rd1 -c IOPlatformExpertDevice', {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 3000,
          });
          const m = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
          if (m) parts.push(`mac-uuid:${m[1].trim()}`);
        } catch {}
      } else {
        for (const p of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
          if (fs.existsSync(p)) {
            const id = fs.readFileSync(p, "utf8").trim();
            if (id) {
              parts.push(`linux-id:${id}`);
              break;
            }
          }
        }
      }
    } catch {}
    const cpus = os.cpus() || [];
    parts.push(`host:${os.hostname()}`);
    if (cpus[0]?.model) parts.push(`cpu:${cpus[0].model.trim()}`);
    parts.push(`mem:${os.totalmem()}`);
    rawSignal = parts.join("|");
  }

  const hash = crypto
    .createHash("sha256")
    .update("fde-kb-machine-v1:")
    .update(rawSignal, "utf8")
    .digest("hex")
    .toUpperCase();
  const machineCode = `FDE-${hash.slice(0, 4)}-${hash.slice(4, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}`;
  return {
    machineCode,
    machineTail: hash.slice(0, 4),
    hostname: os.hostname(),
    platform: process.platform,
  };
}

/**
 * Verify and unlock an offline `.lic` for the current machine.
 * Returns `{ valid, reason, info, encPrivateKeyPem }` (encPrivateKeyPem stays in memory only).
 */
export function verifyAndUnlockLicense(
  licInput,
  {
    machineCode,
    trustedSignPublicKeyPem = "",
    nowMs = Date.now(),
    clockHwmFile = "",
  } = {}
) {
  let lic = licInput;
  try {
    if (typeof licInput === "string") {
      const raw = fs.existsSync(licInput) ? fs.readFileSync(licInput, "utf8") : licInput;
      lic = JSON.parse(raw);
    }
  } catch {
    return { valid: false, code: "INVALID_JSON", reason: "授权文件格式损坏，无法解析 JSON" };
  }

  if (!lic || lic.format !== LIC_FORMAT || !lic.payload || !lic.signature) {
    return { valid: false, code: "INVALID_FORMAT", reason: "不是合法的 FDE KB 授权文件（.lic）" };
  }

  const p = lic.payload;
  const verifyPubPem = String(trustedSignPublicKeyPem || lic.signPublicKeyPem || "").trim();
  if (!verifyPubPem) {
    return { valid: false, code: "MISSING_PUBKEY", reason: "缺少验签公钥" };
  }

  let sigOk = false;
  try {
    sigOk = crypto.verify(
      null,
      Buffer.from(canonicalJson(p), "utf8"),
      crypto.createPublicKey(verifyPubPem),
      Buffer.from(lic.signature, "base64")
    );
  } catch {
    sigOk = false;
  }
  if (!sigOk) {
    return {
      valid: false,
      code: "BAD_SIGNATURE",
      reason: trustedSignPublicKeyPem
        ? "授权签名校验失败：该 .lic 非本团队管理员签发或已被篡改"
        : "授权签名校验失败：.lic 文件已被篡改",
    };
  }

  const currentCode = normalizeMachineCode(machineCode || getMachineIdentity().machineCode);
  const targetCode = normalizeMachineCode(p.machineCode);
  if (targetCode !== "*" && targetCode !== currentCode) {
    return {
      valid: false,
      code: "MACHINE_MISMATCH",
      reason: `设备码不匹配：该授权绑定至 ${targetCode}，当前设备为 ${currentCode}`,
      info: { user: p.user, machineCode: targetCode, expiresAt: p.expiresAt, kbs: p.kbs || [] },
    };
  }

  // Anti-rollback clock check (High-Water Mark)
  if (clockHwmFile) {
    const clockCheck = checkAndUpdateClockHwm(clockHwmFile, currentCode, nowMs);
    if (!clockCheck.ok) {
      return {
        valid: false,
        code: "CLOCK_ROLLBACK",
        reason: clockCheck.reason,
        info: { user: p.user, machineCode: targetCode, expiresAt: p.expiresAt, kbs: p.kbs || [] },
      };
    }
  }

  const issuedMs = Date.parse(p.issuedAt || "");
  const expMs = Date.parse(p.expiresAt || "");
  if (!Number.isFinite(expMs) || nowMs > expMs) {
    return {
      valid: false,
      code: "EXPIRED",
      reason: `授权已于 ${p.expiresAt || "未知时间"} 过期，请联系管理员续签 .lic`,
      info: { user: p.user, machineCode: targetCode, expiresAt: p.expiresAt, kbs: p.kbs || [], expired: true },
    };
  }
  if (Number.isFinite(issuedMs) && nowMs < issuedMs - 24 * 3600 * 1000) {
    return {
      valid: false,
      code: "CLOCK_BEFORE_ISSUE",
      reason: "检测到系统时钟早于授权签发时间，请校准本机日期时间",
      info: { user: p.user, machineCode: targetCode, expiresAt: p.expiresAt, kbs: p.kbs || [] },
    };
  }

  // Unwrap RSA decryption private key in memory
  let encPrivateKeyPem = "";
  try {
    const w = p.wrappedEncKey || {};
    const wrapKey = deriveMachineWrapKey(targetCode, p.licenseId);
    const decipher = crypto.createDecipheriv("aes-256-gcm", wrapKey, Buffer.from(w.iv, "base64"));
    decipher.setAAD(Buffer.from(`${p.licenseId}:${targetCode}`, "utf8"));
    decipher.setAuthTag(Buffer.from(w.tag, "base64"));
    encPrivateKeyPem = Buffer.concat([
      decipher.update(Buffer.from(w.ct, "base64")),
      decipher.final(),
    ]).toString("utf8");
    // Sanity check parsed private key
    crypto.createPrivateKey(encPrivateKeyPem);
  } catch {
    return {
      valid: false,
      code: "KEY_UNWRAP_FAILED",
      reason: "无法在当前设备解封内容密钥（授权已损坏或非本机授权）",
    };
  }

  const daysLeft = Math.max(0, Math.ceil((expMs - nowMs) / (86400 * 1000)));
  return {
    valid: true,
    code: "OK",
    reason: "",
    encPrivateKeyPem,
    info: {
      licenseId: p.licenseId,
      issuerName: p.issuerName || "",
      keyId: p.keyId,
      signKeyId: p.signKeyId,
      user: p.user,
      org: p.org || "",
      machineCode: targetCode,
      kbs: p.kbs || ["*"],
      epoch: p.epoch || 1,
      issuedAt: p.issuedAt,
      expiresAt: p.expiresAt,
      daysLeft,
      expired: false,
    },
  };
}

function checkAndUpdateClockHwm(hwmFile, machineCode, nowMs) {
  const hmacKey = crypto.createHmac("sha256", CLOCK_SALT).update(machineCode).digest();
  let prevMaxMs = 0;
  try {
    if (fs.existsSync(hwmFile)) {
      const parsed = JSON.parse(fs.readFileSync(hwmFile, "utf8"));
      const expectedMac = crypto.createHmac("sha256", hmacKey).update(String(parsed.maxMs)).digest("hex");
      if (parsed.mac === expectedMac && Number.isFinite(parsed.maxMs)) {
        prevMaxMs = parsed.maxMs;
      }
    }
  } catch {}

  // Allow up to 12 hours tolerance for timezone/NTP drift; larger backward jump triggers lock
  if (prevMaxMs > 0 && nowMs + 12 * 3600 * 1000 < prevMaxMs) {
    return {
      ok: false,
      reason: `检测到系统时间异常回拨（当前时间早于历史记录 ${new Date(prevMaxMs).toISOString().slice(0, 10)}），授权已临时锁定`,
    };
  }

  const nextMax = Math.max(prevMaxMs, nowMs);
  if (nextMax > prevMaxMs + 60_000 || !fs.existsSync(hwmFile)) {
    try {
      fs.mkdirSync(path.dirname(hwmFile), { recursive: true });
      const mac = crypto.createHmac("sha256", hmacKey).update(String(nextMax)).digest("hex");
      fs.writeFileSync(hwmFile, JSON.stringify({ maxMs: nextMax, mac }), "utf8");
    } catch {}
  }
  return { ok: true };
}

/**
 * Encrypt a compiled KB Pack directory into a single-file `.fkb` encrypted container.
 * Uses ONLY the public `encPublicKeyPem` (any KB author can run this without admin private keys!).
 */
export function createEncryptedFkb(packDir, outputPath, encryptPubInput, { epoch = 1 } = {}) {
  const srcRoot = path.resolve(packDir);
  const manifestPath = path.join(srcRoot, "kb.manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`打包目录缺少 kb.manifest.json：${srcRoot}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const { encPublicKeyPem, keyId } = loadEncryptPublicKey(encryptPubInput);

  // Collect all files under packDir
  const allFiles = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(srcRoot, full).replace(/\\/g, "/");
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) allFiles.push({ full, rel });
    }
  }
  walk(srcRoot);
  allFiles.sort((a, b) => a.rel.localeCompare(b.rel));

  // Fresh random 256-bit AES key per build, wrapped via RSA-2048-OAEP-SHA256
  const packKey = crypto.randomBytes(32);
  const wrappedPackKey = crypto
    .publicEncrypt(
      {
        key: crypto.createPublicKey(encPublicKeyPem),
        padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: "sha256",
      },
      packKey
    )
    .toString("base64");

  const encryptedBlobs = [];
  const indexFiles = {};
  let relBodyOffset = 0;

  for (const f of allFiles) {
    const raw = fs.readFileSync(f.full);
    const ext = path.extname(f.rel).toLowerCase();
    let payload = raw;
    let gz = 0;
    if (!SKIP_GZIP_EXTS.has(ext) && raw.length >= 256) {
      const zipped = zlib.gzipSync(raw, { level: 6 });
      if (zipped.length < raw.length * 0.92) {
        payload = zipped;
        gz = 1;
      }
    }
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", packKey, iv);
    cipher.setAAD(Buffer.from(f.rel, "utf8"));
    const ct = Buffer.concat([cipher.update(payload), cipher.final()]);
    const tag = cipher.getAuthTag();

    indexFiles[f.rel] = {
      o: relBodyOffset,
      l: ct.length,
      iv: iv.toString("base64"),
      t: tag.toString("base64"),
      gz,
      s: raw.length,
    };
    encryptedBlobs.push(ct);
    relBodyOffset += ct.length;
  }

  // Encrypt index JSON (compressed)
  const indexPlain = zlib.gzipSync(Buffer.from(JSON.stringify({ files: indexFiles }), "utf8"), { level: 6 });
  const indexIv = crypto.randomBytes(12);
  const indexCipher = crypto.createCipheriv("aes-256-gcm", packKey, indexIv);
  indexCipher.setAAD(Buffer.from("fkb-index-v1", "utf8"));
  const indexCt = Buffer.concat([indexCipher.update(indexPlain), indexCipher.final()]);
  const indexTag = indexCipher.getAuthTag();

  // Build public header (offsets in index are relative to bodyStart; header records bodyStart & indexOffset)
  const publicHeader = {
    format: FKB_FORMAT,
    kbId: manifest.id,
    name: manifest.name || manifest.id,
    shortName: manifest.shortName || manifest.name || manifest.id,
    version: manifest.version || "0.1.0",
    description: manifest.description || "",
    icon: manifest.icon || "book",
    accent: manifest.accent || "blue",
    docCount: manifest.docCount || manifest.stats?.docCount || 0,
    chunkCount: manifest.chunkCount || manifest.stats?.chunkCount || 0,
    builtAt: manifest.builtAt || new Date().toISOString(),
    keyId,
    epoch: Math.max(1, Number(epoch) || 1),
    fileCount: allFiles.length,
    wrappedPackKey,
    bodyLength: relBodyOffset,
    indexLength: indexCt.length,
    indexIv: indexIv.toString("base64"),
    indexTag: indexTag.toString("base64"),
  };

  const headerBuf = Buffer.from(JSON.stringify(publicHeader), "utf8");
  const headerLenBuf = Buffer.alloc(4);
  headerLenBuf.writeUInt32LE(headerBuf.length, 0);

  fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
  const fd = fs.openSync(outputPath, "w");
  try {
    fs.writeSync(fd, FKB_MAGIC);
    fs.writeSync(fd, headerLenBuf);
    fs.writeSync(fd, headerBuf);
    for (const blob of encryptedBlobs) {
      fs.writeSync(fd, blob);
    }
    fs.writeSync(fd, indexCt);
  } finally {
    fs.closeSync(fd);
  }

  return {
    outputPath: path.resolve(outputPath),
    kbId: manifest.id,
    version: manifest.version || "0.1.0",
    keyId,
    epoch: publicHeader.epoch,
    fileCount: allFiles.length,
    bytes: fs.statSync(outputPath).size,
  };
}

/**
 * Quickly check if a file starts with the FKB1 magic header.
 */
export function isFkbFile(filePath) {
  try {
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return false;
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(4);
      const n = fs.readSync(fd, buf, 0, 4, 0);
      return n === 4 && buf.equals(FKB_MAGIC);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

/**
 * Read ONLY the unencrypted public header from a `.fkb` file (no license required).
 */
export function readFkbHeader(filePath) {
  const fd = fs.openSync(filePath, "r");
  try {
    const prefix = Buffer.alloc(8);
    if (fs.readSync(fd, prefix, 0, 8, 0) < 8 || !prefix.subarray(0, 4).equals(FKB_MAGIC)) {
      throw new Error("不是合法的 .fkb 加密知识库文件");
    }
    const headerLen = prefix.readUInt32LE(4);
    if (headerLen <= 0 || headerLen > 2 * 1024 * 1024) {
      throw new Error(".fkb 文件头长度异常");
    }
    const headerBuf = Buffer.alloc(headerLen);
    if (fs.readSync(fd, headerBuf, 0, headerLen, 8) < headerLen) {
      throw new Error(".fkb 文件头不完整");
    }
    const header = JSON.parse(headerBuf.toString("utf8"));
    if (header.format !== FKB_FORMAT || !header.kbId) {
      throw new Error("不支持的 .fkb 格式版本");
    }
    const bodyStart = 8 + headerLen;
    const indexOffset = bodyStart + Number(header.bodyLength || 0);
    return { header, bodyStart, indexOffset };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Check if a verified license allows opening a specific `.fkb` header.
 */
export function isKbAuthorized(licenseResult, fkbHeader) {
  if (!licenseResult || !licenseResult.valid || !licenseResult.encPrivateKeyPem) {
    return { ok: false, reason: licenseResult?.reason || "尚未导入有效授权文件（.lic）" };
  }
  const info = licenseResult.info || {};
  if (fkbHeader.keyId && info.keyId && fkbHeader.keyId !== info.keyId) {
    return {
      ok: false,
      reason: `加密密钥不匹配（包 keyId=${fkbHeader.keyId}，当前授权 keyId=${info.keyId}）`,
    };
  }
  const pkgEpoch = Number(fkbHeader.epoch || 1);
  const licEpoch = Number(info.epoch || 1);
  if (pkgEpoch > licEpoch) {
    return {
      ok: false,
      reason: `该知识库包已升级安全代数（epoch ${pkgEpoch}），当前授权（epoch ${licEpoch}）已无法解密，请联系管理员换领新 .lic`,
    };
  }
  const allowed = Array.isArray(info.kbs) ? info.kbs : [];
  const targetId = String(fkbHeader.kbId || "").toLowerCase();
  if (!allowed.includes("*") && !allowed.includes(targetId)) {
    return {
      ok: false,
      reason: `当前授权未包含知识库「${fkbHeader.kbId}」（已授权：${allowed.join(", ") || "无"}）`,
    };
  }
  return { ok: true };
}

/**
 * In-memory random-access reader for an encrypted `.fkb` container.
 * Never writes decrypted bytes to disk.
 */
export function openFkbVault(filePath, encPrivateKeyPem) {
  const { header, bodyStart, indexOffset } = readFkbHeader(filePath);
  const packKey = crypto.privateDecrypt(
    {
      key: crypto.createPrivateKey(encPrivateKeyPem),
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: "sha256",
    },
    Buffer.from(header.wrappedPackKey, "base64")
  );

  const fd = fs.openSync(filePath, "r");
  let files = {};
  try {
    const indexCt = Buffer.alloc(header.indexLength);
    const n = fs.readSync(fd, indexCt, 0, header.indexLength, indexOffset);
    if (n !== header.indexLength) throw new Error(".fkb 索引块读取不完整");
    const decipher = crypto.createDecipheriv("aes-256-gcm", packKey, Buffer.from(header.indexIv, "base64"));
    decipher.setAAD(Buffer.from("fkb-index-v1", "utf8"));
    decipher.setAuthTag(Buffer.from(header.indexTag, "base64"));
    const indexZipped = Buffer.concat([decipher.update(indexCt), decipher.final()]);
    const parsedIndex = JSON.parse(zlib.gunzipSync(indexZipped).toString("utf8"));
    files = parsedIndex.files || {};
  } catch (err) {
    fs.closeSync(fd);
    throw new Error(`解密 .fkb 索引失败：${err?.message || err}`);
  }

  let closed = false;
  function normRel(relPath) {
    return String(relPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
  }

  function hasFile(relPath) {
    return Object.prototype.hasOwnProperty.call(files, normRel(relPath));
  }

  function listFiles(prefix = "") {
    const p = normRel(prefix);
    return Object.keys(files).filter((k) => (!p ? true : k.startsWith(p)));
  }

  function readFileBuffer(relPath) {
    if (closed) throw new Error("FKB 容器句柄已关闭");
    const key = normRel(relPath);
    const entry = files[key];
    if (!entry) return null;
    const ct = Buffer.alloc(entry.l);
    const n = fs.readSync(fd, ct, 0, entry.l, bodyStart + entry.o);
    if (n !== entry.l) throw new Error(`.fkb 数据块读取不完整：${key}`);
    const decipher = crypto.createDecipheriv("aes-256-gcm", packKey, Buffer.from(entry.iv, "base64"));
    decipher.setAAD(Buffer.from(key, "utf8"));
    decipher.setAuthTag(Buffer.from(entry.t, "base64"));
    const decrypted = Buffer.concat([decipher.update(ct), decipher.final()]);
    return entry.gz ? zlib.gunzipSync(decrypted) : decrypted;
  }

  function readFileUtf8(relPath) {
    const buf = readFileBuffer(relPath);
    return buf === null ? null : buf.toString("utf8");
  }

  function readJson(relPath) {
    const text = readFileUtf8(relPath);
    return text === null ? null : JSON.parse(text);
  }

  function close() {
    if (closed) return;
    closed = true;
    try {
      fs.closeSync(fd);
    } catch {}
  }

  return {
    header,
    hasFile,
    listFiles,
    readFileBuffer,
    readFileUtf8,
    readJson,
    close,
  };
}

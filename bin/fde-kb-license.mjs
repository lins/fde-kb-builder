#!/usr/bin/env node
/**
 * fde-kb-license — PKI Key Management, Offline .lic Issuer & .fkb Pack Encryptor CLI.
 *
 * Role separation:
 *  - Admin (sole holder of `issuer-master.key.json`):
 *      fde-kb-license init [--out-dir <dir>] [--name "FDE Team"]
 *      fde-kb-license sign --master <issuer-master.key.json> --user "张三(FDE012)" --machine "FDE-XXXX-XXXX-XXXX-XXXX" [--kbs "*"] [--days 90] [--epoch 1] [--out <file.lic>]
 *  - Any KB author (only needs public `issuer-public.json` or RSA `.pem`):
 *      fde-kb-license encrypt <pack-dir> --pub <issuer-public.json> [--out <file.fkb>] [--epoch 1]
 *  - Anyone:
 *      fde-kb-license inspect <file.lic|file.fkb>
 */
import fs from "node:fs";
import path from "node:path";
import {
  createEncryptedFkb,
  generateIssuerKeypair,
  inspectLicense,
  isFkbFile,
  readFkbHeader,
  signLicense,
} from "../server/fkb-crypto.mjs";

function parseArgs(argv) {
  const cmd = argv[0] || "";
  const flags = {};
  const positional = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[k] = next;
        i++;
      } else {
        flags[k] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { cmd, flags, positional };
}

function usage() {
  console.log(`Usage:
  fde-kb-license init [--out-dir <dir>] [--name "FDE Team"]
      生成管理员离线主私钥 (issuer-master.key.json，仅管理员保存) 与公开加密公钥 (issuer-public.json，可分发给任意 KB 作者)

  fde-kb-license sign --master <issuer-master.key.json> --user <姓名/工号> --machine <FDE-XXXX-XXXX-XXXX-XXXX> [--kbs "*"] [--days 90] [--epoch 1] [--org ""] [--out <file.lic>]
      为指定 FDE 机器签发离线 .lic 授权文件（一机一证，支持 * 通配所有库或逗号分隔指定库）

  fde-kb-license encrypt <pack-dir> --pub <issuer-public.json|pub.pem> [--out <file.fkb>] [--epoch 1]
      使用公开加密公钥将已编译成品目录加密打包为单文件 .fkb 密文包（无需管理员私钥）

  fde-kb-license inspect <file.lic | file.fkb>
      查看 .lic 授权详情或 .fkb 密文包头信息`);
}

async function main() {
  const { cmd, flags, positional } = parseArgs(process.argv.slice(2));
  if (!cmd || cmd === "-h" || cmd === "--help" || flags.help) {
    usage();
    process.exit(0);
  }

  if (cmd === "init") {
    const outDir = path.resolve(String(flags["out-dir"] || flags.out || "./fde-kb-keys"));
    const issuerName = String(flags.name || "FDE KB Issuer").trim();
    const { master, pub } = generateIssuerKeypair({ issuerName });
    fs.mkdirSync(outDir, { recursive: true });
    const masterPath = path.join(outDir, "issuer-master.key.json");
    const pubPath = path.join(outDir, "issuer-public.json");
    const encPemPath = path.join(outDir, "encrypt-public.pem");
    const signPemPath = path.join(outDir, "verify-public.pem");
    if (fs.existsSync(masterPath) && !flags.force) {
      console.error(`错误：${masterPath} 已存在，为避免误覆盖主私钥已中止（如确认覆盖请加 --force）`);
      process.exit(1);
    }
    fs.writeFileSync(masterPath, JSON.stringify(master, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.writeFileSync(pubPath, JSON.stringify(pub, null, 2), "utf8");
    fs.writeFileSync(encPemPath, pub.encPublicKeyPem, "utf8");
    fs.writeFileSync(signPemPath, pub.signPublicKeyPem, "utf8");
    console.log(`[fde-kb-license] 密钥初始化完成！`);
    console.log(`  - 管理员主私钥（机密，绝勿入库/外传）: ${masterPath}`);
    console.log(`  - 公开公钥包（可发给所有 KB 作者 & 构建分发版插件）: ${pubPath}`);
    console.log(`  - 加密公钥 PEM: ${encPemPath}`);
    console.log(`  - 验签公钥 PEM: ${signPemPath}`);
    console.log(`  - keyId: ${pub.keyId}  |  signKeyId: ${pub.signKeyId}`);
    return;
  }

  if (cmd === "sign") {
    const masterPath = String(flags.master || "").trim();
    const user = String(flags.user || "").trim();
    const machineCode = String(flags.machine || "").trim();
    if (!masterPath || !user || !machineCode) {
      console.error("缺少必填参数：--master <path> --user <姓名/工号> --machine <设备码>");
      process.exit(1);
    }
    const lic = signLicense(masterPath, {
      user,
      org: String(flags.org || ""),
      machineCode,
      kbs: String(flags.kbs || "*"),
      days: Number(flags.days || 90),
      expiresAt: flags.expires ? String(flags.expires) : "",
      epoch: Number(flags.epoch || 1),
      note: String(flags.note || ""),
    });
    const safeUser = user.replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g, "_");
    const outPath = path.resolve(
      String(flags.out || `${safeUser}-${lic.payload.machineCode.slice(-4)}-${lic.payload.expiresAt.slice(0, 10)}.lic`)
    );
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(lic, null, 2), "utf8");
    console.log(`[fde-kb-license] 离线授权签发成功 -> ${outPath}`);
    console.log(`  使用人: ${lic.payload.user}`);
    console.log(`  设备码: ${lic.payload.machineCode}`);
    console.log(`  授权库: ${lic.payload.kbs.join(", ")}`);
    console.log(`  有效期: 至 ${lic.payload.expiresAt} (epoch ${lic.payload.epoch})`);
    return;
  }

  if (cmd === "encrypt") {
    const packDir = positional[0] || String(flags.pack || "");
    const pubPath = String(flags.pub || flags["encrypt-pub"] || "").trim();
    if (!packDir || !pubPath) {
      console.error("Usage: fde-kb-license encrypt <pack-dir> --pub <issuer-public.json|pub.pem> [--out <file.fkb>] [--epoch 1]");
      process.exit(1);
    }
    const manifestPath = path.join(path.resolve(packDir), "kb.manifest.json");
    const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, "utf8")) : {};
    const defaultName = `${manifest.id || "kb"}-kb-v${manifest.version || "0.1.0"}.fkb`;
    const outPath = path.resolve(String(flags.out || path.join(path.dirname(path.resolve(packDir)), defaultName)));
    const info = createEncryptedFkb(packDir, outPath, pubPath, { epoch: Number(flags.epoch || 1) });
    console.log(`[fde-kb-license] 加密打包完成 -> ${info.outputPath}`);
    console.log(`  KB: ${info.kbId}@${info.version} | keyId=${info.keyId} | epoch=${info.epoch} | files=${info.fileCount} | size=${(info.bytes / 1024 / 1024).toFixed(2)} MB`);
    return;
  }

  if (cmd === "inspect") {
    const target = positional[0];
    if (!target || !fs.existsSync(target)) {
      console.error("请提供存在的 .lic 或 .fkb 文件路径");
      process.exit(1);
    }
    if (isFkbFile(target)) {
      const { header } = readFkbHeader(target);
      console.log(JSON.stringify({ type: "fkb", ...header, wrappedPackKey: "<rsa-oaep-encrypted>" }, null, 2));
    } else {
      const info = inspectLicense(target);
      console.log(JSON.stringify({ type: "lic", ...info }, null, 2));
    }
    return;
  }

  console.error(`未知子命令：${cmd}`);
  usage();
  process.exit(1);
}

main().catch((err) => {
  console.error(`[fde-kb-license] 错误：${err?.message || err}`);
  process.exit(1);
});

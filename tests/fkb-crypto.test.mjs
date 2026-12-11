import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  createEncryptedFkb,
  generateIssuerKeypair,
  getMachineIdentity,
  inspectLicense,
  isFkbFile,
  isKbAuthorized,
  openFkbVault,
  readFkbHeader,
  signLicense,
  verifyAndUnlockLicense,
} from "../server/fkb-crypto.mjs";
import { createBuilderService } from "../server/service.mjs";

test("PKI role separation: author encrypts .fkb with public key only; admin signs machine-bound .lic; anti-rollback & epoch enforced", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fkb-crypto-test-"));
  try {
    // 1. Admin initializes keypair
    const { master, pub } = generateIssuerKeypair({ issuerName: "FDE Security Admin" });
    const { master: attackerMaster } = generateIssuerKeypair({ issuerName: "Attacker" });
    const pubPath = path.join(tmp, "issuer-public.json");
    fs.writeFileSync(pubPath, JSON.stringify(pub, null, 2), "utf8");

    // 2. Fake compiled KB Pack
    const packDir = path.join(tmp, "demo-pack");
    fs.mkdirSync(path.join(packDir, "site"), { recursive: true });
    fs.mkdirSync(path.join(packDir, "rag", "docs"), { recursive: true });
    fs.writeFileSync(
      path.join(packDir, "kb.manifest.json"),
      JSON.stringify({ id: "secret-kb", name: "机密逆向库", version: "2.1.0", stats: { docCount: 1, chunkCount: 1 } }),
      "utf8"
    );
    fs.writeFileSync(path.join(packDir, "site", "index.html"), "<html><body><h1>Secret Page</h1></body></html>", "utf8");
    fs.writeFileSync(path.join(packDir, "rag", "docs", "01-core.md"), "# Core\nTop secret DPI rule 0x11EC", "utf8");
    fs.writeFileSync(
      path.join(packDir, "rag", "chunks.jsonl"),
      JSON.stringify({ kbId: "secret-kb", rel: "01-core.md", title: "Core", text: "Top secret DPI rule 0x11EC" }) + "\n",
      "utf8"
    );

    // 3. Author encrypts using ONLY issuer-public.json (no private key)
    const fkbPath = path.join(tmp, "secret-kb-v2.1.0.fkb");
    const encInfo = createEncryptedFkb(packDir, fkbPath, pubPath, { epoch: 1 });
    assert.equal(encInfo.kbId, "secret-kb");
    assert.equal(isFkbFile(fkbPath), true);
    // Ensure plaintext does NOT appear in .fkb raw bytes
    const rawFkb = fs.readFileSync(fkbPath);
    assert.equal(rawFkb.includes(Buffer.from("Top secret DPI rule 0x11EC")), false);

    // 4. Machine A vs Machine B
    const machineA = getMachineIdentity({ testOverride: "fde-laptop-A" });
    const machineB = getMachineIdentity({ testOverride: "competitor-laptop-B" });
    assert.notEqual(machineA.machineCode, machineB.machineCode);

    // 5. Admin signs .lic for Machine A
    const licA = signLicense(master, {
      user: "张三(FDE012)",
      machineCode: machineA.machineCode,
      kbs: ["*"],
      days: 90,
      epoch: 1,
    });
    const inspected = inspectLicense(licA);
    assert.equal(inspected.selfSignatureValid, true);
    assert.equal(inspected.user, "张三(FDE012)");

    // 6. Machine A unlocks .lic and decrypts .fkb in memory
    const clockFile = path.join(tmp, ".clock.dat");
    const unlocked = verifyAndUnlockLicense(licA, {
      machineCode: machineA.machineCode,
      trustedSignPublicKeyPem: pub.signPublicKeyPem,
      clockHwmFile: clockFile,
    });
    assert.equal(unlocked.valid, true);
    const { header } = readFkbHeader(fkbPath);
    assert.equal(isKbAuthorized(unlocked, header).ok, true);

    const vault = openFkbVault(fkbPath, unlocked.encPrivateKeyPem);
    try {
      assert.equal(vault.hasFile("site/index.html"), true);
      assert.ok(vault.readFileUtf8("rag/docs/01-core.md").includes("Top secret DPI rule 0x11EC"));
    } finally {
      vault.close();
    }

    // 7. Competitor Machine B is rejected
    const wrongMachine = verifyAndUnlockLicense(licA, {
      machineCode: machineB.machineCode,
      trustedSignPublicKeyPem: pub.signPublicKeyPem,
    });
    assert.equal(wrongMachine.valid, false);
    assert.equal(wrongMachine.code, "MACHINE_MISMATCH");

    // 8. Forged .lic signed by attacker's own keypair is rejected by pinned admin pubkey
    const attackerLic = signLicense(attackerMaster, {
      user: "Attacker",
      machineCode: machineB.machineCode,
      kbs: ["*"],
      days: 90,
    });
    const forgedCheck = verifyAndUnlockLicense(attackerLic, {
      machineCode: machineB.machineCode,
      trustedSignPublicKeyPem: pub.signPublicKeyPem,
    });
    assert.equal(forgedCheck.valid, false);
    assert.equal(forgedCheck.code, "BAD_SIGNATURE");

    // 9. Tampered expiry is rejected
    const tampered = JSON.parse(JSON.stringify(licA));
    tampered.payload.expiresAt = "2099-01-01T00:00:00.000Z";
    const tamperCheck = verifyAndUnlockLicense(tampered, {
      machineCode: machineA.machineCode,
      trustedSignPublicKeyPem: pub.signPublicKeyPem,
    });
    assert.equal(tamperCheck.valid, false);
    assert.equal(tamperCheck.code, "BAD_SIGNATURE");

    // 10. Clock rollback detection (> 12h backward)
    const futureNow = Date.now() + 5 * 86400 * 1000;
    assert.equal(
      verifyAndUnlockLicense(licA, {
        machineCode: machineA.machineCode,
        trustedSignPublicKeyPem: pub.signPublicKeyPem,
        nowMs: futureNow,
        clockHwmFile: clockFile,
      }).valid,
      true
    );
    const rolledBack = verifyAndUnlockLicense(licA, {
      machineCode: machineA.machineCode,
      trustedSignPublicKeyPem: pub.signPublicKeyPem,
      nowMs: futureNow - 2 * 86400 * 1000,
      clockHwmFile: clockFile,
    });
    assert.equal(rolledBack.valid, false);
    assert.equal(rolledBack.code, "CLOCK_ROLLBACK");

    // 11. Expired license rejected
    const expired = verifyAndUnlockLicense(licA, {
      machineCode: machineA.machineCode,
      trustedSignPublicKeyPem: pub.signPublicKeyPem,
      nowMs: Date.now() + 120 * 86400 * 1000,
    });
    assert.equal(expired.valid, false);
    assert.equal(expired.code, "EXPIRED");

    // 12. Epoch rotation: epoch 2 pack rejects epoch 1 license
    const fkbEpoch2 = path.join(tmp, "secret-kb-epoch2.fkb");
    createEncryptedFkb(packDir, fkbEpoch2, pubPath, { epoch: 2 });
    const h2 = readFkbHeader(fkbEpoch2).header;
    assert.equal(isKbAuthorized(unlocked, h2).ok, false);

    // 13. Per-KB restriction: license for ["dpi"] rejects "secret-kb"
    const dpiOnlyLic = signLicense(master, {
      user: "李四(FDE088)",
      machineCode: machineA.machineCode,
      kbs: ["dpi"],
      days: 30,
    });
    const dpiUnlocked = verifyAndUnlockLicense(dpiOnlyLic, {
      machineCode: machineA.machineCode,
      trustedSignPublicKeyPem: pub.signPublicKeyPem,
    });
    assert.equal(dpiUnlocked.valid, true);
    assert.equal(isKbAuthorized(dpiUnlocked, header).ok, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Builder HTTP /api/crypto endpoints enforce author vs admin separation", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fkb-builder-crypto-api-"));
  const authorSvc = createBuilderService({ dataDir: path.join(tmp, "author-data"), fdeKbHome: path.join(tmp, "fde-kb") });
  const adminSvc = createBuilderService({ dataDir: path.join(tmp, "admin-data"), fdeKbHome: path.join(tmp, "fde-kb") });

  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname.startsWith("/admin")) {
      adminSvc.handle(req, res, { subPath: u.pathname.slice("/admin".length), method: req.method });
    } else {
      authorSvc.handle(req, res, { subPath: u.pathname.slice("/author".length), method: req.method });
    }
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;

  try {
    // Admin initializes master key
    const initRes = await (
      await fetch(`${base}/admin/api/crypto/init-master`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ issuerName: "Test Admin" }),
      })
    ).json();
    assert.equal(initRes.ok, true);
    assert.equal(initRes.status.hasMasterKey, true);
    assert.ok(initRes.status.publicBundle.encPublicKeyPem);
    // Private keys must NEVER be leaked in HTTP response
    assert.equal(JSON.stringify(initRes).includes("PRIVATE KEY"), false);

    // Author saves ONLY public bundle
    const setPubRes = await (
      await fetch(`${base}/author/api/crypto/set-pub`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publicKey: JSON.stringify(initRes.status.publicBundle) }),
      })
    ).json();
    assert.equal(setPubRes.ok, true);
    assert.equal(setPubRes.crypto.hasEncryptPub, true);
    assert.equal(setPubRes.crypto.hasMasterKey, false);

    // Author CANNOT sign licenses
    const mCode = getMachineIdentity({ testOverride: "field-01" }).machineCode;
    const authorSign = await fetch(`${base}/author/api/crypto/sign-license`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user: "Hacker", machineCode: mCode }),
    });
    assert.equal(authorSign.status, 400);

    // Admin CAN sign license
    const adminSign = await (
      await fetch(`${base}/admin/api/crypto/sign-license`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user: "王五(FDE009)", machineCode: mCode, kbs: "*", days: 60 }),
      })
    ).json();
    assert.equal(adminSign.ok, true);
    assert.ok(fs.existsSync(adminSign.filePath));
    assert.equal(adminSign.summary.user, "王五(FDE009)");
  } finally {
    authorSvc.stop();
    adminSvc.stop();
    await new Promise((r) => srv.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

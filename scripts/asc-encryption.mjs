#!/usr/bin/env node
//
// Answer TestFlight's export-compliance question for one uploaded build, by
// reusing the encryption declaration already approved for this app.
//
// **Why this exists.** The app bundles its own cryptography (`duck-auth`:
// Noise, ChaChaPoly), so `ITSAppUsesNonExemptEncryption = NO` would be a false
// declaration — see `src-tauri/Info.ios.plist`. With the key unset, App Store
// Connect holds every build as "Missing Compliance" until somebody answers the
// questionnaire again by hand, and the plist's other way out
// (`ITSEncryptionExportComplianceCode`) only exists when Apple asked for and
// reviewed documents. The questionnaire's answer does not change between
// builds, so this attaches the one already on file to each new build instead.
//
// Needs the same App Store Connect key the upload uses:
//
//   APPLE_API_KEY        key id
//   APPLE_API_ISSUER     issuer id
//   APPLE_API_KEY_PATH   the .p8
//
//   node scripts/asc-encryption.mjs <bundle-id> <bundle-version>
//
// `<bundle-version>` is the build's full CFBundleVersion, which is what the
// API filters builds by. `tauri ios build --build-number 23` appends to the
// app version, so build 23 of 0.7.0 is `0.7.0.23` — a bare `23` matches
// nothing and the lookup waits out its deadline on "not visible yet".
//
// `ASC_ENCRYPTION_DECLARATION_ID` picks a declaration explicitly; otherwise
// the most recent approved one for the app is used.

import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";

const API = "https://api.appstoreconnect.apple.com/v1";
const POLL_MS = 30_000;
// Processing usually takes a few minutes; past this something is wrong and
// the build needs a look anyway.
const DEADLINE_MS = 45 * 60_000;

const [bundleId, buildNumber] = process.argv.slice(2);
if (!bundleId || !buildNumber) {
  console.error("usage: asc-encryption.mjs <bundle-id> <bundle-version>");
  process.exit(2);
}

const keyId = need("APPLE_API_KEY");
const issuer = need("APPLE_API_ISSUER");
const key = createPrivateKey(readFileSync(need("APPLE_API_KEY_PATH")));

function need(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`${name} is not set`);
    process.exit(2);
  }
  return value;
}

// ES256, as App Store Connect wants it: the signature is raw r||s rather than
// DER, which is what `ieee-p1363` asks node for. Tokens may live 20 minutes at
// most, and polling outlives that, so each request mints its own.
function token() {
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "ES256", kid: keyId, typ: "JWT" });
  const body = b64({ iss: issuer, iat: now, exp: now + 600, aud: "appstoreconnect-v1" });
  const sig = sign("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" });
  return `${head}.${body}.${sig.toString("base64url")}`;
}

async function asc(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const apps = await asc("GET", `/apps?filter[bundleId]=${encodeURIComponent(bundleId)}`);
const app = apps.data[0];
if (!app) throw new Error(`no app with bundle id ${bundleId}`);

// The build is not visible to the API until App Store Connect has picked the
// upload up, and a declaration cannot be attached while it is processing.
const started = Date.now();
let build;
for (;;) {
  const found = await asc("GET", `/builds?filter[app]=${app.id}&filter[version]=${buildNumber}`);
  build = found.data[0];
  const state = build?.attributes.processingState ?? "not visible yet";
  console.log(`build ${buildNumber}: ${state}`);
  if (state === "VALID") break;
  if (state === "FAILED" || state === "INVALID") throw new Error(`build ${buildNumber} is ${state}`);
  if (Date.now() - started > DEADLINE_MS) throw new Error(`build ${buildNumber} still ${state}, giving up`);
  await sleep(POLL_MS);
}

// Answered already — by hand in App Store Connect, or by an earlier attempt of
// this job. Nothing left to do, and no declaration is needed for it.
if (build.attributes.usesNonExemptEncryption != null) {
  console.log(`already answered (usesNonExemptEncryption=${build.attributes.usesNonExemptEncryption})`);
  process.exit(0);
}

let declarationId = process.env.ASC_ENCRYPTION_DECLARATION_ID;
if (!declarationId) {
  const decls = await asc("GET", `/appEncryptionDeclarations?filter[app]=${app.id}&limit=200`);
  for (const d of decls.data) {
    console.log(`declaration ${d.id}: ${d.attributes.appEncryptionDeclarationState} (${d.attributes.createdDate ?? "no date"})`);
  }
  const approved = decls.data
    .filter((d) => d.attributes.appEncryptionDeclarationState === "APPROVED")
    .sort((a, b) => (b.attributes.createdDate ?? "").localeCompare(a.attributes.createdDate ?? ""));
  if (!approved.length) {
    throw new Error(
      `no approved encryption declaration for this app (${decls.data.length} found, listed above) — ` +
        "answer the questionnaire once in App Store Connect, or set ASC_ENCRYPTION_DECLARATION_ID",
    );
  }
  declarationId = approved[0].id;
}
console.log(`declaration ${declarationId}`);

await asc("PATCH", `/builds/${build.id}/relationships/appEncryptionDeclaration`, {
  data: { type: "appEncryptionDeclarations", id: declarationId },
});
await asc("PATCH", `/builds/${build.id}`, {
  data: { type: "builds", id: build.id, attributes: { usesNonExemptEncryption: true } },
});
console.log(`build ${buildNumber} attached to declaration ${declarationId}`);

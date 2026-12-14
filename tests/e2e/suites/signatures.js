// Image signatures: the registry check for cosign signatures, trust rules,
// cosign (fake) verifying them, and the Images page, image page and
// Settings → Signatures
const fs = require("fs");
const path = require("path");
const { chromium, devices } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const BASE = "http://localhost:5001";
const CALLS = path.join(S, "cosign-calls.log");
const UNSIGNED = path.join(S, "registry-unsigned");
const NOSIG = path.join(S, "registry-nosig");
const GOOD_KEY = "-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEGOODKEYabcdef0123456789+/==\n-----END PUBLIC KEY-----";
const BAD_KEY = "-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEotherkeyabcdef0123456789+/==\n-----END PUBLIC KEY-----";
const GH = "https://token.actions.githubusercontent.com";

(async () => {
  const b = await chromium.launch(); const errors = []; global.pageErrors = errors;
  const login = async (opts, url) => { const ctx = await b.newContext(opts); const p = await ctx.newPage();
    p.on("pageerror", e => errors.push(e.message));
    p.on("console", m => m.type() === "error" && (m.location().url ?? "").startsWith(BASE) && errors.push(`${m.text()} ${m.location().url}`));
    await p.goto(BASE + url);
    await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
    return p; };
  const agent = (p, ...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", ...a, r)), args);
  const verifyCalls = () => calls().filter(c => / verify /.test(c));
  const attestCalls = () => calls().filter(c => / verify-attestation /.test(c));
  const calls = () => { try { return fs.readFileSync(CALLS, "utf-8").trim().split("\n").filter(Boolean); } catch (e) { return []; } };
  const waitIdle = async (p, ms = 60000) => { const end = Date.now() + ms; while (Date.now() < end) { const s = (await agent(p, "signatureStatus")).status; if (!s.checking && s.queued.length === 0) return true; await p.waitForTimeout(300); } return false; };
  const sigs = async p => (await agent(p, "imageList")).signatures;
  const checkNow = async (p, ids) => { await agent(p, "checkSignatures", ids); await p.waitForTimeout(200); return waitIdle(p); };
  const NGINX = "sha256:ddd4", JELLYFIN = "sha256:eee5", DANGLING = "sha256:jjj0";

  const p = await login({ viewport: { width: 1440, height: 1000 } }, "/images");
  await p.waitForSelector(".images-table", { timeout: 15000 }); await p.waitForTimeout(600);

  // Off by default
  const st0 = (await agent(p, "signatureStatus")).status;
  check("off by default, no rules", st0.settings.enabled === false && st0.rules.length === 0 && st0.settings.image.includes("cosign"), st0);
  const off = await agent(p, "checkSignatures", [ NGINX ]);
  check("off: no check", !off.ok && off.msg === "sigCheckOff", off);

  // On, no rules: signed or not, without cosign
  await agent(p, "setSignatureSetting", "enabled", true);
  check("checks finish", await checkNow(p, [ NGINX, JELLYFIN, DANGLING ]));
  let s = await sigs(p);
  check("cosign .sig tag: signed", s[NGINX]?.status === "signed" && s[NGINX].format === "sig" && s[NGINX].rule === "" && /^localhost:5055\/nginx@sha256:[a-f0-9]{64}$/.test(s[NGINX].digest), s[NGINX]);
  check("Sigstore bundle referrer: signed", s[JELLYFIN]?.status === "signed" && s[JELLYFIN].format === "bundle", s[JELLYFIN]);
  check("built locally: nothing to check", s[DANGLING]?.status === "local" && s[DANGLING].digest === "", s[DANGLING]);
  check("provenance in the fallback tag (no referrers API, like GHCR): attached", s[NGINX]?.provenance?.status === "present", s[NGINX]?.provenance);
  check("bundle without annotation is the signature, SLSA bundle the provenance", s[JELLYFIN]?.format === "bundle" && s[JELLYFIN]?.provenance?.status === "present", s[JELLYFIN]);
  check("default cosign image is cosign 3", st0.settings.image.endsWith(":v3.0.4"), st0.settings.image);
  check("no rule: cosign not started", calls().length === 0, calls());

  // Rules: validation
  const bad = async (rule, msg) => { const r = await agent(p, "saveSignatureRule", rule); return !r.ok && r.msg === msg; };
  check("rule: bad pattern refused", await bad({ pattern: "../x", kind: "keyless", identity: "x", issuer: GH }, "sigRuleBadPattern"));
  check("rule: bad identity refused", await bad({ pattern: "nginx", kind: "keyless", identity: "(", issuer: GH }, "sigRuleBadIdentity"));
  check("rule: issuer must be https", await bad({ pattern: "nginx", kind: "keyless", identity: "x", issuer: "http://x" }, "sigRuleBadIssuer"));
  check("rule: bad key refused", await bad({ pattern: "nginx", kind: "key", publicKey: "not a key" }, "sigRuleBadKey"));

  // Keyless rule that matches
  let r = await agent(p, "saveSignatureRule", { pattern: "localhost:5055/nginx", kind: "keyless", identity: "^https://github.com/nginx/.*", issuer: GH, note: "nginx CI" });
  check("rule saved", r.ok && r.status.rules.length === 1 && r.status.rules[0].id.length >= 8, r);
  const nginxRule = r.status.rules[0];
  await checkNow(p, [ NGINX ]);
  s = await sigs(p);
  check("keyless: verified with signer and issuer", s[NGINX].status === "verified" && s[NGINX].signer.includes("github.com/nginx/docker-nginx") && s[NGINX].issuer === GH && s[NGINX].rule === "localhost:5055/nginx", s[NGINX]);
  const call = verifyCalls().at(-1) ?? "";
  check("cosign: keyless flags, http registry, host network", call.includes("--certificate-identity-regexp ^(?:https://github.com/nginx/.*)$") && call.includes(`--certificate-oidc-issuer ${GH}`)
    && call.includes("--allow-http-registry") && call.includes("--network host") && call.includes("kontama-cosign-cache:/cache") && call.endsWith(s[NGINX].digest), call);
  check("cosign 3: old .sig format asked for", call.includes("--new-bundle-format=false"), call);
  const pv = s[NGINX].provenance ?? {};
  check("provenance verified: repository, workflow, ref, commit, run", pv.status === "verified" && pv.repository === "https://github.com/nginx/docker-nginx" && pv.workflow === ".github/workflows/build.yml"
    && pv.ref === "refs/heads/main" && pv.commit === "0123456789abcdef0123456789abcdef01234567" && pv.runUrl.includes("/actions/runs/123"), pv);
  const att = attestCalls().at(-1) ?? "";
  check("verify-attestation: SLSA type, bundles, same identity", att.includes("--type slsaprovenance1") && att.includes("--new-bundle-format=true") && att.includes("--certificate-identity-regexp ^(?:https://github.com/nginx/.*)$"), att);

  // No signature, but a provenance verified with the rule's signer: attested
  fs.writeFileSync(NOSIG, "");
  await checkNow(p, [ NGINX ]);
  s = await sigs(p);
  check("provenance only: not signed, provenance verified", s[NGINX].status === "unsigned" && s[NGINX].rule === "localhost:5055/nginx" && s[NGINX].provenance?.status === "verified", s[NGINX]);
  await p.goto(BASE + "/images"); await p.waitForSelector(".images-table"); await p.waitForTimeout(800);
  const attRow = await p.locator(".images-table tbody tr:has-text('localhost:5055/nginx') .images-table__sig").first().innerText();
  await p.locator(".images-table tbody tr:has-text('localhost:5055/nginx')").first().screenshot({ path: S + "/signatures-attested-row.png" });
  check("images: provenance only shows as attested", attRow.includes("Attested") && !attRow.includes("Not signed"), attRow);
  await p.locator(".images-table tbody tr:has-text('localhost:5055/nginx') .images-table__sig-link").first().click(); await p.waitForSelector(".image-sig", { timeout: 10000 }); await p.waitForTimeout(400);
  check("image page: the badge opens the origin tab", p.url().includes("tab=origin"));
  const attPanel = await p.innerText(".image-sig");
  await p.click("#image-tab-overview"); await p.waitForSelector("#image-origin .image-page__sig");
  check("image page: origin card says attested", (await p.innerText("#image-origin .image-page__sig")).includes("Attested"), await p.innerText("#image-origin"));
  await p.screenshot({ path: S + "/signatures-attested-page.png", fullPage: true });
  check("image page: the signature itself stays not signed, explained", attPanel.includes("Not signed") && attPanel.includes("counts as attested"), attPanel);
  check("provenance only: the agent says attested", s[NGINX].attested === true, s[NGINX]);
  // A keyless rule can require the signature: then the provenance alone doesn't do
  await agent(p, "saveSignatureRule", { ...nginxRule, requireSignature: true });
  check("rule: require signature saved", (await agent(p, "signatureStatus")).status.rules[0].requireSignature === true);
  s = await sigs(p);
  check("signature required: provenance alone isn't attested", s[NGINX].status === "unsigned" && s[NGINX].attested === false && s[NGINX].provenance?.status === "verified", s[NGINX]);
  await p.goto(BASE + "/images"); await p.waitForSelector(".images-table"); await p.waitForTimeout(800);
  const reqRow = await p.locator(".images-table tbody tr:has-text('localhost:5055/nginx') .images-table__sig").first().innerText();
  check("images: signature required shows not signed", reqRow.includes("Not signed"), reqRow);
  await p.goto(BASE + "/settings/signatures"); await p.waitForSelector(".sig-rule"); await p.waitForTimeout(400);
  check("rule list: signature required shown", (await p.innerText(".sig-rule[data-rule='localhost:5055/nginx']")).includes("signature required"));
  await p.click(".sig-rule[data-rule='localhost:5055/nginx'] .sig-rule-edit"); await p.waitForSelector("#sig-rule-require");
  check("dialog: require signature checked for the keyless rule", await p.isChecked("#sig-rule-require"));
  await p.click(".sig-rule-kind-key"); await p.waitForTimeout(200);
  check("dialog: no such option for key rules", await p.locator("#sig-rule-require").count() === 0);
  await p.keyboard.press("Escape"); await p.waitForTimeout(300);
  // A key rule always requires its signature: a keyless provenance from CI must not stand in for the key
  await agent(p, "saveSignatureRule", { ...nginxRule, kind: "key", publicKey: GOOD_KEY, provIdentity: "^https://github.com/nginx/.*", provIssuer: GH });
  await checkNow(p, [ NGINX ]);
  s = await sigs(p);
  check("key rule: provenance verified, but not signed with the key is no attestation", s[NGINX].status === "unsigned" && s[NGINX].provenance?.status === "verified" && s[NGINX].attested === false, s[NGINX]);
  await agent(p, "saveSignatureRule", nginxRule);
  check("rule back to keyless, no signature required", !(await agent(p, "signatureStatus")).status.rules[0].requireSignature);
  fs.rmSync(NOSIG);
  await checkNow(p, [ NGINX ]);
  check("signature back: verified again", (await sigs(p))[NGINX].status === "verified");

  // 16.2 The identity has to match the whole certificate identity, not a part of it
  for (const [ identity, want ] of [ [ "github.com/nginx/", "invalid" ], [ "^https://github.com/nginx/", "invalid" ], [ "https://github.com/nginx/docker-nginx/.*", "verified" ], [ "^https://github.com/nginx/.*", "verified" ] ]) {
    await agent(p, "saveSignatureRule", { ...nginxRule, identity });
    await checkNow(p, [ NGINX ]);
    const got = (await sigs(p))[NGINX];
    check(`16.2 identity ${identity}: ${want}`, got.status === want && (verifyCalls().at(-1) ?? "").includes(`--certificate-identity-regexp ^(?:${identity.replace(/^\^/, "")})$`), got);
  }

  // ... and one that doesn't
  await agent(p, "saveSignatureRule", { ...nginxRule, identity: "^https://github.com/someone-else/.*" });
  await checkNow(p, [ NGINX ]);
  s = await sigs(p);
  check("keyless: other signer is invalid, with cosign's reason", s[NGINX].status === "invalid" && s[NGINX].message.includes("none of the expected identities"), s[NGINX]);
  check("provenance from another signer: doesn't match", s[NGINX].provenance?.status === "invalid" && s[NGINX].provenance.message.includes("no matching attestations"), s[NGINX].provenance);
  check("rule changed, not added", (await agent(p, "signatureStatus")).status.rules.length === 1);

  // Key rule for the whole registry; the more specific nginx rule still wins
  r = await agent(p, "saveSignatureRule", { pattern: "localhost:5055/*", kind: "key", publicKey: GOOD_KEY });
  check("second rule", r.ok && r.status.rules.length === 2);
  const keyRule = r.status.rules.find(x => x.kind === "key");
  await checkNow(p, [ NGINX, JELLYFIN ]);
  s = await sigs(p);
  check("most specific rule applies", s[NGINX].rule === "localhost:5055/nginx" && s[NGINX].status === "invalid", s[NGINX]);
  check("cosign can't reach Sigstore: an error, not a verdict", s[JELLYFIN].status === "error" && s[JELLYFIN].message.includes("tuf-repo-cdn.sigstore.dev") && s[JELLYFIN].rule === "localhost:5055/*", s[JELLYFIN]);
  check("bundle signature: new bundle format asked for", verifyCalls().some(c => c.includes("/jellyfin@") && c.includes("--new-bundle-format=true")));
  check("provenance check failing: an error too", s[JELLYFIN].provenance?.status === "error" && s[JELLYFIN].provenance.message.includes("tuf-repo-cdn"), s[JELLYFIN].provenance);
  check("public key passed in the environment", calls().some(c => c.includes("COSIGN_PUBLIC_KEY=<key>") && c.includes("--key env://COSIGN_PUBLIC_KEY")) && !calls().some(c => c.includes("GOODKEY")));

  r = await agent(p, "deleteSignatureRule", nginxRule.id);
  check("rule deleted", r.ok && r.status.rules.length === 1);
  await checkNow(p, [ NGINX ]);
  s = await sigs(p);
  check("key: verified", s[NGINX].status === "verified" && s[NGINX].signer === "key" && s[NGINX].rule === "localhost:5055/*", s[NGINX]);
  await agent(p, "saveSignatureRule", { ...keyRule, publicKey: BAD_KEY });
  await checkNow(p, [ NGINX ]);
  check("key: other key is invalid", (await sigs(p))[NGINX].status === "invalid");

  // Not signed, but a rule expects it
  fs.writeFileSync(UNSIGNED, "");
  await checkNow(p, [ JELLYFIN ]);
  s = await sigs(p);
  check("unsigned with a rule", s[JELLYFIN].status === "unsigned" && s[JELLYFIN].rule === "localhost:5055/*" && s[JELLYFIN].format === "", s[JELLYFIN]);
  fs.rmSync(UNSIGNED);

  // Cosign image setting
  check("cosign image: bad refused", !(await agent(p, "setSignatureSetting", "image", "--privileged")).ok);
  await agent(p, "setSignatureSetting", "image", "example.com/cosign:test");
  await checkNow(p, [ NGINX ]);
  check("cosign image used", (verifyCalls().at(-1) ?? "").includes(" example.com/cosign:test verify "), verifyCalls().at(-1));
  check("cosign of unknown version: no bundle flag", !(verifyCalls().at(-1) ?? "").includes("--new-bundle-format"), verifyCalls().at(-1));
  await agent(p, "setSignatureSetting", "image", "ghcr.io/sigstore/cosign/cosign:v3.0.4");
  await agent(p, "saveSignatureRule", { ...keyRule, publicKey: GOOD_KEY });
  await checkNow(p, [ NGINX, JELLYFIN ]);

  check("image details carry the signature", (await agent(p, "imageDetails", NGINX)).signature?.status === "verified");

  // A cosign 3 signature bundle on a registry without referrers API (GHCR):
  // only the fallback tag sha256-<digest> lists it
  const IMAGES = path.join(S, "images.jsonl");
  const before = fs.readFileSync(IMAGES, "utf-8");
  fs.appendFileSync(IMAGES, '{"ID":"sha256:gha1","Repository":"localhost:5055/ghcrapp","Tag":"1","Size":"10MB","CreatedAt":"2026-12-01 09:00:00 +0100 CET"}\n');
  await checkNow(p, [ "sha256:gha1" ]);
  const gh = (await sigs(p))["sha256:gha1"];
  check("fallback tag: signature bundle found and verified", gh?.format === "bundle" && gh.status === "verified" && !gh.provenance, gh);
  // Keyless: cosign 3 prints no signer for a bundle; it's read from the bundle's certificate
  const acme = await agent(p, "saveSignatureRule", { pattern: "localhost:5055/ghcrapp", kind: "keyless", identity: "^https://github.com/acme/.*", issuer: GH });
  await checkNow(p, [ "sha256:gha1" ]);
  const gk = (await sigs(p))["sha256:gha1"];
  check("bundle: signer and issuer from its certificate", gk?.status === "verified" && gk.signer === "https://github.com/acme/app/.github/workflows/release.yml@refs/tags/v1" && gk.issuer === GH, gk);
  await agent(p, "deleteSignatureRule", acme.status.rules.find(x => x.pattern === "localhost:5055/ghcrapp").id);
  // Signed with a key, plus a keyless provenance (Arcane): cosign 3's keyless
  // verify passes on the provenance, which must not count as the signature
  fs.appendFileSync(IMAGES, '{"ID":"sha256:kya1","Repository":"localhost:5055/keyapp","Tag":"1","Size":"10MB","CreatedAt":"2026-12-01 09:00:00 +0100 CET"}\n');
  const kr = await agent(p, "saveSignatureRule", { pattern: "localhost:5055/keyapp", kind: "keyless", identity: "^https://github.com/acme/.*", issuer: GH });
  await checkNow(p, [ "sha256:kya1" ]);
  const ky = (await sigs(p))["sha256:kya1"];
  check("key-signed bundle under a keyless rule: not verified", ky?.status === "invalid" && /made with a key/.test(ky.message) && !ky.signer && !ky.issuer, ky);
  await agent(p, "deleteSignatureRule", kr.status.rules.find(x => x.pattern === "localhost:5055/keyapp").id);
  // A key rule verifies the signature; the keyless provenance can't be checked with a key
  const kk = await agent(p, "saveSignatureRule", { pattern: "localhost:5055/keyapp", kind: "key", publicKey: GOOD_KEY });
  const attestBefore = attestCalls().length;
  await checkNow(p, [ "sha256:kya1" ]);
  const kv = (await sigs(p))["sha256:kya1"];
  check("key rule: signature verified with the key", kv?.status === "verified" && kv.signer === "key", kv);
  check("key rule: keyless provenance not checked, details from the bundle", kv?.provenance?.status === "unchecked" && /signed keyless by https:\/\/github.com\/acme\/app\//.test(kv.provenance.message) && kv.provenance.repository === "https://github.com/acme/keyapp" && kv.provenance.commit.startsWith("b2ab332"), kv?.provenance);
  check("key rule: no verify-attestation run for it", attestCalls().length === attestBefore, attestCalls().slice(attestBefore));
  await p.goto(BASE + "/images/" + encodeURIComponent("sha256:kya1") + "?tab=origin"); await p.waitForSelector(".image-prov__state", { timeout: 10000 });
  check("image page: provenance shown as not checked", (await p.innerText(".image-prov__state")).includes("Not checked") && (await p.innerText(".image-sig")).includes("unverified"), await p.innerText(".image-sig"));
  // The key rule can name a keyless signer for the provenance
  const badProv = await agent(p, "saveSignatureRule", { pattern: "localhost:5055/keyapp", kind: "key", publicKey: GOOD_KEY, provIdentity: "(", provIssuer: GH });
  check("provenance signer: bad expression refused", !badProv.ok && badProv.msg === "sigRuleBadIdentity", badProv);
  const kid = kk.status.rules.find(x => x.pattern === "localhost:5055/keyapp").id;
  await agent(p, "saveSignatureRule", { id: kid, pattern: "localhost:5055/keyapp", kind: "key", publicKey: GOOD_KEY, provIdentity: "^https://github.com/acme/.*", provIssuer: GH });
  const attestBefore2 = attestCalls().length;
  await checkNow(p, [ "sha256:kya1" ]);
  const kp = (await sigs(p))["sha256:kya1"];
  const att2 = attestCalls().slice(attestBefore2).join("\n");
  check("key rule + provenance signer: signature by key, provenance verified keyless", kp?.status === "verified" && kp.signer === "key" && kp.provenance?.status === "verified" && kp.provenance.repository === "https://github.com/acme/keyapp", kp);
  check("key rule + provenance signer: verify-attestation keyless, without the key", att2.includes("--certificate-identity-regexp ^(?:https://github.com/acme/.*)$") && !att2.includes("--key"), att2);
  await p.goto(BASE + "/settings/signatures"); await p.waitForSelector(".sig-rule[data-rule='localhost:5055/keyapp']", { timeout: 10000 });
  check("rule list: provenance signer shown", (await p.innerText(".sig-rule[data-rule='localhost:5055/keyapp']")).includes("provenance: ^https://github.com/acme/"));
  await p.locator(".sig-rule[data-rule='localhost:5055/keyapp'] .sig-rule-edit").click(); await p.waitForSelector("#sig-rule-prov-identity");
  check("dialog: provenance section open and prefilled", await p.locator(".sig-rule-form__prov").evaluate(d => d.open) && (await p.inputValue("#sig-rule-prov-identity")) === "^https://github.com/acme/.*" && (await p.inputValue("#sig-rule-prov-issuer")) === GH);
  await p.screenshot({ path: S + "/signatures-dialog-prov.png" });
  await p.keyboard.press("Escape"); await p.waitForTimeout(300);
  await agent(p, "deleteSignatureRule", kid);
  fs.writeFileSync(IMAGES, before);

  // Settings page
  await p.goto(BASE + "/settings/signatures"); await p.waitForSelector(".sig-rule", { timeout: 10000 }); await p.waitForTimeout(400);
  check("settings: on, rule listed", (await p.locator("#sig-enabled").getAttribute("aria-checked")) === "true" && await p.locator(".sig-rule").count() === 1 && (await p.innerText(".sig-rule")).includes("localhost:5055/*"), await p.innerText(".sig-rules"));
  check("settings: network note", (await p.innerText(".sig-page")).includes("tuf-repo-cdn.sigstore.dev"));
  await p.click("#sig-rule-add"); await p.waitForSelector("#sig-rule-pattern");
  await p.fill("#sig-rule-pattern", "../x"); await p.fill("#sig-rule-identity", "x"); await p.click(".modal .btn-primary"); await p.waitForSelector(".sig-rule-form__error");
  check("dialog: error stays in the dialog", (await p.innerText(".sig-rule-form__error")).includes("registry/repository"));
  await p.fill("#sig-rule-pattern", "nginx");
  check("dialog: short Docker Hub name shown in full", (await p.innerText("#sig-rule-pattern-hint")).includes("docker.io/library/nginx"));
  await p.fill("#sig-rule-pattern", "localhost:5055/nginx");
  check("dialog: GitHub Actions issuer by default", (await p.inputValue("#sig-rule-issuer")) === GH);
  await p.fill("#sig-rule-identity", "^https://github.com/nginx/.*"); await p.fill("#sig-rule-note", "nginx CI");
  await p.screenshot({ path: S + "/signatures-dialog.png" });
  await p.click(".modal .btn-primary"); await p.waitForSelector(".sig-rule[data-rule='localhost:5055/nginx']");
  check("dialog: rule added", await p.locator(".sig-rule").count() === 2 && (await p.innerText(".sig-rule[data-rule='localhost:5055/nginx']")).includes("GitHub Actions"));
  await p.locator(".sig-rule[data-rule='localhost:5055/*'] .sig-rule-edit").click(); await p.waitForSelector("#sig-rule-key");
  check("edit: key rule prefilled", (await p.inputValue("#sig-rule-key")).includes("GOODKEY") && (await p.getAttribute(".sig-rule-kind-key", "aria-checked")) === "true");
  await p.keyboard.press("Escape"); await p.waitForTimeout(300);
  await p.click("#sig-check-all-now"); await p.waitForSelector(".toast, [role=alert], .dk-toast", { timeout: 5000 }).catch(() => {}); await p.waitForTimeout(1000);
  check("check all finishes", await waitIdle(p, 180000));
  await p.screenshot({ path: S + "/signatures-settings.png", fullPage: true });

  // Images page
  await p.goto(BASE + "/images"); await p.waitForSelector(".images-table"); await p.waitForTimeout(800);
  // A narrower window with the extra columns on: the name keeps its room, the table scrolls in its panel
  for (const w of [ 1050, 820 ]) {
    await p.setViewportSize({ width: w, height: 1000 }); await p.waitForTimeout(300);
    const nameW = await p.locator(".images-table thead th:not(.dk-table__check)").first().evaluate(th => th.getBoundingClientRect().width);
    const rowH = await p.locator(".images-table tbody tr").first().evaluate(tr => tr.getBoundingClientRect().height);
    check(`${w}px: name column keeps its width, rows stay low`, nameW >= 280 && rowH < 140, [ nameW, rowH ]);
    check(`${w}px: no page scrollbar`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), await p.evaluate(() => [ document.documentElement.scrollWidth, innerWidth ]));
  }
  await p.screenshot({ path: "sig-narrow.png" });
  await p.setViewportSize({ width: 1440, height: 1000 }); await p.waitForTimeout(300);
  const rowSig = async name => p.locator(`.images-table tbody tr:has-text('${name}') .images-table__sig`).innerText();
  check("images: signature column", (await p.innerText(".images-table thead")).includes("Signature"));
  check("images: verified", (await rowSig("localhost:5055/nginx")).includes("Verified"), await rowSig("localhost:5055/nginx"));
  check("images: check failed", (await rowSig("localhost:5055/jellyfin")).includes("Check failed"));
  check("images: built locally", (await p.locator(".images-table tbody tr:has-text('kkk1'), .images-table tbody tr:has-text('Untagged')").first().locator(".images-table__sig").innerText()).includes("Built locally"));
  check("images: check button", await p.locator("#sig-check-all").count() === 1);
  await p.screenshot({ path: S + "/signatures-images.png" });

  // Image page
  await p.locator(".images-table tbody tr:has-text('localhost:5055/nginx') .images-table__sig-link").click(); await p.waitForSelector(".image-sig", { timeout: 10000 }); await p.waitForTimeout(400);
  const panel = await p.innerText(".image-sig");
  check("image page: verified with signer, rule, format", panel.includes("Verified") && panel.includes("github.com/nginx/docker-nginx") && panel.includes("localhost:5055/nginx") && panel.includes("cosign signature tag"), panel);
  check("image page: provenance verified with repository, workflow, commit and run", panel.includes("Build provenance") && panel.includes("https://github.com/nginx/docker-nginx · .github/workflows/build.yml")
    && panel.includes("0123456789ab") && panel.includes("Open the run"), panel);
  check("image page: commit links to GitHub", (await p.locator(".image-prov__commit a").getAttribute("href")) === "https://github.com/nginx/docker-nginx/commit/0123456789abcdef0123456789abcdef01234567");
  await p.click("#image-sig-check"); await p.waitForTimeout(1000); await waitIdle(p); await p.waitForTimeout(1500);
  check("image page: check again", (await p.innerText(".image-sig")).includes("Verified"));
  await p.screenshot({ path: S + "/signatures-imagepage.png", fullPage: true });
  await p.click("#image-tab-overview"); await p.waitForSelector("#image-origin");
  const card = await p.innerText("#image-origin");
  check("image page: origin card with badge and where it was built", card.includes("Verified") && card.includes("nginx/docker-nginx"), card);
  await p.click("#image-origin .image-origin__details"); await p.waitForSelector(".image-sig");
  check("origin card: details open the tab", p.url().includes("tab=origin"));
  await p.goto(BASE + "/images/" + encodeURIComponent(JELLYFIN) + "?tab=origin"); await p.waitForSelector(".image-sig"); await p.waitForTimeout(400);
  const jf = await p.innerText(".image-sig");
  check("image page: error says it's no verdict", jf.includes("Check failed") && jf.includes("says nothing about the signature") && jf.includes("tuf-repo-cdn.sigstore.dev") && jf.includes("Sigstore bundle"), jf);
  await p.click(".image-sig__rules"); await p.waitForSelector(".sig-rule");
  check("image page: link to the rules", p.url().includes("/settings/signatures"));

  // Delete a rule in the UI
  await p.locator(".sig-rule[data-rule='localhost:5055/nginx'] .sig-rule-delete").click(); await p.waitForSelector(".modal .btn-danger");
  await p.click(".modal .btn-danger"); await p.waitForTimeout(800);
  check("rule deleted in the UI", await p.locator(".sig-rule").count() === 1);

  // German
  await p.evaluate(() => { localStorage.locale = "de"; }); await p.reload(); await p.waitForSelector(".sig-rule"); await p.waitForTimeout(400);
  check("german", (await p.innerText(".sig-page")).includes("Vertrauensregeln") && (await p.innerText(".sig-page")).includes("Öffentlicher Schlüssel"));
  await p.evaluate(() => { localStorage.locale = "en"; });

  // Phone
  const m = await login({ ...devices["iPhone 13"] }, "/settings/signatures");
  await m.waitForSelector(".sig-rule", { timeout: 15000 }); await m.waitForTimeout(600);
  check("phone settings: no sideways scroll", !(await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
  await m.screenshot({ path: S + "/signatures-phone.png", fullPage: true });
  await m.goto(BASE + "/images"); await m.waitForSelector(".image-card"); await m.waitForTimeout(600);
  check("phone images: signature on the cards", (await m.locator(".image-card:has-text('localhost:5055/nginx') .image-card__sig").innerText()).includes("Verified"));

  // Off: no column, no panel
  await agent(p, "setSignatureSetting", "enabled", false);
  await p.goto(BASE + "/images"); await p.waitForSelector(".images-table"); await p.waitForTimeout(600);
  check("off: no signature column", !(await p.innerText(".images-table thead")).includes("Signature") && await p.locator("#sig-check-all").count() === 0);
  await p.goto(BASE + "/images/" + encodeURIComponent(NGINX)); await p.waitForSelector(".image-facts"); await p.waitForTimeout(400);
  check("off: no origin tab, a dashed card instead", await p.locator(".image-sig").count() === 0 && await p.locator("#image-tab-origin").count() === 0 && await p.locator("#image-origin.status-card--off").count() === 1);

  // Leave the check off for any later run
  await agent(p, "setSignatureSetting", "enabled", false);
  check("no page errors", errors.length === 0, errors.slice(0, 3));
  await b.close();
  console.log(fails ? `${fails} FAILED` : "PASS all");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log("FAIL crashed", e.message, JSON.stringify((global.pageErrors ?? []).slice(0, 3))); process.exit(1); });

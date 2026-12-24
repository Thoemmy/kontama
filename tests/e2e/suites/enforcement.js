// Enforcement (Settings → Enforcement): images that fail a trust rule or
// have critical vulnerabilities on the KEV list don't start; images are
// pulled and checked first; pulled images that fail aren't used; going
// ahead anyway; scheduled updates stop; the activity log.
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const BASE = "http://localhost:5001";
const GH = "https://token.actions.githubusercontent.com";
const read = f => { try { return fs.readFileSync(path.join(S, f), "utf-8"); } catch (e) { return ""; } };
const images = () => read("images.jsonl").split("\n").filter(Boolean).map(l => JSON.parse(l));
const idOf = (repo, tag) => images().find(r => r.Repository === repo && r.Tag === tag)?.ID;
const ups = stack => read("docker-calls.log").split("\n").filter(l => l.startsWith(stack + " compose") && / up /.test(l + " ")).length;

(async () => {
  const b = await chromium.launch(); const errors = [];
  const ctx = await b.newContext({ viewport: { width: 1400, height: 1000 } });
  const p = await ctx.newPage();
  p.on("pageerror", e => errors.push(e.message));
  p.on("console", m => m.type() === "error" && (m.location().url ?? "").startsWith(BASE) && errors.push(`${m.text()} ${m.location().url}`));
  await p.goto(BASE + "/settings/enforcement");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
  await p.waitForSelector(".enf-page", { timeout: 15000 });
  const agent = (...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", ...a, r)), args);

  // What the other suites left, to put back at the end
  const scanBefore = (await agent("scanStatus")).status?.settings ?? { enabled: false };
  const sigBefore = (await agent("signatureStatus")).status ?? { settings: { enabled: false }, rules: [] };
  await agent("setScanSetting", "enabled", false);
  await agent("setSignatureSetting", "enabled", false);
  // Rules left by the signatures suite: a more specific one would win over this suite's
  for (const old of sigBefore.rules ?? []) { await agent("deleteSignatureRule", old.id); }

  // The settings page: off by default; the parts need their checks
  await p.reload(); await p.waitForSelector("#enf-enabled", { timeout: 10000 });
  check("in the settings menu", await p.locator("a[href*='/settings/enforcement']").count() >= 1);
  check("off by default", await p.locator("#enf-enabled").getAttribute("aria-checked") === "false" && await p.locator("#enf-kev").isDisabled());
  let st = await agent("enforcementStatus");
  check("status: off, both parts on by default", st.ok && st.status.settings.enabled === false && st.status.settings.signatures && st.status.settings.kev, st);
  await p.click("#enf-enabled");
  await p.waitForSelector(".enf-warn-scans", { timeout: 5000 }).catch(() => {});
  check("turned on from the page", (await agent("enforcementStatus")).status.settings.enabled === true);
  check("warns: scans and signature checks are off", await p.locator(".enf-warn-scans").count() === 1 && await p.locator(".enf-warn-signatures").count() === 1);
  check("bad setting refused", !(await agent("setEnforcementSetting", "enabled", "yes")).ok && !(await agent("setEnforcementSetting", "nope", true)).ok);

  // With neither check on, nothing is enforced
  let before = ups("demo");
  let r = await agent("startStack", "demo");
  check("nothing enforced while its checks are off", r.ok && ups("demo") === before + 1, r);

  await agent("setScanSetting", "enabled", true);
  await agent("setSignatureSetting", "enabled", true);
  await p.reload(); await p.waitForSelector("#enf-enabled", { timeout: 10000 });
  check("no warnings once the checks are on", await p.locator(".enf-warn-scans, .enf-warn-signatures").count() === 0);
  await p.waitForTimeout(600); await p.screenshot({ path: path.join(S, "enforcement-settings.png") });

  // Trust rules: a rule nginx's signature doesn't match
  await agent("setEnforcementSetting", "kev", false);
  const rule = { pattern: "localhost:5055/*", kind: "keyless", identity: "^https://github.com/someone-else/.*", issuer: GH, note: "enforcement test" };
  let saved = await agent("saveSignatureRule", rule);
  const ruleId = saved.status.rules.find(x => x.note === "enforcement test")?.id;
  before = ups("demo");
  r = await agent("startStack", "demo");
  const sigReason = r.blocked?.[0]?.reasons?.[0];
  check("trust rule: start blocked", !r.ok && r.msg === "enforcementBlocked" && r.blocked?.[0]?.image === "localhost:5055/nginx:alpine" && sigReason?.kind === "signature" && sigReason?.status === "invalid" && sigReason?.rule === "localhost:5055/*", r);
  check("trust rule: nothing started", ups("demo") === before);

  // The dialog on the stack page, and going ahead anyway
  await p.goto(BASE + "/compose/demo");
  await p.waitForSelector(".stack-toolbar", { timeout: 10000 });
  await p.locator(".stack-toolbar button:has-text('Restart')").first().click();
  await p.waitForSelector(".enforcement-dialog", { timeout: 20000 });
  const dlg = await p.innerText(".enforcement-dialog");
  check("dialog: image and reason", dlg.includes("Blocked by enforcement") && dlg.includes("localhost:5055/nginx:alpine") && dlg.includes("doesn't match the trust rule localhost:5055/*") && dlg.includes("Restart anyway"), dlg);
  await p.waitForTimeout(600); await p.screenshot({ path: path.join(S, "enforcement-dialog.png") });
  const okBtn = p.locator(".enforcement-dialog .modal-footer .btn", { hasText: "Restart anyway" });
  check("dialog: a reason is asked for, Restart anyway waits for it", await p.locator(".enforcement-dialog textarea[required]").count() === 1 && await okBtn.isDisabled());
  await p.fill(".enforcement-dialog textarea", "Hotfix, signature follows tomorrow");
  check("dialog: with a reason it can go ahead", await okBtn.isEnabled());
  await okBtn.click();
  await p.waitForFunction(() => JSON.parse(localStorage.getItem("kontama.tasks") || "[]")[0]?.kind === "restart", null, { timeout: 15000 }).catch(() => {});
  const act = await agent("activityList", 20);
  const entries = act.activity ?? [];
  check("override logged with the user and the reason", entries.some(e => e.stack === "demo" && e.action === "enforce_override" && e.username === "admin" && (e.detail ?? "").includes("nginx") && (e.detail ?? "").includes("Reason: Hotfix, signature follows tomorrow")), entries.slice(0, 5));
  const audit = await p.evaluate(() => new Promise(r => document.querySelector("#app")._vnode.component.proxy.getSocket().emit("auditPage", { category: "security", limit: 20 }, r)));
  check("override in the audit log with the reason", (audit.entries ?? []).some(e => e.action === "enforce_override" && e.username === "admin" && e.target === "demo" && (e.detail ?? "").includes("restartStack: Hotfix, signature follows tomorrow")), (audit.entries ?? []).slice(0, 3));
  check("block logged", entries.some(e => e.stack === "demo" && e.action === "enforce_blocked"), entries.slice(0, 5));

  // An editor sees the dialog too, with "Restart anyway" greyed: only admins may go ahead
  const main = (...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.getSocket().emit(...a, r)), args);
  const edUser = await main("addUser", { username: "enzo", password: "Sh0tsPassw0rd!xe", role: "editor" });
  const ep = await (await b.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
  ep.on("pageerror", e => errors.push(e.message));
  await ep.goto(BASE + "/compose/demo");
  await ep.fill("#floatingInput", "enzo"); await ep.fill("#floatingPassword", "Sh0tsPassw0rd!xe"); await ep.click("button[type=submit]");
  await ep.waitForSelector(".stack-toolbar", { timeout: 15000 });
  await ep.locator(".stack-toolbar button:has-text('Restart')").first().click();
  await ep.waitForSelector(".enforcement-dialog", { timeout: 20000 });
  const anyway = ep.locator(".enforcement-dialog .enf-dialog__anyway");
  check("editor: Restart anyway greyed, only admins", await anyway.count() === 1 && /Restart anyway/.test(await anyway.innerText()) && await anyway.getAttribute("aria-disabled") === "true" && await anyway.getAttribute("data-reason") === "Only admins can do this");
  before = ups("demo");
  await anyway.click({ force: true }); await ep.waitForTimeout(1000);
  check("editor: clicking it starts nothing", ups("demo") === before && await ep.locator(".enforcement-dialog").count() === 1);
  await ep.context().close();
  await main("deleteUser", edUser.user?.id);

  // A matching rule: the image passes
  await agent("saveSignatureRule", { ...rule, id: ruleId, identity: "^https://github.com/nginx/.*" });
  before = ups("demo");
  r = await agent("startStack", "demo");
  check("trust rule met: starts", r.ok && ups("demo") === before + 1, r);

  // KEV: nginx has a critical on the KEV list
  await agent("setEnforcementSetting", "kev", true);
  before = ups("demo");
  r = await agent("startStack", "demo");
  const kev = r.blocked?.[0]?.reasons?.find(x => x.kind === "kev");
  check("KEV: blocked, with the CVE", !r.ok && kev?.cves?.includes("CVE-2026-1001") && !kev.cves.includes("CVE-2026-1003") && ups("demo") === before, r);

  // An image whose scan fails is blocked too
  r = await agent("startStack", "paperless");
  check("scan fails: blocked as not checked", !r.ok && r.blocked?.[0]?.reasons?.[0]?.kind === "unchecked" && /scan/.test(r.blocked[0].reasons[0].message), r);

  // Images without criticals pass; unscanned ones are scanned first
  const scansBefore = read("scan-calls.log").split("\n").length;
  before = ups("nextcloud");
  r = await agent("startStack", "nextcloud");
  check("passes: nextcloud starts", r.ok && ups("nextcloud") === before + 1, r);
  check("checked first: scans ran when needed", read("scan-calls.log").split("\n").length >= scansBefore, scansBefore);

  // A new stack: its missing image is pulled, scanned and checked first
  const yaml = "services:\n  app:\n    image: localhost:5055/enfapp:1\n";
  r = await agent("deployStack", "enfnew", yaml, "", true);
  const newId = idOf("localhost:5055/enfapp", "1");
  check("new stack: image pulled first", read("docker-calls.log").includes("pull localhost:5055/enfapp:1") && !!newId, newId);
  check("new stack: scanned before deciding", !!newId && read("scan-calls.log").includes(newId), newId);
  check("new stack: unsigned under the rule, blocked", !r.ok && r.blocked?.[0]?.reasons?.some(x => x.kind === "signature" && x.status === "unsigned") && ups("enfnew") === 0, r);
  r = await agent("deployStack", "enfnew", yaml, "", false, { force: true });
  check("deploy anyway without a reason: refused", !r.ok && r.msg === "overrideReasonRequired" && ups("enfnew") === 0, r);
  r = await agent("deployStack", "enfnew", yaml, "", false, { force: true, reason: "   " });
  check("deploy anyway with a blank reason: refused", !r.ok && r.msg === "overrideReasonRequired", r);
  r = await agent("deployStack", "enfnew", yaml, "", false, { force: true, reason: "Test stack" });
  check("deploy anyway: deployed", r.ok && ups("enfnew") === 1, r);

  // A pull whose new image fails isn't used: the tag goes back
  fs.writeFileSync(path.join(S, "pull-new"), "");
  const oldNginx = idOf("localhost:5055/nginx", "alpine");
  r = await agent("pullImage", "localhost:5055/nginx:alpine");
  const nowNginx = idOf("localhost:5055/nginx", "alpine");
  check("pull: blocked", !r.ok && r.blocked?.[0]?.image === "localhost:5055/nginx:alpine", r);
  check("pull: tag back on the old image, new one untagged", nowNginx === oldNginx && images().some(x => x.Repository === "<none>" && x.ID !== oldNginx && !["sha256:jjj0", "sha256:kkk1"].includes(x.ID)), images().slice(0, 4));

  // A scheduled update that fails stops, and the stack keeps its images
  const job = (await agent("saveJob", null, { kind: "stack_update", target: "jellyfin", frequency: "daily", time: "05:00", backup: false })).job;
  const oldJelly = idOf("localhost:5055/jellyfin", "latest");
  before = ups("jellyfin");
  await agent("runJob", job.id);
  let done = null;
  for (let i = 0; i < 60 && !done; i++) {
    const j = (await agent("listJobs")).jobs.find(x => x.id === job.id);
    if (j && !j.running && j.lastRunAt) { done = j; } else { await p.waitForTimeout(500); }
  }
  check("job: blocked", done?.lastResult === "blocked" && done?.lastSummary?.key === "blocked" && done.lastSummary.n === 1, done);
  check("job: pulled, tag back, not restarted", read("docker-calls.log").includes("jellyfin compose") && idOf("localhost:5055/jellyfin", "latest") === oldJelly && ups("jellyfin") === before);
  await p.goto(BASE + "/settings/jobs"); await p.waitForSelector(".job-row", { timeout: 10000 });
  const jobText = await p.innerText(`.job-row[data-job='${job.id}']`);
  check("job row: blocked", jobText.includes("Blocked") && jobText.includes("1 image failed enforcement"), jobText);
  await agent("deleteJob", job.id);
  fs.rmSync(path.join(S, "pull-new"), { force: true });

  // Activity log on the home page
  await p.goto(BASE + "/");
  await p.waitForSelector(".activity", { timeout: 10000 }).catch(() => {});
  const activity = await p.locator(".activity").innerText().catch(() => "");
  check("activity: blocked, override, job", activity.includes("blocked by enforcement") && activity.includes("went ahead despite enforcement") && activity.includes("scheduled update blocked by enforcement"), activity.slice(0, 900));

  // 17.3 What is checked is what compose starts. Only KEV from here: nginx:alpine is blocked, pg passes
  await agent("setEnforcementSetting", "signatures", false);
  const PG = "localhost:5055/enfpg:1", NGINX = "localhost:5055/nginx:alpine";
  const lastUp = stack => read("docker-calls.log").split("\n").filter(l => l.startsWith(stack + " compose") && / up /.test(l + " ")).pop() ?? "";
  const calls = text => read("docker-calls.log").split("\n").filter(l => l.includes(text)).length;
  const deploy = (name, text, isAdd = true) => agent("deployStack", name, text, "", isAdd);
  const blockedBy = (res, image) => !res.ok && res.blocked?.length === 1 && res.blocked[0].image === image;
  const overrideFile = path.join(S, "dk-stacks", "enfover", "compose.override.yaml");
  r = await deploy("enfover", `services:\n  app:\n    image: ${PG}\n`);
  check("17.3 deploy: compose may neither pull nor build", r.ok && / up -d --remove-orphans --pull never --no-build$/.test(lastUp("enfover")), [ r, lastUp("enfover") ]);
  fs.writeFileSync(overrideFile, `services:\n  app:\n    image: ${NGINX}\n`);
  r = await agent("startStack", "enfover");
  check("17.3 image from the override file is checked", blockedBy(r, NGINX) && ups("enfover") === 1, r);
  r = await deploy("enfanchor", `x-app: &app\n  image: ${NGINX}\nservices:\n  app:\n    <<: *app\n`);
  check("17.3 image from a YAML anchor is checked", blockedBy(r, NGINX) && ups("enfanchor") === 0, r);
  // A digest names the blocked image; the harmless one with the same name and tag latest must not stand in for it
  const digest = "ab".repeat(32);
  const imageRow = (ID, Repository, Tag) => JSON.stringify({ ID, Repository, Tag, Size: "1MB", CreatedAt: "2026-12-01 09:00:00 +0100 CET" }) + "\n";
  fs.appendFileSync(path.join(S, "images.jsonl"), imageRow("sha256:ddd4", "localhost:5055/enfdig@sha256", digest) + imageRow(idOf("localhost:5055/enfpg", "1"), "localhost:5055/enfdig", "latest"));
  r = await deploy("enfdig", `services:\n  app:\n    image: localhost:5055/enfdig@sha256:${digest}\n`);
  check("17.3 a digest is checked, not the tag latest", blockedBy(r, "localhost:5055/enfdig@sha256:" + digest) && r.blocked[0].reasons[0].kind === "kev" && ups("enfdig") === 0, r);
  r = await deploy("enfbad", `services:\n  app:\n    image: ${PG}\n    env_file: ./nothere.env\n`);
  check("17.3 a file compose can't read: nothing starts", blockedBy(r, "compose.yaml") && /can't read/.test(r.blocked[0].reasons[0].message) && ups("enfbad") === 0, r);

  const inline = name => `services:\n  ${name}:\n    build:\n      dockerfile_inline: "FROM alpine"\n`;
  const scansOf = id => read("scan-calls.log").split("\n").filter(l => id && l.endsWith(id)).length;
  r = await deploy("enfbuild", inline("app"));
  check("17.3 built image: built, scanned, then started without building", r.ok && calls("enfbuild compose build app") === 1 && scansOf(idOf("enfbuild-app", "latest")) >= 1 && ups("enfbuild") === 1 && lastUp("enfbuild").includes("--no-build"), r);
  r = await agent("startStack", "enfbuild");
  check("17.3 built image that is here isn't built again", r.ok && calls("enfbuild compose build app") === 1, r);
  r = await deploy("enfkev", inline("kevapp"));
  check("17.3 built image that fails: blocked", blockedBy(r, "enfkev-kevapp") && ups("enfkev") === 0, r);

  const pullsBefore = calls("pull " + PG);
  r = await deploy("enfalways", `services:\n  app:\n    image: ${PG}\n    pull_policy: always\n`);
  check("17.3 pull_policy always: pulled before the check, not after", r.ok && calls("pull " + PG) === pullsBefore + 1 && lastUp("enfalways").includes("--pull never"), r);

  await agent("saveStack", "enfdeps", `services:\n  front:\n    image: ${PG}\n    depends_on:\n      - back\n  back:\n    image: ${NGINX}\n  side:\n    image: ${PG}\n`, "", true);
  r = await agent("startService", "enfdeps", "front");
  check("17.3 one service: what it depends on is checked too", blockedBy(r, NGINX) && ups("enfdeps") === 0, r);
  r = await agent("startService", "enfdeps", "side");
  check("17.3 one service: others aren't", r.ok && / up -d --pull never --no-build side$/.test(lastUp("enfdeps")), [ r, lastUp("enfdeps") ]);

  // The tag moves to a blocked image while the stack is stopped for its backup
  const jellyTag = [ "localhost:5055/jellyfin", "latest" ];
  const jellyBefore = idOf(...jellyTag);
  const jellyUps = ups("jellyfin");
  fs.writeFileSync(path.join(S, "swap-on-stop"), "sha256:ddd4 " + jellyTag.join(":"));
  r = await agent("updateStack", "jellyfin", { backup: true });
  check("17.3 tag changed after the check: blocked, tag back", blockedBy(r, jellyTag.join(":")) && !fs.existsSync(path.join(S, "swap-on-stop")) && idOf(...jellyTag) === jellyBefore && ups("jellyfin") === jellyUps, [ r, idOf(...jellyTag) ]);
  check("17.3 and the stack runs again as it was", / start jellyfin worker$/.test(read("docker-calls.log").trim().split("\n").pop()), read("docker-calls.log").trim().split("\n").slice(-3));
  for (const name of [ "enfover", "enfanchor", "enfdig", "enfbad", "enfbuild", "enfkev", "enfalways", "enfdeps" ]) { await agent("deleteStack", name); }
  await agent("setEnforcementSetting", "signatures", true);

  // German dialog
  await p.evaluate(() => localStorage.setItem("locale", "de"));
  await p.goto(BASE + "/compose/demo");
  await p.waitForSelector(".stack-toolbar", { timeout: 10000 });
  await p.locator(".stack-toolbar button:has-text('Neustarten')").first().click();
  await p.waitForSelector(".enforcement-dialog", { timeout: 20000 });
  const de = await p.innerText(".enforcement-dialog");
  check("German dialog", de.includes("Von der Durchsetzung blockiert") && de.includes("Kritische Schwachstelle auf der KEV-Liste: CVE-2026-1001") && de.includes("Trotzdem neu starten"), de);
  await p.waitForTimeout(600); await p.screenshot({ path: path.join(S, "enforcement-de.png") });
  await p.click(".enforcement-dialog .modal-footer >> text=Abbrechen");
  await p.goto(BASE + "/settings/enforcement"); await p.waitForSelector("#enf-enabled", { timeout: 10000 });
  check("German settings", (await p.innerText(".enf-page")).includes("Bekannt ausgenutzte Schwachstellen"));
  await p.evaluate(() => localStorage.setItem("locale", "en"));

  // Phone
  const m = await (await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await ctx.storageState() })).newPage();
  await m.goto(BASE + "/settings/enforcement"); await m.waitForSelector("#enf-enabled", { timeout: 10000 });
  check("phone: no sideways scroll", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await m.waitForTimeout(600); await m.screenshot({ path: path.join(S, "enforcement-phone.png") });

  // Off again: nothing is checked
  await agent("setEnforcementSetting", "enabled", false);
  before = ups("paperless");
  r = await agent("startStack", "paperless");
  check("off: starts again", r.ok && ups("paperless") === before + 1, r);

  // Put back what the other suites had
  await agent("deleteStack", "enfnew");
  await agent("deleteSignatureRule", ruleId);
  for (const old of sigBefore.rules ?? []) { await agent("saveSignatureRule", old); }
  await agent("setScanSetting", "enabled", scanBefore.enabled === true);
  await agent("setSignatureSetting", "enabled", sigBefore.settings.enabled === true);

  check("no page errors", errors.length === 0, errors);
  await b.close();
  console.log(fails ? `${fails} FAILED` : "all passed");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

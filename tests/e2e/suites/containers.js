// Containers without a stack (Stacks page): the group with its actions and
// logs, what the server refuses, roles, enforcement, a host that doesn't answer
const { chromium, devices } = require("playwright");
const fs = require("fs");
const path = require("path");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const PW = "Sh0tsPassw0rd!x";
const BASE = "http://localhost:5001";
const S = process.env.E2E_WORK;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(200); } return null; };
const calls = () => { try { return fs.readFileSync(path.join(S, "container-calls.log"), "utf8").trim().split("\n"); } catch { return []; } };
const did = line => calls().filter(l => l === line).length;

(async () => {
  fs.writeFileSync(path.join(S, "more-containers"), "");
  const b = await chromium.launch(); const errors = [];
  const signIn = async (user, password, opts = { viewport: { width: 1440, height: 1100 } }) => {
    const p = await (await b.newContext(opts)).newPage();
    p.on("pageerror", e => errors.push(e.message));
    await p.goto(BASE + "/stacks");
    await p.fill("#floatingInput", user); await p.fill("#floatingPassword", password); await p.click("button[type=submit]");
    await p.waitForSelector(".standalone", { timeout: 15000 });
    return p;
  };
  const root = "document.querySelector('#app')._vnode.component.proxy";
  const caller = page => (...x) => page.evaluate(([ r, x ]) => new Promise(res => eval(r).emitAgent("", ...x, res)), [ root, x ]);
  const p = await signIn("admin", PW);
  const agent = caller(p);
  const main = (...x) => p.evaluate(([ r, x ]) => new Promise(res => eval(r).getSocket().emit(...x, res)), [ root, x ]);
  const row = name => p.locator(`.standalone tr[data-container='${name}']`);
  const names = () => p.$$eval(".standalone tbody tr", els => els.map(e => e.dataset.container));

  // The list
  await row("whoami").waitFor();
  const listed = await names();
  check("lists the containers without a stack", [ "portainer", "whoami", "old-import", "one-shot" ].every(n => listed.includes(n)), listed);
  check("a stack's containers aren't in it", !listed.some(n => /nextcloud|demo|jellyfin|traefik/.test(n)), listed);
  check("Kontama's tool containers aren't in it", !listed.includes("trivy-run"), listed);
  const who = await row("whoami").innerText();
  check("state, image and ports shown", who.includes("Healthy") || who.includes("healthy") ? who.includes("traefik/whoami:v1") && who.includes("127.0.0.1:8088 → 80/tcp") : false, who);
  check("a port on IPv4 and IPv6 shows once", (await row("portainer").innerText()).split("9000 →").length === 2, await row("portainer").innerText());
  check("CPU and memory of a running one", !!await until(async () => /2\.5%[\s\S]*2[01](\.\d+)? MB/.test(await row("whoami").innerText()), 15000), await row("whoami").innerText());
  const raw = await agent("containerList");
  check("no environment values in the answer", raw.ok && !JSON.stringify(raw).includes("S3cretFromEnv") && !JSON.stringify(raw).includes("kontama.example.com"), raw);
  await p.screenshot({ path: S + "/containers.png", fullPage: true });

  // Folding, remembered
  const toggle = p.locator(".standalone__toggle");
  await toggle.click();
  check("folds", await row("whoami").count() === 0 && await toggle.getAttribute("aria-expanded") === "false");
  await p.reload(); await toggle.waitFor();
  check("stays folded after a reload", await toggle.getAttribute("aria-expanded") === "false");
  await toggle.press("Enter"); await row("whoami").waitFor();
  check("unfolds with the keyboard", await toggle.getAttribute("aria-expanded") === "true");

  // Stop, start, restart
  await row("whoami").locator("button[aria-label='Stop whoami']").click();
  check("stop", !!await until(() => row("whoami").locator("button[aria-label='Start whoami']").count()) && did("stop whoami") === 1, calls());
  check("stopped container keeps its ports", (await row("whoami").innerText()).includes("8088"));
  await row("whoami").locator("button[aria-label='Start whoami']").click();
  check("start", !!await until(() => row("whoami").locator("button[aria-label='Restart whoami']").count()) && did("start whoami") === 1, calls());
  await row("whoami").locator("button[aria-label='Restart whoami']").click();
  check("restart", !!await until(() => did("restart whoami") === 1), calls());
  const activity = (await agent("activityPage", { category: "stack", limit: 20 })).entries ?? [];
  check("start, stop and restart in the activity log", [ "start_container", "stop_container", "restart_container" ].every(a => activity.some(e => e.action === a && e.service === "whoami" && e.username === "admin")), activity.slice(0, 5));
  await p.goto(BASE + "/logs"); await p.waitForSelector("text=Restarted container whoami", { timeout: 8000 }).catch(() => {});
  check("activity log in words", (await p.innerText("body")).includes("Restarted container whoami"));
  await p.goto(BASE + "/stacks"); await row("whoami").waitFor();

  // Logs
  const menu = async (name, item) => { await row(name).locator("button[aria-label^='More actions']").click(); await p.locator(".dk-menu__panel:visible, [role=menu]:visible").locator(`text=${item}`).click(); };
  await menu("whoami", "Logs");
  await p.waitForSelector(".container-logs__line", { timeout: 8000 }).catch(() => {});
  const lines = await p.$$eval(".container-logs__line", els => els.map(e => ({ text: e.querySelector(".container-logs__text").textContent, time: !!e.querySelector("time"), cls: e.className })));
  check("logs with time, a pipe in the text stays", lines.some(l => l.text === "whoami is listening" && l.time) && lines.some(l => l.text.startsWith("a | b ERROR") && l.cls.includes("--error")), lines);
  const count = await p.locator(".container-logs__line").count();
  check("logs follow", !!await until(async () => await p.locator(".container-logs__line").count() > count));
  await p.screenshot({ path: S + "/containers-logs.png" });
  await p.keyboard.press("Escape"); await p.locator(".container-logs").waitFor({ state: "detached" });
  await menu("old-import", "Logs");
  check("logs of a stopped container", !!await until(async () => (await p.locator(".container-logs").innerText()).includes("old-import is listening")));
  await p.keyboard.press("Escape"); await p.locator(".container-logs").waitFor({ state: "detached" });

  // Remove: names the anonymous volume, stops first, keeps the volumes
  await menu("whoami", "Remove container");
  const dialog = p.locator(".dk-modal .modal-content");
  const says = await dialog.innerText();
  check("dialog names the anonymous volume, which stays", says.includes("ab".repeat(32)) && says.includes("stays") && !says.includes("named-data"), says);
  check("dialog says it is stopped first", says.includes("stopped first"), says);
  check("needs the name", await dialog.locator(".btn-danger").isDisabled());
  await sleep(400); await p.screenshot({ path: S + "/containers-remove.png" });
  await dialog.locator(".dk-danger__confirm").fill("whoami");
  await dialog.locator(".dk-danger__reason").fill("not needed");
  await dialog.locator(".btn-danger").click();
  check("removed", !!await until(async () => !(await names()).includes("whoami")), await names());
  check("stopped, then removed without its volumes", did("stop whoami") === 2 && did("rm whoami") === 1 && !calls().some(l => /rm .*-v/.test(l)), calls());
  const audit = (await main("auditPage", { category: "data", limit: 20 })).entries?.find(e => e.action === "container_removed");
  check("in the audit log, with the reason", audit?.target === "whoami" && audit?.username === "admin" && (audit?.detail ?? "").includes("not needed"), audit);

  // Started with --rm: stopping removes it, so Stop asks
  await row("one-shot").locator("button[aria-label='Stop one-shot']").click();
  const auto = await dialog.innerText();
  check("--rm: Stop warns that it and its volume go", auto.includes("--rm") && auto.includes("also deletes") && auto.includes("cd".repeat(32)) && did("stop one-shot") === 0, auto);
  await dialog.locator(".dk-danger__confirm").fill("one-shot"); await dialog.locator(".btn-danger").click();
  check("--rm: stopped, Docker removed it", !!await until(async () => !(await names()).includes("one-shot")) && did("rm one-shot") === 0, calls());

  // Kontama itself and an agent
  for (const name of [ "kontama-self", "some-agent" ]) {
    check(`${name}: marked, no buttons`, (await row(name).innerText()).includes("Kontama") && await row(name).locator("button[aria-label^='Stop'], button[aria-label^='Restart']").count() === 0);
    const before = calls().length;
    const res = [];
    for (const event of [ "stopContainer", "restartContainer", "startContainer", "removeContainer" ]) {
      res.push(await agent(event, name));
    }
    check(`${name}: the server refuses`, res.every(r => !r.ok && r.msg === "containerIsKontama") && calls().length === before, res);
  }

  // Wrong input
  const before = calls().length;
  const wrong = [ await agent("stopContainer", "--help"), await agent("removeContainer", "../x"), await agent("startContainer", 42), await agent("containerLogs", "a b") ];
  check("wrong names refused", wrong.every(r => !r.ok && r.msg === "containerNameInvalid"), wrong);
  const unknown = [ await agent("stopContainer", "nobody"), await agent("removeContainer", "trivy-run") ];
  check("unknown and tool containers refused", unknown.every(r => !r.ok && r.msg === "containerNotFound"), unknown);
  const inStack = [ await agent("stopContainer", "nextcloud-app-1"), await agent("removeContainer", "nextcloud-app-1"), await agent("containerLogs", "nextcloud-app-1") ];
  check("a stack's container refused", inStack.every(r => !r.ok && r.msg === "containerInStack"), inStack);
  check("none of these reached docker", calls().length === before, calls());

  // Roles
  const users = [ await main("addUser", { username: "vito", password: PW + "v", role: "viewer" }), await main("addUser", { username: "edda", password: PW + "e", role: "editor" }) ];
  const v = await signIn("vito", PW + "v");
  const vAgent = caller(v);
  await v.waitForSelector(".standalone tr[data-container='portainer']");
  check("viewer: sees them, no action buttons", await v.locator(".standalone .container-actions button[aria-label^='Stop'], .standalone .container-actions button[aria-label^='Start'], .standalone .container-actions button[aria-label^='Restart']").count() === 0);
  const refused = [];
  for (const event of [ "startContainer", "stopContainer", "restartContainer", "removeContainer" ]) { refused.push(await vAgent(event, "portainer")); }
  check("viewer: the server refuses", refused.every(r => !r.ok) && calls().length === before, refused);
  check("viewer: may read the logs", (await vAgent("containerLogs", "portainer")).ok);
  await v.context().close();
  const e = await signIn("edda", PW + "e");
  check("editor: may restart", (await caller(e)("restartContainer", "portainer")).ok && did("restart portainer") === 1);

  // Enforcement: old-import's image is on the KEV list
  const scanBefore = (await agent("scanStatus")).status?.settings?.enabled ?? false;
  await agent("setScanSetting", "enabled", true);
  await agent("setEnforcementSetting", "enabled", true);
  const blocked = await agent("startContainer", "old-import");
  check("enforcement: a blocked image doesn't start", !blocked.ok && blocked.blocked?.[0]?.image === "localhost:5055/nginx:alpine" && blocked.blocked[0].reasons.some(r => r.kind === "kev") && did("start old-import") === 0, blocked);
  const forced = await caller(e)("startContainer", "old-import", { force: true, reason: "please" });
  check("enforcement: an editor can't go ahead anyway", !forced.ok && did("start old-import") === 0, forced);
  await e.context().close();
  await row("old-import").locator("button[aria-label='Start old-import']").click();
  await p.waitForSelector(".enforcement-dialog", { timeout: 15000 }).catch(() => {});
  check("enforcement: the dialog shows why", (await p.locator(".enforcement-dialog").innerText()).includes("CVE-2026-1001"));
  await p.fill(".enf-dialog__reason-input", "one last run");
  await p.click(".enforcement-dialog .btn-danger");
  check("enforcement: an admin goes ahead with a reason", !!await until(() => did("start old-import") === 1), calls());
  const enf = (await agent("activityPage", { category: "enforcement", limit: 10 })).entries ?? [];
  check("enforcement: both in the activity log, with the container", enf.some(x => x.action === "enforce_blocked" && x.detail.startsWith("old-import: ")) && enf.some(x => x.action === "enforce_override" && x.detail.includes("one last run")), enf.slice(0, 3));
  await agent("setEnforcementSetting", "enabled", false);
  await agent("setScanSetting", "enabled", scanBefore);
  for (const u of users) { await main("deleteUser", u.user?.id); }

  // Phone and German
  const m = await signIn("admin", PW, { ...devices["iPhone 13"] });
  await m.waitForSelector(".standalone-card[data-container='portainer']");
  check("phone: cards within the width", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await m.evaluate(() => { localStorage.locale = "de"; }); await m.reload();
  await m.waitForSelector(".standalone-card"); await sleep(400);
  check("German", (await m.locator(".standalone").innerText()).includes("Container ohne Stack"));
  await m.locator(".standalone").scrollIntoViewIfNeeded();
  await m.screenshot({ path: S + "/containers-phone-de.png", fullPage: true });
  await m.context().close();

  // A host that doesn't answer (an older version doesn't know the event)
  await p.click(".rail__item[href^='/images']");
  await p.evaluate((r) => {
    const socket = eval(r).getSocket();
    const emit = socket.emit.bind(socket);
    socket.emit = (...x) => x[0] === "agent" && x[2] === "containerList" ? socket : emit(...x);
  }, root);
  await p.click(".rail__item[href^='/stacks']");
  check("no answer: a clear message", await p.waitForSelector(".standalone__problem:has-text('older version')", { timeout: 30000 }).then(() => true, () => false));

  // None: no group
  fs.rmSync(path.join(S, "more-containers"));
  fs.writeFileSync(path.join(S, "containers.json"), "[]");
  await p.goto(BASE + "/stacks"); await p.waitForSelector(".stacks-table tbody tr"); await sleep(1500);
  check("hidden when there are none", await p.locator(".standalone").count() === 0);
  fs.rmSync(path.join(S, "containers.json"));

  check("no page errors", errors.length === 0, errors);
  await b.close();
  console.log(fails ? `${fails} failed` : "all passed"); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

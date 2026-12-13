// Logs page: the audit log (sign-ins, settings, host calls through the
// proxy, secrets masked, retention setting) and the server log (levels,
// modules, live, download), with tabs, German and phone.
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const BASE = "http://localhost:5001";
const SECRET = "Sup3rSecret!x9";

(async () => {
  const b = await chromium.launch(); const errors = [];
  const ctx = await b.newContext({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
  const p = await ctx.newPage();
  p.on("pageerror", e => errors.push(e.message));
  p.on("console", m => m.type() === "error" && (m.location().url ?? "").startsWith(BASE) && errors.push(`${m.text()} ${m.location().url}`));

  // A failed sign-in, from another browser
  // Behind one trusted proxy (KONTAMA_TRUST_PROXY=1 in run.sh): the proxy's
  // entry on the right counts, not the one the client made up on the left (1.3)
  const other = await b.newContext({ userAgent: "AuditTestBrowser/1.0", extraHTTPHeaders: { "X-Forwarded-For": "6.6.6.6, 203.0.113.9" } });
  const o = await other.newPage();
  await o.goto(BASE + "/");
  await o.fill("#floatingInput", "admin"); await o.fill("#floatingPassword", "wrong-password-1"); await o.click("button[type=submit]");
  await o.waitForTimeout(1500);
  await other.close();

  await p.goto(BASE + "/");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
  await p.waitForSelector(".home__activity-all", { timeout: 15000 });
  const agent = (...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", ...a, r)), args);
  const main = (...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.getSocket().emit(...a, r)), args);

  // The audit log records
  let r = await main("auditPage", { category: "auth" });
  const failed = (r.entries ?? []).find(e => e.action === "login_failed");
  check("failed sign-in recorded, with user, address and browser", failed && failed.username === "admin" && failed.result === "failed" && !!failed.ip && /AuditTestBrowser/.test(failed.userAgent ?? ""), failed);
  check("address: the trusted proxy's entry, not the client's", failed?.ip === "203.0.113.9", failed?.ip);
  check("sign-in recorded", (r.entries ?? []).some(e => e.action === "login" && e.result === "ok" && e.username === "admin"));

  const before = (await main("getSettings")).data?.imageUpdateHours ?? 6;
  const next = before === 12 ? 24 : 12;
  await main("setSetting", "imageUpdateHours", next);
  r = await main("auditPage", { category: "settings", limit: 5 });
  const changed = r.entries?.[0];
  check("setting change recorded with before and after", changed?.action === "setting_changed" && changed.target === "imageUpdateHours" && JSON.parse(changed.detail).after === next, changed);
  await main("setSetting", "imageUpdateHours", before);

  // A host call through the proxy, with a password: masked
  await agent("registryLogin", { server: "localhost:5055", username: "audit-user", password: SECRET });
  r = await main("auditPage", { category: "security", limit: 5 });
  const reg = r.entries?.find(e => e.action === "registry_login");
  check("host call recorded with target and result", reg && reg.target === "localhost:5055" && [ "ok", "failed" ].includes(reg.result) && reg.username === "admin", reg);
  const everything = JSON.stringify(await main("auditPage", { limit: 200 }));
  check("password never stored", !everything.includes(SECRET));
  await agent("registryLogout", "localhost:5055");
  const enf = (await agent("enforcementStatus")).status?.settings?.enabled === true;
  await agent("setEnforcementSetting", "enabled", enf);
  r = await main("auditPage", { search: "enforcement_setting", limit: 5 });
  check("search", r.ok && r.entries.length >= 1 && r.entries.every(e => e.action === "enforcement_setting"), r.entries?.slice(0, 2));
  r = await main("auditPage", { failed: true });
  check("failed only", r.ok && r.entries.length >= 1 && r.entries.every(e => e.result === "failed"));
  r = await main("auditPage", { limit: 9999, category: "nope", before: -1 });
  check("bad query cleaned", r.ok && r.entries.length <= 200 && r.retentionDays === 90, { n: r.entries?.length, days: r.retentionDays });
  check("users listed", (r.users ?? []).includes("admin"), r.users);

  // The page: tabs, rail, crumbs
  await p.goto(BASE + "/logs/audit");
  await p.waitForSelector(".logs-page .audit-row", { timeout: 10000 });
  check("rail item opens the logs page", await p.locator("a[href='/logs']").count() >= 1);
  check("three tabs, audit selected", await p.locator(".page-tabs__tab").count() === 3 && await p.getAttribute("#logs-tab-audit", "aria-selected") === "true");
  check("top bar: Logs › Audit", /Logs[\s\S]*Audit/.test(await p.innerText(".topbar__crumbs")));
  const first = p.locator(".audit-row").first();
  check("row: words, user, address, UTC", /\S/.test(await first.locator(".logs-row__text").innerText()) && /admin/.test(await first.locator(".audit-row__who").innerText()) && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(await first.locator(".logs-row__utc").innerText()));
  const settingRow = p.locator(".audit-row[data-action='setting_changed']").first();
  check("setting row shows before → after", /→/.test(await settingRow.innerText()) && /imageUpdateHours/.test(await settingRow.innerText()), await settingRow.innerText());
  const failedRow = p.locator(".audit-row[data-action='login_failed']").first();
  check("failed row is marked", await failedRow.locator(".audit-row__failed").count() === 1 && (await failedRow.getAttribute("class")).includes("logs-row--danger"));
  await failedRow.click();
  await p.waitForSelector(".audit-detail", { timeout: 3000 }).catch(() => {});
  const detail = await p.locator(".audit-detail").innerText().catch(() => "");
  check("row opens: address and browser", /AuditTestBrowser/.test(detail) && /address/i.test(detail) && /203\.0\.113\.9/.test(detail), detail.slice(0, 300));
  await p.waitForTimeout(600); await p.screenshot({ path: path.join(S, "logs-audit.png") });

  await p.click("#audit-kind-auth");
  await p.waitForFunction(() => location.search.includes("kind=auth"), null, { timeout: 5000 }).catch(() => {});
  await p.waitForTimeout(600);
  let actions = await p.$$eval(".audit-row", els => els.map(e => e.getAttribute("data-action")));
  check("kind chip: sign-ins only", actions.length > 0 && actions.every(a => /^(login|sso_|password|setup|sessions|logout|user_|permission_denied)/.test(a)), actions);
  await p.click("#audit-failed");
  await p.waitForFunction(() => location.search.includes("failed=1"), null, { timeout: 5000 }).catch(() => {});
  await p.waitForTimeout(600);
  const results = await p.$$eval(".audit-row", els => els.map(e => e.getAttribute("data-result")));
  check("failed only chip", results.length > 0 && results.every(x => x === "failed"), results);
  await p.reload(); await p.waitForSelector(".logs-page .audit-row", { timeout: 10000 });
  check("filters kept after reload", await p.getAttribute("#audit-kind-auth", "aria-pressed") === "true" && await p.getAttribute("#audit-failed", "aria-pressed") === "true");
  const [ download ] = await Promise.all([ p.waitForEvent("download", { timeout: 5000 }), p.click("#audit-export") ]);
  const csv = fs.readFileSync(await download.path(), "utf-8").trim().split("\n");
  check("CSV export", csv[0].startsWith("time_utc,action,result,user,ip") && csv.slice(1).every(l => l.includes(",failed,")), csv.slice(0, 2));

  // Retention, under Settings → Security
  await p.goto(BASE + "/settings/security");
  await p.waitForSelector("#audit-retention-30", { timeout: 10000 });
  check("retention: 90 days by default", await p.getAttribute("#audit-retention-90", "aria-checked") === "true");
  await p.click("#audit-retention-365");
  await p.waitForFunction(() => document.querySelector("#audit-retention-365").getAttribute("aria-checked") === "true", null, { timeout: 5000 }).catch(() => {});
  r = await main("auditPage", { limit: 3 });
  check("retention saved, and the change audited", r.retentionDays === 365 && r.entries.some(e => e.action === "setting_changed" && e.target === "auditRetentionDays"), { days: r.retentionDays });
  check("bad retention refused", !(await main("setSetting", "auditRetentionDays", 7)).ok);
  await p.click("#audit-retention-90");
  await p.waitForTimeout(500);

  // Server log
  r = await agent("serverLogPage", { level: "WARN" });
  check("server log: warnings and errors only", r.ok && r.lines.length > 0 && r.lines.every(l => l.level === "WARN" || l.level === "ERROR"), r.lines?.slice(0, 2));
  check("server log: the failed sign-in is there", r.lines.some(l => l.module === "AUTH" && /Incorrect username or password/.test(l.message)));
  r = await agent("serverLogPage", {});
  check("server log: newest first, modules, buffer size", r.lines.every((l, i) => i === 0 || r.lines[i - 1].id > l.id) && r.modules.includes("AUTH") && r.bufferSize === 5000 && r.lastId >= r.lines[0].id);
  check("server log: no secret", !JSON.stringify(r).includes(SECRET));
  const page2 = await agent("serverLogPage", { before: r.lines[r.lines.length - 1].id, limit: 5 });
  check("server log: older lines", page2.ok && page2.lines.every(l => l.id < r.lines[r.lines.length - 1].id));

  await p.goto(BASE + "/logs/server");
  await p.waitForSelector(".server-line", { timeout: 10000 });
  check("server tab: lines with level, module, UTC", await p.locator(".server-line").count() > 0 && /^\d{4}-\d\d-\d\d/.test(await p.locator(".server-line__utc").first().innerText()));
  check("server tab: live by default", await p.getAttribute("#server-live", "aria-pressed") === "true");
  await p.click("#server-level-warn");
  await p.waitForFunction(() => location.search.includes("level=WARN"), null, { timeout: 5000 }).catch(() => {});
  await p.waitForTimeout(800);
  const levels = await p.$$eval(".server-line", els => els.map(e => e.getAttribute("data-level")));
  check("level chip", levels.length > 0 && levels.every(l => l === "WARN" || l === "ERROR"), levels.slice(0, 5));
  // A new warning while watching
  const countBefore = await p.locator(".server-line").count();
  const other2 = await b.newContext();
  const o2 = await other2.newPage();
  await o2.goto(BASE + "/");
  await o2.fill("#floatingInput", "admin"); await o2.fill("#floatingPassword", "wrong-password-2"); await o2.click("button[type=submit]");
  await o2.waitForTimeout(500); await other2.close();
  await p.waitForFunction(n => document.querySelectorAll(".server-line").length > n, countBefore, { timeout: 8000 }).catch(() => {});
  check("live: the new warning shows up", await p.locator(".server-line").count() > countBefore);
  await p.locator(".server-line__module").first().click();
  await p.waitForFunction(() => location.search.includes("module="), null, { timeout: 5000 }).catch(() => {});
  check("module filter from a line", /module=AUTH/.test(p.url()) && await p.inputValue("#server-module") === "AUTH", p.url());
  await p.waitForTimeout(600); await p.screenshot({ path: path.join(S, "logs-server.png") });
  const [ dl ] = await Promise.all([ p.waitForEvent("download", { timeout: 8000 }), p.click("#server-download") ]);
  const log = fs.readFileSync(await dl.path(), "utf-8").trim().split("\n");
  check("download: oldest first, filtered", log.length > 0 && log.every(l => /^\d{4}-\d\d-\d\dT\S+Z (WARN |ERROR) \[AUTH\] /.test(l)), log.slice(0, 2));
  await p.click("#server-live");
  check("pause", await p.getAttribute("#server-live", "aria-pressed") === "false" && /live=0/.test(p.url()));

  // Tabs switch without the other tab's filters
  await p.click("#logs-tab-activity");
  await p.waitForSelector("#activity-search", { timeout: 10000 });
  check("tab switch: activity, no filters", new URL(p.url()).pathname === "/logs/activity" && new URL(p.url()).search === "");

  // German
  await p.evaluate(() => localStorage.setItem("locale", "de"));
  await p.goto(BASE + "/logs/audit");
  await p.waitForSelector(".audit-row", { timeout: 10000 });
  const de = await p.innerText(".logs-page");
  check("German", de.includes("Protokolle") && de.includes("Anmeldung fehlgeschlagen") && de.includes("Nur fehlgeschlagene") && /benutzer · adresse/i.test(de), de.slice(400, 900));
  await p.goto(BASE + "/logs/server");
  await p.waitForSelector(".server-line", { timeout: 10000 });
  check("German server tab", (await p.innerText(".logs-page")).includes("Warnungen und Fehler"));
  await p.evaluate(() => localStorage.setItem("locale", "en"));

  // Phone
  const m = await (await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await ctx.storageState() })).newPage();
  for (const tab of [ "audit", "server" ]) {
    await m.goto(BASE + "/logs/" + tab); await m.waitForSelector(tab === "audit" ? ".audit-row" : ".server-line", { timeout: 10000 });
    check(`phone ${tab}: no sideways scroll`, await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await m.waitForTimeout(600); await m.screenshot({ path: path.join(S, `logs-${tab}-phone.png`) });
  }

  check("no page errors", errors.length === 0, errors);
  await b.close();
  console.log(fails ? `${fails} FAILED` : "all passed");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

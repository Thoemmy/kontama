// The activity log page: every entry, grouped by day, filters by kind and
// stack kept in the address, "load more", the links to it, German and phone.
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const BASE = "http://localhost:5001";

(async () => {
  const b = await chromium.launch(); const errors = [];
  const ctx = await b.newContext({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
  const p = await ctx.newPage();
  p.on("pageerror", e => errors.push(e.message));
  p.on("console", m => m.type() === "error" && (m.location().url ?? "").startsWith(BASE) && errors.push(`${m.text()} ${m.location().url}`));
  await p.goto(BASE + "/");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
  await p.waitForSelector(".home__activity-all", { timeout: 15000 });
  const agent = (...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", ...a, r)), args);

  // Enough entries for more than one page
  for (let i = 0; i < 30; i++) { await agent("startStack", "demo"); await agent("stopStack", "demo"); }

  // The API
  let r = await agent("activityPage", {});
  check("api: a page of 50, more to come", r.ok && r.entries.length === 50 && r.hasMore === true, { n: r.entries?.length, more: r.hasMore });
  check("api: newest first", r.entries.every((e, i) => i === 0 || r.entries[i - 1].id > e.id));
  check("api: stacks listed", Array.isArray(r.stacks) && r.stacks.includes("demo"), r.stacks);
  const next = await agent("activityPage", { before: r.entries[49].id, limit: 10 });
  check("api: next page is older", next.ok && next.entries.length === 10 && next.entries[0].id < r.entries[49].id);
  r = await agent("activityPage", { stack: "demo", category: "stack", limit: 200 });
  check("api: filtered by stack and kind", r.ok && r.entries.length >= 60 && r.entries.every(e => e.stack === "demo" && !/^(git|job|enforce)_|^exited$/.test(e.action)), r.entries?.slice(0, 3));
  r = await agent("activityPage", { category: "enforcement", stack: "demo" });
  check("api: kind filter", r.ok && r.entries.every(e => e.action.startsWith("enforce_")), r.entries?.slice(0, 3));
  const big = await agent("activityPage", { limit: 9999 });
  const odd = await agent("activityPage", { category: "nope", before: -3 });
  check("api: bad input cleaned", big.ok && big.entries.length <= 200 && odd.ok && odd.entries.length === 50, { big: big.entries?.length, odd: odd.entries?.length });

  // A few other kinds of entry, for the look
  await agent("restartStack", "demo");
  r = await agent("activityPage", { search: "restart" });
  check("api: search", r.ok && r.entries.length >= 1 && r.entries.every(e => /restart/.test(e.action)), r.entries?.slice(0, 3));
  r = await agent("activityPage", { search: "100%_" });
  check("api: search wildcards are text", r.ok && r.entries.length === 0, r.entries?.length);

  // The dashboard link and the rail
  await p.click(".home__activity-all");
  await p.waitForSelector(".logs-page .logs-row", { timeout: 10000 });
  check("dashboard link opens the page", new URL(p.url()).pathname === "/logs/activity");
  check("top bar title", /Logs\s*\S*\s*Activity/.test(await p.innerText(".topbar__crumbs")), await p.innerText(".topbar__crumbs"));
  check("in the rail", await p.locator("a[href='/logs']").count() >= 1);
  check("grouped by day: today, with a count", /^Today/.test(await p.locator(".logs-day__title").first().innerText()) && /\d+ entries/.test(await p.locator(".logs-day__count").first().innerText()));
  check("a page of 50 shown", await p.locator(".logs-row").count() === 50);
  check("one host: no host filter or column", await p.locator(".host-switcher").count() === 0 && await p.locator(".logs-row__host").count() === 0);
  const first = p.locator(".logs-row").first();
  const utc = await first.locator(".logs-row__utc").innerText();
  const iso = await first.locator(".logs-row__utc").getAttribute("datetime");
  check("UTC column: date and time in UTC", /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(utc) && iso.replace("T", " ").slice(0, 19) === utc, { utc, iso });
  check("local time with seconds", /\d\d:\d\d:\d\d/.test(await first.locator(".logs-row__time").innerText()));
  check("columns: time, event, user, UTC", (await p.innerText(".logs-table__head")).replace(/\s+/g, " ").includes("Event User UTC"), await p.innerText(".logs-table__head"));
  check("user and icon shown", (await first.locator(".logs-row__user").innerText()).includes("admin") && await first.locator(".logs-row__icon svg").count() === 1);
  check("started is marked as success", await p.locator(".logs-row[data-action='start'] .logs-row__icon--success").count() > 0);

  // Load more
  await p.click("#activity-more");
  await p.waitForFunction(() => document.querySelectorAll(".logs-row").length > 50, null, { timeout: 10000 }).catch(() => {});
  const shown = await p.locator(".logs-row").count();
  check("load more adds older entries", shown > 50, shown);
  const ids = await p.$$eval(".logs-row__time", els => els.map(e => e.getAttribute("datetime")));
  check("still newest first", ids.every((t, i) => i === 0 || ids[i - 1] >= t));
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.waitForTimeout(600); await p.screenshot({ path: path.join(S, "activity-page.png") });

  // CSV export
  const [ download ] = await Promise.all([ p.waitForEvent("download", { timeout: 5000 }), p.click("#activity-export") ]);
  const csv = fs.readFileSync(await download.path(), "utf-8").trim().split("\n");
  check("CSV export: header and loaded rows", csv[0] === "time_utc,host,stack,action,service,user,detail" && csv.length === shown + 1 && /^\d{4}-\d\d-\d\dT.*Z,local,demo,/.test(csv[1]), csv.slice(0, 2));

  // Filters, in the address
  await p.click("#activity-kind-stack");
  await p.waitForFunction(() => location.search.includes("kind=stack"), null, { timeout: 5000 }).catch(() => {});
  check("kind chip pressed", await p.getAttribute("#activity-kind-stack", "aria-pressed") === "true" && await p.getAttribute("#activity-kind-all", "aria-pressed") === "false");
  await p.selectOption("#activity-stack", "demo");
  await p.waitForFunction(() => location.search.includes("stack=demo"), null, { timeout: 5000 }).catch(() => {});
  await p.waitForTimeout(800);
  const rows = await p.$$eval(".logs-row", els => els.map(e => e.getAttribute("data-kind") + " " + e.textContent.replace(/\s+/g, " ").trim()));
  check("filtered: only demo stack actions", rows.length > 0 && rows.every(t => t.startsWith("stack ") && t.includes("demo")), rows.slice(0, 5));
  await p.fill("#activity-search", "restart");
  await p.waitForFunction(() => location.search.includes("q=restart"), null, { timeout: 5000 }).catch(() => {});
  await p.waitForTimeout(800);
  const found = await p.$$eval(".logs-row", els => els.map(e => e.getAttribute("data-action")));
  check("search", found.length >= 1 && found.every(a => a === "restart"), found);
  check("filters in the address", /kind=stack/.test(p.url()) && /stack=demo/.test(p.url()) && /q=restart/.test(p.url()), p.url());
  await p.reload(); await p.waitForSelector(".logs-page .logs-row", { timeout: 10000 });
  check("filters kept after reload", await p.getAttribute("#activity-kind-stack", "aria-pressed") === "true" && await p.inputValue("#activity-stack") === "demo" && await p.inputValue("#activity-search") === "restart");
  await p.goto(BASE + "/activity?kind=enforcement&stack=no-such-stack");
  await p.waitForSelector(".logs-empty", { timeout: 10000 });
  check("old address goes to the logs page, filters kept", new URL(p.url()).pathname === "/logs/activity" && /kind=enforcement/.test(p.url()), p.url());
  await p.waitForFunction(() => !document.querySelector(".logs-empty").textContent.includes("Loading"), null, { timeout: 10000 }).catch(() => {});
  check("nothing matches", (await p.innerText(".logs-empty")).includes("Nothing matches"));

  // German
  await p.evaluate(() => localStorage.setItem("locale", "de"));
  await p.goto(BASE + "/activity");
  await p.waitForSelector(".logs-page .logs-row", { timeout: 10000 });
  const de = await p.innerText(".logs-page");
  check("German", de.includes("Protokolle") && de.includes("Aktivität") && de.includes("Heute") && de.includes("Ältere Einträge laden") && de.includes("CSV exportieren") && /\d+ Einträge/.test(de), de.slice(0, 400));
  await p.waitForTimeout(600); await p.screenshot({ path: path.join(S, "activity-de.png") });
  await p.evaluate(() => localStorage.setItem("locale", "en"));

  // Phone
  const m = await (await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await ctx.storageState() })).newPage();
  await m.goto(BASE + "/activity"); await m.waitForSelector(".logs-page .logs-row", { timeout: 10000 });
  check("phone: no sideways scroll", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  check("phone: UTC under the entry", (await m.locator(".logs-row__utc").first().isVisible()) && await m.locator(".logs-table__head").isHidden());
  await m.waitForTimeout(600); await m.screenshot({ path: path.join(S, "activity-phone.png") });

  check("no page errors", errors.length === 0, errors);
  await b.close();
  console.log(fails ? `${fails} FAILED` : "all passed");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

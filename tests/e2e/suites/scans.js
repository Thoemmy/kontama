// Vulnerability scans: settings, Trivy run, images column, findings dialog,
// scan all, stacks column, scan after update
const fs = require("fs");
const path = require("path");
const { chromium, devices } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const BASE = "http://localhost:5001";
const CALLS = path.join(S, "scan-calls.log");

(async () => {
  const b = await chromium.launch(); const errors = [];
  const login = async (opts, url) => { const ctx = await b.newContext(opts); const p = await ctx.newPage();
    p.on("pageerror", e => errors.push(e.message));
    p.on("console", m => m.type() === "error" && (m.location().url ?? "").startsWith(BASE) && errors.push(`${m.text()} ${m.location().url}`));
    await p.goto(BASE + url);
    await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
    return p; };
  const agent = (p, ...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", ...a, r)), args);
  const calls = () => { try { return fs.readFileSync(CALLS, "utf-8").trim().split("\n").filter(Boolean); } catch (e) { return []; } };
  const waitIdle = async (p, ms = 60000) => { const end = Date.now() + ms; while (Date.now() < end) { const s = (await agent(p, "scanStatus")).status; if (!s.scanning && s.queued.length === 0) return true; await p.waitForTimeout(500); } return false; };
  const row = (p, name) => p.locator(`.images-table tbody tr:has-text("${name}")`).first();
  fs.rmSync(CALLS, { force: true });

  // Off by default
  const p = await login({ viewport: { width: 1440, height: 1000 } }, "/images");
  await p.waitForSelector(".images-table", { timeout: 15000 }); await p.waitForTimeout(800);
  check("off: no vulnerabilities column", !(await p.innerText(".images-table thead")).includes("Vulnerabilities"));
  check("off: no scan all", await p.locator("#scan-all").count() === 0);
  const off = await agent(p, "scanImages", "all");
  check("off: server refuses scans", !off.ok && off.msg === "scansOff", off);
  check("off: status says off", (await agent(p, "scanStatus")).status.settings.enabled === false);

  // Settings page
  await p.goto(BASE + "/settings/scans"); await p.waitForSelector("#scan-enabled"); await p.waitForTimeout(600);
  const nav = await p.locator(".settings__link").allInnerTexts();
  check("nav has Vulnerability scans", nav.some(n => n.includes("Vulnerability scans")), nav);
  check("breadcrumb", (await p.innerText(".topbar__crumbs")).includes("Vulnerability scans"));
  check("switch off", (await p.getAttribute("#scan-enabled", "aria-checked")) === "false");
  check("after-update disabled while off", await p.locator("#scan-after-update").isDisabled());
  check("scan all now disabled while off", await p.locator("#scan-all-now").isDisabled());
  check("default trivy image", (await p.inputValue("#scan-image")) === "aquasec/trivy:0.77.0");
  await p.screenshot({ path: S + "/scan-settings-off.png", fullPage: true });
  await p.click("#scan-enabled"); await p.waitForTimeout(800);
  check("turned on", (await agent(p, "scanStatus")).status.settings.enabled === true);
  check("saved toast", (await p.innerText("body")).includes("Saved"));
  check("after-update on by default", (await p.getAttribute("#scan-after-update", "aria-checked")) === "true");
  check("weekly by default", (await p.getAttribute(".segmented__item[aria-checked=true]", "class") ?? "") !== "" && (await p.innerText(".segmented__item[aria-checked=true]")).includes("Weekly"));
  await p.click(".segmented__item:has-text('Daily')"); await p.waitForTimeout(600);
  check("schedule saved", (await agent(p, "scanStatus")).status.settings.schedule === "daily");
  await p.fill("#scan-image", "--privileged"); await p.click(".scans-page__image button[type=submit]"); await p.waitForTimeout(600);
  check("bad trivy image refused", (await p.innerText("body")).includes("isn't an image name") && (await agent(p, "scanStatus")).status.settings.image === "aquasec/trivy:0.77.0");
  await p.fill("#scan-image", "aquasec/trivy:0.77.0");

  // Scan one image from the Images page
  await p.goto(BASE + "/images"); await p.waitForSelector(".images-table"); await p.waitForTimeout(800);
  check("on: vulnerabilities column", (await p.innerText(".images-table thead")).includes("Vulnerabilities"));
  // A narrower window with the extra columns on: the name keeps its room, the table scrolls in its panel
  for (const w of [ 1050, 820 ]) {
    await p.setViewportSize({ width: w, height: 1000 }); await p.waitForTimeout(300);
    const nameW = await p.locator(".images-table thead th:not(.dk-table__check)").first().evaluate(th => th.getBoundingClientRect().width);
    const rowH = await p.locator(".images-table tbody tr").first().evaluate(tr => tr.getBoundingClientRect().height);
    check(`${w}px: name column keeps its width, rows stay low`, nameW >= 280 && rowH < 140, [ nameW, rowH ]);
    check(`${w}px: no page scrollbar`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), await p.evaluate(() => [ document.documentElement.scrollWidth, innerWidth ]));
  }
  await p.screenshot({ path: "scans-narrow.png" });
  await p.setViewportSize({ width: 1440, height: 1000 }); await p.waitForTimeout(300);
  const nginx = row(p, "localhost:5055/nginx");
  check("not scanned yet", (await nginx.innerText()).includes("Not scanned"));
  await nginx.locator(".image-more button").first().click(); await p.waitForTimeout(200);
  check("⋯ menu: scan and SBOM while scans are on", await nginx.locator(".image-more__scan").count() === 1 && await nginx.locator(".image-more__sbom").count() === 2);
  await nginx.locator(".image-more__scan").click(); await p.waitForTimeout(400);
  check("queued or scanning", /Queued|Scanning/.test(await nginx.innerText()), await nginx.innerText());
  await p.waitForSelector('.images-table tbody tr:has-text("localhost:5055/nginx") .vuln-badge', { timeout: 15000 }).catch(() => {});
  const badges = await nginx.locator(".vuln-badge").allInnerTexts();
  check("badges per severity (duplicate counted once)", badges.join("|").replace(/\s+/g, " ") === "C Critical: 1|H High: 2|M Medium: 2|L Low: 1", badges);
  const call = calls()[0] ?? "";
  check("ran trivy in a container", call.includes("run --rm") && call.includes("aquasec/trivy:0.77.0") && call.includes("/var/run/docker.sock:/var/run/docker.sock") && call.includes("kontama-trivy-cache:/root/.cache/"), call);
  check("trivy reads the local engine", call.includes("--image-src docker") && call.endsWith("sha256:ddd4"), call);

  // Findings dialog
  await nginx.locator(".scan-cell__open").click(); await p.waitForSelector(".scan-finding", { timeout: 5000 }).catch(() => {});
  check("dialog title", (await p.innerText(".modal-title")).includes("localhost:5055/nginx:alpine"));
  check("6 findings", await p.locator(".scan-finding").count() === 6);
  check("worst first", (await p.locator(".scan-finding").first().innerText()).includes("CVE-2026-1001"));
  check("meta: trivy version, fixable", /Trivy 0\.77\.0/.test(await p.innerText(".scan-dialog__meta")) && (await p.innerText(".scan-dialog__meta")).includes("4 fixable"));
  check("link to advisory", (await p.getAttribute(".scan-finding a", "href")).startsWith("https://avd.aquasec.com/"));
  check("language package with its file", (await p.innerText(".scan-table")).includes("usr/local/bin/app"));
  await p.click(".scan-chip:has-text('Critical')"); await p.waitForTimeout(200);
  check("filter critical", await p.locator(".scan-finding").count() === 1);
  await p.click(".scan-chip:has-text('High')"); await p.waitForTimeout(200);
  check("filter critical + high", await p.locator(".scan-finding").count() === 3);
  await p.check(".scan-fixable input"); await p.waitForTimeout(200);
  check("only fixable", await p.locator(".scan-finding").count() === 2);
  await p.click(".scan-chip:has-text('Critical')"); await p.click(".scan-chip:has-text('High')"); await p.uncheck(".scan-fixable input");
  await p.fill(".scan-search", "zlib"); await p.waitForTimeout(200);
  check("search", await p.locator(".scan-finding").count() === 1);
  await p.fill(".scan-search", "nothing-like-this"); await p.waitForTimeout(200);
  check("no match message", (await p.innerText(".modal-body")).includes("No findings match"));
  await p.fill(".scan-search", "");
  const sources = await p.locator(".modal .scan-source").allInnerTexts();
  check("dialog: sources", sources.length === 3 && sources[1].includes("Alpine 3.20.3") && sources[1].includes("base image") && sources[2].includes("Go · 1"), sources);
  check("dialog: source column, no layer links", (await p.locator(".modal .scan-source-tag").allInnerTexts()).includes("Go") && await p.locator(".modal .scan-layer-link").count() === 0);
  await p.screenshot({ path: S + "/scan-dialog.png" });
  await p.click(".modal-footer button:has-text('Close')"); await p.waitForTimeout(300);

  // Scan all
  await p.click("#scan-all"); await p.waitForTimeout(600);
  // Queued scans are a task in the notification centre: the bell says it runs, or it already ended
  check("scan all: task", !!await p.$("[data-testid=notify-running]") || await p.evaluate(() => JSON.parse(localStorage.getItem("kontama.tasks") || "[]")[0]?.kind === "scan"));
  check("scan all: progress in the button", /Scanning… \d+ left/.test(await p.innerText("#scan-all")), await p.innerText("#scan-all"));
  check("scan all finished", await waitIdle(p, 90000));
  await p.waitForTimeout(3500);
  check("failed scan shows", (await row(p, "paperless").innerText()).includes("Scan failed"));
  check("failed scan: reason in title", ((await row(p, "paperless").locator(".scan-cell__note--error").getAttribute("title")) ?? "").includes("no space left on device"));
  check("clean image", (await row(p, "localhost:5055/jellyfin").innerText()).includes("No findings"));
  check("each image scanned once more", calls().filter(c => c.endsWith("sha256:ddd4")).length === 2);
  check("redis scanned once for both tags", calls().filter(c => c.endsWith("sha256:ccc3")).length === 1);
  await p.screenshot({ path: S + "/scan-images.png", fullPage: true });

  // Many findings: paged
  await row(p, "29-apache").locator(".scan-cell__open").click(); await p.waitForSelector(".scan-finding");
  check("first 200 findings", await p.locator(".scan-finding").count() === 200);
  await p.click(".scan-more"); await p.waitForTimeout(300);
  check("show more", await p.locator(".scan-finding").count() === 300);
  await p.click(".modal-footer button:has-text('Close')"); await p.waitForTimeout(300);

  // Sort by vulnerabilities: critical first
  await p.click(".images-table__sort:has-text('Vulnerabilities')"); await p.waitForTimeout(300);
  check("sort: worst first", (await p.locator(".images-table tbody tr").first().innerText()).includes("localhost:5055/nginx"));

  // Stacks list
  await p.goto(BASE + "/stacks"); await p.waitForSelector(".stacks-table"); await p.waitForTimeout(1500);
  check("stacks: vulnerabilities column", (await p.innerText(".stacks-table thead")).includes("Vulnerabilities"));
  const demo = p.locator(".stacks-table tbody tr:has-text('demo')").first();
  check("stacks: demo shows its findings", (await demo.locator(".vuln-badge").allInnerTexts()).join(" ").replace(/\s+/g, " ").includes("Critical: 1"), await demo.innerText());

  // Settings status
  await p.goto(BASE + "/settings/scans"); await p.waitForSelector(".scan-queue"); await p.waitForTimeout(600);
  check("status: last run", !(await p.innerText(".settings-card:has-text('Status')")).includes("Last scan of all images\n–"));
  check("status: queue empty", (await p.innerText(".scan-queue")).includes("Nothing to do"));

  // After an update: the stack's images are scanned again
  const before = calls().filter(c => c.endsWith("sha256:ddd4")).length;
  await agent(p, "updateStack", "demo");
  await p.waitForTimeout(1000); await waitIdle(p, 30000);
  check("scan after update", calls().filter(c => c.endsWith("sha256:ddd4")).length === before + 1, calls().length);

  // Palette
  await p.keyboard.press("Control+k"); await p.waitForTimeout(400); await p.keyboard.type("trivy"); await p.waitForTimeout(400);
  check("palette has Vulnerability scans", (await p.innerText("body")).includes("Settings › Vulnerability scans"));
  await p.keyboard.press("Escape");

  // German
  await p.evaluate(() => { localStorage.locale = "de"; }); await p.goto(BASE + "/images"); await p.waitForSelector(".images-table"); await p.waitForTimeout(1000);
  check("german column", (await p.innerText(".images-table thead")).includes("Schwachstellen"));
  check("german badge letter", (await row(p, "localhost:5055/nginx").locator(".vuln-badge").first().innerText()).startsWith("K"));
  await p.screenshot({ path: S + "/scan-de.png", fullPage: true });
  await p.evaluate(() => { localStorage.locale = "en"; });

  // Phone
  const m = await login({ ...devices["iPhone 13"] }, "/images");
  await m.waitForSelector(".image-card", { timeout: 15000 }); await m.waitForTimeout(1000);
  check("phone: badges on cards", await m.locator(".image-card .vuln-badge").count() > 0);
  check("phone: no sideways scroll", !(await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
  await m.screenshot({ path: S + "/scan-phone.png", fullPage: true });
  await m.locator(".image-card:has-text('localhost:5055/nginx') .scan-cell__open").click(); await m.waitForSelector(".scan-finding");
  check("phone: dialog fits", !(await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
  await m.screenshot({ path: S + "/scan-phone-dialog.png" });

  // Leave scans off for any later run
  await agent(p, "setScanSetting", "enabled", false);
  await agent(p, "setScanSetting", "schedule", "weekly");

  check("no page errors", errors.length === 0, errors.slice(0, 3));
  await b.close();
  console.log(fails ? `${fails} FAILED` : "PASS all");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log("FAIL crashed", e.message); process.exit(1); });

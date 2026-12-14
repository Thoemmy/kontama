// Security page: KEV and EPSS feeds (served by the fake registry), the
// priority score, overview, all vulnerabilities with filters, phone, German
const fs = require("fs");
const path = require("path");
const { chromium, devices } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const BASE = "http://localhost:5001";
const FEEDS = path.join(S, "feed-calls.log");

(async () => {
  const b = await chromium.launch(); const errors = []; global.pageErrors = errors;
  const login = async (opts, url) => { const ctx = await b.newContext(opts); const p = await ctx.newPage();
    p.on("pageerror", e => errors.push(e.message));
    p.on("console", m => m.type() === "error" && (m.location().url ?? "").startsWith(BASE) && errors.push(`${m.text()} ${m.location().url}`));
    await p.goto(BASE + url);
    await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
    return p; };
  const agent = (p, ...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", ...a, r)), args);
  const feedCalls = () => { try { return fs.readFileSync(FEEDS, "utf-8").trim().split("\n").filter(Boolean); } catch (e) { return []; } };
  const waitFor = async (fn, ms = 60000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise(r => setTimeout(r, 500)); } return false; };
  // run.sh clears the log once per run: earlier suites may have loaded the feeds
  const atStart = feedCalls().length;

  // Off: an empty state that leads to the settings
  const p = await login({ viewport: { width: 1440, height: 1000 } }, "/security");
  await p.waitForSelector(".security-page", { timeout: 15000 }); await p.waitForTimeout(800);
  await agent(p, "setScanSetting", "enabled", false);
  await p.reload(); await p.waitForSelector(".security-empty"); await p.waitForTimeout(500);
  check("rail item active", (await p.getAttribute(".rail__item[href='/security']", "class")).includes("active"));
  check("off: empty state", (await p.innerText(".security-empty")).includes("Vulnerability scans are off"));
  check("off: no feeds downloaded", feedCalls().length === atStart, feedCalls().slice(atStart));
  await p.screenshot({ path: S + "/security-off.png" });
  await p.click(".security-empty a"); await p.waitForURL(/\/settings\/scans/);
  check("off: link opens the scan settings", p.url().includes("/settings/scans"));

  // On: scan everything, then the feeds load once the queue is empty
  await agent(p, "setScanSetting", "enabled", true);
  await p.goto(BASE + "/security"); await p.waitForSelector(".security-page"); await p.waitForTimeout(800);
  await agent(p, "scanImages", "all");
  check("scans finish", await waitFor(async () => { const s = (await agent(p, "scanStatus")).status; return !s.scanning && s.queued.length === 0; }));
  check("feeds loaded", await waitFor(async () => { const o = (await agent(p, "securityOverview")).overview; return !!o.feeds.kevUpdated && !!o.feeds.epssUpdated; }, 20000));
  const calls = feedCalls();
  check("KEV downloaded once per run", calls.filter(c => c === "kev").length === 1, calls);
  const epss = calls.filter(c => c.startsWith("epss")).map(c => Number(c.split(" ")[1]));
  check("EPSS asked in batches of 50 at most", epss.length >= 7 && epss.every(n => n <= 50), epss);
  check("EPSS asked once per CVE", epss.reduce((a, n) => a + n, 0) === 305, epss);

  const o = (await agent(p, "securityOverview")).overview;
  const v = id => o.vulns.find(x => x.id === id);
  check("known exploited", o.knownExploited === 2, o.knownExploited);
  check("overdue KEV", o.overdueKev === 1, o.overdueKev);
  check("likely exploited", o.likelyExploited === 3, o.likelyExploited);
  check("KEV due date and ransomware", v("CVE-2026-1001")?.kev && v("CVE-2026-1001").kevDue === "2026-11-22" && v("CVE-2026-1001").ransomware, v("CVE-2026-1001"));
  check("EPSS stored", v("CVE-2026-1002")?.epss === 0.32 && v("CVE-2026-1004")?.epss === undefined, [ v("CVE-2026-1002"), v("CVE-2026-1004") ]);
  check("CVSS from NVD", v("CVE-2026-1001")?.cvss === 9.8 && v("CVE-2026-1005")?.cvss === 0, [ v("CVE-2026-1001")?.cvss, v("CVE-2026-1005")?.cvss ]);
  check("KEV critical ranks first", o.vulns[0].id === "CVE-2026-1001", o.vulns.slice(0, 3).map(x => x.id));
  check("ranked by score", o.vulns.every((x, i) => i === 0 || o.vulns[i - 1].score >= x.score));
  check("KEV high outranks plain high", v("CVE-2025-2000").score > v("CVE-2026-1002").score, [ v("CVE-2025-2000").score, v("CVE-2026-1002").score ]);
  check("priority is the top score", o.priority === o.vulns[0].score);
  check("GHSA kept", !!v("GHSA-xxxx-yyyy-zzzz"));
  check("images ranked", o.images[0].score >= o.images[o.images.length - 1].score && o.images.some(i => i.total === 0));
  check("failed scan not counted", o.imagesScanned < o.imagesTotal, [ o.imagesScanned, o.imagesTotal ]);

  // Overview
  await p.reload(); await p.waitForSelector(".security-posture"); await p.waitForTimeout(800);
  check("breadcrumb", (await p.innerText(".topbar__crumbs")).includes("Security"));
  check("score shown", (await p.innerText(".security-score__number")).trim() === String(o.priority));
  check("headline names exploited", (await p.innerText(".security-posture__headline")).includes("2 vulnerabilities are exploited"));
  check("severity bar", await p.locator(".security-bar__part").count() >= 3);
  check("feeds time shown", (await p.innerText(".security-page__feeds")).includes("Threat data from"));
  const kpis = await p.locator(".security-kpi").allInnerTexts();
  check("five key figures", kpis.length === 5, kpis);
  check("KEV figure with overdue", kpis[0].includes("2") && kpis[0].includes("1 past the CISA due date"), kpis[0]);
  check("images figure", kpis[4].includes(`${o.imagesScanned}/${o.imagesTotal}`), kpis[4]);
  check("top 10", await p.locator(".security-top__item").count() === 10);
  const first = p.locator(".security-top__item").first();
  check("first is the KEV critical", (await first.getAttribute("data-cve")) === "CVE-2026-1001");
  const firstText = await first.innerText();
  check("tags: KEV overdue, ransomware, EPSS", firstText.includes("KEV · overdue") && firstText.includes("Ransomware") && firstText.includes("EPSS 94 %"), firstText);
  check("fix shown", firstText.includes("3.3.2-r0 → 3.3.2-r1"), firstText);
  check("CVSS shown", firstText.includes("Critical\u00a09.8") || /Critical\s*9\.8/.test(firstText), firstText);
  await p.screenshot({ path: S + "/security-overview.png", fullPage: true });

  // An image opens its findings
  await p.click(".security-image[data-image='localhost:5055/nginx:alpine']"); await p.waitForSelector(".scan-finding");
  check("image opens findings", (await p.innerText(".modal")).includes("CVE-2026-1001"));
  await p.keyboard.press("Escape"); await p.waitForTimeout(400);

  // A key figure opens the filtered list
  await p.click(".security-kpi--kev"); await p.waitForSelector("#security-panel-vulns"); await p.waitForTimeout(300);
  check("KEV figure filters", await p.locator(".security-vuln").count() === 2);
  check("tab in the address", p.url().includes("tab=vulns"));
  check("KEV chip pressed", (await p.getAttribute(".security-chip--kev", "aria-pressed")) === "true");

  // All vulnerabilities
  await p.click(".security-chip--kev"); await p.waitForTimeout(300);
  check("all listed, 100 per page", await p.locator(".security-vuln").count() === 100);
  check("count shown", (await p.innerText(".security-count")).includes(`${o.vulns.length} vulnerabilities`));
  await p.click(".security-more"); await p.waitForTimeout(300);
  check("show more", await p.locator(".security-vuln").count() === 200);
  await p.click(".security-chip:has-text('Critical')"); await p.waitForTimeout(300);
  check("severity filter", await p.locator(".security-vuln").count() === o.counts.critical, o.counts.critical);
  await p.click(".security-chip:has-text('Critical')");
  await p.click(".security-chip--likely"); await p.waitForTimeout(300);
  check("likely filter", await p.locator(".security-vuln").count() === 3);
  await p.click(".security-chip--likely");
  await p.fill(".security-search input", "libxml"); await p.waitForTimeout(300);
  check("search by package", await p.locator(".security-vuln").count() === 1);
  await p.fill(".security-search input", "29-apache"); await p.waitForTimeout(300);
  check("search by image", (await p.innerText(".security-count")).includes("300 vulnerabilities"));
  await p.fill(".security-search input", "nothing-like-this"); await p.waitForTimeout(300);
  check("no match", (await p.innerText("#security-panel-vulns [data-testid=empty-state]")).includes("Nothing matches"));
  await p.click("#security-panel-vulns [data-testid=empty-state] button:has-text('Clear filters')"); await p.waitForTimeout(300);
  check("clear filters brings the list back", await p.inputValue(".security-search input") === "" && await p.locator(".security-vuln").count() > 0);
  await p.selectOption(".security-sort select", "epss"); await p.waitForTimeout(300);
  const byEpss = await p.locator(".security-vuln").evaluateAll(els => els.slice(0, 4).map(e => e.dataset.cve));
  check("sort by EPSS", JSON.stringify(byEpss) === JSON.stringify([ "CVE-2026-1001", "CVE-2026-1002", "CVE-2025-2001", "CVE-2026-1003" ]), byEpss);
  await p.selectOption(".security-sort select", "priority"); await p.waitForTimeout(300);
  await p.locator(".security-vuln__row").first().click(); await p.waitForTimeout(300);
  const details = await p.innerText(".security-vuln__details");
  check("details: KEV due", details.includes("Yes, fix by 2026-11-22"), details);
  check("details: packages", details.includes("openssl") && details.includes("3.3.2-r1"));
  await p.screenshot({ path: S + "/security-vulns.png", fullPage: true });
  await p.click(".security-image-chip"); await p.waitForSelector(".scan-finding");
  check("image chip opens findings", (await p.innerText(".modal")).includes("nginx"));
  await p.keyboard.press("Escape"); await p.waitForTimeout(400);

  // Feeds are not downloaded again within a day
  const before = feedCalls().length;
  await agent(p, "scanImages", [ "sha256:ddd4" ]);
  await waitFor(async () => { const s = (await agent(p, "scanStatus")).status; return !s.scanning && s.queued.length === 0; });
  await p.waitForTimeout(1500);
  check("no new downloads within a day", feedCalls().length === before, feedCalls().slice(before));

  // Palette and the link on the Images page
  await p.goto(BASE + "/images"); await p.waitForSelector(".images-table"); await p.waitForTimeout(600);
  await p.click(".images-security-link"); await p.waitForURL(/\/security/);
  check("images page links here", p.url().includes("/security"));
  await p.keyboard.press("Control+k"); await p.waitForTimeout(300);
  await p.keyboard.type("kev"); await p.waitForTimeout(300);
  check("palette finds the page", (await p.innerText(".dk-palette")).includes("Security"));
  await p.keyboard.press("Escape");

  // German
  await p.evaluate(() => { localStorage.locale = "de"; }); await p.goto(BASE + "/security"); await p.waitForSelector(".security-posture"); await p.waitForTimeout(800);
  check("german", (await p.innerText(".security-posture__headline")).includes("werden aktiv ausgenutzt") && (await p.innerText(".security-kpis")).includes("Wahrscheinlich ausgenutzt"));
  await p.screenshot({ path: S + "/security-de.png", fullPage: true });
  await p.evaluate(() => { localStorage.locale = "en"; });

  // Phone
  const m = await login({ ...devices["iPhone 13"] }, "/security");
  await m.waitForSelector(".security-posture", { timeout: 15000 }); await m.waitForTimeout(1000);
  check("phone: no sideways scroll", !(await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
  await m.screenshot({ path: S + "/security-phone.png", fullPage: true });
  await m.click("#security-tab-vulns"); await m.waitForTimeout(400);
  await m.locator(".security-vuln__row").first().click(); await m.waitForTimeout(300);
  check("phone: list fits", !(await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
  await m.screenshot({ path: S + "/security-phone-vulns.png" });

  // Leave scans off for any later run
  await agent(p, "setScanSetting", "enabled", false);

  check("no page errors", errors.length === 0, errors.slice(0, 3));
  await b.close();
  console.log(fails ? `${fails} FAILED` : "PASS all");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log("FAIL crashed", e.message, JSON.stringify((global.pageErrors ?? []).slice(0, 3))); process.exit(1); });

const { chromium } = require("playwright");
let fails = 0;
const check = (name, ok, extra) => { console.log((ok ? "ok   " : "FAIL ") + name + (ok ? "" : "  -> " + JSON.stringify(extra))); if (!ok) fails++; };
(async () => {
  const b = await chromium.launch();
  const errors = [];
  const login = async (opts) => {
    const ctx = await b.newContext(opts); const p = await ctx.newPage();
    p.on("pageerror", e => errors.push(e.message)); p.on("console", m => m.type() === "error" && errors.push(m.text()));
    await p.goto("http://localhost:5001/");
    await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
    await p.waitForSelector(".home__greeting");
    await p.waitForFunction(() => document.querySelectorAll(".kpi__number")[2]?.textContent.trim() !== "—", null, { timeout: 15000 });
    await p.waitForTimeout(800);
    return p;
  };
  const p = await login({ viewport: { width: 1440, height: 980 } });
  const greet = await p.textContent(".home__greeting");
  check("greeting has username", /, admin$/.test(greet), greet);
  const summary = await p.textContent(".home__summary");
  check("summary counts 2 stacks / 1 host", summary.includes("2 stacks need attention across 1 host"), summary);
  const kpis = await p.$$eval(".kpi", els => els.map(e => [e.querySelector(".kpi__number").textContent.trim(), e.querySelector(".kpi__unit")?.textContent.trim(), e.querySelector(".kpi__sub").textContent.trim()]));
  check("stacks KPI 4/6", kpis[0][0] === "4" && kpis[0][1] === "/ 6" && kpis[0][2] === "1 stopped · 1 not deployed", kpis[0]);
  check("containers KPI 7 up, 1 unhealthy, 1 stopped", kpis[1][0] === "7" && kpis[1][2] === "1 unhealthy · 1 stopped", kpis[1]);
  check("cpu KPI has cores", /^\d+ cores · load [\d.]+$/.test(kpis[2][2]), kpis[2]);
  check("memory KPI names top stack", kpis[3][2] === "jellyfin uses 2.3 GB", kpis[3]);
  const items = await p.$$eval(".attention__item", els => els.map(e => e.querySelector(".attention__title").textContent.trim()));
  check("attention: unhealthy + exited", items.includes("nextcloud-db-1 unhealthy") && items.includes("paperless stopped"), items);
  const detail = await p.textContent(".attention__item:has-text('paperless stopped') .attention__detail");
  check("exited detail has exit code", detail.includes("exit code 137 (killed)") && detail.includes("12 min ago"), detail);
  check("no stack sidebar on home", await p.$(".sidebar") === null);
  await p.click(".rail a[href='/stacks']"); await p.waitForSelector(".stacks-table"); await p.click(".stacks-table__name a >> text=demo"); await p.waitForSelector(".sidebar .item"); await p.waitForTimeout(500);
  const side = await p.$$eval(".sidebar .item", els => Object.fromEntries(els.map(e => [e.querySelector(".item__name").textContent.trim(), [...e.querySelectorAll(".item__meta")].map(m => m.textContent.trim())])));
  check("sidebar nextcloud 2/3 + cpu", side.nextcloud?.[0] === "2/3" && side.nextcloud?.[1] === "12.3%", side);
  check("sidebar paperless 0/1 —", side.paperless?.[0] === "0/1" && side.paperless?.[1] === "—", side);
  check("sidebar nextcloud degraded shape", await p.$(".sidebar .item:has-text('nextcloud') .dk-status--warning") !== null, null);
  await p.click(".rail a[href='/']"); await p.waitForSelector(".hosts__row"); await p.waitForTimeout(500);
  const hostRows = await p.$$eval(".hosts__row", els => els.map(e => e.textContent.replace(/\s+/g, " ").trim()));
  check("host row: this host, 6 stacks", hostRows.length === 1 && hostRows[0].includes("This host") && hostRows[0].includes("6 stacks"), hostRows);
  check("no rename/remove for this host", await p.$(".hosts__icon") === null, null);
  const act = await p.$$eval(".activity__row", els => els.map(e => e.textContent.replace(/\s+/g, " ").trim()));
  check("activity lists entries", act.length > 0 && act.some(a => / by admin$/.test(a)), act);
  // Add agent dialog
  await p.click(".hosts__add");
  check("add agent dialog opens", await p.isVisible("#agent-url"), null);
  await p.keyboard.press("Escape"); await p.waitForTimeout(300);
  // Image dialog
  await p.click(".home__link");
  await p.waitForSelector(".modal :text('Check now')");
  await p.click(".modal button:has-text('Check now')");
  await p.waitForSelector(".images__name");
  check("image dialog lists jellyfin", (await p.textContent(".images__name")).trim() === "jellyfin", null);
  await p.click(".modal button:has-text('Close')"); await p.waitForTimeout(400);
  check("update item appears", (await p.$$eval(".attention__title", els => els.map(e => e.textContent.trim()))).includes("Image updates for 1 stack"), null);
  // View logs
  await p.click(".attention__item:has-text('paperless stopped') a:has-text('View logs')");
  await p.waitForURL(/\/compose\/paperless\?tab=logs/);
  check("view logs opens logs tab", await p.waitForSelector("#stack-tab-logs[aria-selected=true]", { timeout: 8000 }).then(() => true, () => false), p.url());
  // Convert
  await p.click(".rail__logo"); await p.waitForSelector("#docker-run");
  check("convert disabled when empty", await p.isDisabled("button:has-text('Convert')"), null);
  await p.fill("#docker-run", "docker run -d -p 8080:80 nginx:1.27");
  await p.click("button:has-text('Convert')");
  await p.waitForURL(/\/compose$/);
  check("convert opens new stack", true, null);
  // Phone
  const m = await login({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const cols = await m.$eval(".home__kpis", e => getComputedStyle(e).gridTemplateColumns.split(" ").length);
  check("phone: KPIs in 2 columns", cols === 2, cols);
  const overflow = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  check("phone: no horizontal scroll", !overflow, null);
  await m.goto("http://localhost:5001/stacks"); await m.waitForSelector(".item__sub"); await m.waitForTimeout(1500);
  const subs = await m.$$eval(".item.detailed", els => Object.fromEntries(els.map(e => [e.querySelector(".item__name").textContent.trim(), e.querySelector(".item__sub").textContent.trim()])));
  check("phone stacks: nextcloud 2/3 up", subs.nextcloud?.startsWith("2/3 up · 12.3% CPU"), subs);
  check("phone stacks: jellyfin 2 running", subs.jellyfin?.startsWith("2 running · 14.1% CPU"), subs);
  check("no page errors", errors.length === 0, errors);
  console.log(fails ? `${fails} FAILED` : "ALL PASS");
  await b.close();
})();

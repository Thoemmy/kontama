// Longer metric history: 1 h / 24 h / 7 d switch on the stack page
const { chromium } = require("playwright");
const { io } = require("socket.io-client");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
(async () => {
  // Backend: the three ranges
  const c = io("http://localhost:5001", { transports: [ "websocket" ] });
  await new Promise(r => c.on("connect", r));
  const call = (...a) => new Promise(r => c.emit(...a, r));
  await call("login", { username: "admin", password: "Sh0tsPassw0rd!x", token: "" });
  const get = range => new Promise(r => c.emit("agent", "", "stackDetails", "nextcloud", ...(range ? [ range ] : []), r));
  const h1 = await get(); const d1 = await get("24h"); const d7 = await get("7d"); const bad = await get("30d");
  const n = (res, name) => (res.details?.history?.[name] ?? []).length;
  check("default is the last hour", h1.ok && h1.details.range === "1h" && h1.details.interval === 30 && n(h1, "nextcloud-app-1") > 100, [ h1.details?.range, n(h1, "nextcloud-app-1") ]);
  check("24 h: 5-minute points", d1.ok && d1.details.interval === 300 && n(d1, "nextcloud-app-1") > 250 && n(d1, "nextcloud-app-1") <= 290, n(d1, "nextcloud-app-1"));
  check("7 d: hourly points", d7.ok && d7.details.interval === 3600 && n(d7, "nextcloud-app-1") > 150 && n(d7, "nextcloud-app-1") <= 170, n(d7, "nextcloud-app-1"));
  const p7 = d7.details.history["nextcloud-app-1"][10];
  check("points carry peaks", p7.length === 5 && p7[3] >= p7[1] && p7[4] >= p7[2], p7);
  check("unknown range refused", !bad.ok, bad);
  const hours = d7.details.history["nextcloud-app-1"].map(x => x[0]);
  check("hours are whole hours", hours.every(t => t % 3600000 === 0));
  c.close();

  // Frontend
  const b = await chromium.launch(); const errors = [];
  const p = await (await b.newContext({ viewport: { width: 1500, height: 1000 } })).newPage();
  p.on("pageerror", e => errors.push(e.message));
  await p.goto("http://localhost:5001/compose/nextcloud");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
  await p.waitForSelector(".resources__range"); await p.evaluate(() => localStorage.removeItem("kontama.statsRange"));
  await p.reload(); await p.waitForSelector(".resources .chart, .resources svg", { timeout: 15000 });
  const btns = await p.$$eval(".resources__range button", x => x.map(e => [ e.innerText.trim(), e.getAttribute("aria-pressed") ]));
  check("switch with 1 h chosen", JSON.stringify(btns) === JSON.stringify([ [ "1 h", "true" ], [ "24 h", "false" ], [ "7 d", "false" ] ]), btns);
  await p.locator("#stack-resources-title").scrollIntoViewIfNeeded();
  await p.click(".resources__range button:has-text('24 h')");
  await p.waitForFunction(() => document.querySelector(".resources__hint")?.textContent.includes("24 hours"), null, { timeout: 10000 });
  check("24 h hint", true);
  await p.waitForTimeout(800);
  await p.locator("section[aria-labelledby=stack-resources-title]").screenshot({ path: S + "/hist-24h.png" });
  await p.click(".resources__range button:has-text('7 d')");
  await p.waitForFunction(() => document.querySelector(".resources__hint")?.textContent.includes("7 days"), null, { timeout: 10000 });
  await p.waitForTimeout(800);
  const axis = await p.$$eval(".resources svg text", x => x.map(e => e.textContent));
  check("7 d axis names days", axis.some(t => /Mon|Tue|Wed|Thu|Fri|Sat|Sun/.test(t)), axis);
  await p.locator("section[aria-labelledby=stack-resources-title]").screenshot({ path: S + "/hist-7d.png" });
  // Tooltip shows the day
  const plot = p.locator(".resources svg").first(); const box = await plot.boundingBox();
  await p.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5); await p.waitForTimeout(300);
  const tip = await p.innerText(".chart__tip-time").catch(() => "");
  check("tooltip with weekday", /Mon|Tue|Wed|Thu|Fri|Sat|Sun/.test(tip), tip);
  await p.locator("section[aria-labelledby=stack-resources-title]").screenshot({ path: S + "/hist-7d-hover.png" });
  // Table: peaks from the blocks
  await p.click(".resources__view button:has-text('Table')");
  const row = await p.innerText(".resources__table tbody tr:first-child");
  console.log("table:", row.replace(/\s+/g, " "));
  check("table shows values", /%/.test(row) && /MB|GB/.test(row), row);
  await p.click(".resources__view button:has-text('Chart')");
  // Remembered
  await p.reload(); await p.waitForSelector(".resources__range");
  check("range remembered", await p.getAttribute(".resources__range button:has-text('7 d')", "aria-pressed") === "true");
  await p.click(".resources__range button:has-text('1 h')");
  await p.waitForFunction(() => document.querySelector(".resources__hint")?.textContent.includes("every"), null, { timeout: 10000 });
  // Phone
  const m = await (await b.newContext({ ...require("playwright").devices["iPhone 13"] })).newPage();
  await m.goto("http://localhost:5001/compose/nextcloud");
  await m.fill("#floatingInput", "admin"); await m.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await m.click("button[type=submit]");
  await m.waitForSelector(".resources__range"); await m.waitForTimeout(800);
  await m.locator("section[aria-labelledby=stack-resources-title]").screenshot({ path: S + "/hist-phone.png" });
  const w = await m.evaluate(() => document.documentElement.scrollWidth);
  check("phone no overflow", w <= 390, w);
  check("no page errors", errors.length === 0, errors);
  await b.close(); console.log(`history: fails=${fails}`); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(String(e).slice(0, 500)); process.exit(1); });

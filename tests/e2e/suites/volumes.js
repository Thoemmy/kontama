const { chromium } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
(async () => {
  const b = await chromium.launch(); const errors = [];
  const login = async (opts, url) => { const ctx = await b.newContext(opts); const p = await ctx.newPage();
    p.on("pageerror", e => errors.push(e.message)); p.on("console", m => m.type() === "error" && errors.push(m.text()));
    await p.goto("http://localhost:5001" + url);
    await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
    return p; };
  const S = process.env.E2E_WORK;
  const p = await login({ viewport: { width: 1440, height: 1000 } }, "/volumes");
  await p.waitForSelector(".volumes-table tbody tr"); await p.waitForTimeout(500);
  await p.screenshot({ path: S + "/vol-desk.png", fullPage: true });
  const rows = await p.$$eval(".volumes-page section:first-of-type .volumes-table tbody tr", r => r.map(x => x.innerText.replace(/\s+/g, " ")));
  console.log(rows.join("\n"));
  check("7 volumes", rows.length === 7, rows.length);
  const tiles = await p.$$eval(".filter-tile, [class*=tile]", t => t.map(x => x.innerText.replace(/\s+/g, " ")));
  console.log(tiles);
  check("rail has volumes", await p.$("a[href='/volumes']") !== null);
  // filter unused
  await p.click("text=Unused >> nth=0"); await p.waitForTimeout(200);
  const unused = await p.$$eval(".volumes-page section:first-of-type .volumes-table tbody tr", r => r.length);
  check("unused filter 2", unused === 2, unused);
  // binds
  const binds = await p.$$eval("#binds-title", x => x.length);
  check("host folders panel", binds === 1);
  // backups dialog
  await p.click("text=Unused >> nth=0"); await p.waitForTimeout(200);
  await p.locator("tr", { hasText: "old-wiki_data" }).locator(".volumes-table__backups").click(); await p.waitForSelector(".volume-backups__panel");
  await p.waitForTimeout(500);
  await p.screenshot({ path: S + "/vol-backups.png" });
  console.log(await p.innerText(".volume-backups__panel"));
  // A fresh run has no backups yet: make one to restore
  if (await p.$$eval(".volume-backup", x => x.length) === 0) {
    await p.click(".volume-backups__panel button:has-text('Back up now')");
    await p.waitForSelector(".volume-backup", { timeout: 20000 }); await p.waitForTimeout(500);
  }
  const before = await p.$$eval(".volume-backup", x => x.length);
  await p.click(".volume-backup >> nth=0 >> button:has-text('Restore')");
  await p.click(".volume-backup >> nth=0 >> .btn-danger:has-text('Restore')");
  await p.waitForTimeout(3500);
  const after = await p.$$eval(".volume-backup", x => x.length);
  check("restore made safety backup", after === before + 1, [before, after]);
  check("reason shown", (await p.innerText(".volume-backups__panel")).includes("before restore"));
  await p.click(".volume-backup >> nth=0 >> button[aria-label='Delete backup']"); await p.click(".dk-modal .modal-footer .btn-danger"); await p.waitForTimeout(800);
  check("deleted backup", (await p.$$eval(".volume-backup", x => x.length)) === before);
  await p.goBack(); await p.waitForSelector(".volumes-table tbody tr");
  await p.locator("tr", { hasText: "jellyfin_config" }).locator(".volumes-table__backups").click(); await p.waitForSelector(".volume-backups__panel");
  await p.click(".volume-backups__panel button:has-text('Back up now')"); await p.waitForTimeout(2500);
  check("mounted restore disabled", await p.locator(".volume-backup >> nth=0 >> button:has-text('Restore')").isDisabled());
  check("stop hint", (await p.innerText(".volume-backups__panel")).includes("stop jellyfin first"));
  await p.click(".volume-backup >> nth=0 >> button[aria-label='Delete backup']"); await p.click(".dk-modal .modal-footer .btn-danger"); await p.waitForTimeout(800);
  await p.goBack(); await p.waitForSelector(".volumes-table tbody tr");
  // create
  await p.click("button:has-text('Create volume')"); await p.fill("#volume-name", "test-vol"); await p.click(".dk-modal button:has-text('Create')");
  await p.waitForTimeout(1500);
  check("created", (await p.innerText(".volumes-table")).includes("test-vol"));
  // delete it
  const row = p.locator("tr", { hasText: "test-vol" });
  await row.locator("button[aria-label^='Delete volume']").click();
  await p.fill(".dk-danger__confirm", "test-vol"); await p.click(".dk-modal .modal-footer button:has-text('Delete volume')");
  await p.waitForTimeout(1500);
  check("deleted", !(await p.innerText(".volumes-table")).includes("test-vol"));
  check("delete toast is translated", await p.locator(".Vue-Toastification__toast", { hasText: "Volume deleted" }).count() > 0 && await p.locator(".Vue-Toastification__toast", { hasText: "volumeRemoved" }).count() === 0);
  // A narrow window that isn't a phone: the table scrolls in its panel, the names keep their room
  for (const w of [ 1050, 820 ]) {
    await p.setViewportSize({ width: w, height: 1000 }); await p.waitForTimeout(300);
    check(`${w}px: no page scrollbar`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), await p.evaluate(() => [ document.documentElement.scrollWidth, innerWidth ]));
    const nameW = await p.locator(".volumes-table--volumes thead th").nth(1).evaluate(th => th.getBoundingClientRect().width);
    check(`${w}px: name column keeps its width`, nameW >= 200, nameW);
  }
  await p.screenshot({ path: S + "/vol-narrow.png" });
  await p.setViewportSize({ width: 1440, height: 1000 });
  // phone
  const m = await login({ ...require("playwright").devices["iPhone 13"] }, "/volumes");
  await m.waitForSelector(".volume-card"); await m.waitForTimeout(500);
  await m.screenshot({ path: S + "/vol-phone.png", fullPage: true });
  const w = await m.evaluate(() => document.documentElement.scrollWidth);
  check("phone no overflow", w <= 390, w);
  const nav = await m.$$eval(".bottom-nav a", a => a.map(x => x.getBoundingClientRect().width));
  console.log("nav widths", nav);
  check("no errors", errors.length === 0, errors);
  await b.close(); console.log(fails ? fails + " FAILED" : "ALL OK"); process.exit(fails ? 1 : 0);
})();

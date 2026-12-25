// Shared data table on the Volumes page: density, columns, export, selection
const { chromium } = require("playwright");
const fs = require("fs");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
(async () => {
  const b = await chromium.launch(); const errors = [];
  const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const p = await ctx.newPage();
  p.on("pageerror", e => errors.push(e.message)); p.on("console", m => m.type() === "error" && errors.push(m.text()));
  await p.goto("http://localhost:5001/volumes");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
  const T = ".volumes-page section:first-of-type .dk-table";
  await p.waitForSelector(T + " tbody tr"); await p.waitForTimeout(300);
  const heads = () => p.$$eval(T + " thead th:not(.dk-table__check):not(.dk-table__actions)", t => t.map(x => x.innerText.trim()));
  // The lowest row: a long name may wrap onto two lines in others
  const rowH = () => p.$$eval(T + " tbody tr", r => Math.min(...r.map(x => Math.round(x.getBoundingClientRect().height))));

  // Density
  check("comfortable rows 44px", await rowH() === 44, await rowH());
  await p.click(".dk-table-tools__density .dropdown-toggle");
  check("density trigger named", (await p.getAttribute(".dk-table-tools__density .dropdown-toggle", "aria-label") || "").includes("Row density"));
  await p.click(".dk-table-tools__density [role=menuitemradio]:has-text('Compact')");
  await p.waitForTimeout(200);
  check("compact rows 32px", await rowH() === 32, await rowH());
  check("density saved", await p.evaluate(() => localStorage.getItem("kontama.density")) === "compact");

  // Columns
  const start = await heads();
  check("default columns", start[0] === "Volume" && start.includes("Size"), start);
  await p.click(".dk-table-tools__columns-menu .dropdown-toggle");
  check("name column locked", await p.getAttribute(".dk-table-tools__toggle[data-col=name]", "aria-disabled") === "true");
  check("reset disabled at default", await p.isDisabled(".dk-table-tools__reset"));
  await p.click(".dk-table-tools__toggle[data-col=size]"); await p.waitForTimeout(150);
  check("size hidden", !(await heads()).includes("Size"), await heads());
  check("menu stays open", await p.isVisible(".dk-table-tools__columns"));
  await p.click(".dk-table-tools__toggle[data-col=name]", { force: true });
  check("name cannot hide", (await heads()).includes("Volume"));
  // Move status up with Alt+Up
  for (let i = 0; i < 2; i++) {
    await p.focus(".dk-table-tools__toggle[data-col=status]");
    await p.keyboard.press("Alt+ArrowUp"); await p.waitForTimeout(150);
  }
  const moved = await heads();
  check("status moved before name", moved[0] === "Status", moved);
  const saved = JSON.parse(await p.evaluate(() => localStorage.getItem("kontama.columns.volumes")) || "{}");
  check("columns saved", saved.order?.[0] === "status" && saved.hidden?.includes("size"), saved);
  await p.reload(); await p.waitForSelector(T + " tbody tr"); await p.waitForTimeout(300);
  check("columns kept after reload", (await heads())[0] === "Status" && !(await heads()).includes("Size"), await heads());
  check("density kept after reload", await rowH() === 32, await rowH());
  await p.click(".dk-table-tools__columns-menu .dropdown-toggle");
  await p.click(".dk-table-tools__reset"); await p.waitForTimeout(150);
  check("reset restores", JSON.stringify(await heads()) === JSON.stringify(start), await heads());
  await p.keyboard.press("Escape");

  // Selection and bulk bar
  await p.click("text=Unused >> nth=0"); await p.waitForTimeout(200);
  await p.check(T + " thead .dk-table__check input");
  const bulk = await p.innerText(".dk-table__bulk");
  check("bulk bar counts", bulk.includes("2 selected"), bulk);
  const barH = await p.$eval(".dk-table__bulk", e => Math.round(e.getBoundingClientRect().height));
  check("bulk bar 44px with its button", barH === 44, barH);

  // Export
  await p.click(".dk-table-tools__export .dropdown-toggle");
  check("selected export offered", (await p.innerText(".dk-table-tools__export")).includes("Selected as CSV (2)"));
  let [dl] = await Promise.all([p.waitForEvent("download"), p.click(".dk-table-tools__csv")]);
  check("csv name", /^volumes-\d{4}-\d{2}-\d{2}\.csv$/.test(dl.suggestedFilename()), dl.suggestedFilename());
  const csv = fs.readFileSync(await dl.path(), "utf8").trim().split(/\r?\n/);
  check("csv header", csv[0].startsWith("Volume,"), csv[0]);
  check("csv rows = listed", csv.length === 3, csv.length);
  await p.click(".dk-table-tools__export .dropdown-toggle");
  [dl] = await Promise.all([p.waitForEvent("download"), p.click(".dk-table-tools__json")]);
  const json = JSON.parse(fs.readFileSync(await dl.path(), "utf8"));
  check("json rows", Array.isArray(json) && json.length === 2 && "name" in json[0], json[0]);
  await p.click(".dk-table__bulk-clear");
  check("selection cleared", await p.$(".dk-table__bulk") === null);

  // The logs follow the same density
  await p.goto("http://localhost:5001/logs/audit");
  await p.waitForSelector(".audit-row", { timeout: 15000 });
  const logH = await p.$eval(".audit-row", r => Math.round(r.getBoundingClientRect().height));
  check("audit log rows compact too (two-line user cell)", logH < 40, logH);

  // Profile setting shares the same density
  // Row menus: drawn above the page, not cut off by the table or its panel
  const wholeMenu = page => page.evaluate(() => {
    const menu = document.querySelector(".dk-menu .dropdown-menu.show"); const items = [ ...(menu?.querySelectorAll("li") ?? []) ];
    return items.length > 0 && items.every(li => { const r = li.getBoundingClientRect(); return [ r.left + 6, r.right - 6 ].every(x => li.contains(document.elementFromPoint(x, r.top + r.height / 2)) || menu === document.elementFromPoint(x, r.top + r.height / 2)); });
  });
  await p.setViewportSize({ width: 1280, height: 700 });
  await p.goto("http://localhost:5001/stacks"); await p.waitForSelector(".dk-table__actions .dk-menu");
  await p.locator(".dk-table__actions .dk-menu [data-dk-menu-trigger]").last().click();
  check("menu in the last row is whole", await wholeMenu(p));
  await p.keyboard.press("Escape");
  await p.locator(".dk-table__actions .dk-menu [data-dk-menu-trigger]").last().press("ArrowDown");
  check("menu opened by keyboard has the focus on its first item", await p.evaluate(() => document.activeElement?.closest(".dropdown-menu.show") !== null));
  await p.keyboard.press("Escape");
  await p.click(".dk-table-tools__density button");
  check("density menu is whole", await wholeMenu(p));
  await p.keyboard.press("Escape");
  await p.setViewportSize({ width: 390, height: 700 });
  await p.goto("http://localhost:5001/volumes"); await p.waitForSelector(".bottom-nav");
  const phoneMenus = p.locator(".page__body .dk-menu [data-dk-menu-trigger]:visible"); await phoneMenus.last().waitFor();
  for (let i = 0, n = await phoneMenus.count(); i < n; i++) {
    await phoneMenus.nth(i).evaluate(e => e.scrollIntoView({ block: "center" })); await phoneMenus.nth(i).click();
    check(`phone: volume menu ${i + 1} is whole`, await wholeMenu(p)); await p.keyboard.press("Escape");
  }
  await p.setViewportSize({ width: 1440, height: 1000 });

  // Hints in search fields: readable on dark too
  await p.evaluate(() => { localStorage.theme = "dark"; });
  await p.goto("http://localhost:5001/volumes"); await p.waitForSelector(".form-control[type=search]");
  const hint = await p.evaluate(() => { const e = document.querySelector(".form-control[type=search]"); const lum = c => { const [ r, g, b ] = c.match(/[\d.]+/g).slice(0, 3).map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }; const a = lum(getComputedStyle(e, "::placeholder").color); const b = lum(getComputedStyle(e).backgroundColor); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); });
  check("dark: search hint has enough contrast", hint >= 4.5, hint);

  await p.goto("http://localhost:5001/settings/account");
  await p.waitForSelector(".settings-density");
  check("profile shows compact", await p.getAttribute(".settings-density [data-density=compact]", "aria-pressed") === "true"
    || (await p.getAttribute(".settings-density [data-density=compact]", "class") || "").includes("active"));
  await p.click(".settings-density [data-density=comfortable]");
  check("profile sets density", await p.evaluate(() => localStorage.getItem("kontama.density")) === "comfortable");

  check("no errors", errors.length === 0, errors);
  await b.close(); console.log(fails ? fails + " FAILED" : "ALL OK"); process.exit(fails ? 1 : 0);
})();

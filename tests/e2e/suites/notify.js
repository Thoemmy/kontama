// Notification centre: long tasks with progress, result and link behind the bell
const { chromium } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
(async () => {
  const b = await chromium.launch(); const errors = [];
  const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
  const p = await ctx.newPage();
  p.on("pageerror", e => errors.push(e.message));
  await p.goto("http://localhost:5001/volumes");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
  await p.waitForSelector(".volumes-page .dk-table tbody tr");
  await p.evaluate(() => localStorage.removeItem("kontama.tasks"));
  await p.reload(); await p.waitForSelector(".volumes-page .dk-table tbody tr");

  const BTN = "[data-testid=notify-button]";
  const PANEL = "[data-testid=notify-panel]";
  const items = () => p.$$eval(PANEL + " .dk-notify__item", x => x.map(i => ({ state: i.dataset.state, text: i.innerText.replace(/\s+/g, " ").trim() })));
  const openPanel = async () => { if (!await p.$(PANEL)) { await p.click(BTN); } await p.waitForSelector(PANEL); };
  const closePanel = async () => { if (await p.$(PANEL)) { await p.keyboard.press("Escape"); } };

  // Empty
  check("bell in top bar", await p.isVisible(".topbar " + BTN));
  check("bell named", (await p.getAttribute(BTN, "aria-label")) === "Notifications");
  await openPanel();
  check("empty state", (await p.innerText(PANEL)).includes("No tasks yet"));
  await p.keyboard.press("Escape");
  check("escape closes", await p.$(PANEL) === null);
  check("focus back on bell", await p.evaluate(() => document.activeElement?.dataset.testid) === "notify-button");

  // A backup: running, then done, with no success toast
  await p.locator("tr", { hasText: "old-wiki_data" }).locator(".volumes-table__backups").click(); await p.waitForSelector(".volume-backups__panel");
  const toastsBefore = await p.$$eval(".Vue-Toastification__toast--success", x => x.length);
  await p.click(".volume-backups__panel button:has-text('Back up now')");
  let sawRunning = false;
  for (let i = 0; i < 40 && !sawRunning; i++) {
    sawRunning = !!await p.$("[data-testid=notify-running]");
    if (!sawRunning && await p.$("[data-testid=notify-unread]")) break;
    await p.waitForTimeout(50);
  }
  await p.waitForSelector("[data-testid=notify-unread]", { timeout: 20000 });
  console.log("saw running pill:", sawRunning);
  check("no success toast for the backup", await p.$$eval(".Vue-Toastification__toast--success", x => x.length) === toastsBefore);
  await p.keyboard.press("Escape"); await p.waitForTimeout(200);
  await openPanel();
  let list = await items();
  check("backup task done", list[0]?.state === "done" && list[0].text.includes("Back up old-wiki_data"), list);
  check("unread cleared on open", await p.$("[data-testid=notify-unread]") === null);
  // The link opens the volume's backups
  await p.click(PANEL + " .dk-notify__item >> nth=0 >> a");
  await p.waitForURL(/\/volumes\/old-wiki_data/);
  check("link opens the volume", p.url().includes("tab=backups"), p.url());
  check("panel closes on link", await p.$(PANEL) === null);

  // A failure keeps its message
  await p.evaluate(() => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", "restoreVolume", "old-wiki_data", 999999, r)));
  await p.waitForTimeout(300);
  await openPanel();
  list = await items();
  check("failed task", list[0]?.state === "failed" && list[0].text.includes("Restore old-wiki_data"), list);
  check("failed task has a message", list[0] && !/Failed$/.test(list[0].text.split(" · ")[0]), list[0]);
  await closePanel();

  // Bulk restart on the stacks page: one task with a count
  await p.goto("http://localhost:5001/stacks");
  await p.waitForSelector(".stacks-table tbody tr");
  const row = name => p.locator(".stacks-table tbody tr", { has: p.locator(".stacks-table__name", { hasText: new RegExp(`^${name}$`) }) });
  await row("jellyfin").locator(".dk-table__check input").check();
  await p.click(".dk-table__bulk button:has-text('Restart')");
  await p.waitForSelector("[data-testid=notify-unread]", { timeout: 30000 });
  await openPanel();
  list = await items();
  check("bulk task", list[0]?.state === "done" && list[0].text.includes("Restart 1 stack") && list[0].text.includes("Done for 1 of 1 stacks"), list[0]);
  await closePanel();

  // A row action is a task of its own
  await row("jellyfin").locator("button[aria-label='Restart jellyfin']").click();
  await p.waitForFunction(() => document.querySelector("[data-testid=notify-unread]"), null, { timeout: 30000 });
  await openPanel();
  list = await items();
  check("row action task", list[0]?.state === "done" && list[0].text.includes("Restart jellyfin"), list[0]);
  check("host-less task has no host", !list[0].text.includes(" · "), list[0]);

  // Kept across a reload, newest first
  const count = list.length;
  await p.reload(); await p.waitForSelector(".stacks-table tbody tr");
  await openPanel();
  list = await items();
  check("kept after reload", list.length === count && list[0].text.includes("Restart jellyfin"), [count, list.length]);
  await p.click(".dk-notify__clear");
  check("clear finished", (await p.innerText(PANEL)).includes("No tasks yet"));
  await p.mouse.click(10, 990); await p.waitForTimeout(100);
  check("click outside closes", await p.$(PANEL) === null);

  // German
  await p.evaluate(() => localStorage.setItem("locale", "de"));
  await p.reload(); await p.waitForSelector(".stacks-table tbody tr");
  check("German label", (await p.getAttribute(BTN, "aria-label")) === "Benachrichtigungen", await p.getAttribute(BTN, "aria-label"));
  await p.evaluate(() => localStorage.setItem("locale", "en"));

  // Phone: the bell sits in the mobile header
  const m = await (await b.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })).newPage();
  await m.goto("http://localhost:5001/stacks");
  await m.waitForSelector(".mobile-header " + BTN);
  await m.click(".mobile-header " + BTN);
  const box = await m.locator(PANEL).boundingBox();
  check("phone panel fits", box && box.x >= 0 && box.x + box.width <= 390, box);

  check("no page errors", errors.length === 0, errors);
  await b.close();
  console.log(fails ? `${fails} FAILED` : "ALL OK");
  process.exit(fails ? 1 : 0);
})();

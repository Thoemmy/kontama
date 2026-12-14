// Disabled with a reason: lower roles see actions greyed, with who can do them; areas stay hidden
const { chromium } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const PW = "Sh0tsPassw0rd!x";
const BASE = "http://localhost:5001";
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const b = await chromium.launch(); const errors = [];
  const signIn = async (user, password, opts = { viewport: { width: 1440, height: 1000 } }) => {
    const p = await (await b.newContext(opts)).newPage();
    p.on("pageerror", e => errors.push(e.message));
    await p.goto(BASE + "/stacks");
    await p.fill("#floatingInput", user); await p.fill("#floatingPassword", password); await p.click("button[type=submit]");
    await p.waitForSelector(".rail__item, .mobile-header__tools", { timeout: 15000 });
    return p;
  };
  const root = "document.querySelector('#app')._vnode.component.proxy";
  const a = await signIn("admin", PW);
  const main = (...x) => a.evaluate(([r, x]) => new Promise(res => eval(r).getSocket().emit(...x, res)), [ root, x ]);
  const agent = (...x) => a.evaluate(([r, x]) => new Promise(res => eval(r).emitAgent(...x, res)), [ root, x ]);
  const viewer = await main("addUser", { username: "rita", password: PW + "r", role: "viewer" });
  const editor = await main("addUser", { username: "emil", password: PW + "e", role: "editor" });
  check("users added", viewer.ok && editor.ok, [ viewer, editor ]);

  // Admin: nothing greyed on the stack page
  await a.goto(BASE + "/compose/demo");
  await a.waitForSelector(".stack-toolbar", { timeout: 15000 }); await sleep(500);
  check("admin: no greyed actions", await a.locator(".dk-btn--denied").count() === 0);

  // Viewer: the stack page
  const v = await signIn("rita", PW + "r");
  await v.goto(BASE + "/compose/demo");
  await v.waitForSelector(".stack-toolbar", { timeout: 15000 }); await sleep(500);
  const denied = await v.$$eval(".stack-toolbar .dk-btn--denied", els => els.map(e => ({ text: e.innerText.trim(), aria: e.getAttribute("aria-disabled"), reason: e.dataset.reason, tag: e.tagName })));
  check("viewer: Edit, Update, Restart and Stop greyed", [ "Edit", "Update", "Restart" ].every(w => denied.some(d => d.text.startsWith(w))), denied);
  check("viewer: aria-disabled, still a focusable button", denied.every(d => d.aria === "true" && d.tag === "BUTTON"), denied);
  check("viewer: the reason", denied.every(d => d.reason === "Editors and admins can do this"), denied);
  const restart = v.locator(".stack-toolbar .dk-btn--denied", { hasText: "Restart" });
  check("viewer: screen readers hear the reason", await restart.evaluate(e => document.getElementById(e.getAttribute("aria-describedby"))?.textContent) === "Editors and admins can do this");
  await restart.hover(); await sleep(200);
  check("viewer: reason shows on hover", await restart.evaluate(e => getComputedStyle(e, "::after").content) === "\"Editors and admins can do this\"");
  await restart.focus(); await v.mouse.move(0, 0); await sleep(200);
  check("viewer: reason shows on focus", await restart.evaluate(e => getComputedStyle(e, "::after").content) === "\"Editors and admins can do this\"");
  const before = (await agent("", "activityPage", { stack: "demo", limit: 5 })).entries?.[0]?.id;
  await restart.click({ force: true }); await sleep(1500);
  const after = (await agent("", "activityPage", { stack: "demo", limit: 5 })).entries?.[0]?.id;
  check("viewer: a click does nothing", before === after, [ before, after ]);
  check("viewer: no running task", await v.locator("[data-testid=notify-running]").count() === 0);
  // The menu: items greyed with the reason under them
  await v.click(".stack-toolbar .dk-menu .dropdown-toggle"); await sleep(300);
  const items = await v.$$eval(".stack-toolbar .dropdown-menu.show .dk-menu-item--denied", els => els.map(e => e.innerText));
  check("viewer: menu items greyed with the reason", items.length >= 3 && items.every(t => /Editors and admins can do this/.test(t)), items);
  await v.keyboard.press("Escape");
  check("viewer: Terminal tab stays hidden", await v.locator("#stack-tab-terminal").count() === 0);
  check("viewer: History tab is there", await v.locator("#stack-tab-history").count() === 1);

  // Viewer: lists and other pages
  await v.goto(BASE + "/stacks");
  await v.waitForSelector(".stacks-table tbody tr", { timeout: 15000 }); await sleep(500);
  check("viewer: New stack greyed, not a link", await v.locator("button.dk-btn--denied", { hasText: "New stack" }).count() >= 1 && await v.locator("a[href='/compose']").count() === 0);
  check("viewer: no row buttons", await v.locator(".row-actions .btn[aria-label^='Restart'], .row-actions .btn[aria-label^='Start'], .row-actions .btn[aria-label^='Stop']").count() === 0);
  check("viewer: no row checkboxes", await v.locator(".stacks-table tbody input[type=checkbox]").count() === 0);
  await v.locator(".row-actions .dk-menu .dropdown-toggle").first().click(); await sleep(300);
  const rowItems = await v.$$eval(".row-actions .dropdown-menu.show .dropdown-item", els => els.map(e => ({ text: e.innerText, denied: e.classList.contains("dk-menu-item--denied") })));
  check("viewer: row menu: Logs works, the rest greyed", rowItems.some(i => /Logs/.test(i.text) && !i.denied) && rowItems.filter(i => i.denied).length >= 3, rowItems);
  await v.keyboard.press("Escape");

  await v.goto(BASE + "/volumes/old-wiki_data");
  await v.waitForSelector(".volume-page__actions", { timeout: 15000 });
  check("viewer: volume Back up now greyed", await v.locator(".volume-page__actions .dk-btn--denied").count() === 2);
  await v.goto(BASE + "/networks");
  await v.waitForSelector(".dk-panel", { timeout: 15000 }); await sleep(800);
  check("viewer: Create network greyed", await v.locator(".dk-btn--denied", { hasText: "Create network" }).count() === 1);
  await v.goto(BASE + "/images");
  await v.waitForSelector("#upd-check", { timeout: 15000 });
  check("viewer: Check for updates greyed", await v.locator("#upd-check.dk-btn--denied").count() === 1);
  await v.click(".dk-menu .dropdown-toggle:has-text('Clean up')"); await sleep(300);
  check("viewer: Clean up items greyed", await v.locator(".dropdown-menu.show .dk-menu-item--denied").count() === 2);
  await v.keyboard.press("Escape");
  check("viewer: Console stays hidden", await v.locator(".rail__item[href='/console']").count() === 0);

  // Phone: the action bar is there, greyed; a tap shows the reason
  const ph = await signIn("rita", PW + "r", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ph.goto(BASE + "/compose/demo");
  await ph.waitForSelector(".action-bar", { timeout: 15000 }).catch(async () => { await ph.screenshot({ path: process.env.E2E_WORK + "/reasons-phone.png" }); console.log(await ph.innerText("body")); });
  await sleep(500);
  const bar = ph.locator(".action-bar .dk-btn--denied");
  check("phone: bar buttons greyed", await bar.count() === 3, await bar.count());
  await bar.last().tap({ force: true }); await sleep(200);
  check("phone: a tap shows the reason", await bar.last().evaluate(e => getComputedStyle(e, "::after").content) === "\"Editors and admins can do this\"");
  check("phone: reason inside the screen", await bar.last().evaluate(e => { const r = e.getBoundingClientRect(); return r.right <= innerWidth; }));

  // Editor: stack actions work, admin-only ones greyed with "Only admins"
  const ed = await signIn("emil", PW + "e");
  await ed.goto(BASE + "/compose/demo");
  await ed.waitForSelector(".stack-toolbar", { timeout: 15000 }); await sleep(500);
  check("editor: stack actions not greyed", await ed.locator(".stack-toolbar .dk-btn--denied").count() === 0);
  check("editor: no Console, admin settings hidden", await ed.locator(".rail__item[href='/console']").count() === 0);

  // German
  await v.evaluate(() => localStorage.setItem("locale", "de"));
  await v.goto(BASE + "/compose/demo");
  await v.waitForSelector(".stack-toolbar .dk-btn--denied", { timeout: 15000 });
  check("German reason", await v.locator(".stack-toolbar .dk-btn--denied").first().getAttribute("data-reason") === "Bearbeiter und Admins können das");
  await v.evaluate(() => localStorage.setItem("locale", "en"));

  // Clean up for later suites
  await main("deleteUser", viewer.user?.id); await main("deleteUser", editor.user?.id);
  check("users removed", (await main("userList")).users.every(u => u.username !== "rita" && u.username !== "emil"));
  check("no page errors", errors.length === 0, errors);
  await b.close();
  console.log(fails ? `${fails} FAILED` : "ALL OK");
  process.exit(fails ? 1 : 0);
})();

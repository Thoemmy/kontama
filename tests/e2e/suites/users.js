// Local users with roles: adding, role and active changes, new password,
// removing, the guards (own account, names, weak passwords), the permission
// gate for viewers and editors (also through the agent proxy), the audit
// log, and the role-aware UI; German, phone.
const { chromium } = require("playwright");
const { io } = require("socket.io-client");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const BASE = "http://localhost:5001";
const PW = "Sh0tsPassw0rd!x";
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** A socket of its own, signed in as a user; keeps the last userInfo and whether "refresh" came */
async function signIn(username, password) {
  const s = io(BASE, { transports: [ "websocket" ], forceNew: true });
  s.info = null; s.refreshed = false;
  s.on("userInfo", i => { s.info = i; });
  s.on("refresh", () => { s.refreshed = true; });
  await new Promise(r => s.on("connect", r));
  s.res = await new Promise(r => s.emit("login", { username, password, token: "" }, r));
  s.call = (...args) => new Promise(r => {
    const t = setTimeout(() => r({ timeout: true }), 8000);
    s.emit(...args, x => { clearTimeout(t); r(x); });
  });
  s.agent = (...args) => s.call("agent", "", ...args);
  return s;
}
const denied = r => r && r.ok === false && r.msg === "permissionDenied";

(async () => {
  const b = await chromium.launch(); const errors = [];
  const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
  const p = await ctx.newPage();
  p.on("pageerror", e => errors.push(e.message));
  p.on("console", m => m.type() === "error" && (m.location().url ?? "").startsWith(BASE) && errors.push(`${m.text()} ${m.location().url}`));
  await p.goto(BASE + "/");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", PW); await p.click("button[type=submit]");
  await p.waitForSelector(".rail__item", { timeout: 15000 });
  const main = (...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.getSocket().emit(...a, r)), args);

  // ---- API as the admin
  let r = await main("userList");
  check("list: the admin, an admin, is me", r.ok && r.users.length === 1 && r.users[0].username === "admin" && r.users[0].role === "admin" && r.users[0].active && r.selfId === r.users[0].id, r);
  check("the admin's last sign-in is kept", !!r.users[0]?.lastLogin, r.users[0]);
  const adminId = r.users[0]?.id;
  check("my role reaches the page", await p.evaluate(() => document.querySelector("#app")._vnode.component.proxy.userRole) === "admin");

  r = await main("addUser", { username: "vera", password: PW + "v", role: "viewer" });
  check("add a viewer", r.ok && r.user?.role === "viewer" && r.user.active && r.user.lastLogin === null, r);
  const veraId = r.user?.id;
  r = await main("addUser", { username: "eddi", password: PW + "e", role: "editor" });
  check("add an editor", r.ok && r.user?.role === "editor", r);
  const eddiId = r.user?.id;
  r = await main("addUser", { username: "VERA", password: PW, role: "viewer" });
  check("names are unique, any case", !r.ok, r);
  r = await main("addUser", { username: "a b", password: PW, role: "viewer" });
  check("no spaces in names", !r.ok, r);
  r = await main("addUser", { username: "weak", password: "abc", role: "viewer" });
  check("weak passwords refused", !r.ok, r);
  r = await main("addUser", { username: "boss", password: PW, role: "owner" });
  check("unknown roles refused", !r.ok, r);
  r = await main("updateUser", adminId, { role: "viewer" });
  check("not your own role", !r.ok, r);
  r = await main("updateUser", adminId, { active: false });
  check("not your own active state", !r.ok, r);
  r = await main("deleteUser", adminId);
  check("not your own account", !r.ok, r);
  check("still one admin", (await main("userList")).users.filter(u => u.role === "admin").length === 1);

  // ---- A viewer
  const vera = await signIn("vera", PW + "v");
  await sleep(300);
  check("viewer signs in, learns the role", vera.res.ok && vera.info?.role === "viewer" && vera.info.username === "vera", [ vera.res, vera.info ]);
  r = await vera.agent("getStack", "demo");
  check("viewer: reads a stack", r.ok && r.stack?.name === "demo", r);
  r = await vera.agent("hostOverview");
  check("viewer: host overview", r.ok !== false, r);
  r = await vera.agent("startStack", "demo");
  check("viewer: no start (through the agent proxy)", denied(r), r);
  r = await vera.agent("saveStack", "demo", "services: {}\n", "", false);
  check("viewer: no save", denied(r), r);
  r = await vera.call("userList");
  check("viewer: no user list", denied(r), r);
  r = await vera.call("getSettings");
  check("viewer: no settings", denied(r), r);
  r = await vera.call("addUser", { username: "sneaky", password: PW, role: "admin" });
  check("viewer: cannot add users", denied(r), r);
  r = await vera.agent("terminalJoin", "console");
  check("viewer: no host console", denied(r), r);

  // ---- An editor
  const eddi = await signIn("eddi", PW + "e");
  await sleep(300);
  check("editor signs in", eddi.res.ok && eddi.info?.role === "editor", eddi.info);
  r = await eddi.agent("startStack", "no-such-stack-x");
  check("editor: may start stacks (fails for a missing one, not for the role)", r.ok === false && r.msg !== "permissionDenied", r);
  r = await eddi.agent("mainTerminal", "console");
  check("editor: no host console", denied(r), r);
  r = await eddi.call("setSettings", {}, "");
  check("editor: no settings", denied(r), r);
  r = await eddi.call("deleteUser", veraId);
  check("editor: cannot remove users", denied(r), r);
  r = await eddi.call("gitAddRepo", { url: "https://example.com/x.git" });
  check("editor: no Git repositories (their credentials)", denied(r), r);

  // ---- Role change reaches the open session
  r = await main("updateUser", eddiId, { role: "viewer" });
  check("make the editor a viewer", r.ok && r.user?.role === "viewer", r);
  await sleep(500);
  check("their session learns it", eddi.info?.role === "viewer", eddi.info);
  r = await eddi.agent("startStack", "no-such-stack-x");
  check("and is held to it at once", denied(r), r);

  // ---- New password: signed out, old password gone
  r = await main("resetUserPassword", eddiId, "short");
  check("new password: weak refused", !r.ok, r);
  r = await main("resetUserPassword", eddiId, PW + "E2");
  check("new password set", r.ok, r);
  await sleep(500);
  check("their session is signed out", eddi.refreshed || eddi.disconnected, { refreshed: eddi.refreshed, connected: eddi.connected });
  let s = await signIn("eddi", PW + "e");
  check("old password no longer works", !s.res.ok, s.res); s.close();
  s = await signIn("eddi", PW + "E2");
  check("new one does", s.res.ok, s.res); s.close();

  // ---- Deactivate: signed out, cannot sign in
  r = await main("updateUser", veraId, { active: false });
  check("deactivate the viewer", r.ok && r.user?.active === false, r);
  await sleep(500);
  check("their session is signed out", vera.refreshed || vera.disconnected, { refreshed: vera.refreshed });
  s = await signIn("vera", PW + "v");
  check("inactive: no sign-in", !s.res.ok, s.res); s.close();
  r = await main("updateUser", veraId, { active: true });
  check("active again", r.ok && r.user.active, r);
  s = await signIn("vera", PW + "v");
  check("and signs in again", s.res.ok, s.res); s.close();
  vera.close(); eddi.close();

  // ---- Audit
  r = await main("auditPage", { category: "auth" });
  const actions = (r.items ?? r.entries ?? r.rows ?? []).map(x => x.action);
  check("audit: user changes and refusals", [ "user_added", "user_updated", "user_password_reset", "permission_denied" ].every(a => actions.includes(a)), actions);

  // ---- UI as the admin
  await p.goto(BASE + "/settings/users");
  await p.waitForSelector(".user-row", { timeout: 10000 });
  const names = await p.locator(".user-row").evaluateAll(xs => xs.map(x => x.dataset.user));
  check("users page lists them, by name", names.join() === "admin,eddi,vera", names);
  check("own row: role and switch locked, no remove", await p.locator(".user-row[data-user=admin] .user-role").isDisabled() && await p.locator(".user-row[data-user=admin] .user-delete").count() === 0);
  check("roles explained", /Sees stacks, logs, images/.test(await p.innerText(".users__roles")));
  check("users and profile in the nav", await p.locator(".settings__link[href='/settings/users']").count() === 1 && await p.locator(".settings__link[href='/settings/account']").count() === 1);
  await p.screenshot({ path: S + "/users-page.png", fullPage: true });

  await p.click("#user-add");
  await p.fill("#user-new-name", "ui-user");
  await p.fill("#user-new-password", PW + "u");
  await p.selectOption("#user-new-role", "editor");
  check("dialog explains the role", /starts, stops, edits/.test(await p.innerText(".dk-modal")));
  await p.click(".dk-modal .modal-footer .btn-primary");
  await p.waitForSelector(".user-row[data-user='ui-user']", { timeout: 5000 }).catch(() => {});
  check("added from the dialog", await p.locator(".user-row[data-user='ui-user'] .user-role").inputValue().catch(() => "") === "editor");
  await p.selectOption(".user-row[data-user='ui-user'] .user-role", "viewer");
  await sleep(600);
  check("role changed from the table", (await main("userList")).users.find(u => u.username === "ui-user")?.role === "viewer");
  await p.click(".user-row[data-user='ui-user'] .user-active");
  await sleep(600);
  check("deactivated from the table", (await main("userList")).users.find(u => u.username === "ui-user")?.active === false);
  await p.click(".user-row[data-user='ui-user'] .user-delete");
  await p.click(".dk-modal .modal-footer .btn-danger");
  await p.waitForSelector(".user-row[data-user='ui-user']", { state: "detached", timeout: 5000 }).catch(() => {});
  check("removed", await p.locator(".user-row[data-user='ui-user']").count() === 0);

  await p.goto(BASE + "/settings/account");
  await p.waitForSelector("#account-username", { timeout: 10000 });
  check("my account: name and role", (await p.innerText("#account-username")).trim() === "admin" && /Admin/.test(await p.innerText("#account-role")));

  // ---- UI as a viewer
  const vctx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
  const v = await vctx.newPage();
  v.on("pageerror", e => errors.push(e.message));
  await v.goto(BASE + "/");
  await v.fill("#floatingInput", "vera"); await v.fill("#floatingPassword", PW + "v"); await v.click("button[type=submit]");
  await v.waitForSelector(".rail__item", { timeout: 15000 });
  check("viewer: no console in the rail", await v.locator(".rail__item[href='/console']").count() === 0);
  check("viewer: no new stack link", await v.locator("a[href='/compose']").count() === 0);
  await v.goto(BASE + "/compose/demo");
  await v.waitForSelector("#stack-panel-overview", { timeout: 10000 });
  await sleep(500);
  check("viewer: stack actions greyed with the reason", await v.locator(".stack-toolbar .btn:not(.dk-btn--denied)").count() === 1 && await v.locator(".stack-toolbar .dk-btn--denied").count() > 0);
  check("viewer: read-only banner", /read-only access/.test(await v.locator(".banners .readonly-banner").innerText().catch(() => "")));
  await v.click(".topbar__user-btn"); await sleep(300);
  check("viewer: user menu opens over the banner", await v.evaluate(() => {
    const r = document.querySelector(".topbar__who").getBoundingClientRect();
    return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest(".topbar__user-menu");
  }));
  await v.keyboard.press("Escape");
  check("viewer: no terminal tab", await v.locator("#stack-tab-terminal").count() === 0);
  await v.goto(BASE + "/compose/demo?edit");
  await sleep(800);
  check("viewer: ?edit does not open the editor", await v.locator(".stack-editor, .editor-nav").count() === 0);
  await v.goto(BASE + "/settings");
  await v.waitForSelector(".settings__nav", { timeout: 10000 });
  await sleep(500);
  check("viewer: /settings opens the profile", v.url().endsWith("/settings/account"), v.url());
  const links = await v.locator(".settings__link").evaluateAll(xs => xs.map(x => x.getAttribute("href")).filter(Boolean));
  check("viewer: settings menu shows only profile and about", links.join() === "/settings/account,/settings/about", links);
  check("viewer: language and theme on the profile", await v.locator("#settings-language").count() === 1 && await v.locator(".settings-theme").count() === 1);
  await v.goto(BASE + "/settings/users");
  await sleep(800);
  check("viewer: users page not shown", await v.locator(".user-row, #user-add").count() === 0);
  await v.goto(BASE + "/settings/account");
  await v.waitForSelector("#account-role", { timeout: 10000 });
  check("viewer: account shows the role and what it means", /Viewer/.test(await v.innerText("#account-role")) && /Cannot change anything/.test(await v.innerText(".settings__content")));
  await v.screenshot({ path: S + "/users-viewer-account.png", fullPage: true });
  await v.goto(BASE + "/logs");
  await v.waitForSelector("#logs-tab-activity", { timeout: 10000 });
  check("viewer: no audit or server log tab", await v.locator("#logs-tab-audit, #logs-tab-server").count() === 0);
  await v.goto(BASE + "/images");
  await v.waitForSelector(".images-table, .images-group, .dk-panel", { timeout: 10000 });
  await sleep(500);
  check("viewer: image write actions greyed, row menus hidden", await v.locator("#upd-check.dk-btn--denied").count() === 1 && await v.locator(".images-group__menu").count() === 0);

  // German
  await v.evaluate(() => localStorage.setItem("locale", "de"));
  await v.goto(BASE + "/settings/account");
  await v.waitForSelector("#account-role", { timeout: 10000 });
  check("German", /Leser/.test(await v.innerText("#account-role")) && /Mein Profil/.test(await v.innerText(".settings__content")), await v.innerText(".settings__content"));
  await v.evaluate(() => localStorage.setItem("locale", "en"));

  // Phone, as the admin
  const m = await (await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await ctx.storageState() })).newPage();
  m.on("pageerror", e => errors.push(e.message));
  await m.goto(BASE + "/settings/users");
  await m.waitForSelector(".user-row", { timeout: 15000 });
  check("phone: rows shown", await m.locator(".user-row").count() === 3);
  check("phone: no sideways scroll", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await m.screenshot({ path: S + "/users-phone.png", fullPage: true });

  // Clean up for later runs
  await main("deleteUser", veraId); await main("deleteUser", eddiId);
  check("cleaned up", (await main("userList")).users.length === 1);

  check("no page errors", errors.length === 0, errors);
  await b.close();
  console.log(fails ? `${fails} FAILED` : "all passed");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

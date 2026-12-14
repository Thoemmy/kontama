// History tab on stack, image and volume pages: who did what when; admins also see address and the audit log link
const { chromium } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const PW = "Sh0tsPassw0rd!x";
(async () => {
  const b = await chromium.launch(); const errors = [];
  const signIn = async (user, password) => {
    const p = await (await b.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
    p.on("pageerror", e => errors.push(e.message));
    await p.goto("http://localhost:5001/stacks");
    await p.fill("#floatingInput", user); await p.fill("#floatingPassword", password); await p.click("button[type=submit]");
    await p.waitForSelector(".stacks-table tbody tr");
    return p;
  };
  const p = await signIn("admin", PW);
  const root = "document.querySelector('#app')._vnode.component.proxy";
  // An answer within a minute, or { ok: false, timeout: true }, so a stuck call says which one
  const agentOf = page => (...a) => page.evaluate(([r, a]) => new Promise(res => { setTimeout(() => res({ ok: false, timeout: true, event: a[1] }), 60000); eval(r).emitAgent(...a, res); }), [ root, a ]);
  const mainOf = page => (...a) => page.evaluate(([r, a]) => new Promise(res => eval(r).getSocket().emit(...a, res)), [ root, a ]);
  const agent = agentOf(p); const main = mainOf(p);
  const rows = page => page.$$eval("[data-testid=object-history] .history-row", els => els.map(e => ({
    source: e.dataset.source, action: e.dataset.action, text: e.innerText.replace(/\s+/g, " "),
    ip: e.querySelector(".history-row__ip")?.innerText ?? "" })));
  const waitRows = (page, action) => page.waitForFunction(a => [ ...document.querySelectorAll("[data-testid=object-history] .history-row") ].some(e => e.dataset.action === a), action, { timeout: 15000 }).catch(() => {});

  // Something to show
  check("update ran", (await agent("", "updateStack", "jellyfin", {})).ok);
  // Another backup of the volume may still be running from an earlier suite: try again
  const backup = async () => {
    let res;
    for (let i = 0; i < 20; i++) {
      res = await agent("", "backupVolume", "old-wiki_data");
      if (res.ok || !/already running/.test(String(res.msg))) break;
      await p.waitForTimeout(1500);
    }
    return res;
  };
  const bk1 = await backup();
  check("backup ran", bk1.ok, bk1);
  check("pull ran", (await agent("", "pullImage", "nginx:alpine", { force: false })).ok);

  // Stack: the tab, the activity, the audit link for admins
  await p.goto("http://localhost:5001/compose/jellyfin");
  await p.waitForSelector("#stack-tab-history", { timeout: 15000 });
  check("stack: History tab", (await p.innerText("#stack-tab-history")).trim() === "History");
  await p.click("#stack-tab-history");
  await p.waitForSelector("#stack-panel-history [data-testid=object-history]", { timeout: 15000 });
  check("stack: tab in the address", new URL(p.url()).searchParams.get("tab") === "history", p.url());
  await waitRows(p, "update");
  let r = await rows(p);
  const upd = r.find(x => x.action === "update");
  check("stack: update by admin", upd && upd.source === "activity" && /Updated/.test(upd.text) && upd.text.includes("admin"), r);
  check("stack: admin sees the audit log link", await p.$("[data-testid=history-audit-link]") !== null);
  const times = await p.$$eval("[data-testid=object-history] .history-row time.logs-row__utc", els => els.map(e => e.getAttribute("datetime")));
  check("stack: newest first", times.length > 0 && times.every((t, i) => i === 0 || times[i - 1] >= t), times);

  // A restart from the page shows up without a reload
  const before = r.length;
  await agent("", "restartStack", "jellyfin");
  await p.click("[data-testid=object-history] .dk-panel__head button");
  await p.waitForFunction(n => document.querySelectorAll("[data-testid=object-history] .history-row").length > n, before, { timeout: 15000 }).catch(() => {});
  r = await rows(p);
  check("stack: refresh shows the restart", r[0]?.action === "restart", r.slice(0, 3));

  // Volume: the backup, with the address for admins
  await p.goto("http://localhost:5001/volumes/old-wiki_data?tab=history");
  await waitRows(p, "backup_created");
  r = await rows(p);
  const bk = r.find(x => x.action === "backup_created");
  check("volume: backup by admin", bk && bk.source === "audit" && /Volume backed up/.test(bk.text) && bk.text.includes("admin"), r);
  check("volume: admin sees the address", !!bk?.ip, bk);
  check("volume: tab selected", (await p.getAttribute("#volume-tab-history", "aria-selected")) === "true");

  // Image: the pull
  const list = await agent("", "imageList");
  const img = (list.images ?? []).find(i => (i.tags ?? []).includes("nginx:alpine"));
  await p.goto("http://localhost:5001/images/" + encodeURIComponent(img.id) + "?tab=history");
  await waitRows(p, "image_pulled");
  r = await rows(p);
  check("image: pulled by admin", r.some(x => x.action === "image_pulled" && x.text.includes("admin")), r);

  // The link opens the audit log filtered on the object
  await p.click("[data-testid=history-audit-link]");
  await p.waitForURL(/\/logs\/audit/, { timeout: 10000 }).catch(() => {});
  check("audit link: filtered", new URL(p.url()).searchParams.get("q") === "nginx:alpine", p.url());

  // The event: admins get everything, paging, nothing for unknown kinds
  let h = await main("objectHistory", { kind: "volume", endpoint: "", targets: [ "old-wiki_data" ] });
  check("objectHistory: admin gets address", h.ok && h.full === true && h.entries.some(e => e.ip), h);
  const bk2 = await backup();
  check("second backup ran", bk2.ok, bk2);
  const one = await main("objectHistory", { kind: "volume", endpoint: "", targets: [ "old-wiki_data" ], limit: 1 });
  const older = await main("objectHistory", { kind: "volume", endpoint: "", targets: [ "old-wiki_data" ], limit: 1, before: one.entries?.[0]?.id });
  check("objectHistory: pages", one.entries?.length === 1 && one.hasMore === true && older.entries?.length === 1 && older.entries[0].id < one.entries[0].id, [ one, older ]);
  h = await main("objectHistory", { kind: "network", endpoint: "", targets: [ "x" ] });
  check("objectHistory: unknown kind gives nothing", h.ok && h.entries.length === 0, h);
  h = await main("objectHistory", { kind: "volume", endpoint: "elsewhere:5001", targets: [ "old-wiki_data" ] });
  check("objectHistory: other host gives nothing", h.ok && h.entries.length === 0, h);

  // A viewer: who did what when, no address, browser, detail or audit link
  const added = await main("addUser", { username: "hilde", password: PW + "h", role: "viewer" });
  check("add viewer", added.ok, added);
  const v = await signIn("hilde", PW + "h");
  h = await mainOf(v)("objectHistory", { kind: "volume", endpoint: "", targets: [ "old-wiki_data" ] });
  check("viewer: entries without address, browser or detail", h.ok && h.full === false && h.entries.length > 0 && h.entries.every(e => !("ip" in e) && !("userAgent" in e) && !("detail" in e)), h);
  await v.goto("http://localhost:5001/volumes/old-wiki_data?tab=history");
  await waitRows(v, "backup_created");
  r = await rows(v);
  check("viewer: sees the backup by admin", r.some(x => x.action === "backup_created" && x.text.includes("admin")), r);
  check("viewer: no address", r.every(x => !x.ip), r);
  check("viewer: no audit log link", await v.$("[data-testid=history-audit-link]") === null);
  await v.goto("http://localhost:5001/compose/jellyfin?tab=history");
  await waitRows(v, "update");
  check("viewer: stack history", (await rows(v)).some(x => x.action === "update"));

  // Empty
  await p.goto("http://localhost:5001/volumes/portainer_data?tab=history");
  await p.waitForSelector("[data-testid=object-history] [data-testid=empty-state], [data-testid=object-history] .history-row", { timeout: 15000 }).catch(() => {});
  const empty = await p.$("[data-testid=object-history] .history-row") === null;
  check("empty: no entries", empty);
  if (empty) {
    check("empty: says what shows up", /Backups, restores and downloads/.test(await p.innerText("[data-testid=object-history]")));
  }

  // German
  await p.evaluate(() => localStorage.setItem("locale", "de"));
  await p.goto("http://localhost:5001/compose/jellyfin");
  await p.waitForSelector("#stack-tab-history", { timeout: 15000 });
  check("German: Verlauf", (await p.innerText("#stack-tab-history")).trim() === "Verlauf");
  await p.evaluate(() => localStorage.setItem("locale", "en"));

  // Clean up for later suites
  await main("deleteUser", added.user?.id);
  check("viewer removed", !(await main("userList")).users.some(u => u.username === "hilde"));

  check("no page errors", errors.length === 0, errors);
  await b.close();
  console.log(fails ? `${fails} FAILED` : "ALL OK");
  process.exit(fails ? 1 : 0);
})();

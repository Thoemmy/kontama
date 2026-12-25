// Governance: the stack list folds away and stays folded; destructive actions share one dialog
// (impact, type the name for data, optional reason) and the reason reaches the audit log
const { chromium } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const PW = "Sh0tsPassw0rd!x";
const BASE = "http://localhost:5001";
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const b = await chromium.launch(); const errors = [];
  const p = await (await b.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  p.on("pageerror", e => errors.push(e.message));
  await p.goto(BASE + "/stacks");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", PW); await p.click("button[type=submit]");
  await p.waitForSelector(".rail__item, .mobile-header__tools", { timeout: 15000 });
  const root = "document.querySelector('#app')._vnode.component.proxy";
  const main = (...x) => p.evaluate(([r, x]) => new Promise(res => eval(r).getSocket().emit(...x, res)), [ root, x ]);
  const agent = (...x) => p.evaluate(([r, x]) => new Promise(res => eval(r).emitAgent("", ...x, res)), [ root, x ]);
  const audit = async () => (await main("auditPage", { limit: 50 })).entries ?? [];

  // The stack list beside the stack page folds to a strip, and stays folded after a reload
  await p.goto(BASE + "/compose/demo");
  await p.waitForSelector(".stack-toolbar", { timeout: 15000 });
  check("stack list shown", await p.locator(".sidebar--folded").count() === 0);
  await p.click("button[aria-label='Hide stack list']"); await sleep(300);
  check("folded", await p.locator(".sidebar--folded").count() === 1 && await p.locator("button[aria-label='Show stack list']").count() === 1);
  await p.reload(); await p.waitForSelector(".stack-toolbar", { timeout: 15000 });
  check("still folded after reload", await p.locator(".sidebar--folded").count() === 1);
  await p.click("button[aria-label='Show stack list']"); await sleep(300);
  check("unfolded", await p.locator(".sidebar--folded").count() === 0 && await p.locator("button[aria-label='Hide stack list']").count() === 1);

  // A stack list longer than the window scrolls inside itself: its visually hidden status
  // texts must not make the page taller, which scrolled the stack list's head out of view
  await p.setViewportSize({ width: 1440, height: 320 }); await sleep(300);
  const fit = await p.evaluate(() => {
    const list = document.querySelector("#stack-sidebar .stack-list");
    const hidden = [...list.querySelectorAll(".visually-hidden")];
    return { scrolls: list.scrollHeight > list.clientHeight, hidden: hidden.length, outside: hidden.filter(e => !list.contains(e.offsetParent) && e.offsetParent !== list).length };
  });
  check("short window: the stack list scrolls and keeps its hidden texts inside", fit.scrolls && fit.hidden > 0 && fit.outside === 0, fit);
  await p.setViewportSize({ width: 1440, height: 1000 }); await sleep(200);

  // Deleting a stack: the impact, the name to type, and the reason
  let r = await agent("saveStack", "govstk", "services:\n  web:\n    image: nginx:latest\n", "", true);
  check("stack saved", r.ok, r);
  await p.goto(BASE + "/compose/govstk");
  await p.waitForSelector(".stack-toolbar", { timeout: 15000 });
  await p.click(".stack-toolbar button[aria-label='More actions']");
  await p.click(".dropdown-item:has-text('Delete')");
  await p.waitForSelector(".dk-danger__confirm");
  const ok = p.locator(".dk-modal .modal-footer .btn-danger");
  const dialog = await p.innerText(".dk-modal");
  check("impact lines", await p.locator(".dk-danger__impact-line").count() >= 2, dialog);
  check("OK waits for the name", await ok.isDisabled());
  await p.fill(".dk-danger__confirm", "govst");
  check("a wrong name keeps it off", await ok.isDisabled());
  await p.fill(".dk-danger__confirm", "govstk");
  check("the right name turns it on", await ok.isEnabled());
  await p.fill(".dk-danger__reason", "Replaced by govstk2");
  await ok.click();
  await p.waitForURL(u => !u.pathname.includes("govstk"), { timeout: 10000 }).catch(() => {});
  await sleep(800);
  let entries = await audit();
  check("stack delete audited with the reason", entries.some(e => e.action === "stack_deleted" && e.target === "govstk" && e.username === "admin" && (e.detail ?? "").includes("Reason: Replaced by govstk2")), entries.slice(0, 3));

  // A volume: the same dialog on the volumes list
  r = await agent("createVolume", "gov-vol");
  check("volume created", r.ok, r);
  await p.goto(BASE + "/volumes");
  await p.waitForSelector(".volumes-table tbody tr", { timeout: 15000 });
  await p.locator("tr", { hasText: "gov-vol" }).locator("button[aria-label^='Delete volume']").click();
  await p.waitForSelector(".dk-danger__confirm");
  check("volume: OK waits for the name", await ok.isDisabled());
  await p.fill(".dk-danger__confirm", "gov-vol"); await p.fill(".dk-danger__reason", "Left over from a test");
  await ok.click(); await sleep(1500);
  check("volume deleted", !(await p.innerText(".volumes-table")).includes("gov-vol"));
  entries = await audit();
  check("volume delete audited with the reason", entries.some(e => e.action === "volume_removed" && (e.detail ?? "").includes("Reason: Left over from a test")), entries.slice(0, 3));

  // No reason given: nothing is appended
  r = await agent("createVolume", "gov-vol2");
  await p.reload(); await p.waitForSelector(".volumes-table tbody tr", { timeout: 15000 });
  await p.locator("tr", { hasText: "gov-vol2" }).locator("button[aria-label^='Delete volume']").click();
  await p.fill(".dk-danger__confirm", "gov-vol2"); await ok.click(); await sleep(1500);
  entries = await audit();
  const plain = entries.find(e => e.action === "volume_removed" && (e.target ?? "").includes("gov-vol2"));
  check("without a reason, no reason in the audit", plain && !(plain.detail ?? "").includes("Reason:"), plain);

  // A settings action without data: no name to type, the reason still goes in
  r = await main("addUser", { username: "gwen", password: PW + "g", role: "viewer" });
  check("user added", r.ok, r);
  await p.goto(BASE + "/settings/users");
  await p.waitForSelector(".user-delete[aria-label*='gwen']", { timeout: 15000 });
  await p.click(".user-delete[aria-label*='gwen']");
  await p.waitForSelector(".dk-danger__reason");
  check("user: no name to type", await p.locator(".dk-danger__confirm").count() === 0 && await ok.isEnabled());
  await p.fill(".dk-danger__reason", "Left the team"); await ok.click(); await sleep(800);
  entries = await audit();
  check("user removal audited with the reason", entries.some(e => e.action === "user_removed" && JSON.stringify(e).includes("gwen") && (e.detail ?? "").includes("Reason: Left the team")), entries.slice(0, 3));

  // A reason sent straight to an agent event is cut to 500 characters
  r = await agent("createVolume", "gov-vol3");
  r = await agent("removeVolume", "gov-vol3", { actionReason: "x".repeat(900) });
  check("long reason accepted", r.ok, r);
  entries = await audit();
  const long = entries.find(e => e.action === "volume_removed" && (e.target ?? "").includes("gov-vol3"));
  check("long reason cut", long && (long.detail ?? "").includes("x".repeat(500)) && !(long.detail ?? "").includes("x".repeat(501)), long?.detail?.length);

  check("no page errors", errors.length === 0, errors);
  await b.close();
  console.log(fails ? `${fails} FAILED` : "ALL OK");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

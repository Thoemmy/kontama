// Fixes from the code review (review/*.md): one block per finding
const fs = require("fs");
const path = require("path");
const http = require("http");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const W = process.env.E2E_WORK;
const BASE = "http://localhost:5001";
const PW = "Sh0tsPassw0rd!x";
// Logins are limited to 20 a minute for the whole server, and the suites
// before this one log in a lot: wait and try again when the limit is hit
const LIMITED = "Too frequently, try again later.";
const uiLogin = async (page, user, pw) => {
  const until = Date.now() + 90000;
  for (;;) {
    await page.fill("#floatingInput", user); await page.fill("#floatingPassword", pw); await page.click("button[type=submit]");
    try { return await page.waitForSelector(".rail__item", { timeout: 5000 }); } catch (err) {
      if (Date.now() > until) throw err;
      await page.waitForTimeout(3000);
      if (await page.locator(".rail__item").count()) return;
    }
  }
};

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
  const p = await ctx.newPage();
  await p.goto(BASE + "/");
  await uiLogin(p, "admin", PW);
  const main = (...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.getSocket().emit(...a, r)), args);
  const agent = (...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", ...a, r)), args);

  // ---- 5.1 Stack names outside save: no path out of the stacks folder
  const decoy = path.join(W, "decoy");
  fs.mkdirSync(decoy, { recursive: true });
  fs.writeFileSync(path.join(decoy, "compose.yaml"), "services:\n  x:\n    image: nginx\n");
  fs.writeFileSync(path.join(decoy, ".env"), "SECRET=decoy-secret\n");
  let r = await agent("getStack", "../decoy");
  check("5.1 getStack(../decoy) refused", !r.ok && !JSON.stringify(r).includes("decoy-secret"), r);
  for (const name of [ "../decoy", "..", ".", "", "nextcloud/data", "Nextcloud" ]) {
    r = await agent("deleteStack", name);
    check(`5.1 deleteStack(${JSON.stringify(name)}) refused`, !r.ok, r);
  }
  check("5.1 decoy folder still there", fs.existsSync(path.join(decoy, "compose.yaml")));
  check("5.1 stacks folder untouched", fs.existsSync(path.join(W, "dk-stacks", "nextcloud")));
  r = await agent("startStack", "../decoy");
  check("5.1 startStack(../decoy) refused", !r.ok, r);

  // ---- 12.1 An upload that breaks off must not replace the file
  const VOL = "nextcloud_nextcloud-data";
  const target = path.join(W, "fakevols", VOL, "data", "readme.txt");
  const original = fs.readFileSync(target, "utf-8");
  const put = (ticket, headers, body, abort) => new Promise(resolve => {
    const req = http.request(`${BASE}/api/volume-files/upload/${ticket}?name=readme.txt`, { method: "PUT", headers }, res => {
      let text = ""; res.on("data", c => text += c); res.on("end", () => resolve({ status: res.statusCode, text }));
    });
    req.on("error", () => resolve({ status: 0, text: "aborted" }));
    req.write(body);
    if (abort) {
      setTimeout(() => { req.destroy(); setTimeout(() => resolve({ status: 0, text: "aborted" }), 1500); }, 300);
    } else {
      req.end();
    }
  });
  const ticket = async () => (await agent("volumeFileUpload", VOL, "data", true)).ticket;
  r = await put(await ticket(), { "content-length": "100000" }, "only a part", true);
  await p.waitForTimeout(1500);
  check("12.1 broken-off upload leaves the file as it was", fs.readFileSync(target, "utf-8") === original, fs.readFileSync(target, "utf-8").slice(0, 80));
  check("12.1 no leftover part file", !fs.existsSync(target + ".kontama-upload"));
  r = await put(await ticket(), { "transfer-encoding": "chunked" }, "no size given", false);
  check("12.1 upload without a size refused", r.status >= 400 && fs.readFileSync(target, "utf-8") === original, r);
  r = await put(await ticket(), { "content-length": String(Buffer.byteLength(original)) }, original, false);
  check("12.1 complete upload still works", r.status === 200 && fs.readFileSync(target, "utf-8") === original, r);

  // ---- 8.1 / 17.1 "Sync & deploy" from Git goes through enforcement
  execFileSync("bash", [ path.join(W, "gitreset.sh") ], { env: process.env });

  // The image with a critical CVE on the KEV list in the fake scan data
  execFileSync("sh", [ "-c", "cd gitsrv/work && sed -i 's#image: nginx:1.27#image: localhost:5055/nginx:alpine#' apps/web/compose.yaml && git commit -qam 'KEV image' && git push -q ../repos/homelab.git main 2>/dev/null" ], { cwd: W });
  // gitreset.sh may have just started the test Git server: try again on any
  // error for up to 10 s (refused or reset while it starts)
  for (let i = 0; i < 40; i++) {
    r = await agent("gitAddRepo", { url: "http://localhost:5050/homelab.git" });
    if (r.ok) break;
    await p.waitForTimeout(250);
  }
  check("8.1 repository added", r.ok, r);
  const repoList = await agent("gitRepoList");
  const repoId = repoList.repos?.[0]?.id;
  r = await agent("gitImportStacks", repoId, [ { path: "apps/web", name: "gweb" } ]);
  check("8.1 Git stack imported", r.ok, r);
  const callsFile = path.join(W, "docker-calls.log");
  const ups = () => (fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf-8") : "").split("\n").filter(l => l.startsWith("gweb compose") && / up /.test(l + " ")).length;
  const scanBefore = (await agent("scanStatus")).status?.settings?.enabled ?? false;
  await agent("setScanSetting", "enabled", true);
  await agent("setEnforcementSetting", "enabled", true);
  await agent("setEnforcementSetting", "signatures", false);
  await agent("setEnforcementSetting", "kev", true);
  let before = ups();
  r = await agent("gitSyncStack", "gweb", true);
  check("8.1 sync & deploy blocked like a deploy", !r.ok && r.msg === "enforcementBlocked" && Array.isArray(r.blocked) && ups() === before, r);
  let act = (await agent("activityList", 20)).activity ?? [];
  check("8.1 block logged", act.some(e => e.stack === "gweb" && e.action === "enforce_blocked"), act.slice(0, 3));
  r = await agent("gitSyncStack", "gweb", true, { force: true, reason: "review 8.1" });
  act = (await agent("activityList", 20)).activity ?? [];
  check("8.1 admin can deploy anyway, logged", r.ok && ups() === before + 1 && act.some(e => e.stack === "gweb" && e.action === "enforce_override" && e.username === "admin"), r);
  r = await agent("gitSyncStack", "gweb");
  check("8.1 sync without deploy still works", r.ok, r);

  // ---- 1.1 / 3.4 / 19.1 / 1.14 Sessions expire, renew, and end on logout
  const { io } = require("socket.io-client");
  const jwt = require("jsonwebtoken");
  const sock = () => new Promise(res => { const c = io(BASE, { transports: [ "websocket" ], reconnection: false }); c.on("connect", () => res(c)); });
  const emit = (c, ...a) => new Promise(res => c.emit(...a, res));
  const ask = async (c, ...a) => {
    const until = Date.now() + 90000;
    for (;;) {
      const res = await emit(c, ...a);
      if (a[0] !== "login" || res?.msg !== LIMITED || Date.now() > until) return res;
      await new Promise(w => setTimeout(w, 3000));
    }
  };
  const claims = t => JSON.parse(Buffer.from(t.split(".")[1], "base64url").toString());
  // Sign-ins answer with a cookie ticket (19.2): trade it for the cookie's token
  const tok = async res => {
    if (!res?.cookieTicket) return undefined;
    const t = await fetch(BASE + "/api/session", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ ticket: res.cookieTicket }) });
    return (t.headers.get("set-cookie") ?? "").match(/kontama_session=([^;]+)/)?.[1];
  };
  const s1 = await sock();
  r = await ask(s1, "login", { username: "admin", password: PW, remember: false });
  let c1 = claims(await tok(r));
  check("1.1 token without remember: 24 h, with a session id", r.ok && c1.exp - c1.iat === 86400 && typeof c1.sid === "string" && c1.r === 0, c1);
  r = await ask(s1, "login", { username: "admin", password: PW, remember: true });
  let c2 = claims(await tok(r));
  check("1.1 token with remember: 30 days", r.ok && c2.exp - c2.iat === 30 * 86400 && c2.r === 1, c2);
  r = await main("setSetting", "sessionHours", 5);
  check("1.1 odd session length refused", !r.ok, r);
  r = await main("setSetting", "sessionHours", 8);
  const t8 = await tok(await ask(s1, "login", { username: "admin", password: PW }));
  check("1.1 session length setting used", r.ok && claims(t8).exp - claims(t8).iat === 8 * 3600, claims(t8));
  await main("setSetting", "sessionHours", 24);
  s1.close();
  const secret = await new Promise((res, rej) => { const db = new (require("@louislam/sqlite3").Database)(path.join(W, "dk-data", "kontama.db"));
    db.get("SELECT value FROM setting WHERE key = 'jwtSecret'", (e, row) => { db.close(); e ? rej(e) : res(row.value); }); });
  const tryToken = async t => { const c = await sock(); const res = await ask(c, "loginByToken", t); c.close(); return res; };
  r = await tryToken(jwt.sign({ username: "admin", h: c1.h }, secret));
  check("1.1 old token without expiry refused", !r.ok, r);
  r = await tryToken(jwt.sign({ username: "admin", h: c1.h, sid: "expired", r: 0, exp: Math.floor(Date.now() / 1000) - 10 }, secret));
  check("1.1 expired token refused", !r.ok, r);
  // Renewal keeps the session id and moves the expiry
  const old = jwt.sign({ username: "admin", h: c1.h, sid: c1.sid, r: 0, iat: Math.floor(Date.now() / 1000) - 3600, exp: Math.floor(Date.now() / 1000) + 600 }, secret);
  const sA = await sock(); const sB = await sock();
  r = await ask(sA, "loginByToken", old);
  const rB = await ask(sB, "loginByToken", old);
  check("1.1 valid token signs in (two tabs)", r.ok && rB.ok, [ r, rB ]);
  r = await ask(sA, "renewToken");
  const renewed = await tok(r);
  const cr = renewed ? claims(renewed) : {};
  check("1.1 renewed token: same session, new expiry", r.ok && cr.sid === c1.sid && cr.exp - cr.iat === 86400, cr);
  // Logout ends the session on the server, in the other tab too
  let endedB = false; sB.on("sessionEnded", () => { endedB = true; });
  const goneA = new Promise(res => sA.on("disconnect", res));
  r = await ask(sA, "logout");
  await Promise.race([ goneA, p.waitForTimeout(3000) ]); await p.waitForTimeout(300);
  check("19.1 logout ok, socket and other tab disconnected", r.ok && !sA.connected && endedB && !sB.connected, { r, a: sA.connected, endedB, b: sB.connected });
  r = await tryToken(old);
  const r2 = await tryToken(renewed);
  check("19.1 logged-out session's tokens refused", !r.ok && !r2.ok, [ r, r2 ]);
  sA.close(); sB.close();
  // A viewer's logout is allowed (no permission_denied noise)
  r = await main("addUser", { username: "vic", password: PW + "v", role: "viewer" });
  const vicId = r.user?.id;
  const sV = await sock();
  await ask(sV, "login", { username: "vic", password: PW + "v", remember: true });
  // 1.14 Changing the password gives this browser a fresh token
  r = await ask(sV, "changePassword", { currentPassword: PW + "v", newPassword: PW + "w" });
  const fresh = await tok(r);
  check("1.14 password change returns a token that works", r.ok && fresh && (await tryToken(fresh)).ok && claims(fresh).r === 1, r);
  r = await ask(sV, "logout");
  const vaudit = (await main("auditPage", { category: "auth" })).entries ?? [];
  check("19.1 viewer can log out, logged as logout", r.ok && vaudit.some(x => x.action === "logout" && x.username === "vic")
    && !vaudit.some(x => x.action === "permission_denied" && x.username === "vic"), vaudit.slice(0, 3));
  sV.close();
  await main("deleteUser", vicId);
  // Settings page
  await p.goto(BASE + "/settings/security");
  await p.waitForSelector("#sessions-card", { timeout: 10000 });
  await p.click("#session-hours-72"); await p.waitForTimeout(500);
  let st = (await main("getSettings")).data ?? {};
  check("1.1 sessions card saves the length", st.sessionHours === 72 && (await p.innerText("#sessions-card")).includes("With “Remember me”"), st.sessionHours);
  await p.click("#remember-days-7"); await p.waitForTimeout(500);
  st = (await main("getSettings")).data ?? {};
  check("1.1 sessions card saves remember days", st.rememberDays === 7, st.rememberDays);
  await p.locator("#sessions-card").screenshot({ path: path.join(W, "review-sessions.png") });
  await main("setSetting", "sessionHours", 24); await main("setSetting", "rememberDays", 30);

  // NEXT

  // ---- 17.2 Only admins can deploy anyway
  r = await main("addUser", { username: "eddi", password: PW + "e", role: "editor" });
  const eddiId = r.user?.id;
  const ectx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
  const e = await ectx.newPage();
  await e.goto(BASE + "/");
  await uiLogin(e, "eddi", PW + "e");
  const eagent = (...args) => e.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", ...a, r)), args);
  before = ups();
  r = await eagent("restartStack", "gweb");
  check("17.2 editor: blocked like everyone", !r.ok && r.msg === "enforcementBlocked", r);
  for (const [ ev, ...args ] of [ [ "restartStack", "gweb", { force: true } ], [ "startStack", "gweb", { force: true } ], [ "gitSyncStack", "gweb", true, { force: true } ] ]) {
    r = await eagent(ev, ...args);
    check(`17.2 editor: ${ev} anyway refused`, !r.ok && r.msg !== "enforcementBlocked" && ups() === before, r);
  }
  const audit = (await main("auditPage", { category: "auth" })).entries ?? [];
  check("17.2 refusal in the audit log", audit.some(x => x.action === "permission_denied" && x.username === "eddi"), audit.slice(0, 3));
  await e.goto(BASE + "/compose/gweb");
  await e.waitForSelector(".stack-toolbar", { timeout: 10000 });
  const btn = e.locator(".stack-toolbar button:has-text('Restart'), .stack-toolbar button:has-text('Start')").first();
  await btn.click();
  await e.waitForSelector(".enforcement-dialog", { timeout: 20000 });
  const dlg = await e.innerText(".enforcement-dialog");
  check("17.2 editor: dialog shows why, no 'anyway' button", dlg.includes("localhost:5055/nginx:alpine") && !dlg.includes("Restart anyway") && dlg.includes("Only an admin can go ahead anyway"), dlg);
  await e.waitForTimeout(600); await e.screenshot({ path: path.join(W, "review-enforce-editor.png") });
  await ectx.close();
  await main("deleteUser", eddiId);

  // Clean up
  await agent("setEnforcementSetting", "enabled", false);
  await agent("setScanSetting", "enabled", scanBefore);
  await agent("deleteStack", "gweb");
  execFileSync("bash", [ path.join(W, "gitreset.sh") ], { env: process.env });

  // ---- 5.1 follow-up: a folder with upper case letters is one stack; compose calls its project "paperless"
  const stacksDir = path.join(W, "dk-stacks");
  fs.renameSync(path.join(stacksDir, "paperless"), path.join(stacksDir, "Paperless"));
  await agent("requestStackList");
  const upperList = () => p.evaluate(() => {
    const list = document.querySelector("#app")._vnode.component.proxy.completeStackList;
    return { upper: list["Paperless_"], lower: list["paperless_"] };
  });
  let listed = await upperList();
  for (let i = 0; i < 60 && (!listed.upper || listed.lower); i++) { await p.waitForTimeout(250); listed = await upperList(); }
  check("upper case folder: one managed stack with the project's status", listed.upper?.isManagedByKontama && listed.upper.status === 4 && !listed.lower, listed);
  r = await agent("getStack", "Paperless");
  check("upper case folder: opens with its compose file", r.ok && r.stack.composeYAML.includes("paperless"), r);
  const paperYAML = r.stack?.composeYAML; const paperENV = r.stack?.composeENV;
  r = await agent("stackDetails", "Paperless", "1h");
  check("upper case folder: containers found", r.ok && r.details.containers.some(c => c.name === "paperless-paperless-1"), r);
  r = await agent("stackVolumes", "Paperless");
  check("upper case folder: volumes found, so backups include them", r.ok && r.volumes.some(v => v.name === "paperless_data"), r);
  r = await agent("volumeList", false);
  check("upper case folder: volume belongs to the stack", r.ok && r.volumes.find(v => v.name === "paperless_data")?.project === "Paperless", r.volumes?.map(v => [ v.name, v.project ]));
  r = await agent("saveStack", "Paperless", paperYAML, paperENV, false);
  check("upper case folder: can be saved", r.ok, r);
  r = await agent("saveStack", "paperless", paperYAML, "", true);
  check("upper case folder: no second stack with the same project", !r.ok && !fs.existsSync(path.join(stacksDir, "paperless")), r);
  r = await agent("saveStack", "NewUpper", paperYAML, "", true);
  check("new stacks stay lower case", !r.ok && !fs.existsSync(path.join(stacksDir, "NewUpper")), r);
  for (const name of [ "Paperless/..", "../Paperless", "Paperless/", "Paper.less" ]) {
    r = await agent("deleteStack", name);
    check(`upper case: deleteStack(${JSON.stringify(name)}) refused`, !r.ok && fs.existsSync(path.join(stacksDir, "Paperless", "compose.yaml")), r);
  }
  await p.goto(BASE + "/compose/Paperless");
  await p.waitForSelector("text=Paperless", { timeout: 10000 });
  await p.waitForTimeout(1500); await p.screenshot({ path: path.join(W, "review-uppercase.png") });
  fs.mkdirSync(path.join(stacksDir, "GoneSoon"));
  fs.writeFileSync(path.join(stacksDir, "GoneSoon", "compose.yaml"), "services:\n  x:\n    image: nginx\n");
  r = await agent("deleteStack", "GoneSoon");
  check("upper case folder: can be deleted", r.ok && !fs.existsSync(path.join(stacksDir, "GoneSoon")), r);
  check("upper case folder: no warning in the server log", !/Failed to get stack Paperless/.test(fs.readFileSync(path.join(W, "server.log"), "utf-8")));
  fs.renameSync(path.join(stacksDir, "Paperless"), path.join(stacksDir, "paperless"));
  await agent("requestStackList");

  // ---- 19.1 Logging out in the UI ends the session on the server
  const uiToken = (await p.context().cookies()).find(c => c.name === "kontama_session")?.value;
  await p.goto(BASE + "/settings/account");
  await p.click("#logout-btn");
  // Logging out reloads the page, sometimes more than once: ask until it settles
  let leftToken = "?";
  for (let i = 0; i < 40 && leftToken !== null; i++) {
    await p.waitForTimeout(250);
    leftToken = await p.evaluate(() => !!document.querySelector("#floatingInput")).catch(() => false)
      ? ((await p.context().cookies()).find(c => c.name === "kontama_session")?.value ?? null) : "?";
  }
  r = await tryToken(uiToken);
  check("19.1 UI logout: back at sign-in, cookie removed, token no longer works", uiToken && !r.ok && leftToken === null, [ r, leftToken ]);
  check("3.4 SSO link carries remember", (await p.locator("#sso-login").count()) === 0 || (await p.getAttribute("#sso-login", "href")).includes("remember="));

  console.log(`review: fails=${fails}`); await b.close(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

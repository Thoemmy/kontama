// The session token in an HttpOnly cookie (review 19.2): sign-ins answer
// with a one-time ticket, /api/session trades it for the cookie (attributes,
// one use, Origin check), the socket signs in with the handshake's cookie, no
// token in page storage or document.cookie, reload keeps the session, a token
// stored by an older version moves into the cookie once, logout removes it.
const { chromium } = require("playwright");
const { io } = require("socket.io-client");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const BASE = "http://localhost:5001";
const PW = "Sh0tsPassw0rd!x";
const LIMITED = "Too frequently, try again later.";

const sock = (headers = {}) => new Promise(res => {
  const c = io(BASE, { transports: [ "websocket" ], reconnection: false, extraHeaders: headers });
  c.on("connect", () => res(c));
});
const emit = (c, ...a) => new Promise(res => c.emit(...a, res));
// Sign-in limits are per address and account; retry while one is in effect
const login = async (c, data) => {
  const until = Date.now() + 90000;
  for (;;) {
    const r = await emit(c, "login", data);
    if (r?.msg !== LIMITED || Date.now() > until) return r;
    await new Promise(w => setTimeout(w, 3000));
  }
};
const trade = (ticket, headers = { origin: BASE }) => fetch(BASE + "/api/session", { method: "POST",
  headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ ticket }) });
const tokenOf = setCookie => (setCookie ?? "").match(/kontama_session=([^;]*)/)?.[1];

(async () => {
  // ---- Sign-in answers with a ticket, not a token
  const s1 = await sock();
  let r = await login(s1, { username: "admin", password: PW, remember: false });
  check("login: ticket and session times, no token", r.ok && typeof r.cookieTicket === "string" && r.cookieTicket.length >= 32 && !("token" in r)
    && r.session?.exp - r.session?.iat === 86400, Object.keys(r ?? {}));
  const ticket = r.cookieTicket;
  check("ticket refused from another origin", (await trade(ticket, { origin: "https://evil.example" })).status === 403);
  check("ticket refused without an origin", (await trade(ticket, {})).status === 403);
  let t = await trade(ticket);
  const plain = t.headers.get("set-cookie") ?? "";
  check("ticket traded for the cookie", t.status === 204 && tokenOf(plain)?.split(".").length === 3, [ t.status, plain ]);
  check("cookie: HttpOnly, SameSite=Strict, Path=/", /HttpOnly/.test(plain) && /SameSite=Strict/.test(plain) && /Path=\//.test(plain), plain);
  check("without remember: a browser-session cookie", !/Max-Age|Expires/i.test(plain), plain);
  check("no Secure flag over plain HTTP", !/Secure/.test(plain), plain);
  check("ticket works once", (await trade(ticket)).status === 403);
  check("unknown ticket refused", (await trade("nope")).status === 403);
  r = await login(s1, { username: "admin", password: PW, remember: true });
  const long = (await trade(r.cookieTicket)).headers.get("set-cookie") ?? "";
  check("with remember: Max-Age of the session (30 days)", /Max-Age=2592000/.test(long), long);
  s1.close();

  // ---- The socket signs in with the cookie of its handshake
  const token = tokenOf(plain);
  const s2 = await sock({ cookie: `other=1; kontama_session=${token}` });
  r = await emit(s2, "loginByCookie");
  check("loginByCookie with the cookie", r.ok && r.session?.exp > Date.now() / 1000 && !("cookieTicket" in r), r);
  check("signed in: can read settings", (await emit(s2, "getSettings"))?.ok === true);
  s2.close();
  const s3 = await sock();
  r = await emit(s3, "loginByCookie");
  check("loginByCookie without a cookie: not signed in", !r.ok && r.msg === "authNoSession", r);
  s3.close();
  const s4 = await sock({ cookie: "kontama_session=forged.token.value" });
  r = await emit(s4, "loginByCookie");
  check("forged cookie refused", !r.ok && r.msg === "authInvalidToken", r);
  s4.close();
  // Another site's page can't open the socket at all
  const evil = await new Promise(res => {
    const c = io(BASE, { transports: [ "websocket" ], reconnection: false, extraHeaders: { origin: "https://evil.example" } });
    c.on("connect", () => { c.close(); res("connected"); }); c.on("connect_error", () => { c.close(); res("refused"); });
  });
  check("socket from another origin refused", evil === "refused", evil);

  // ---- In the browser: nothing readable by page scripts
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", e => errors.push(e.message));
  await p.goto(BASE + "/");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", PW);
  const until = Date.now() + 90000;
  for (;;) {
    await p.click("button[type=submit]");
    if (await p.waitForSelector(".rail__item", { timeout: 5000 }).then(() => true, () => false)) break;
    if (Date.now() > until) break;
    await p.waitForTimeout(3000);
  }
  const page = await p.evaluate(() => ({ local: localStorage.token ?? null, session: sessionStorage.token ?? null, cookie: document.cookie }));
  check("UI login: no token in storage or document.cookie", page.local === null && page.session === null && !page.cookie.includes("kontama_session"), page);
  let cookie = (await ctx.cookies()).find(c => c.name === "kontama_session");
  check("UI login: HttpOnly cookie, strict, kept with remember", cookie?.httpOnly && cookie.sameSite === "Strict" && cookie.expires > Date.now() / 1000 + 29 * 86400, cookie);
  await p.reload();
  check("reload: still signed in", await p.waitForSelector(".rail__item", { timeout: 15000 }).then(() => true, () => false));
  await p.screenshot({ path: S + "/session-reload.png" });

  // ---- A token stored by an older version moves into the cookie once
  await ctx.clearCookies();
  await p.evaluate(t => { localStorage.token = t; }, token);
  await p.reload();
  check("old stored token: signed in", await p.waitForSelector(".rail__item", { timeout: 15000 }).then(() => true, () => false));
  await p.waitForTimeout(500);
  cookie = (await ctx.cookies()).find(c => c.name === "kontama_session");
  check("old stored token: moved into the cookie, removed from storage", cookie?.httpOnly && await p.evaluate(() => !localStorage.token), cookie);
  check("same session after the move", JSON.parse(Buffer.from(cookie.value.split(".")[1], "base64url")).sid === JSON.parse(Buffer.from(token.split(".")[1], "base64url")).sid);

  // ---- Logout removes the cookie and ends the session
  const before = cookie.value;
  await p.goto(BASE + "/settings/account");
  await p.waitForSelector("#logout-btn");
  // Remember (across the reload) whether the lost-connection banner showed up
  await p.evaluate(() => new MutationObserver(() => {
    if (document.querySelector(".lost-connection")) sessionStorage.bannerSeen = "1";
  }).observe(document.body, { childList: true, subtree: true }));
  await p.click("#logout-btn");
  let left = "?";
  for (let i = 0; i < 40 && left !== null; i++) {
    await p.waitForTimeout(250);
    left = await p.evaluate(() => !!document.querySelector("#floatingInput")).catch(() => false)
      ? ((await ctx.cookies()).find(c => c.name === "kontama_session")?.value ?? null) : "?";
  }
  check("logout: back at sign-in, cookie removed", left === null, left);
  check("logout: no lost-connection banner on the way", await p.evaluate(() => !sessionStorage.bannerSeen && !document.querySelector(".lost-connection")));
  const s5 = await sock({ cookie: `kontama_session=${before}` });
  r = await emit(s5, "loginByCookie");
  check("logout: the old cookie's token no longer works", !r.ok, r);
  s5.close();
  const del = await fetch(BASE + "/api/session", { method: "DELETE", headers: { origin: BASE } });
  check("DELETE /api/session clears the cookie", del.status === 204 && /kontama_session=;.*Max-Age=0/.test(del.headers.get("set-cookie") ?? ""), del.headers.get("set-cookie"));
  check("DELETE from another origin refused", (await fetch(BASE + "/api/session", { method: "DELETE", headers: { origin: "https://evil.example" } })).status === 403);
  // ---- Before sign-in only the sign-in events pass (1.4)
  const anon = await sock();
  r = await emit(anon, "getSettings");
  check("before sign-in: other events are refused", r?.ok === false && r.msg === "You are not logged in.", r);
  r = await emit(anon, "agent", "", "requestStackList");
  check("before sign-in: events for hosts are refused too", r?.ok === false && r.msg === "You are not logged in.", r);
  r = await emit(anon, "oidcInfo");
  check("before sign-in: public events still answer", r && r.msg !== "You are not logged in.", r);
  anon.close();

  // ---- Sign-in limits (1.2): only failures count, per account with a growing wait
  const g = await sock();
  const wrong = { username: "Guard-Test", password: "nope" };
  const answers = [];
  for (let i = 0; i < 6; i++) answers.push((await emit(g, "login", wrong)).msg);
  check("account: five failures answer normally, the sixth too", answers.every(m => m === "authIncorrectCreds"), answers);
  r = await emit(g, "login", { username: "guard-test", password: "nope" });
  check("account: then it has to wait, whatever the spelling", r.msg === LIMITED, r);
  r = await emit(g, "login", { username: "admin", password: PW });
  check("another account from the same address still signs in", r.ok === true, r);
  for (let i = 0; i < 3; i++) await emit(g, "login", { username: "admin", password: PW });
  r = await emit(g, "login", { username: "admin", password: PW });
  check("successful sign-ins don't use up a limit", r.ok === true, r);
  g.close();
  check("no page errors", errors.length === 0, errors);
  await b.close();

  console.log(fails ? `${fails} FAILED` : "PASS all");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log("FAIL crashed " + e.stack); process.exit(1); });

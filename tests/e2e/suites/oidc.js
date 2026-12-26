// Single sign-on with OpenID Connect against a fake provider (env/oidc.js):
// settings and their checks, sign-in through the provider with an account
// made on first sign-in, linking by subject, name clashes with local
// accounts, refused tokens (signature, audience, issuer, nonce, expiry,
// alg none, HS256), a cancelled sign-in, a replayed callback, a turned-off
// account, the settings card, German; the old 2FA is gone.
const fs = require("fs");
const path = require("path");
const http = require("http");
const { chromium } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const BASE = "http://localhost:5001";
const IDP = "http://localhost:5070";
const PW = "Sh0tsPassw0rd!x";

const control = body => new Promise((resolve, reject) => {
  const req = http.request(IDP + "/control", { method: "POST", headers: { "content-type": "application/json" } }, res => { res.resume(); res.on("end", resolve); });
  req.on("error", reject);
  req.end(JSON.stringify(body));
});
/** GET without following redirects: status and Location */
const head = (url, headers = {}) => new Promise((resolve, reject) => {
  http.get(url, { headers }, res => { res.resume(); resolve({ status: res.statusCode, location: res.headers.location ?? "", cookie: (res.headers["set-cookie"] ?? []).join("\n") }); }).on("error", reject);
});

(async () => {
  const b = await chromium.launch(); const errors = [];
  const watch = p => {
    p.on("pageerror", e => errors.push(e.message));
    p.on("console", m => m.type() === "error" && (m.location().url ?? "").startsWith(BASE) && errors.push(`${m.text()} ${m.location().url}`));
  };
  const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
  const p = await ctx.newPage(); watch(p);
  await p.goto(BASE + "/");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", PW); await p.click("button[type=submit]");
  await p.waitForSelector(".rail__item", { timeout: 15000 });
  const main = (...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.getSocket().emit(...a, r)), args);
  const users = async () => (await main("userList")).users;

  // ---- Settings and their checks
  let r = await main("getOidcSettings");
  check("defaults", r.ok && r.settings.enabled === false && r.settings.scopes === "openid profile email" && r.settings.defaultRole === "viewer" && r.settings.usernameClaim === "preferred_username" && r.settings.hasSecret === false, r.settings);
  const good = { enabled: true, issuer: IDP + "/", clientId: "kontama", clientSecret: "s3cret", scopes: "openid profile email", label: "Sign in with Test IdP", defaultRole: "editor", usernameClaim: "preferred_username", redirectUri: BASE + "/api/oidc/callback" };
  r = await main("setOidcSettings", { ...good, issuer: "" });
  check("on needs an issuer", !r.ok && r.msg === "ssoIncomplete", r);
  r = await main("setOidcSettings", { ...good, issuer: "http://idp.example" });
  check("http only on this machine", !r.ok && r.msg === "ssoInvalidIssuer", r);
  r = await main("setOidcSettings", { ...good, redirectUri: BASE + "/elsewhere" });
  check("redirect must be the callback", !r.ok && r.msg === "ssoInvalidRedirect", r);
  r = await main("setOidcSettings", { ...good, scopes: "profile email" });
  check("scopes need openid", !r.ok && r.msg === "ssoScopesNeedOpenid", r);
  r = await main("setOidcSettings", { ...good, defaultRole: "owner" });
  check("unknown role refused", !r.ok, r);
  r = await main("testOidcProvider", IDP);
  check("test: provider answers", r.ok && r.endpoints.authorization === IDP + "/authorize", r);
  r = await main("testOidcProvider", "http://localhost:5999");
  check("test: nothing there", !r.ok && /localhost:5999/.test(r.msg), r);
  r = await main("testOidcProvider", IDP + "/.well-known/openid-configuration");
  check("test: configuration address as issuer", r.ok && r.endpoints.token === IDP + "/token", r);
  r = await main("setOidcSettings", { ...good, issuer: IDP + "/.well-known/openid-configuration" });
  check("configuration address saved as the issuer", r.ok && r.settings.issuer === IDP, r.settings ?? r);
  r = await main("setOidcSettings", good);
  check("saved, trailing slash dropped", r.ok && r.settings.enabled && r.settings.issuer === IDP && r.settings.hasSecret, r.settings);
  check("the secret never comes back", !JSON.stringify(r).includes("s3cret") && !JSON.stringify(await main("getOidcSettings")).includes("s3cret") && !JSON.stringify(await main("getSettings")).includes("s3cret"));
  r = await main("setOidcSettings", { ...good, clientSecret: undefined, label: "Sign in with Test IdP" });
  check("saving without a secret keeps it", r.ok && r.settings.hasSecret);

  // ---- Sign-in page
  const anon = await b.newContext({ viewport: { width: 1280, height: 900 } });
  let a = await anon.newPage(); watch(a);
  await a.goto(BASE + "/");
  await a.waitForSelector("#sso-login", { timeout: 10000 });
  check("button with its label", (await a.innerText("#sso-login")).trim() === "Sign in with Test IdP");
  check("local form folded away while SSO is on", await a.locator("#floatingInput").count() === 0 && await a.locator("#show-local-login").count() === 1);
  await a.click("#show-local-login");
  check("one click shows the local form", await a.locator("#floatingInput").isVisible() && await a.locator("button[type=submit]").isVisible());
  check("local sign-in still there", /or with a local account/.test(await a.innerText(".login__card")));
  check("no 2FA token field", await a.locator("#otp").count() === 0);
  await a.screenshot({ path: S + "/oidc-login.png" });

  // ---- First sign-in: account made with the default role
  await control({ user: { sub: "u-1001", preferred_username: "alice", email: "alice@example.com", name: "Alice" }, fault: "ok" });
  const before = (await users()).length;
  const callbacks = [];
  // set-cookie only through headerValue: headers() leaves it out
  a.on("response", r => { if (r.url().includes("/api/oidc/callback")) callbacks.push(r.headerValue("set-cookie").then(c => ({ status: r.status(), location: r.headers()["location"], cookie: c ?? "" }))); });
  await a.click("#sso-login");
  await a.waitForSelector(".rail__item", { timeout: 15000 });
  check("signed in through the provider", true);
  // 3.5: the callback sets the session cookie and sends the browser to the app, no token in the address
  callbacks.splice(0, callbacks.length, ...await Promise.all(callbacks));
  check("callback: cookie set, plain redirect", callbacks.length === 1 && callbacks[0].status === 302 && callbacks[0].location === "/"
    && /kontama_session=[^;]+;.*HttpOnly/.test(callbacks[0].cookie) && /SameSite=Strict/.test(callbacks[0].cookie), callbacks);
  const ssoCookie = (await a.context().cookies()).find(c => c.name === "kontama_session");
  check("token not in the address or storage", !a.url().includes("sso_token") && await a.evaluate(() => !localStorage.token && !sessionStorage.token && !document.cookie.includes("kontama_session")), a.url());
  // 3.4: an SSO session expires like any other (30 days with "Remember me", the default)
  const ssoClaims = JSON.parse(Buffer.from(ssoCookie.value.split(".")[1], "base64url").toString());
  check("SSO session token expires", ssoClaims.exp - ssoClaims.iat === 30 * 86400 && typeof ssoClaims.sid === "string" && ssoClaims.r === 1, ssoClaims);
  const me = await a.evaluate(() => { const r = document.querySelector("#app")._vnode.component.proxy; return { name: r.username, role: r.userRole, source: r.userSource }; });
  check("as alice, editor, from SSO", me.name === "alice" && me.role === "editor" && me.source === "oidc", me);
  let list = await users();
  const alice = list.find(u => u.username === "alice");
  check("account made", list.length === before + 1 && alice?.source === "oidc" && alice.role === "editor" && alice.email === "alice@example.com", alice);
  const calls = fs.readFileSync(path.join(S, "oidc-calls.log"), "utf-8");
  const authz = JSON.parse((calls.match(/authorize (\{.*\})/) ?? [])[1] ?? "{}");
  check("PKCE S256, nonce, state, scopes", authz.code_challenge_method === "S256" && authz.code_challenge?.length >= 43 && authz.nonce && authz.state && authz.scope === "openid profile email" && authz.redirect_uri === BASE + "/api/oidc/callback", authz);
  check("client authenticated at the token endpoint", /token auth=kontama grant_type=authorization_code/.test(calls), calls.slice(-300));
  await a.goto(BASE + "/settings/account");
  await a.waitForSelector("#account-sso", { timeout: 10000 });
  check("account page: SSO, no password form", /Through single sign-on/.test(await a.innerText("#account-sso")) && await a.locator("#current-password").count() === 0);
  await a.screenshot({ path: S + "/oidc-account.png" });

  // ---- Again: same account, e-mail kept up to date
  await a.click("#logout-btn");
  await a.waitForSelector("#sso-login", { timeout: 10000 });
  await control({ user: { sub: "u-1001", preferred_username: "alice-renamed", email: "alice@new.example", name: "Alice" }, fault: "ok" });
  await a.click("#sso-login");
  await a.waitForSelector(".rail__item", { timeout: 15000 });
  list = await users();
  check("linked by subject: no second account, name kept", list.length === before + 1 && list.find(u => u.id === alice.id)?.username === "alice", list.map(u => u.username));
  check("e-mail updated", list.find(u => u.id === alice.id)?.email === "alice@new.example");

  // ---- A local account with the same name is not taken over
  r = await main("addUser", { username: "bob", password: PW + "b", role: "admin" });
  const bobId = r.user?.id;
  await anon.clearCookies(); await a.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await control({ user: { sub: "u-2002", preferred_username: "bob", email: "bob@example.com", name: "Bob" }, fault: "ok" });
  await a.goto(BASE + "/"); await a.waitForSelector("#sso-login", { timeout: 10000 });
  await a.click("#sso-login");
  await a.waitForSelector(".rail__item", { timeout: 15000 });
  const who = await a.evaluate(() => { const r = document.querySelector("#app")._vnode.component.proxy; return { name: r.username, role: r.userRole }; });
  check("clash: own account bob-sso, not the local admin bob", who.name === "bob-sso" && who.role === "editor", who);
  list = await users();
  check("local bob unchanged", list.find(u => u.id === bobId)?.source === "local" && list.find(u => u.id === bobId)?.role === "admin");

  // ---- SSO accounts have no password
  const s2 = await b.newContext(); const q = await s2.newPage();
  await q.goto(BASE + "/");
  const pwLogin = await q.evaluate(() => new Promise(r => document.querySelector("#app")._vnode.component.proxy.getSocket().emit("login", { username: "alice", password: "anything1A" }, r)));
  check("no password sign-in for SSO accounts", !pwLogin.ok, pwLogin);
  await s2.close();
  r = await main("resetUserPassword", alice.id, PW + "z");
  check("no password can be set for them", !r.ok, r);

  // ---- Refused tokens
  for (const [ fault, reason ] of [ [ "badsig", /signature is not valid/ ], [ "wrongaud", /meant for another client/ ], [ "wrongiss", /another issuer/ ], [ "wrongnonce", /another sign-in/ ], [ "expired", /expired/ ], [ "none", /signed with none/ ], [ "hs256", /signed with HS256/ ] ]) {
    await anon.clearCookies(); await a.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await control({ user: { sub: "u-3003", preferred_username: "mallory", name: "Mallory" }, fault });
    await a.goto(BASE + "/"); await a.waitForSelector("#sso-login", { timeout: 10000 });
    await a.click("#sso-login");
    await a.waitForSelector("#sso-error", { timeout: 15000 }).catch(() => {});
    const shown = await a.locator("#sso-error").innerText().catch(() => "");
    const audit = (await main("auditPage", { category: "auth" })).entries?.find(x => x.action === "sso_login_failed");
    check(`${fault}: refused`, /Single sign-on failed/.test(shown) && await a.locator(".rail__item").count() === 0 && reason.test(String(audit?.detail ?? "")), { shown, detail: audit?.detail });
  }
  check("refused tokens made no account", !(await users()).some(u => u.username.startsWith("mallory")));
  check("error removed from the address", !a.url().includes("sso_error"), a.url());

  // ---- Cancelled at the provider, replayed callback
  await control({ user: { sub: "u-3003", preferred_username: "mallory" }, fault: "deny" });
  await a.goto(BASE + "/"); await a.waitForSelector("#sso-login", { timeout: 10000 });
  await a.click("#sso-login");
  await a.waitForSelector("#sso-error", { timeout: 15000 }).catch(() => {});
  check("cancelled", /cancelled at the identity provider/.test(await a.locator("#sso-error").innerText().catch(() => "")));
  let h = await head(BASE + "/api/oidc/callback?code=abc&state=never-issued");
  check("unknown state refused", h.status === 302 && h.location === "/?sso_error=ssoExpired", h);

  // ---- 3.2: a callback only counts in the browser that started the sign-in
  await control({ user: { sub: "u-1001", preferred_username: "alice", email: "alice@new.example" }, fault: "ok" });
  const start = await head(BASE + "/api/oidc/login");
  const bind = start.cookie.match(/kontama_sso=([^;]+)/)?.[1];
  check("login sets a browser cookie", bind && /Path=\/api\/oidc/.test(start.cookie) && /HttpOnly/.test(start.cookie) && /SameSite=Lax/.test(start.cookie) && /Max-Age=600/.test(start.cookie), start.cookie);
  let back = await head(start.location);
  h = await head(back.location);
  const csrf = (await main("auditPage", { category: "auth" })).entries?.find(x => x.action === "sso_login_failed");
  check("callback without that cookie refused", h.location === "/?sso_error=ssoExpired" && !/kontama_session=[^;]/.test(h.cookie) && csrf?.detail === "started in another browser", [ h, csrf?.detail ]);
  const again = await head(BASE + "/api/oidc/login", { cookie: `kontama_sso=${bind}` });
  check("the browser keeps its value for further sign-ins", again.cookie.includes(`kontama_sso=${bind}`), again.cookie);
  back = await head(again.location);
  h = await head(back.location, { cookie: "kontama_sso=" + "x".repeat(32) });
  check("callback with another browser's value refused", h.location === "/?sso_error=ssoExpired", h);
  const third = await head(BASE + "/api/oidc/login", { cookie: `kontama_sso=${bind}` });
  back = await head(third.location);
  h = await head(back.location, { cookie: `kontama_sso=${bind}` });
  check("callback in the same browser signs in", h.location === "/" && /kontama_session=[^;]+/.test(h.cookie), h);

  // ---- 3.3: open sign-ins are limited per client, not for everyone
  const from = ip => ({ "x-forwarded-for": ip });
  const opened = [];
  for (let i = 0; i < 11; i++) opened.push((await head(BASE + "/api/oidc/login", from("198.51.100.7"))).location);
  check("one client: ten open sign-ins, then refused", opened.slice(0, 10).every(l => l.startsWith(IDP)) && opened[10] === "/?sso_error=ssoFailed", opened.map(l => l.slice(0, 40)));
  h = await head(BASE + "/api/oidc/login", from("198.51.100.8"));
  check("other clients can still sign in", h.location.startsWith(IDP), h);

  // ---- Turned-off account
  await main("updateUser", alice.id, { active: false });
  await control({ user: { sub: "u-1001", preferred_username: "alice", email: "alice@new.example" }, fault: "ok" });
  await a.goto(BASE + "/"); await a.waitForSelector("#sso-login", { timeout: 10000 });
  await a.click("#sso-login");
  await a.waitForSelector("#sso-error", { timeout: 15000 }).catch(() => {});
  check("turned-off account can't sign in", /turned off/.test(await a.locator("#sso-error").innerText().catch(() => "")) && await a.locator(".rail__item").count() === 0);

  // ---- Default role viewer; username from e-mail
  await main("setOidcSettings", { ...good, clientSecret: undefined, defaultRole: "viewer", usernameClaim: "email" });
  await control({ user: { sub: "u-4004", preferred_username: "carol", email: "carol@example.com", name: "Carol" }, fault: "ok" });
  await a.goto(BASE + "/"); await a.waitForSelector("#sso-login", { timeout: 10000 });
  await a.click("#sso-login");
  await a.waitForSelector(".rail__item", { timeout: 15000 });
  const carol = (await users()).find(u => u.email === "carol@example.com");
  check("viewer by default, named by e-mail", carol?.role === "viewer" && carol.username === "carol@example.com", carol);

  // ---- 3.1 Allowed domains: new accounts only for listed e-mail/username domains
  r = await main("setOidcSettings", { ...good, clientSecret: undefined, allowedDomains: "corp.example, not a domain!" });
  check("3.1 a list with a non-domain is refused", !r.ok && r.msg === "ssoInvalidDomains", r);
  r = await main("setOidcSettings", { ...good, clientSecret: undefined, allowedDomains: "@Corp.example; example.org" });
  check("3.1 domains saved, cleaned up", r.ok && JSON.stringify(r.settings.allowedDomains) === JSON.stringify([ "corp.example", "example.org" ]), r.settings);
  const ssoAs = async user => {
    await anon.clearCookies(); await a.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await control({ user, fault: "ok" });
    await a.goto(BASE + "/"); await a.waitForSelector("#sso-login", { timeout: 10000 });
    await a.click("#sso-login");
    await a.waitForSelector(".rail__item, #sso-error", { timeout: 15000 }).catch(() => {});
    // Read the error only if there is one: innerText would wait 30 s for it
    const error = await a.locator("#sso-error").count() ? await a.locator("#sso-error").innerText() : "";
    return { in: await a.locator(".rail__item").count() > 0, error };
  };
  let res = await ssoAs({ sub: "u-5005", preferred_username: "dave", email: "dave@other.example", name: "Dave" });
  let denied = (await main("auditPage", { category: "auth" })).entries?.find(x => x.action === "sso_login_failed");
  check("3.1 other domain: no account, told why, logged", !res.in && /domain isn't allowed/.test(res.error) && !(await users()).some(u => u.username === "dave")
    && /allowed domains/.test(String(denied?.detail)), { res, detail: denied?.detail });
  res = await ssoAs({ sub: "u-6006", preferred_username: "erin", email: "erin@corp.example", email_verified: true, name: "Erin" });
  check("3.1 listed domain: account made", res.in && (await users()).some(u => u.username === "erin"), res);
  res = await ssoAs({ sub: "u-7007", preferred_username: "frank", email: "frank@corp.example", email_verified: false, name: "Frank" });
  check("3.1 unverified e-mail doesn't count", !res.in && /doesn't confirm your e-mail/.test(res.error) && !(await users()).some(u => u.username === "frank"), res);
  // 3.11 The username doesn't count, nor an address the provider says nothing about...
  res = await ssoAs({ sub: "u-7008", preferred_username: "mallory@corp.example", email: "mallory@other.example", email_verified: true, name: "Mallory" });
  check("3.11 a self-chosen username with a listed domain doesn't count", !res.in && /domain isn't allowed/.test(res.error), res);
  res = await ssoAs({ sub: "u-8008", preferred_username: "gina@example.org", name: "Gina" });
  check("3.11 nor when there is no e-mail", !res.in, res);
  const henry = { sub: "u-8009", preferred_username: "henry", email: "henry@corp.example", name: "Henry" };
  res = await ssoAs(henry);
  denied = (await main("auditPage", { category: "auth" })).entries?.find(x => x.action === "sso_login_failed");
  check("3.11 an address the provider says nothing about doesn't count, logged", !res.in && /not verified by the provider/.test(String(denied?.detail)), { res, detail: denied?.detail });
  // ... unless the setting says so, and never one the provider says is unverified
  r = await main("setOidcSettings", { ...good, clientSecret: undefined, trustUnverified: "yes" });
  check("3.11 the setting must be true or false", !r.ok, r);
  r = await main("setOidcSettings", { ...good, clientSecret: undefined, trustUnverified: true });
  check("3.11 setting saved, off before", r.ok && r.settings.trustUnverified === true, r.settings);
  res = await ssoAs(henry);
  check("3.11 with the setting it counts", res.in, res);
  res = await ssoAs({ sub: "u-8008", preferred_username: "gina@example.org", name: "Gina" });
  check("3.11 with the setting a username counts when there is no e-mail", res.in, res);
  res = await ssoAs({ sub: "u-7007", preferred_username: "frank@corp.example", email: "frank@corp.example", email_verified: false, name: "Frank" });
  check("3.11 an address marked unverified still doesn't", !res.in, res);
  await main("setOidcSettings", { ...good, clientSecret: undefined, trustUnverified: false });
  res = await ssoAs({ sub: "u-4004", preferred_username: "carol", email: "carol@example.com", name: "Carol" });
  check("3.1 existing account outside the list still signs in", res.in, res);
  r = await main("setOidcSettings", { ...good, clientSecret: undefined, usernameClaim: "email" });
  check("3.1 saving without the field keeps the list", r.ok && r.settings.allowedDomains.length === 2, r.settings);
  await main("setOidcSettings", { ...good, clientSecret: undefined, defaultRole: "viewer", usernameClaim: "email", allowedDomains: "" });

  // ---- Audit
  const auth = (await main("auditPage", { category: "auth" })).entries ?? [];
  check("audit: made, signed in, settings", [ "sso_user_created", "sso_login", "sso_login_failed", "sso_settings" ].every(x => auth.some(i => i.action === x)), [ ...new Set(auth.map(i => i.action)) ]);

  // ---- Settings card
  await p.goto(BASE + "/settings/security");
  await p.waitForSelector("#sso-form", { timeout: 10000 });
  check("card filled", await p.inputValue("#sso-issuer") === IDP && await p.inputValue("#sso-client-id") === "kontama" && await p.inputValue("#sso-client-secret") === "" && await p.getAttribute("#sso-client-secret", "placeholder") === "••••••••");
  check("redirect URI shown", await p.inputValue("#sso-redirect") === BASE + "/api/oidc/callback");
  await p.click("#sso-test");
  await p.waitForSelector("#sso-test-result", { timeout: 10000 });
  check("test from the card", /The provider answers: sign-in at localhost:5070/.test(await p.innerText("#sso-test-result")));
  check("3.1 warning while anyone gets an account", (await p.innerText("#sso-open-warning").catch(() => "")).includes("Anyone who can sign in at the provider gets an account with the role Viewer"));
  check("3.11 no switch without a list", await p.locator("#sso-trust-unverified").count() === 0);
  await p.fill("#sso-allowed-domains", "corp.example");
  await p.click("#sso-trust-unverified");
  await p.selectOption("#sso-default-role", "editor");
  await p.click("#sso-save");
  await p.waitForTimeout(800);
  check("3.1 domains saved from the card, warning gone", JSON.stringify((await main("getOidcSettings")).settings.allowedDomains) === '["corp.example"]' && await p.locator("#sso-open-warning").count() === 0);
  check("3.11 switch saved from the card", (await main("getOidcSettings")).settings.trustUnverified === true);
  check("saved from the card, secret kept", (await main("getOidcSettings")).settings.defaultRole === "editor" && (await main("getOidcSettings")).settings.hasSecret);
  check("no 2FA on the security page", !/Two Factor|2FA/i.test(await p.innerText(".settings__content")));
  await p.locator("#sso-form").screenshot({ path: S + "/oidc-settings.png" });
  await p.evaluate(() => localStorage.setItem("locale", "de"));
  await p.reload();
  await p.waitForSelector("#sso-form", { timeout: 10000 });
  const de = await p.innerText(".settings__content");
  check("German", /Single Sign-on \(OIDC\)/.test(de) && /Rolle neuer Konten/.test(de) && /Client-Secret/.test(de), de.slice(0, 300));
  await p.evaluate(() => localStorage.setItem("locale", "en"));
  await main("setOidcSettings", { ...good, clientSecret: undefined, allowedDomains: "", trustUnverified: false });

  // ---- Users page shows the source
  await p.goto(BASE + "/settings/users");
  await p.waitForSelector(".user-row[data-user='bob-sso']", { timeout: 10000 });
  check("SSO badge, no password button", await p.locator(".user-row[data-user='bob-sso'] .users__tag--sso").count() === 1 && await p.locator(".user-row[data-user='bob-sso'] .user-password").count() === 0 && await p.locator(".user-row[data-user='bob'] .user-password").count() === 1);

  // ---- An SSO admin can't take away the last admin with a password (#138)
  const adminId = (await users()).find(u => u.username === "admin").id;
  const ssoId = (await users()).find(u => u.username === "bob-sso").id;
  await main("updateUser", ssoId, { role: "admin" });
  await anon.clearCookies(); await a.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await control({ user: { sub: "u-2002", preferred_username: "bob", email: "bob@example.com", name: "Bob" }, fault: "ok" });
  await a.goto(BASE + "/"); await a.waitForSelector("#sso-login", { timeout: 10000 }); await a.click("#sso-login");
  await a.waitForSelector(".rail__item", { timeout: 15000 });
  const sso = (...args) => a.evaluate(x => new Promise(res => document.querySelector("#app")._vnode.component.proxy.getSocket().emit(...x, res)), args);
  // Two local admins: one may go, by any of the three ways, then the other has to stay
  r = await sso("updateUser", bobId, { role: "viewer" });
  check("#138 demoting one of two local admins works", r.ok && r.user?.role === "viewer", r);
  await a.goto(BASE + "/settings/users"); await a.waitForSelector(".user-row[data-user='admin']", { timeout: 10000 });
  const adminRow = a.locator(".user-row[data-user='admin']");
  check("#138 last local admin locked, with the reason", await adminRow.locator(".user-role").isDisabled() && await adminRow.locator(".user-active").isDisabled() && await adminRow.locator(".user-delete").isDisabled() && /last active admin with a password/.test(await adminRow.innerText()), await adminRow.innerText());
  check("#138 others not locked", await a.locator(".user-row[data-user='bob'] .user-role").isEnabled() && await a.locator(".users__lock").count() === 1);
  await a.screenshot({ path: process.env.E2E_WORK + "/users-last-admin.png" });
  for (const [ how, args ] of [ [ "remove", [ "deleteUser", adminId ] ], [ "demote", [ "updateUser", adminId, { role: "editor" } ] ], [ "turn off", [ "updateUser", adminId, { active: false } ] ], [ "both", [ "updateUser", adminId, { role: "admin", active: false } ] ] ]) {
    r = await sso(...args);
    check(`#138 ${how} refused`, !r.ok && r.msg === "userLastLocalAdmin", r);
  }
  const kept = (await users()).find(u => u.id === adminId);
  check("#138 still an active admin", kept?.role === "admin" && kept.active, kept);
  // A local admin who is turned off can't sign in, so doesn't count
  await sso("updateUser", bobId, { role: "admin" }); await sso("updateUser", bobId, { active: false });
  r = await sso("deleteUser", adminId);
  check("#138 a turned-off local admin doesn't count", !r.ok && r.msg === "userLastLocalAdmin", r);
  await a.setViewportSize({ width: 390, height: 844 });
  await a.evaluate(() => { localStorage.locale = "de"; }); await a.reload(); await a.waitForSelector(".users__lock", { timeout: 10000 });
  check("#138 German, phone", /letzte aktive Admin mit Passwort/.test(await a.innerText(".users__lock")) && await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await a.screenshot({ path: process.env.E2E_WORK + "/users-last-admin-phone.png" });
  await a.evaluate(() => { localStorage.locale = "en"; }); await a.setViewportSize({ width: 1440, height: 1000 });
  // The other way round nothing changes: a local admin may remove an SSO admin
  r = await main("updateUser", ssoId, { role: "editor" });
  check("#138 a local admin can demote an SSO admin", r.ok && r.user?.role === "editor", r);

  // ---- Off again
  await main("setOidcSettings", { ...good, clientSecret: "", enabled: false });
  check("secret removed", (await main("getOidcSettings")).settings.hasSecret === false);
  h = await head(BASE + "/api/oidc/login");
  check("off: login route refuses", h.location === "/?sso_error=ssoNotConfigured", h);
  await anon.clearCookies(); await a.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await a.goto(BASE + "/"); await a.waitForSelector("#floatingInput", { timeout: 10000 });
  await a.waitForTimeout(500);
  check("off: no button", await a.locator("#sso-login").count() === 0);

  // Clean up
  for (const u of await users()) {
    if (u.source === "oidc" || u.username === "bob") {
      await main("deleteUser", u.id);
    }
  }
  check("cleaned up", (await users()).length === 1);

  check("no page errors", errors.length === 0, errors);
  console.log(`oidc: fails=${fails}`); await b.close(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

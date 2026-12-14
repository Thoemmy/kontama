// Settings → Registries: logins with docker login, test, log out, logins the
// update check wants, and the update check using a stored login
const fs = require("fs");
const path = require("path");
const { chromium, devices } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const BASE = "http://localhost:5001";
const CONFIG = path.join(process.env.DOCKER_CONFIG || path.join(S, "docker-config"), "config.json");
const STACK = path.join(S, "dk-stacks", "privapp");
const IMAGE = "localhost:5055/private/app:1";

(async () => {
  const b = await chromium.launch(); const errors = [];
  const login = async (opts, url) => { const ctx = await b.newContext(opts); const p = await ctx.newPage();
    p.on("pageerror", e => errors.push(e.message));
    p.on("console", m => m.type() === "error" && (m.location().url ?? "").startsWith(BASE) && errors.push(`${m.text()} ${m.location().url}`));
    await p.goto(BASE + url);
    await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
    return p; };
  const agent = (p, ...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", ...a, r)), args);
  const readConfig = () => { try { return JSON.parse(fs.readFileSync(CONFIG, "utf-8")); } catch (e) { return {}; } };
  const statusOf = (report) => Object.values(report?.stacks ?? {}).flat().find(i => i.image === IMAGE);

  // A stack with an image from the private repository of the fake registry
  fs.rmSync(CONFIG, { force: true });
  fs.mkdirSync(STACK, { recursive: true });
  fs.writeFileSync(path.join(STACK, "compose.yaml"), `services:\n  app:\n    image: ${IMAGE}\n`);

  const p = await login({ viewport: { width: 1440, height: 1000 } }, "/settings/registries");
  await p.waitForSelector(".registries-page", { timeout: 15000 }); await p.waitForTimeout(800);
  const nav = await p.locator(".settings__link").allInnerTexts();
  check("nav has Registries", nav.some(n => n.includes("Registries")), nav);
  check("active page marked", (await p.locator(".settings__link[aria-current=page]").innerText()).includes("Registries"));
  check("breadcrumb has page", (await p.innerText(".topbar__crumbs")).includes("Registries"));
  check("empty state", (await p.innerText(".registries-page")).includes("No logins yet"));
  check("config path shown", (await p.innerText(".registries__path")).includes("docker-config/config.json"), await p.innerText(".registries__path"));

  // The update check can't read the private image without a login
  let res = await agent(p, "checkImageUpdates");
  let item = statusOf(res.report);
  check("check: private image wants a login", item?.status === "error" && item?.needsLogin === true, item);
  check("public image still checked", Object.values(res.report.stacks).flat().some(i => i.image === "localhost:5055/nginx:alpine" && i.status === "current"));
  await p.reload(); await p.waitForSelector(".registry-wanted", { timeout: 10000 }).catch(() => {});
  const wanted = p.locator(".registry-wanted[data-registry='localhost:5055']");
  check("wants-a-login row", await wanted.count() === 1);
  check("wants-a-login names the image", (await wanted.innerText()).includes(IMAGE));
  await p.screenshot({ path: S + "/reg-wanted.png", fullPage: true });

  // Log in from that row: server fixed, a wrong password shows in the dialog
  await wanted.locator("button").click(); await p.waitForSelector("#registry-user");
  check("server prefilled", (await p.inputValue("#registry-server")) === "localhost:5055" && await p.locator("#registry-server").isDisabled());
  check("preset other", (await p.inputValue("#registry-preset")) === "");
  await p.fill("#registry-user", "reguser"); await p.fill("#registry-password", "nope");
  await p.click(".modal-footer button:has-text('Log in')"); await p.waitForSelector(".registry-form__error", { timeout: 10000 }).catch(() => {});
  const err = await p.locator(".registry-form__error").innerText().catch(() => "");
  check("wrong password: error in dialog", /incorrect username or password/.test(err), err);
  check("wrong password: no warnings in error", !/WARNING/.test(err), err);
  check("nothing stored", !readConfig().auths?.["localhost:5055"]);
  await p.fill("#registry-password", "regpass");
  await p.click(".modal-footer button:has-text('Log in')"); await p.waitForTimeout(1200);
  check("dialog closed", await p.locator("#registry-user").count() === 0);
  check("toast", (await p.innerText("body")).includes("Logged in"));
  const row = p.locator(".registry-row[data-registry='localhost:5055']");
  check("login listed", await row.count() === 1);
  check("login shows user", (await row.innerText()).includes("as reguser"), await row.innerText().catch(() => ""));
  check("marked as working", (await row.innerText()).includes("Login works"));
  check("wants-a-login row gone", await p.locator(".registry-wanted").count() === 0);
  check("config.json has the login", Boolean(readConfig().auths?.["localhost:5055"]?.auth));

  // Test against the registry's API (token auth)
  await p.reload(); await p.waitForSelector(".registry-row");
  await row.locator(".registry-test").click(); await p.waitForTimeout(1500);
  check("test: token registry works", (await row.locator(".registry-status").innerText()).includes("Login works"), await row.locator(".registry-status").innerText().catch(() => ""));

  // The update check now reads the private image with the login
  res = await agent(p, "checkImageUpdates");
  item = statusOf(res.report);
  check("check: private image read with the login", item?.status === "update" && !item?.needsLogin, item);

  // Another registry (Basic auth) from "Add login"
  await p.click("#registry-add"); await p.waitForSelector("#registry-preset");
  check("add: Docker Hub preselected", (await p.inputValue("#registry-preset")) === "docker.io");
  check("add: token hint for Docker Hub", (await p.innerText(".registry-form")).includes("Personal access tokens"));
  await p.selectOption("#registry-preset", "");
  await p.fill("#registry-server", "https://localhost:5056/");
  await p.fill("#registry-user", "reguser"); await p.fill("#registry-password", "regpass");
  await p.keyboard.press("Enter"); await p.waitForTimeout(1200);
  const basic = p.locator(".registry-row[data-registry='localhost:5056']");
  check("basic registry listed (address cleaned)", await basic.count() === 1);
  await basic.locator(".registry-test").click(); await p.waitForTimeout(1500);
  check("test: basic registry works", (await basic.innerText()).includes("Login works"));

  // A bad address is refused
  await p.click("#registry-add"); await p.waitForSelector("#registry-preset");
  await p.selectOption("#registry-preset", ""); await p.fill("#registry-server", "not a host");
  await p.fill("#registry-user", "x"); await p.fill("#registry-password", "y");
  await p.click(".modal-footer button:has-text('Log in')"); await p.waitForTimeout(800);
  check("bad address refused", (await p.locator(".registry-form__error").innerText().catch(() => "")).includes("isn't a registry address"));
  await p.click(".modal-footer button:has-text('Cancel')"); await p.waitForTimeout(400);

  // Docker Hub: stored under Docker's own key, shown as docker.io
  await p.click("#registry-add"); await p.waitForSelector("#registry-preset");
  await p.fill("#registry-user", "hubuser"); await p.fill("#registry-password", "token123");
  await p.click(".modal-footer button:has-text('Log in')"); await p.waitForTimeout(1200);
  check("docker hub listed as docker.io", await p.locator(".registry-row[data-registry='docker.io']").count() === 1);
  check("docker hub key in config.json", Boolean(readConfig().auths?.["https://index.docker.io/v1/"]));
  await p.screenshot({ path: S + "/reg-list.png", fullPage: true });

  // A login gone bad shows as failed
  const cfg = readConfig(); cfg.auths["localhost:5056"].auth = Buffer.from("reguser:changed").toString("base64");
  fs.writeFileSync(CONFIG, JSON.stringify(cfg));
  await basic.locator(".registry-test").click(); await p.waitForTimeout(1500);
  check("test: refused login shows failed", (await basic.locator(".registry-status").innerText()).includes("refused"), await basic.locator(".registry-status").innerText().catch(() => ""));

  // Log out, with a confirmation
  await basic.locator(".registry-logout").click(); await p.waitForTimeout(400);
  check("logout asks first", (await p.innerText(".modal [role=dialog], .modal")).includes("logs out of localhost:5056"));
  await p.click(".modal .modal-footer button:has-text('Log out')"); await p.waitForTimeout(1200);
  check("logged out", await p.locator(".registry-row[data-registry='localhost:5056']").count() === 0);
  check("removed from config.json", !readConfig().auths?.["localhost:5056"]);

  // Palette
  await p.keyboard.press("Control+k"); await p.waitForTimeout(400);
  await p.keyboard.type("registr"); await p.waitForTimeout(400);
  check("palette has Registries", (await p.innerText("body")).includes("Settings › Registries"));
  await p.keyboard.press("Escape");

  // German
  await p.evaluate(() => { localStorage.locale = "de"; }); await p.reload(); await p.waitForSelector(".registries-page"); await p.waitForTimeout(800);
  const de = await p.innerText(".registries-page");
  check("german strings", de.includes("Login hinzufügen") && de.includes("Wo die Logins liegen"), de.slice(0, 200));
  await p.screenshot({ path: S + "/reg-de.png", fullPage: true });
  await p.evaluate(() => { localStorage.locale = "en"; });

  // Phone
  const m = await login({ ...devices["iPhone 13"] }, "/settings/registries");
  await m.waitForSelector(".registry-row", { timeout: 15000 }).catch(() => {}); await m.waitForTimeout(800);
  const overflow = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check("phone: no sideways scroll", !overflow);
  await m.screenshot({ path: S + "/reg-phone.png", fullPage: true });

  // Clean up for other suites
  await agent(p, "registryLogout", "localhost:5055");
  await agent(p, "registryLogout", "docker.io");
  fs.rmSync(STACK, { recursive: true, force: true });

  check("no page errors", errors.length === 0, errors.slice(0, 3));
  await b.close();
  console.log(fails ? `${fails} FAILED` : "PASS all");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log("FAIL crashed", e.message); process.exit(1); });

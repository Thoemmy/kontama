// Settings: side nav + cards, save at once, moved pages, phone list
const { chromium, devices } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const BASE = "http://localhost:5001";
(async () => {
  const b = await chromium.launch(); const errors = [];
  const login = async (opts, url) => { const ctx = await b.newContext(opts); const p = await ctx.newPage();
    p.on("pageerror", e => errors.push(e.message));
    // Only Kontama's own errors: the templates page loads app logos from other sites, and some are gone
    p.on("console", m => m.type() === "error" && (m.location().url ?? "").startsWith(BASE) && errors.push(`${m.text()} ${m.location().url}`));
    await p.goto(BASE + url);
    await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
    return p; };
  const emit = (p, ...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.getSocket().emit(...a, r)), args);
  const getSettings = async (p) => (await emit(p, "getSettings")).data;

  const p = await login({ viewport: { width: 1440, height: 1000 } }, "/settings");
  await p.waitForURL(/\/settings\/general$/, { timeout: 10000 }).catch(() => {});
  check("/settings opens general on desktop", p.url().endsWith("/settings/general"), p.url());
  await p.waitForSelector(".settings-card"); await p.waitForTimeout(800);
  const nav = await p.locator(".settings__link").allInnerTexts();
  check("nav lists all pages", ["Users", "Sign-in & SSO", "Hosts & agents", "Git repositories", "Template catalogs", "Image updates", "Global .env", "General", "About"].every(x => nav.some(n => n.includes(x))), nav);
  const groups = await p.locator(".settings__group-title").allInnerTexts();
  check("nav groups", groups.join(",") === "Infrastructure,Security & compliance,Automation,System", groups);
  check("no My profile in the menu", await p.locator(".settings__link[href='/settings/account']").count() === 0);
  const system = await p.locator(".settings__group:last-child .settings__link").allInnerTexts();
  check("system group: general, users, sign-in, about", system.map(x => x.trim()).join("|") === "General|Users|Sign-in & SSO|About", system);
  check("general has no language or theme", await p.locator("#settings-language, .settings-theme").count() === 0);
  check("active page marked", (await p.locator(".settings__link[aria-current=page]").innerText()).includes("General"));
  check("breadcrumb has page", (await p.innerText(".topbar__crumbs")).includes("General"));
  check("rail has no Git item", await p.$(".rail a[href='/git']") === null);
  const edges = await p.evaluate(() => [ document.querySelector(".settings__content").getBoundingClientRect().right, document.querySelector(".settings").getBoundingClientRect().right ]);
  check("page uses the full width", Math.abs(edges[0] - edges[1]) < 2, edges);
  await p.screenshot({ path: S + "/set-general.png", fullPage: true });

  // switch saves at once
  const before = (await getSettings(p)).checkUpdate !== false;
  const sw = p.locator(".settings-card:has-text('Kontama updates') [role=switch]").first();
  await sw.click(); await p.waitForTimeout(800);
  check("switch toggled", (await sw.getAttribute("aria-checked")) === String(!before));
  check("saved toast", (await p.innerText("body")).includes("Saved"));
  check("saved on server", ((await getSettings(p)).checkUpdate !== false) === !before);
  check("beta disabled when off", before ? await p.locator(".settings-card:has-text('Kontama updates') [role=switch]").nth(1).isDisabled() : true);
  await sw.click(); await p.waitForTimeout(800);
  check("switched back", ((await getSettings(p)).checkUpdate !== false) === before);

  // theme radiogroup: on the profile page
  await p.click(".topbar__user-btn"); await p.click(".topbar__user .dropdown-item:has-text('My profile')");
  await p.waitForSelector(".settings-theme");
  check("user menu opens My profile", p.url().endsWith("/settings/account"), p.url());
  await p.click(".settings-theme [role=radio]:has-text('Light')"); await p.waitForTimeout(300);
  check("theme light", (await p.evaluate(() => document.body.className)).includes("light"));
  await p.click(".settings-theme [role=radio]:has-text('Dark')"); await p.waitForTimeout(300);
  check("theme dark", (await p.evaluate(() => document.body.className)).includes("dark"));

  // hostname: Save only when changed
  await p.click(".settings__link[href='/settings/general']"); await p.waitForSelector("#settings-hostname");
  const save = p.locator(".settings-inline-form button[type=submit]").first();
  check("hostname save off until changed", await save.isDisabled());
  await p.fill("#settings-hostname", "nas.example"); check("hostname save on", await save.isEnabled());
  await save.click(); await p.waitForTimeout(800);
  check("hostname saved", (await getSettings(p)).primaryHostname === "nas.example");
  await p.fill("#settings-hostname", ""); await save.click(); await p.waitForTimeout(800);
  check("hostname cleared", !(await getSettings(p)).primaryHostname);

  // Instance label: a coloured chip next to the logo, for every signed-in browser
  check("no chip without a name", await p.locator(".rail [data-testid=env-chip]").count() === 0);
  const other = await login({ viewport: { width: 1440, height: 900 } }, "/");
  await other.waitForSelector(".rail"); await other.waitForTimeout(800);
  const envSave = p.locator(".settings-card:has-text('Instance label') button[type=submit]");
  await p.fill("#settings-env-name", "Production"); await envSave.click(); await p.waitForTimeout(800);
  await p.click(".env-swatch[data-color=red]"); await p.waitForTimeout(800);
  const st = await getSettings(p);
  check("label saved", st.environmentName === "Production" && st.environmentColor === "red", st);
  check("red swatch checked", await p.getAttribute(".env-swatch[data-color=red]", "aria-checked") === "true");
  const chip = p.locator(".rail [data-testid=env-chip]");
  check("chip next to the logo", (await chip.innerText()).trim() === "Production" && (await chip.getAttribute("class")).includes("env-chip--red"));
  const chip2 = other.locator(".rail [data-testid=env-chip]");
  check("chip reaches other browsers", await chip2.count() === 1 && (await chip2.getAttribute("class")).includes("env-chip--red"));
  const bg = await chip.evaluate(e => getComputedStyle(e).backgroundColor);
  check("chip is red", bg === "rgb(229, 72, 77)", bg);
  await p.screenshot({ path: S + "/set-env-chip.png" });
  // folded rail: only a dot with the name as title
  await p.click(".rail__collapse"); await p.waitForTimeout(300);
  check("folded: dot with title", (await chip.getAttribute("class")).includes("env-chip--dot") && await chip.getAttribute("title") === "Production");
  await p.click(".rail__collapse"); await p.waitForTimeout(300);
  check("bad colour refused", !(await emit(p, "setSetting", "environmentColor", "pink")).ok);
  check("long name refused", !(await emit(p, "setSetting", "environmentName", "x".repeat(25))).ok);
  // signed out: nothing about the instance is sent
  const anon = await (await b.newContext()).newPage();
  await anon.goto(BASE + "/"); await anon.waitForSelector("#floatingInput");
  const info = await anon.evaluate(() => document.querySelector("#app")._vnode.component.proxy.info);
  check("signed out: no label sent", !info.environmentName, info);
  await anon.context().close();
  // empty name: no chip
  await p.fill("#settings-env-name", ""); await envSave.click(); await p.waitForTimeout(800);
  check("label cleared: no chip", await chip.count() === 0 && await chip2.count() === 0);
  await emit(p, "setSetting", "environmentColor", "grey");
  await other.context().close();

  // old routes
  // Only complete languages; a language chosen before that is gone falls back to English
  await p.goto(BASE + "/settings/account"); await p.waitForSelector("#settings-language", { timeout: 10000 });
  const langs = await p.$$eval("#settings-language option", o => o.map(x => x.value));
  check("languages: English and German", JSON.stringify(langs.sort()) === JSON.stringify([ "de", "en" ]), langs);
  await p.evaluate(() => localStorage.setItem("locale", "fr"));
  await p.reload(); await p.waitForSelector("#settings-language", { timeout: 10000 });
  check("a removed language falls back to English", await p.inputValue("#settings-language") === "en" && await p.getAttribute("html", "lang") === "en");
  await p.evaluate(() => localStorage.setItem("locale", "en"));
  await p.goto(BASE + "/settings/appearance"); await p.waitForTimeout(1000);
  check("appearance -> profile", p.url().endsWith("/settings/account"), p.url());
  await p.goto(BASE + "/git"); await p.waitForTimeout(1200);
  check("/git -> settings", p.url().endsWith("/settings/git"), p.url());
  check("git page embedded without h1", await p.locator(".git-page").isVisible() && await p.locator(".git-page__title").count() === 0);
  await p.screenshot({ path: S + "/set-git.png", fullPage: true });

  // pages render
  for (const [path, text, shot] of [["account", "Change password", "set-account"], ["security", "Disable auth", "set-security"], ["hosts", "This host", "set-hosts"], ["templates", "Add a catalog", "set-templates"], ["imageUpdates", "Check on its own", "set-images"], ["globalEnv", "global.env", "set-env"], ["about", "Frontend version", "set-about"]]) {
    // My profile is not in the menu on computers: open it by its address
    if (path === "account") await p.goto(BASE + "/settings/account");
    else await p.click(`.settings__link[href='/settings/${path}']`);
    await p.waitForTimeout(1200);
    check(`${path} renders`, (await p.innerText(".settings__content")).includes(text), (await p.innerText(".settings__content")).slice(0, 200));
    await p.screenshot({ path: `${S}/${shot}.png`, fullPage: true });
  }
  // The nav stays whole under the top bar while a long page scrolls
  await p.setViewportSize({ width: 1440, height: 600 }); await p.waitForTimeout(200);
  await p.mouse.move(900, 400); await p.mouse.wheel(0, 3000); await p.waitForTimeout(400);
  const navBox = await p.locator(".settings__nav").boundingBox();
  const barBottom = (await p.locator(".topbar").boundingBox()).y + (await p.locator(".topbar").boundingBox()).height;
  check("settings nav below the top bar and inside the window", navBox.y >= barBottom && navBox.y + navBox.height <= 600, [ navBox, barBottom ]);
  const titleBox = await p.locator(".settings__title").boundingBox();
  check("settings title stays above the nav", titleBox.y >= barBottom && titleBox.y + titleBox.height <= navBox.y, [ titleBox, navBox ]);
  check("settings nav scrolls on its own", await p.locator(".settings__nav").evaluate(n => n.scrollHeight > n.clientHeight && getComputedStyle(n).overflowY === "auto"));
  await p.setViewportSize({ width: 1440, height: 1000 });
  await p.click(".settings__link[href='/settings/templates']"); await p.waitForTimeout(1200);
  check("templates lists default", (await p.$$(".catalog-list__item")).length >= 1);

  // image updates: interval + switch save at once
  await p.click(".settings__link[href='/settings/imageUpdates']"); await p.waitForTimeout(1000);
  await p.click("[role=radio]:has-text('Every 12 hours')"); await p.waitForTimeout(800);
  check("interval saved", (await getSettings(p)).imageUpdateHours === 12);
  check("interval marked", (await p.getAttribute("[role=radio]:has-text('Every 12 hours')", "aria-checked")) === "true");
  await p.click("#image-update-check"); await p.waitForTimeout(800);
  check("auto check off", (await getSettings(p)).imageUpdateCheck === false);
  check("interval disabled", await p.locator("[role=radio]:has-text('Every hour')").isDisabled());
  await p.click("#image-update-check"); await p.waitForTimeout(500);
  await p.click("[role=radio]:has-text('Every 6 hours')"); await p.waitForTimeout(800);
  const back = await getSettings(p);
  check("back to defaults", back.imageUpdateCheck === true && back.imageUpdateHours === 6, back);
  await p.click("#image-update-now");
  await p.waitForFunction(() => /images, \d+ with an update/.test(document.querySelector(".settings__content")?.innerText ?? ""), null, { timeout: 60000 }).catch(() => {});
  check("check now reports", /images, \d+ with an update/.test(await p.innerText(".settings__content")), await p.innerText(".settings__content"));
  check("server refuses bad value", (await emit(p, "setSetting", "imageUpdateHours", 5)).ok === false);
  check("server refuses other keys", (await emit(p, "setSetting", "disableAuth", true)).ok === false);

  // templates page links here
  await p.goto(BASE + "/templates"); await p.waitForSelector(".templates-page__link", { timeout: 30000 });
  await p.click(".templates-page__link"); await p.waitForTimeout(1000);
  check("manage catalogs -> settings", p.url().endsWith("/settings/templates"));

  // palette
  await p.keyboard.press("Control+k"); await p.waitForTimeout(400); await p.keyboard.type("image updates");
  await p.keyboard.press("Enter"); await p.waitForTimeout(1000);
  check("palette opens image updates", p.url().endsWith("/settings/imageUpdates"), p.url());

  // German
  await p.evaluate(() => { localStorage.locale = "de"; }); await p.reload(); await p.waitForTimeout(1500);
  const de = await p.innerText(".settings");
  check("german", de.includes("Image-Updates") && de.includes("Selbst prüfen") && de.includes("Einstellungen"), de.slice(0, 300));
  await p.screenshot({ path: S + "/set-de.png", fullPage: true });
  await p.evaluate(() => { localStorage.locale = "en"; });

  // phone: list first, then page with back link
  const m = await login({ ...devices["iPhone 13"] }, "/settings");
  await m.waitForSelector(".settings__link"); await m.waitForTimeout(800);
  check("phone shows list", m.url().endsWith("/settings") && await m.locator(".settings__link").first().isVisible(), m.url());
  check("phone list keeps My profile", await m.locator(".settings__link[href='/settings/account']").count() === 1);
  await m.screenshot({ path: S + "/set-phone-list.png", fullPage: true });
  await m.click(".settings__link[href='/settings/general']"); await m.waitForTimeout(1000);
  check("phone page shown, list hidden", await m.locator(".settings-card").first().isVisible() && !(await m.locator(".settings__nav").isVisible()));
  await m.screenshot({ path: S + "/set-phone-general.png", fullPage: true });
  await m.click(".settings__back"); await m.waitForTimeout(800);
  check("phone back to list", m.url().endsWith("/settings"), m.url());
  await m.click(".settings__link[href='/settings/hosts']"); await m.waitForTimeout(1000);
  await m.screenshot({ path: S + "/set-phone-hosts.png", fullPage: true });

  check("no page errors", errors.length === 0, errors.join("|"));
  console.log(fails ? `${fails} FAILED` : "ALL PASS");
  await b.close();
})();

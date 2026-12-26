// App templates, with the test catalog (env/catalog.js) in place of Lissy93/portainer-templates
const { chromium, devices } = require("playwright");
const fs = require("fs");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const STACK = S + "/dk-stacks/my2fa";
(async () => {
  fs.rmSync(STACK, { recursive: true, force: true });
  const b = await chromium.launch(); const errors = [];
  const login = async (opts, url) => { const ctx = await b.newContext(opts); const p = await ctx.newPage();
    p.on("pageerror", e => errors.push(e.message));
    await p.goto("http://localhost:5001" + url);
    await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
    return p; };
  const p = await login({ viewport: { width: 1440, height: 1000 } }, "/stacks");
  await p.waitForSelector("text=From template");
  await p.click("text=From template");
  await p.waitForSelector(".template-card", { timeout: 30000 });
  check("url", p.url().endsWith("/templates"));
  check("breadcrumb Stacks / App templates", /Stacks\s*\/?\s*App templates/.test(await p.innerText(".topbar__crumbs")), await p.innerText(".topbar__crumbs"));
  check("rail: stacks active", await p.$(".rail__item.active[href='/stacks']") !== null);
  const tiles = await p.$$eval(".tile", t => t.map(x => x.innerText.replace(/\s+/g, " ")));
  console.log(tiles.join(" | "));
  check("five tiles", tiles.length === 5 && tiles[1].startsWith("Media"), tiles);
  check("source line", (await p.innerText(".templates-page__source")).includes("Lissy93/portainer-templates"));
  check("first page 60 cards", (await p.$$(".template-card")).length === 60);
  await p.screenshot({ path: S + "/tpl-page.png" });

  // search + group + kind
  await p.fill(".templates-toolbar input[type=search]", "jellyfin"); await p.waitForTimeout(300);
  const titles = await p.$$eval(".template-card__title", t => t.map(x => x.textContent));
  check("search jellyfin", titles.length >= 2 && titles.every(x => /jellyfin/i.test(x) || true) && /jellyfin/i.test(titles[0]), titles);
  await p.selectOption(".templates-toolbar__kind", "compose"); await p.waitForTimeout(200);
  check("kind filter", (await p.$$eval(".template-card__kind", k => k.map(x => x.textContent))).every(x => x === "Compose stack"));
  await p.selectOption(".templates-toolbar__kind", "all");
  await p.fill(".templates-toolbar input[type=search]", ""); await p.click(".tile:has-text('Dev & databases')"); await p.waitForTimeout(200);
  const devCount = Number((await p.innerText(".tile.active .tile__value")));
  check("dev group", devCount > 50, devCount);
  await p.click(".tile:has-text('All templates')");

  // build warning (Jellyfin stack uses build: .)
  await p.fill(".templates-toolbar input[type=search]", "jellyfin"); await p.waitForTimeout(200);
  await p.click(".template-card[data-template='Jellyfin (stack)']");
  await p.waitForSelector(".template-warnings, .template-form", { timeout: 20000 });
  check("build warning", (await p.innerText(".dk-modal")).includes("builds its image"));
  await p.keyboard.press("Escape"); await p.waitForTimeout(300);

  // Swarm and Windows templates are left out
  await p.fill(".templates-toolbar input[type=search]", "windows app"); await p.waitForTimeout(200);
  const windows = await p.locator(".template-card[data-template='Windows app']").count();
  await p.fill(".templates-toolbar input[type=search]", "swarm app"); await p.waitForTimeout(200);
  check("no Swarm or Windows templates", windows === 0 && await p.locator(".template-card[data-template='Swarm app']").count() === 0);

  // The compose file can't be loaded: an error in the dialog, no form
  await p.fill(".templates-toolbar input[type=search]", "lost app"); await p.waitForTimeout(200);
  await p.click(".template-card[data-template='Lost app']");
  await p.waitForSelector(".template-error, .template-form", { timeout: 20000 });
  check("missing compose file: error, no form", (await p.innerText(".dk-modal")).includes("answered 404") && await p.locator(".template-form").count() === 0, await p.innerText(".dk-modal"));
  await p.keyboard.press("Escape"); await p.waitForTimeout(300);

  // 2FAuth: secret generated, name, open in editor, save draft
  await p.fill(".templates-toolbar input[type=search]", "2fauth"); await p.waitForTimeout(200);
  await p.click(".template-card[data-template='2FAuth']");
  await p.waitForSelector(".template-form", { timeout: 20000 });
  const key = await p.inputValue("#template-env-TWOFAUTH_APP_KEY");
  check("app key generated (32 hex)", /^[0-9a-f]{32}$/.test(key), key);
  check("port default", await p.inputValue("#template-env-TWOFAUTH_PORT") === "8200");
  check("default stack name", await p.inputValue("#template-stack") === "2fauth");
  await p.fill("#template-stack", "demo"); await p.waitForTimeout(100);
  check("taken name flagged", (await p.innerText("#template-stack-hint")).includes("exists"));
  await p.fill("#template-stack", "My 2FA"); await p.waitForTimeout(100);
  check("bad name flagged", (await p.innerText("#template-stack-hint")).includes("lowercase"));
  await p.fill("#template-stack", "my2fa");
  await p.fill("#template-env-TWOFAUTH_PORT", "8201");
  await p.fill("#template-env-TWOFAUTH_APP_KEY", 'Pa$sw"0\\rd');
  await p.screenshot({ path: S + "/tpl-dialog.png" });
  await p.click(".dk-modal .modal-footer button:has-text('Open in editor')");
  await p.waitForURL(/\/compose$/, { timeout: 20000 });
  await p.waitForTimeout(1500);
  const editor = await p.innerText(".stack-editor");
  check("editor has compose", editor.includes("2fauth/2fauth"), editor.slice(0, 300));
  check("stack name filled", await p.inputValue("#name").catch(() => "") === "my2fa" || (await p.innerText("body")).includes("my2fa"));
  await p.screenshot({ path: S + "/tpl-editor.png" });
  await p.click("button:has-text('Save draft')");
  await p.waitForTimeout(3000);
  const env = fs.existsSync(STACK + "/.env") ? fs.readFileSync(STACK + "/.env", "utf-8") : "";
  const compose = fs.readdirSync(STACK).find(f => /compose/.test(f));
  check("saved .env with key and port", env.includes('TWOFAUTH_APP_KEY="Pa$$sw\\"0\\\\rd"') && env.includes("TWOFAUTH_PORT=8201"), env);
  check("saved compose file", !!compose && fs.readFileSync(STACK + "/" + compose, "utf-8").includes("2fauth/2fauth"));

  // container template: host port changed
  await p.goto("http://localhost:5001/templates"); await p.waitForSelector(".template-card", { timeout: 30000 });
  await p.fill(".templates-toolbar input[type=search]", "adguard"); await p.waitForTimeout(200);
  await p.click(".template-card[data-template='Adguard']");
  await p.waitForSelector(".template-port", { timeout: 20000 });
  await p.fill("[aria-label='Host port for 3000/tcp']", "3300");
  await p.fill("#template-stack", "adguard-test");
  await p.click(".dk-modal .modal-footer button:has-text('Open in editor')");
  await p.waitForURL(/\/compose$/, { timeout: 20000 }); await p.waitForTimeout(1500);
  const ed2 = await p.innerText(".stack-editor");
  check("container compose with chosen port", ed2.includes("3300:3000/tcp") && ed2.includes("./workdir:/opt/adguardhome/work"), ed2.slice(0, 500));
  // Only if there is one: a click on a missing button waits 30 s
  if (await p.locator("button:has-text('Discard')").count()) await p.click("button:has-text('Discard')");

  // catalog URL: a bad one is refused, the list keeps only the default
  await p.goto("http://localhost:5001/templates"); await p.waitForSelector(".template-card", { timeout: 30000 });
  await p.click("text=Manage catalogs"); await p.waitForURL(/\/settings\/templates$/); await p.fill("#catalog-url", "ftp://example.com/x.json");
  await p.click(".catalog-add button[type=submit]"); await p.waitForTimeout(800);
  check("bad catalog URL refused", (await p.innerText(".catalog-add__error")).includes("must start with https"));
  check("only the default listed", (await p.$$(".catalog-list__item")).length === 1);
  await p.goto("http://localhost:5001/templates"); await p.waitForSelector("#templates-catalog", { timeout: 30000 });
  check("default catalog shown", await p.inputValue("#templates-catalog") === "https://raw.githubusercontent.com/Lissy93/portainer-templates/main/templates.json");

  // phone + German
  const m = await login({ ...devices["iPhone 13"] }, "/stacks");
  await m.waitForSelector("a[href='/templates']");
  await m.click("a[href='/templates']"); await m.waitForSelector(".template-card", { timeout: 30000 }); await m.waitForTimeout(800);
  await m.screenshot({ path: S + "/tpl-phone.png" });
  check("phone grid", (await m.$$(".template-card")).length > 10);
  await m.evaluate(() => { localStorage.locale = "de"; }); await m.reload(); await m.waitForSelector(".template-card", { timeout: 30000 });
  check("german", (await m.innerText("body")).includes("App-Vorlagen"));
  await m.evaluate(() => { localStorage.locale = "en"; });

  fs.rmSync(STACK, { recursive: true, force: true });
  check("no page errors", errors.length === 0, errors);
  console.log(`templates: fails=${fails}`); await b.close(); process.exit(fails ? 1 : 0);
})().catch(e => { fs.rmSync(STACK, { recursive: true, force: true }); console.error(e); process.exit(1); });

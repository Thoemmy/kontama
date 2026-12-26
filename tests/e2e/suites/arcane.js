// Several catalogs (Portainer default + Arcane registry, both from the test files), switching, a broken one, full-width pages
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const STACK = S + "/dk-stacks/actual-test";
const DEFAULT = "https://raw.githubusercontent.com/Lissy93/portainer-templates/main/templates.json";
const ARCANE = "http://127.0.0.1:8060/registry.json";
const BROKEN = "http://127.0.0.1:8060/broken.json";
const MIRROR = S + "/arcane-registry";
const { writeRegistry } = require(S + "/arcane.js");
(async () => {
  fs.rmSync(STACK, { recursive: true, force: true });
  writeRegistry(MIRROR);
  fs.copyFileSync(MIRROR + "/registry.json", MIRROR + "/broken.json");
  const http = spawn("python3", [ "-I", "-m", "http.server", "8060", "--bind", "127.0.0.1", "--directory", MIRROR ], { stdio: "ignore" });
  await new Promise(r => setTimeout(r, 800));
  const b = await chromium.launch(); const errors = [];
  const ctx = await b.newContext({ viewport: { width: 1600, height: 1000 } }); const p = await ctx.newPage();
  p.on("pageerror", e => errors.push(e.message));
  await p.goto("http://localhost:5001/templates");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
  await p.waitForSelector(".template-card, .templates-error", { timeout: 30000 });
  const tileCount = async () => Number(await p.innerText(".tile.active .tile__value"));
  const waitCatalog = async (url) => {
    await p.waitForFunction(u => document.querySelector("#templates-catalog")?.value === u, url, { timeout: 30000 });
    await p.waitForSelector(".template-card, .templates-error", { timeout: 30000 }); await p.waitForTimeout(400);
  };
  const add = async (url) => {
    await p.click("text=Manage catalogs"); await p.waitForURL(/\/settings\/templates$/); await p.fill("#catalog-url", url);
    await p.click(".catalog-add button[type=submit]");
  };

  // A URL that returns a web page is refused and not added
  await add("http://127.0.0.1:8060/page.html");
  await p.waitForSelector(".catalog-add__error", { timeout: 20000 });
  check("web page refused", (await p.innerText(".catalog-add__error")).includes("web page, not JSON"), await p.innerText(".catalog-add__error"));
  check("not added", (await p.$$(".catalog-list__item")).length === 1);

  // Arcane registry: added, named from the registry, shown
  await p.fill("#catalog-url", ARCANE); await p.click(".catalog-add button[type=submit]");
  await p.waitForSelector(`.catalog-list__item[data-catalog='${ARCANE}']`, { timeout: 30000 });
  check("arcane named", (await p.innerText(`.catalog-list__item[data-catalog='${ARCANE}']`)).includes("Arcane Community Templates"));
  check("arcane shown", (await p.innerText(`.catalog-list__item[data-catalog='${ARCANE}']`)).includes("Shown"));
  await p.screenshot({ path: S + "/catalogs-dialog.png" });
  await p.goto("http://localhost:5001/templates");
  await waitCatalog(ARCANE);
  const arcaneCount = await tileCount();
  check("arcane templates listed", arcaneCount > 100 && arcaneCount < 300, arcaneCount);
  await p.screenshot({ path: S + "/catalogs-arcane.png" });

  // Template from it
  await p.fill(".templates-toolbar input[type=search]", "actual"); await p.waitForTimeout(300);
  await p.click(".template-card[data-template='Actual']");
  await p.waitForSelector(".template-form", { timeout: 20000 });
  check("APP_PORT from .env.example", await p.inputValue("#template-env-APP_PORT") === "5006");
  check("BASE_PATH is the stack folder", await p.inputValue("#template-env-BASE_PATH") === ".");
  check("no repo-file warning", !(await p.innerText(".dk-modal")).includes("files next to"));
  await p.fill("#template-stack", "actual-test"); await p.fill("#template-env-APP_PORT", "5106");
  await p.click(".dk-modal .modal-footer button:has-text('Open in editor')");
  await p.waitForURL(/\/compose$/, { timeout: 20000 }); await p.waitForTimeout(1500);
  check("editor has compose", (await p.innerText(".stack-editor")).includes("actualbudget/actual-server"));
  await p.click("button:has-text('Save draft')"); await p.waitForTimeout(3000);
  const env = fs.existsSync(STACK + "/.env") ? fs.readFileSync(STACK + "/.env", "utf-8") : "";
  check("saved .env", env.includes("APP_PORT=5106") && env.includes("BASE_PATH=."), env);

  // Switch with the picker, and back; the choice is kept on reload
  await p.goto("http://localhost:5001/templates"); await waitCatalog(ARCANE);
  check("arcane still shown after reload", true);
  await p.selectOption("#templates-catalog", DEFAULT); await waitCatalog(DEFAULT);
  const defCount = await tileCount();
  // The test catalog (env/catalog.js): more than one page, fewer than the Arcane one
  check("switched to default", defCount > 60 && defCount < 100, defCount);
  await p.selectOption("#templates-catalog", ARCANE); await waitCatalog(ARCANE);
  check("switched back to arcane", await tileCount() === arcaneCount);

  // A catalog that breaks later: error, and the picker gets you out
  await add(BROKEN); await p.waitForSelector(`.catalog-list__item[data-catalog='${BROKEN}']`, { timeout: 30000 });
  await p.goto("http://localhost:5001/templates"); await waitCatalog(BROKEN);
  fs.writeFileSync(MIRROR + "/broken.json", "<!DOCTYPE html><html>gone</html>");
  await p.click("button[aria-label='Load the catalog again']");
  await p.waitForTimeout(2500);
  check("broken: error shown", (await p.innerText("body")).includes("web page, not JSON"));
  await p.selectOption("#templates-catalog", ARCANE); await waitCatalog(ARCANE);
  check("picker leaves the broken one", await tileCount() === arcaneCount);

  // Remove both added catalogs; removing the shown one goes to the default
  await p.click("text=Manage catalogs"); await p.waitForURL(/\/settings\/templates$/); await p.waitForSelector(".catalog-list__item");
  await p.click(`.catalog-list__item[data-catalog='${BROKEN}'] button[aria-label^='Remove']`); await p.waitForTimeout(500);
  await p.click(`.catalog-list__item[data-catalog='${ARCANE}'] button[aria-label^='Remove']`); await p.waitForTimeout(500);
  check("only default left", (await p.$$(".catalog-list__item")).length === 1);
  check("default can't be removed", (await p.$$(".catalog-list__item button[aria-label^='Remove']")).length === 0);
  await p.goto("http://localhost:5001/templates"); await waitCatalog(DEFAULT);
  check("default shown again", await tileCount() === defCount);

  // German
  await p.evaluate(() => { localStorage.locale = "de"; }); await p.reload(); await waitCatalog(DEFAULT);
  check("german", (await p.innerText(".templates-page__source")).includes("Kataloge verwalten"));
  await p.evaluate(() => { localStorage.locale = "en"; });

  // Full width: dashboard grid fills the content area
  await p.goto("http://localhost:5001/"); await p.waitForSelector(".home__kpis", { timeout: 20000 }); await p.waitForTimeout(800);
  // The page body minus its padding, whatever the sidebar takes
  const [w, room] = await p.evaluate(() => { const body = document.querySelector(".page__body"); const pad = parseFloat(getComputedStyle(body).paddingLeft) + parseFloat(getComputedStyle(body).paddingRight); return [ document.querySelector(".home").getBoundingClientRect().width, body.getBoundingClientRect().width - pad ]; });
  check("dashboard uses the width", w > 1200 && Math.abs(w - room) < 2, [ w, room ]);

  fs.rmSync(STACK, { recursive: true, force: true });
  fs.rmSync(MIRROR + "/broken.json", { force: true });
  check("no page errors", errors.length === 0, errors);
  http.kill(); await b.close(); console.log(`arcane: fails=${fails}`); process.exit(fails ? 1 : 0);
})().catch(e => { fs.rmSync(STACK, { recursive: true, force: true }); console.error(e); process.exit(1); });

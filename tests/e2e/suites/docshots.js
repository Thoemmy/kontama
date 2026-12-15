// Screenshots for the user documentation (docs/img), taken from the test data.
// Not part of a full run: bash tests/e2e/run.sh docshots
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const PW = "Sh0tsPassw0rd!x";
const BASE = "http://localhost:5001";
const OUT = path.join(process.env.E2E_REPO, "docs", "img");
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch();
  // Light theme, one size for every picture
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const p = await ctx.newPage();
  const root = "document.querySelector('#app')._vnode.component.proxy";
  const agent = (...x) => p.evaluate(([r, x]) => new Promise(res => eval(r).emitAgent("", ...x, res)), [ root, x ]);

  /**
   * Take one picture
   * @param name File name without .png
   * @param url Page, or null to stay
   * @param opts wait: selector to wait for; before: async step; locator: only this part
   */
  const shot = async (name, url, opts = {}) => {
    try {
      if (url) await p.goto(BASE + url);
      if (opts.wait) await p.waitForSelector(opts.wait, { timeout: 15000 });
      if (opts.before) await opts.before();
      await sleep(opts.settle ?? 1200);
      const file = path.join(OUT, name + ".png");
      if (opts.locator) await p.locator(opts.locator).first().screenshot({ path: file });
      else await p.screenshot({ path: file });
      check(name, fs.statSync(file).size > 5000);
    } catch (e) {
      check(name, false, e.message.split("\n")[0]);
    }
    await p.keyboard.press("Escape").catch(() => undefined);
  };

  await p.goto(BASE + "/stacks");
  await shot("sign-in", null, { wait: "#floatingInput" });
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", PW); await p.click("button[type=submit]");
  await p.waitForSelector(".rail__item", { timeout: 15000 });

  // Some findings for the security pages
  await agent("setScanSetting", "enabled", true);
  await agent("scanImages", "all");
  // A backup, so the volume and backup pages have something to show
  const backup = await agent("backupVolume", "old-wiki_data");
  check("backup for the pictures", !!backup?.ok, backup);
  await sleep(4000);

  await shot("dashboard", "/", { settle: 2500 });
  await shot("stacks", "/stacks", { settle: 2000 });
  await shot("stack", "/compose/nextcloud", { wait: ".stack-toolbar", settle: 2500 });
  await shot("stack-logs", "/compose/nextcloud", { wait: ".stack-toolbar", before: async () => { await p.click("[role=tab] >> text=Logs"); }, settle: 3000 });
  await shot("palette", "/stacks", { wait: ".rail__item", before: async () => { await p.keyboard.press("Control+k"); await p.keyboard.type("back"); } });
  await shot("images", "/images", { settle: 2500 });
  const imageId = await p.evaluate(() => document.querySelector("a[href^='/images/sha256']")?.getAttribute("href"));
  if (imageId) await shot("image", imageId, { settle: 2500 });
  await shot("volumes", "/volumes", { settle: 2000 });
  await shot("volume", "/volumes/old-wiki_data", { settle: 2000 });
  await shot("backups", "/backups", { settle: 2000 });
  await shot("networks", "/networks", { settle: 2000 });
  await shot("security", "/security", { settle: 2500 });
  await shot("templates", "/templates", { settle: 2000 });
  await shot("logs-activity", "/logs/activity", { settle: 2000 });
  await shot("logs-audit", "/logs/audit", { settle: 2000 });

  // Settings
  await shot("settings-hosts", "/settings/hosts", { wait: ".hosts__row" });
  await shot("install-agent", "/settings/hosts", { wait: ".hosts__install", before: async () => {
    await p.click(".hosts__install");
    await p.fill("#agent-install-name", "Edge Box");
    await p.click(".modal-footer button:has-text('Create join token')");
    await p.waitForSelector("#agent-compose", { timeout: 8000 });
    // No real token or test address in the picture
    await p.evaluate(() => {
      const pre = document.querySelector("#agent-compose");
      pre.textContent = pre.textContent.replace(/kj_\S+/, "kj_…").replace(/http:\/\/localhost:5001/, "https://kontama.example.com");
    });
  } });
  // The token is real: let it go unused
  for (const name of [ "users", "security", "git", "jobs", "registries", "scans", "signatures", "enforcement", "imageUpdates" ]) {
    await shot("settings-" + name.replace(/[A-Z]/g, c => "-" + c.toLowerCase()), "/settings/" + name, { settle: 1500 });
  }

  // The editor, with the stack list folded away (remembered per browser, so in its own context)
  const ed = await (await b.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" })).newPage();
  await ed.goto(BASE + "/compose/demo");
  await ed.fill("#floatingInput", "admin"); await ed.fill("#floatingPassword", PW); await ed.click("button[type=submit]");
  await ed.waitForSelector(".stack-toolbar", { timeout: 15000 });
  await ed.click(".sidebar__fold").catch(() => undefined);
  await ed.click(".stack-toolbar >> text=Edit");
  await sleep(1500);
  await ed.screenshot({ path: path.join(OUT, "editor.png") });
  check("editor", fs.statSync(path.join(OUT, "editor.png")).size > 5000);

  // On a phone
  const phone = await (await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: "light" })).newPage();
  await phone.goto(BASE + "/stacks");
  await phone.fill("#floatingInput", "admin"); await phone.fill("#floatingPassword", PW); await phone.click("button[type=submit]");
  await sleep(3000);
  await phone.screenshot({ path: path.join(OUT, "phone.png") });
  check("phone", fs.statSync(path.join(OUT, "phone.png")).size > 5000);

  // Dark theme, once
  const dark = await (await b.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" })).newPage();
  await dark.goto(BASE + "/stacks");
  await dark.fill("#floatingInput", "admin"); await dark.fill("#floatingPassword", PW); await dark.click("button[type=submit]");
  await dark.waitForSelector(".rail__item", { timeout: 15000 });
  await dark.goto(BASE + "/"); await sleep(2500);
  await dark.screenshot({ path: path.join(OUT, "dashboard-dark.png") });
  check("dashboard-dark", fs.statSync(path.join(OUT, "dashboard-dark.png")).size > 5000);

  await agent("setScanSetting", "enabled", false);
  await b.close();
  console.log(fails ? `${fails} failed` : "all passed");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log("FAIL crashed: " + e.stack); process.exit(1); });

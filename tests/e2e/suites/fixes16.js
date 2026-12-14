// The three bugs found after PR 16: restore toast, stack page follows host changes, named volumes in Files
const { chromium } = require("playwright");
const fs = require("fs");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const FILE = S + "/dk-stacks/demo/compose.yaml";
const original = fs.readFileSync(FILE, "utf-8");
const withCache = original.trimEnd() + `
  cache:
    image: redis:alpine
    volumes:
      - data:/data
      - old-wiki_data:/old:ro
volumes:
  data: {}
  old-wiki_data:
    external: true
`;
(async () => {
  const b = await chromium.launch(); const errors = [];
  const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
  const p = await ctx.newPage();
  p.on("pageerror", e => errors.push(e.message));
  p.on("console", m => m.type() === "error" && errors.push(m.text()));
  await p.goto("http://localhost:5001/volumes");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
  await p.waitForSelector(".volumes-table tbody tr");

  // 1. restore toast
  await p.locator("tr", { hasText: "old-wiki_data" }).locator(".volumes-table__backups").click();
  await p.waitForSelector(".volume-backups__panel"); await p.waitForTimeout(800);
  // A fresh run has no backups yet: make one to restore
  if (await p.$$eval(".volume-backup", x => x.length) === 0) {
    await p.click(".volume-backups__panel button:has-text('Back up now')");
  }
  await p.waitForSelector(".volume-backup", { timeout: 20000 }); await p.waitForTimeout(300);
  await p.click(".volume-backup >> nth=0 >> button:has-text('Restore')");
  await p.click(".volume-backup >> nth=0 >> .btn-danger:has-text('Restore')");
  // A long task: its result goes to the notification centre, not a toast
  await p.waitForFunction(() => JSON.parse(localStorage.getItem("kontama.tasks") || "[]")[0]?.kind === "restore", null, { timeout: 10000 }).catch(() => {});
  const toast = await p.evaluate(() => JSON.parse(localStorage.getItem("kontama.tasks") || "[]")[0]?.result ?? "");
  check("restore result has text", toast.includes("Restored old-wiki_data from the backup of"), toast);
  // clean up the safety backup
  await p.click(".volume-backup >> nth=0 >> button[aria-label='Delete backup']"); await p.click(".dk-modal .modal-footer .btn-danger"); await p.waitForTimeout(800);

  // 2. viewing: the page follows a change on the host
  await p.goto("http://localhost:5001/compose/demo");
  await p.waitForSelector("text=web"); await p.waitForTimeout(1500);
  const servicesBefore = await p.innerText("#stack-panel-overview");
  check("no cache before", !servicesBefore.includes("cache"));
  fs.writeFileSync(FILE, withCache);
  await p.waitForFunction(() => document.querySelector("#stack-panel-overview")?.innerText.includes("cache"), null, { timeout: 15000 }).catch(() => {});
  check("cache appears without reload", (await p.innerText("#stack-panel-overview")).includes("cache"));
  check("toolbar still there", await p.$("button:has-text('Edit')") !== null);

  // 3. Files tab: named volumes
  await p.click("[role=tab]:has-text('Storage')"); await p.waitForSelector("#stack-volumes-title", { timeout: 8000 }).catch(() => {});
  await p.waitForTimeout(500);
  const vols = await p.$$eval(".stack-volume", r => r.map(x => x.innerText.replace(/\s+/g, " ")));
  console.log(vols.join("\n"));
  check("two volumes", vols.length === 2, vols);
  check("new volume waits for deploy", vols.some(v => v.includes("demo_data") && v.includes("cache → /data") && v.includes("created on the next deploy")), vols);
  check("external volume with size and backups", vols.some(v => v.includes("old-wiki_data") && v.includes("external") && v.includes("ro") && /backup/.test(v)), vols);
  await p.screenshot({ path: S + "/fix-files.png" });
  await p.click(".stack-volume[data-volume='old-wiki_data'] .stack-volume__name");
  await p.waitForSelector(".volume-facts", { timeout: 10000 }).catch(() => {});
  check("link opens the volume page", /\/volumes\/old-wiki_data$/.test(p.url()), p.url());

  // Files tab follows changes too
  await p.goto("http://localhost:5001/compose/demo"); await p.waitForSelector("text=web");
  await p.click("[role=tab]:has-text('Storage')"); await p.waitForSelector("#stack-volumes-title");
  fs.writeFileSync(FILE, original);
  await p.waitForFunction(() => !document.querySelector("#stack-volumes-title"), null, { timeout: 15000 }).catch(() => {});
  check("files tab follows the host", await p.$("#stack-volumes-title") === null);

  // 4. editing: a notice, edits kept
  await p.click("[role=tab]:has-text('Overview')");
  await p.click("button:has-text('Edit')"); await p.waitForTimeout(800);
  fs.writeFileSync(FILE, withCache);
  await p.waitForSelector(".host-changed", { timeout: 15000 }).catch(() => {});
  check("notice while editing", await p.$(".host-changed") !== null);
  await p.screenshot({ path: S + "/fix-editing.png" });
  check("edits kept (no cache in editor)", !(await p.innerText(".stack-editor")).includes("cache"));
  await p.click(".host-changed button:has-text('Load new version')"); await p.waitForTimeout(1500);
  check("new version loaded", (await p.innerText("body")).includes("cache") && await p.$(".host-changed") === null);
  // own save: no notice
  await p.click("button:has-text('Edit')"); await p.waitForTimeout(800);
  await p.click("button:has-text('Save draft')"); await p.waitForTimeout(12000);
  check("own save: no notice", await p.$(".host-changed") === null);

  fs.writeFileSync(FILE, original);
  check("no page errors", errors.length === 0, errors);
  console.log(`fixes16: fails=${fails}`); await b.close(); process.exit(fails ? 1 : 0);
})().catch(e => { fs.writeFileSync(FILE, original); console.error(e); process.exit(1); });

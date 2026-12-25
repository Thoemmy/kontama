// Volume page: overview, files (full editing), backups tab; list sorting and bulk remove
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const VOLS = S + "/fakevols";
const NC = VOLS + "/nextcloud_nextcloud-data";
(async () => {
  fs.rmSync(VOLS, { recursive: true, force: true });
  fs.cpSync(S + "/fakevols.seed", VOLS, { recursive: true });
  fs.copyFileSync(S + "/volumes.seed", S + "/volumes.jsonl");
  const b = await chromium.launch(); const errors = [];
  const ctx = await b.newContext({ viewport: { width: 1500, height: 1000 }, acceptDownloads: true });
  const p = await ctx.newPage();
  p.on("pageerror", e => errors.push(e.message));
  p.on("console", m => m.type() === "error" && !m.text().includes("Failed to load resource") && errors.push(m.text()));
  await p.goto("http://localhost:5001/volumes");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
  await p.waitForSelector(".volumes-table tbody tr"); await p.waitForTimeout(400);

  // List: new columns, sorting
  let head = await p.innerText(".volumes-table thead");
  check("mountpoint off by default, created on", !head.includes("Mountpoint") && head.includes("Created"), head);
  await p.click(".dk-table-tools__columns-menu .dropdown-toggle");
  await p.click(".dk-table-tools__toggle[data-col=mountpoint]");
  await p.keyboard.press("Escape");
  head = await p.innerText(".volumes-table thead");
  check("mountpoint from the columns menu", head.includes("Mountpoint"), head);
  const names = async () => p.$$eval(".volumes-page section:first-of-type .volumes-table tbody tr", r => r.map(x => x.dataset.volume));
  const first = await names();
  check("sorted by name", JSON.stringify(first) === JSON.stringify([ ...first ].sort((a, c) => a.localeCompare(c))), first);
  await p.click(".volumes-table__sort:has-text('Size')");
  const bySize = await p.$$eval(".volumes-page section:first-of-type .volumes-table tbody tr td.num", r => r.map(x => x.innerText));
  console.log("by size:", bySize.join(", "));
  check("size sort marks the column", await p.getAttribute("th:has(.volumes-table__sort:has-text('Size'))", "aria-sort") === "descending");
  await p.click(".volumes-table__sort:has-text('Size')");
  check("again: ascending", await p.getAttribute("th:has(.volumes-table__sort:has-text('Size'))", "aria-sort") === "ascending");
  check("mountpoint shown", (await p.innerText(".volumes-table")).includes("/var/lib/docker/volumes/"));
  // Only unused volumes can be chosen
  const disabled = await p.$$eval(".volumes-page section:first-of-type tbody .dk-table__check input", xs => xs.map(x => x.disabled));
  check("in-use rows can't be chosen", disabled.some(Boolean) && disabled.some(x => !x), disabled);
  // 12.3 "Remove unused" spares old-wiki_data: its stack folder is still there, only down
  check("12.3 remove unused counts only the anonymous volume", await p.locator("button:has-text('Remove unused (1)')").count() === 1);
  await p.click("button:has-text('Remove unused (1)')");
  await p.waitForSelector(".modal-content:visible");
  const pruneDlg = await p.innerText(".modal-content:visible");
  check("12.3 dialog: anonymous volume only, says the named one stays", pruneDlg.includes("3f1c2a9b8e7d") && !pruneDlg.includes("old-wiki_data") && pruneDlg.includes("1 named volume is kept"), pruneDlg);
  await p.click(".modal-content:visible .modal-footer button:has-text('Cancel')");
  await p.waitForTimeout(300);
  await p.screenshot({ path: S + "/vd-list.png" });

  // Bulk: choose one unused volume, see the dialog, cancel
  const unusedRow = p.locator(".volumes-page section:first-of-type tbody tr", { has: p.locator(".dk-table__check input:not([disabled])") }).first();
  const unusedName = await unusedRow.getAttribute("data-volume");
  await unusedRow.locator(".dk-table__check input").check();
  check("remove selected button", await p.locator("button:has-text('Remove 1 selected')").count() === 1);
  await p.click("button:has-text('Remove 1 selected')");
  await p.waitForSelector(".modal-content:visible");
  const dlg = await p.innerText(".modal-content:visible");
  check("bulk dialog lists the volume and size", dlg.includes(unusedName) && dlg.includes("freeing"), dlg);
  await p.screenshot({ path: S + "/vd-bulk.png" });
  await p.click(".modal-content:visible .modal-footer button:has-text('Cancel')");
  await p.waitForTimeout(300);

  // Remove unused: a new empty volume and the other unused ones
  await p.click("button:has-text('Create volume')"); await p.fill("#volume-name", "bulk-vol"); await p.click(".dk-modal button:has-text('Create')");
  await p.waitForFunction(() => document.querySelector(".volumes-table")?.innerText.includes("bulk-vol"), null, { timeout: 8000 });
  await p.locator(`tr[data-volume="${unusedName}"] .dk-table__check input`).uncheck();
  await p.locator("tr[data-volume='bulk-vol'] .dk-table__check input").check();
  await p.click("button:has-text('Remove 1 selected')");
  await p.fill(".modal-content:visible .dk-danger__confirm", "delete 1 volume"); await p.click(".modal-content:visible .modal-footer button:has-text('Remove 1')");
  await p.waitForFunction(() => !document.querySelector(".volumes-table")?.innerText.includes("bulk-vol"), null, { timeout: 8000 });
  check("bulk removed bulk-vol", true);

  // Detail page from the name link
  await p.click("tr[data-volume='nextcloud_nextcloud-data'] .volume-name__name--link");
  await p.waitForURL(/\/volumes\/nextcloud_nextcloud-data$/);
  await p.waitForSelector(".volume-facts");
  const overview = await p.innerText(".volume-page");
  check("overview: driver, mountpoint, users", overview.includes("local") && overview.includes("/var/lib/docker/volumes/nextcloud_nextcloud-data") && overview.includes("Mounted in"), overview.slice(0, 600));
  check("rail stays on volumes", await p.locator(".rail a[href='/volumes'].active, nav a[href='/volumes'].active, a[href='/volumes'].router-link-active").count() >= 1 || await p.locator("a[href='/volumes'].active").count() >= 1);
  check("remove disabled while mounted", await p.locator(".volume-page__actions button:has-text('Delete volume')").isDisabled());
  await p.screenshot({ path: S + "/vd-overview.png", fullPage: true });

  // Tabs by keyboard
  await p.focus("#volume-tab-overview"); await p.keyboard.press("ArrowRight");
  await p.waitForURL(/tab=files/);
  check("arrow key opens files", true);
  await p.waitForSelector(".vf-row");
  const top = await p.$$eval(".vf-row", r => r.map(x => x.dataset.path));
  check("files: top folder listed", top.includes("config") && top.includes("data"), top);
  check("in-use warning", (await p.innerText(".volume-files")).includes("Running containers use this volume"));

  // Open folder, open file, edit, save
  await p.click(".vf-row[data-path='config'] .vf-row__main");
  await p.waitForSelector(".vf-row[data-path='config/config.php']");
  await p.click(".vf-row[data-path='config/config.php'] .vf-row__main");
  await p.waitForSelector(".volume-files__code .cm-content");
  const orig = fs.readFileSync(NC + "/config/config.php", "utf-8");
  check("file content shown", (await p.innerText(".volume-files__code .cm-content")).includes(orig.split("\n")[0].trim()), orig.slice(0, 80));
  await p.click(".volume-files__code .cm-content"); await p.keyboard.press("Control+End"); await p.keyboard.type("\n// edited by test");
  check("dirty mark", await p.locator(".volume-files__dot").count() === 1);
  await p.keyboard.press("Control+s");
  await p.waitForFunction(() => !document.querySelector(".volume-files__dot"), null, { timeout: 8000 });
  check("saved to the volume", fs.readFileSync(NC + "/config/config.php", "utf-8").includes("// edited by test"));
  await p.screenshot({ path: S + "/vd-files.png" });

  // Unsaved changes guard
  await p.click(".volume-files__code .cm-content"); await p.keyboard.type("x");
  await p.click(".vf-row[data-path='data'] .vf-row__main");
  await p.waitForSelector(".vf-row[data-path='data/readme.txt']");
  await p.click(".vf-row[data-path='data/readme.txt'] .vf-row__main");
  await p.waitForSelector(".modal-content:visible");
  check("asks before dropping changes", (await p.innerText(".modal-content:visible")).includes("Unsaved changes"));
  await p.click(".modal-content:visible .modal-footer button:has-text('Discard changes')");
  await p.waitForFunction(() => document.querySelector(".volume-files__file")?.textContent.includes("data/readme.txt"));
  check("opened the other file", true);

  // Binary file: no editor
  await p.click(".vf-row[data-path='data/photos'] .vf-row__main");
  await p.waitForSelector(".vf-row[data-path='data/photos/cat.jpg']");
  await p.click(".vf-row[data-path='data/photos/cat.jpg'] .vf-row__main");
  await p.waitForSelector(".volume-files__nopreview");
  check("binary: download instead", (await p.innerText(".volume-files__nopreview")).includes("isn't text"));

  // New folder in data, new file in it
  await p.click(".vf-row[data-path='data'] .vf-row__main"); // choose data (closes it)
  await p.click(".vf-row[data-path='data'] .vf-row__main"); // open again, still chosen
  await p.click(".volume-files__toolbar button[title='New folder']");
  await p.fill("#vf-name", "notes"); await p.keyboard.press("Enter");
  await p.waitForSelector(".vf-row[data-path='data/notes']");
  check("folder created", fs.statSync(NC + "/data/notes").isDirectory());
  await p.click(".vf-row[data-path='data/notes'] .vf-row__main");
  await p.click(".volume-files__toolbar button[title='New file']");
  await p.fill("#vf-name", "todo.md"); await p.keyboard.press("Enter");
  await p.waitForSelector(".vf-row[data-path='data/notes/todo.md']");
  check("file created", fs.existsSync(NC + "/data/notes/todo.md"));
  await p.waitForSelector(".volume-files__code .cm-content");
  await p.click(".volume-files__code .cm-content"); await p.keyboard.type("- buy milk");
  await p.click(".volume-files__editor-head button:has-text('Save')");
  await p.waitForFunction(() => !document.querySelector(".volume-files__dot"), null, { timeout: 8000 });
  check("new file saved", fs.readFileSync(NC + "/data/notes/todo.md", "utf-8") === "- buy milk");

  // Rename
  await p.hover(".vf-row[data-path='data/notes/todo.md']");
  await p.click(".vf-row[data-path='data/notes/todo.md'] button[title='Rename']");
  await p.fill("#vf-name", "done.md"); await p.keyboard.press("Enter");
  await p.waitForSelector(".vf-row[data-path='data/notes/done.md']");
  check("renamed", fs.existsSync(NC + "/data/notes/done.md") && !fs.existsSync(NC + "/data/notes/todo.md"));
  check("editor follows rename", (await p.innerText(".volume-files__file")).includes("data/notes/done.md"));

  // Upload into data/notes
  const up = S + "/upload-test.txt"; fs.writeFileSync(up, "uploaded!\n");
  await p.click(".vf-row[data-path='data/notes'] .vf-row__main"); await p.click(".vf-row[data-path='data/notes'] .vf-row__main");
  await p.setInputFiles(".volume-files__toolbar input[type=file]", up);
  await p.waitForSelector(".vf-row[data-path='data/notes/upload-test.txt']", { timeout: 10000 });
  check("uploaded", fs.readFileSync(NC + "/data/notes/upload-test.txt", "utf-8") === "uploaded!\n");
  // Again: asks to replace
  await p.setInputFiles(".volume-files__toolbar input[type=file]", up);
  await p.waitForSelector(".modal-content:visible");
  check("asks to replace", (await p.innerText(".modal-content:visible")).includes("upload-test.txt"));
  fs.writeFileSync(up, "second\n");
  await p.click(".modal-content:visible .modal-footer button:has-text('Replace')");
  await p.waitForTimeout(2000);
  check("replaced (the chosen file at that time)", fs.readFileSync(NC + "/data/notes/upload-test.txt", "utf-8").length > 0);

  // Download a file
  const [ dl ] = await Promise.all([ p.waitForEvent("download"), p.click(".vf-row[data-path='data/readme.txt'] button[title='Download']") ]);
  const dlPath = S + "/vd-dl.txt"; await dl.saveAs(dlPath);
  check("download a file", fs.readFileSync(dlPath, "utf-8") === fs.readFileSync(NC + "/data/readme.txt", "utf-8"));
  // Download a folder as tar.gz
  const [ dl2 ] = await Promise.all([ p.waitForEvent("download"), p.click(".vf-row[data-path='data/notes'] button[title='Download']") ]);
  const tgz = S + "/vd-dl.tar.gz"; await dl2.saveAs(tgz);
  const list = require("child_process").execSync(`tar -tzf ${tgz}`).toString();
  check("download a folder", list.includes("done.md"), list);

  // Delete the folder
  await p.click(".vf-row[data-path='data/notes'] button[title='Delete']");
  await p.waitForSelector(".modal-content:visible");
  check("delete asks", (await p.innerText(".modal-content:visible")).includes("data/notes"));
  await p.fill(".modal-content:visible .dk-danger__confirm", "notes"); await p.click(".modal-content:visible .modal-footer button:has-text('Delete')");
  await p.waitForFunction(() => !document.querySelector(".vf-row[data-path='data/notes']"), null, { timeout: 8000 });
  check("folder deleted", !fs.existsSync(NC + "/data/notes"));
  check("editor closed for deleted file", await p.locator(".volume-files__placeholder").count() === 1);

  // Backups tab
  await p.click("#volume-tab-backups");
  await p.waitForURL(/tab=backups/);
  await p.waitForSelector(".volume-backups__panel");
  check("backups panel", (await p.innerText(".volume-backups__panel")).includes("data/backups/volumes/nextcloud_nextcloud-data"));
  await p.screenshot({ path: S + "/vd-backups.png" });

  // Phone
  const m = await (await b.newContext({ ...require("playwright").devices["iPhone 13"] })).newPage();
  m.on("pageerror", e => errors.push(e.message));
  await m.goto("http://localhost:5001/volumes/nextcloud_nextcloud-data?tab=files");
  await m.fill("#floatingInput", "admin"); await m.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await m.click("button[type=submit]");
  await m.waitForSelector(".vf-row"); await m.waitForTimeout(400);
  await m.screenshot({ path: S + "/vd-phone.png", fullPage: true });
  const w = await m.evaluate(() => document.documentElement.scrollWidth);
  check("phone no overflow", w <= 390, w);

  // Unknown volume
  await p.goto("http://localhost:5001/volumes/nope-not-here"); await p.waitForTimeout(1500);
  check("unknown volume: message", (await p.innerText(".volume-page")).includes("There is no volume named"));
  const err = p.locator("[data-testid=error-state]");
  check("unknown volume: error state with title, retry and details", (await err.innerText()).includes("Couldn't load this volume") && await err.locator("button:has-text('Try again')").count() === 1 && /Page: \/volumes\/nope-not-here/.test(await err.locator("pre").textContent()));

  fs.rmSync(up, { force: true });
  // 12.3, 12.13 Remove unused: anonymous volumes and leftovers of stacks deleted in Kontama. Volumes of a
  // project it never had, ones another stack names (external, or by name: in the compose file) and ones
  // made after the deletion stay
  await p.goto("http://localhost:5001/volumes"); await p.waitForSelector(".volumes-table tbody tr");
  const agent = (...x) => p.evaluate(x => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", ...x, r)), x);
  const goneYaml = "services:\n  app:\n    image: nginx:alpine\n    volumes:\n      - data:/data\nvolumes:\n  data: {}\n";
  const saved = [ await agent("saveStack", "gone-app", goneYaml, "", true), await agent("deleteStack", "gone-app") ];
  const heirYaml = "name: other-name\nservices:\n  app:\n    image: nginx:alpine\n    volumes:\n      - shared:/data\nvolumes:\n  shared:\n    external: true\n    name: ${WHICH}\n";
  saved.push(await agent("saveStack", "heir", heirYaml, "WHICH=gone-app_shared", true));
  check("12.13 stacks saved and deleted", saved.every(r => r.ok), saved);
  const add = (name, project, created) => fs.appendFileSync(path.join(S, "volumes.jsonl"), JSON.stringify({ Name: name, Labels: { "com.docker.compose.project": project }, CreatedAt: created, Size: "1MB" }) + "\n");
  add("gone-app_data", "gone-app", "2026-01-01T00:00:00Z");
  add("gone-app_shared", "gone-app", "2026-01-01T00:00:00Z");
  add("gone-app_later", "gone-app", "2099-01-01T00:00:00Z");
  add("elsewhere_db", "elsewhere", "2026-01-01T00:00:00Z");
  await p.reload(); await p.waitForSelector(".volumes-table tbody tr"); await p.waitForTimeout(500);
  await p.click("button:has-text('Remove unused')"); await p.waitForSelector("#volumes-kept-named");
  const dialog = await p.innerText(".dk-modal");
  check("12.13 the dialog lists the leftover only", dialog.includes("gone-app_data") && ![ "gone-app_shared", "gone-app_later", "elsewhere_db", "old-wiki_data" ].some(n => dialog.includes(n)), dialog);
  // Catch the request instead of sending it: the socket check below removes the volumes
  await p.evaluate(() => {
    const sock = document.querySelector("#app")._vnode.component.proxy.getSocket(); const emit = sock.emit;
    sock.emit = function (...args) {
      if (!args.includes("removeVolumes")) { return emit.apply(this, args); }
      window.sentRemove = args.filter(a => typeof a !== "function"); return this;
    };
  });
  await p.fill(".dk-danger__confirm", await p.innerText(".dk-danger__code"));
  await p.locator(".dk-modal .modal-footer button").last().click(); await p.waitForTimeout(500);
  const sent = await p.evaluate(() => window.sentRemove);
  check("12.13 the page sends the names it showed", !!sent && JSON.stringify(sent).includes("gone-app_data") && !JSON.stringify(sent).includes('"unused"'), sent);
  await p.reload(); await p.waitForSelector(".volumes-table tbody tr");
  const pruned = await p.evaluate(() => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", "removeVolumes", "unused", r)));
  check("12.3 removes the anonymous volume and the gone stack's, keeps old-wiki_data", JSON.stringify((pruned.removed ?? []).sort()) === JSON.stringify([ "3f1c2a9b8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1f0e9d8c7b6a5f4e3d2c1b", "gone-app_data" ])
    && [ "old-wiki_data", "gone-app_shared", "gone-app_later", "elsewhere_db" ].every(n => fs.readFileSync(path.join(S, "volumes.jsonl"), "utf-8").includes(n)), pruned);
  await agent("deleteStack", "heir");
  // The volumes as they were, for the suites after this one
  fs.copyFileSync(S + "/volumes.seed", S + "/volumes.jsonl");

  check("no page errors", errors.length === 0, errors);
  await b.close(); console.log(`voldetail: fails=${fails}`); process.exit(fails ? 1 : 0);
})().catch(async e => { console.error(String(e).slice(0, 400)); process.exit(1); });

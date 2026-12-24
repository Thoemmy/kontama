// Image updates: every tagged image is checked, newer version tags from the
// registry's tag list (fake, paged), the Update column and menu on the Images
// page, pulling, and the stack page's ?update and ?retag links
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const BASE = "http://localhost:5001";
const REG_CALLS = path.join(S, "registry-calls.log");
const DOCKER_CALLS = path.join(S, "docker-calls.log");
const read = f => { try { return fs.readFileSync(f, "utf-8"); } catch (e) { return ""; } };

// Two more images: kontama 1.5.0 (up to date, newer versions out) and pg
// 17-alpine (a new image for its tag, only a later major version)
fs.appendFileSync(path.join(S, "images.jsonl"),
  '{"ID":"sha256:upd1","Repository":"localhost:5055/kontama","Tag":"1.5.0","Size":"515MB","CreatedAt":"2026-12-01 09:00:00 +0100 CET"}\n' +
  '{"ID":"sha256:upd2","Repository":"localhost:5055/pg","Tag":"17-alpine","Size":"298MB","CreatedAt":"2026-11-01 09:00:00 +0100 CET"}\n' +
  '{"ID":"sha256:pin1","Repository":"localhost:5055/pinapp","Tag":"latest","Size":"40MB","CreatedAt":"2026-11-20 09:00:00 +0100 CET"}\n');
// A stack with pinapp written without a tag, to pin it
const PINSTACK = path.join(S, "dk-stacks", "pintest");
fs.mkdirSync(PINSTACK, { recursive: true });
fs.writeFileSync(path.join(PINSTACK, "compose.yaml"), "services:\n  app:\n    image: localhost:5055/pinapp\n");
// A stack for the tag switch: one image written out, one from a variable
const STACK = path.join(S, "dk-stacks", "updtest");
fs.mkdirSync(STACK, { recursive: true });
fs.writeFileSync(path.join(STACK, "compose.yaml"), "services:\n  app:\n    image: localhost:5055/kontama:1.5.0  # the app\n  other:\n    image: ${REG}/kontama:1.5.0\n");
fs.writeFileSync(path.join(STACK, ".env"), "REG=localhost:5055\n");
// 10.3 Images only compose finds: a variable from global.env, an override file, a YAML anchor
const EXACT = path.join(S, "dk-stacks", "exacttest");
const GLOBAL = path.join(S, "dk-stacks", "global.env");
const globalBefore = fs.existsSync(GLOBAL) ? fs.readFileSync(GLOBAL) : null;
fs.mkdirSync(EXACT, { recursive: true });
fs.appendFileSync(GLOBAL, "\nEXACT_REG=localhost:5055\n");
fs.writeFileSync(path.join(EXACT, "compose.yaml"), "x-app: &app\n  image: localhost:5055/jellyfin:latest\nservices:\n  global:\n    image: ${EXACT_REG}/pg:17-alpine\n  anchor:\n    <<: *app\n  over:\n    image: localhost:5055/nothere:1\n");
fs.writeFileSync(path.join(EXACT, "compose.override.yaml"), "services:\n  over:\n    image: localhost:5055/kontama:1.5.0\n");
fs.rmSync(REG_CALLS, { force: true });

(async () => {
  const b = await chromium.launch(); const errors = [];
  const login = async (opts, url) => { const ctx = await b.newContext(opts); const p = await ctx.newPage();
    p.on("pageerror", e => errors.push(e.message));
    p.on("console", m => m.type() === "error" && (m.location().url ?? "").startsWith(BASE) && errors.push(`${m.text()} ${m.location().url}`));
    await p.goto(BASE + url);
    await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
    return p; };
  const agent = (p, ...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", ...a, r)), args);
  const row = (p, text) => p.locator(".images-table tbody tr", { hasText: text });
  const cell = async (p, text) => (await row(p, text).first().locator(".upd-cell").innerText()).replace(/\s+/g, " ");

  const p = await login({ viewport: { width: 1440, height: 1000 } }, "/images");
  await p.waitForSelector(".images-table");

  // Pulled since the last check: the list checks them by itself
  const unchecked = async () => (await agent(p, "imageList")).images.filter(i => i.tags.some(t => /kontama:1\.5\.0|pg:17-alpine/.test(t)) && !i.updateInfo).length;
  for (let i = 0; i < 40 && await unchecked() > 0; i++) await p.waitForTimeout(250);
  check("new images checked in the background", await unchecked() === 0);
  fs.rmSync(REG_CALLS, { force: true });

  // Check now
  await agent(p, "checkImageUpdates");
  const list = (await agent(p, "imageList")).images;
  const info = tag => list.find(i => i.tags.includes(tag))?.updateInfo;
  const h = info("localhost:5055/kontama:1.5.0"), pg = info("localhost:5055/pg:17-alpine");
  check("unused image checked: kontama up to date", h?.status === "current", h);
  check("newer tag in the same major: 1.6.0, not rc or date", h?.newerTag === "1.6.0", h);
  check("later major: 2.1.0", h?.newerMajor === "2.1.0", h);
  check("new image for 17-alpine, no newer 17.x", pg?.status === "update" && !pg.newerTag, pg);
  check("later major keeps the suffix: 18-alpine", pg?.newerMajor === "18-alpine", pg);
  check("stack image still checked: jellyfin update", info("localhost:5055/jellyfin:latest")?.status === "update", info("localhost:5055/jellyfin:latest"));
  check("not a version: nginx:alpine has no tag list", info("localhost:5055/nginx:alpine")?.status === "current" && !info("localhost:5055/nginx:alpine")?.newerMajor, info("localhost:5055/nginx:alpine"));
  check("not pulled from a registry: unknown", info("nextcloud:29-apache")?.status === "unknown", info("nextcloud:29-apache"));
  const tagCalls = read(REG_CALLS).split("\n").filter(l => l.startsWith("tags kontama"));
  check("tag list read page by page (3 pages)", tagCalls.length === 3, tagCalls);
  check("update flag: kontama, pg, jellyfin", list.filter(i => i.update).length === 3, list.filter(i => i.update).map(i => i.tags));

  const exact = (await agent(p, "imageUpdates")).report?.stacks.exacttest ?? [];
  const imageOf = service => exact.find(i => i.service === service)?.image;
  check("10.3 image with a variable from global.env", imageOf("global") === "localhost:5055/pg:17-alpine", exact);
  check("10.3 image from the override file", imageOf("over") === "localhost:5055/kontama:1.5.0", exact);
  check("10.3 image from a YAML anchor", imageOf("anchor") === "localhost:5055/jellyfin:latest", exact);
  fs.rmSync(EXACT, { recursive: true, force: true });
  if (globalBefore) { fs.writeFileSync(GLOBAL, globalBefore); } else { fs.rmSync(GLOBAL, { force: true }); }

  // Images page
  await p.reload(); await p.waitForSelector(".images-table");
  await p.waitForSelector(".images-table tbody tr:has-text('kontama') .upd-cell--newer");
  check("column header", (await p.innerText(".images-table thead")).includes("Update"));
  check("kontama: 1.6.0 and the major", (await cell(p, "kontama")).includes("1.6.0") && (await cell(p, "kontama")).includes("2.1.0"), await cell(p, "kontama"));
  check("kontama: tooltip says what you have", ((await row(p, "kontama").locator(".upd-cell").getAttribute("title")) ?? "").includes("you have 1.5.0"));
  check("pg: new image and 18-alpine", (await cell(p, "localhost:5055/pg")).includes("New image") && (await cell(p, "localhost:5055/pg")).includes("18-alpine"), await cell(p, "localhost:5055/pg"));
  check("nginx: up to date", (await cell(p, "localhost:5055/nginx")).includes("Up to date"), await cell(p, "localhost:5055/nginx"));
  check("docker hub image not pulled here: built locally", (await cell(p, "29-apache")).includes("Built locally"), await cell(p, "29-apache"));
  check("no old badge next to the name", await p.locator(".image-badge--update").count() === 0);
  const tile = (await p.locator(".tile").filter({ hasText: "Updates available" }).first().innerText()).replace(/\s+/g, " ");
  check("updates tile counts 3", tile.includes("3"), tile);
  check("no menu without an update (nginx)", await row(p, "localhost:5055/nginx").locator(".image-update-menu").count() === 0);
  await p.screenshot({ path: path.join(S, "updates-images.png") });
  const right = async text => row(p, text).first().locator(".image-more > button").evaluate(b => Math.round(b.getBoundingClientRect().right));
  check("⋯ in the same place with and without Update", await right("localhost:5055/pg") === await right("localhost:5055/nginx"), [ await right("localhost:5055/pg"), await right("localhost:5055/nginx") ]);
  const boxes = await row(p, "localhost:5055/pg").first().evaluate(r => [ ".image-update-menu > button", ".image-more > button" ].map(s => { const b = r.querySelector(s).getBoundingClientRect(); return [ Math.round(b.top), Math.round(b.height) ]; }));
  check("Update and ⋯ the same height, side by side", boxes[0][0] === boxes[1][0] && boxes[0][1] === boxes[1][1], boxes);

  // Menus
  const menu = async text => { await row(p, text).first().locator(".image-update-menu button").first().click(); await p.waitForTimeout(200);
    const items = await row(p, text).first().locator(".image-update-action").allInnerTexts(); return items.map(s => s.trim()); };
  const hItems = await menu("kontama");
  check("unused kontama: pull 1.6.0 and 2.1.0", hItems.length === 2 && hItems[0] === "Pull 1.6.0" && hItems[1].startsWith("Pull 2.1.0"), hItems);
  await p.screenshot({ path: path.join(S, "updates-menu.png") });
  await p.keyboard.press("Escape");
  const pgItems = await menu("localhost:5055/pg");
  check("unused pg: new image for 17-alpine, then 18-alpine", pgItems.length === 2 && pgItems[0].includes("17-alpine") && pgItems[1].includes("18-alpine"), pgItems);
  await p.keyboard.press("Escape");
  const jItems = await menu("jellyfin");
  check("stack image: update the stack", jItems.length === 1 && jItems[0].includes("Update stack jellyfin"), jItems);
  await p.keyboard.press("Escape");

  // Pull 1.6.0
  await menu("kontama");
  await row(p, "kontama").first().locator(".image-update-action", { hasText: "Pull 1.6.0" }).click();
  // A long task: the result goes to the notification centre
  await p.waitForFunction(() => (JSON.parse(localStorage.getItem("kontama.tasks") || "[]")[0]?.result ?? "").includes("Pulled localhost:5055/kontama:1.6.0"), null, { timeout: 15000 });
  check("docker pull ran", read(DOCKER_CALLS).includes("pull localhost:5055/kontama:1.6.0"));
  await p.waitForSelector(".images-table tbody tr:has-text('1.6.0') .image-tag:has-text('1.6.0')", { timeout: 10000 });
  const newRow = row(p, "localhost:5055/kontama").filter({ has: p.locator(".image-tag", { hasText: "1.6.0" }) });
  const newCell = (await newRow.locator(".upd-cell").innerText()).replace(/\s+/g, " ");
  check("pulled 1.6.0 rechecked: up to date, major 2.1.0", newCell.includes("Up to date") && newCell.includes("2.1.0"), newCell);
  const bad = await agent(p, "pullImage", "--help");
  check("pull refuses a bad reference", bad.ok === false, bad);
  const missing = await agent(p, "pullImage", "localhost:5055/missing:1");
  check("pull error is passed on", missing.ok === false && /manifest/.test(missing.msg), missing);

  // Update the stack from the menu
  await menu("jellyfin");
  await row(p, "jellyfin").first().locator(".image-update-action").click();
  await p.waitForURL(/\/compose\/jellyfin/, { timeout: 10000 });
  await p.waitForFunction(() => !location.search.includes("update="), null, { timeout: 10000 });
  const started = await Promise.race([
    p.waitForSelector("#update-backup", { timeout: 10000 }).then(() => "dialog"),
    (async () => { for (let i = 0; i < 40; i++) { if (/jellyfin .* up/.test(read(DOCKER_CALLS))) return "up"; await p.waitForTimeout(250); } return ""; })(),
  ]).catch(() => "");
  check("stack page starts the update", started === "dialog" || started === "up", started);

  // Switch a stack to a newer version: the editor gets the change to review
  await p.goto(BASE + "/compose/updtest?edit=1&retag=" + encodeURIComponent("localhost:5055/kontama:1.5.0") + "&tag=1.6.0");
  await p.waitForSelector("#editor-file-compose .cm-content", { timeout: 15000 });
  await p.waitForTimeout(500);
  const yaml = await p.locator("#editor-file-compose .cm-content").innerText();
  check("retag: written-out image changed, comment kept", /image: localhost:5055\/kontama:1\.6\.0\s+# the app/.test(yaml), yaml);
  check("retag: image from a variable left alone", yaml.includes("${REG}/kontama:1.5.0"), yaml);
  check("retag: toast tells to review", await p.locator(".Vue-Toastification__toast", { hasText: "Review the change" }).count() > 0);
  check("retag: query cleared", !p.url().includes("retag="), p.url());
  check("retag: file not saved yet", read(path.join(STACK, "compose.yaml")).includes("kontama:1.5.0  # the app"));
  await p.screenshot({ path: path.join(S, "updates-retag.png") });
  await p.goto(BASE + "/compose/demo?edit=1&retag=" + encodeURIComponent("localhost:5055/kontama:1.5.0") + "&tag=1.6.0");
  await p.waitForSelector(".Vue-Toastification__toast:has-text(\"isn't written out\")", { timeout: 15000 }).catch(() => {});
  check("retag: not in the stack says so", await p.locator(".Vue-Toastification__toast", { hasText: "isn't written out" }).count() > 0);

  // Image page, with scans on for the update comparison
  await agent(p, "setScanSetting", "enabled", true);
  await p.goto(BASE + "/images/" + encodeURIComponent("sha256:upd1"));
  await p.waitForSelector(".image-page__title", { timeout: 15000 });
  await p.waitForSelector("#image-update .image-big__new", { timeout: 10000 }).catch(() => {});
  const upd = await p.locator("#image-update").innerText().catch(() => "");
  check("image page: update card with the newer version and its menu", upd.includes("1.5.0") && upd.includes("1.6.0") && await p.locator("#image-update .image-update-menu").count() === 1, upd);
  check("image page: update chip in the accent colour", await p.locator("#image-update .image-upd-chip.upd-cell--newer").count() === 1
    && await p.evaluate(() => getComputedStyle(document.querySelector("#image-update .image-upd-chip")).color !== getComputedStyle(document.querySelector("#image-update .status-card__when")).color));
  check("compare: no link before comparing", await p.locator("#image-update .image-update__compare").count() === 0);

  // What the update fixes: 1.6.0 scanned from the registry, compared with 1.5.0
  const SCAN_CALLS = path.join(S, "scan-calls.log");
  fs.rmSync(SCAN_CALLS, { force: true });
  await p.click("#image-compare");
  await p.waitForSelector("#image-update .upd-compare__running", { timeout: 5000 }).catch(() => {});
  check("compare: says it runs", await p.locator("#image-update .upd-compare__running").count() === 1);
  await p.waitForSelector("#image-update .upd-compare__summary", { timeout: 20000 }).catch(() => {});
  const summary = (await p.locator("#image-update .upd-compare__summary").innerText().catch(() => "")).replace(/\s+/g, " ");
  check("compare: fixes 4 (2 critical), 1 new", summary.includes("Fixes 4 (2 critical)") && summary.includes("1 new"), summary);
  await p.waitForSelector("#image-vulns .image-chip--bad", { timeout: 5000 }).catch(() => {});
  check("compare: the vulnerabilities card shows the new scan of this image", (await p.locator("#image-vulns .status-card__head").innerText().catch(() => "")).includes("2 critical"));
  check("compare: cards stay plain, the chip shows it", await p.evaluate(() => getComputedStyle(document.querySelector("#image-update")).boxShadow === "none"));
  const size = await p.locator("#image-update .upd-compare__size").innerText().catch(() => "");
  check("compare: download size of the new layer only", size.includes("12.5 MB") && size.includes("62.5 MB"), size);
  const calls = read(SCAN_CALLS).split("\n").filter(Boolean);
  const remote = calls.find(l => l.includes("--image-src remote")) ?? "";
  check("compare: scanned from the registry for this platform", remote.endsWith("localhost:5055/kontama:1.6.0") && remote.includes("--platform linux/amd64") && remote.includes("--insecure") && !remote.includes("docker.sock"), calls);
  check("compare: the local image scanned first", calls.some(l => l.includes("--image-src docker") && l.endsWith("sha256:upd1")), calls);
  check("compare: manifest and platform read", read(REG_CALLS).includes("manifest kontama 1.6.0") && read(REG_CALLS).includes("manifest kontama amd64"));
  await p.locator("#image-update").screenshot({ path: path.join(S, "updates-compare-card.png") });
  await p.screenshot({ path: path.join(S, "updates-imagepage.png"), fullPage: true });
  await p.click("#image-update .image-update__compare");
  await p.waitForSelector(".upd-compare__dialog", { timeout: 5000 }).catch(() => {});
  check("compare dialog: fits the window, scrolls", await p.locator(".modal-dialog-scrollable .upd-compare__dialog").count() === 1);
  const fixedList = await p.locator(".upd-compare__part--fixed").innerText().catch(() => "");
  const addedList = await p.locator(".upd-compare__part--added").innerText().catch(() => "");
  check("compare dialog: fixed CVEs, critical first", fixedList.includes("(4)") && fixedList.indexOf("CVE-2026-200") > 0 && /Critical[\s\S]*CVE-2026-200[12][\s\S]*Critical/.test(fixedList) && !fixedList.includes("CVE-2026-2003"), fixedList);
  check("compare dialog: the new one", addedList.includes("CVE-2026-2006") && addedList.includes("musl") && !addedList.includes("CVE-2026-2003"), addedList);
  await p.waitForTimeout(400);
  await p.screenshot({ path: path.join(S, "updates-compare.png") });
  await p.setViewportSize({ width: 1440, height: 340 }); await p.waitForTimeout(300);
  const low = await p.evaluate(() => { const b = document.querySelector(".dk-modal .modal-body"); const c = document.querySelector(".dk-modal .modal-content");
    return b && c ? { sh: b.scrollHeight, ch: b.clientHeight, bottom: c.getBoundingClientRect().bottom, h: innerHeight } : null; }).catch(e => e.message);
  check("compare dialog: in a low window the list scrolls inside", low && low.sh > low.ch && low.bottom <= low.h, low);
  await p.screenshot({ path: path.join(S, "updates-compare-low.png") });
  await p.setViewportSize({ width: 1440, height: 1000 });
  await p.keyboard.press("Escape");
  // Again: the same digest is not scanned twice
  const before = read(SCAN_CALLS).split("\n").filter(l => l.includes("--image-src remote")).length;
  await p.reload(); await p.waitForSelector("#image-update .upd-compare__summary", { timeout: 15000 }).catch(() => {});
  check("compare: kept after reload", (await p.locator("#image-update .upd-compare__summary").innerText().catch(() => "")).includes("Fixes 4"));
  await p.click("#image-update .image-update__compare");
  await p.click("#image-compare-again");
  await p.waitForTimeout(2500);
  check("compare again: same digest, no new remote scan", read(SCAN_CALLS).split("\n").filter(l => l.includes("--image-src remote")).length === before);
  check("compare dialog: says it counts by CVE", (await p.locator(".upd-compare__counted").innerText().catch(() => "")).includes("5 in 1.5.0, 2 in 1.6.0"));
  // 1.6.0 is pulled and the same as in the registry: its own scan is used
  fs.writeFileSync(path.join(S, "registry-kontama-local"), "");
  const pulledId = "sha256:" + require("crypto").createHash("sha256").update("localhost:5055/kontama:1.6.0").digest("hex").slice(0, 4);
  await p.click("#image-compare-again");
  await p.waitForFunction(() => !document.querySelector(".upd-compare__running") && document.querySelector(".upd-compare__summary")?.innerText.includes("Fixes 5"), null, { timeout: 15000 }).catch(() => {});
  check("compare with the pulled 1.6.0: its scan, no remote scan", read(SCAN_CALLS).split("\n").filter(l => l.includes("--image-src remote")).length === before
    && read(SCAN_CALLS).split("\n").some(l => l.includes("--image-src docker") && l.endsWith(pulledId)), read(SCAN_CALLS));
  check("compare with the pulled 1.6.0: fixes all 5", (await p.locator("#image-update .upd-compare__summary").innerText().catch(() => "")).includes("Fixes 5"));
  fs.rmSync(path.join(S, "registry-kontama-local"), { force: true });
  await p.keyboard.press("Escape");

  // Stale comparisons are dropped (on scan all and every hour): one for an
  // image that is no image's update target, and one older than 30 days
  const DB = path.join(S, "dk-data", "kontama.db");
  const sql = (q, args = []) => new Promise((res, rej) => { const db = new (require("@louislam/sqlite3").Database)(DB);
    db.all(q, args, (e, rows) => { db.close(); e ? rej(e) : res(rows); }); });
  await sql("INSERT INTO update_scan (ref, digest, platform, scanned_at, trivy_version, findings) VALUES (?, 'sha256:x', '', ?, '', '[]'), (?, 'sha256:y', '', ?, '', '[]')",
    [ "localhost:5055/gone:9.9.9", new Date().toISOString(), "localhost:5055/old:1.0.0", "2026-01-01T00:00:00.000Z" ]);
  await agent(p, "scanImages", "all");
  await p.waitForTimeout(1500);
  const kept = (await sql("SELECT ref FROM update_scan")).map(r => r.ref);
  check("stale comparisons dropped, the needed one kept", kept.includes("localhost:5055/kontama:1.6.0") && !kept.includes("localhost:5055/gone:9.9.9") && !kept.includes("localhost:5055/old:1.0.0"), kept);
  await agent(p, "setScanSetting", "enabled", false);
  await p.reload(); await p.waitForSelector(".image-page__title");
  await p.waitForTimeout(500);
  check("compare: hidden with scans off", await p.locator("#image-compare, #image-update .upd-compare").count() === 0);

  // Phone
  const m = await login({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, "/images");
  await m.waitForSelector(".image-card"); await m.waitForTimeout(400);
  const card = m.locator(".image-card", { hasText: "localhost:5055/pg" }).first();
  check("phone: update line with a button", (await card.locator(".image-card__update").innerText()).includes("New image") && await card.locator(".image-update-menu").count() === 1);
  check("phone: no horizontal scroll", await m.evaluate(() => document.documentElement.scrollWidth <= 390));
  await m.screenshot({ path: path.join(S, "updates-phone.png") });

  // A floating tag: find its version and pin it in the stack
  fs.rmSync(REG_CALLS, { force: true });
  await p.goto(BASE + "/images/" + encodeURIComponent("sha256:pin1"));
  await p.waitForSelector("#image-find-version", { timeout: 15000 }).catch(() => {});
  check("pin: latest is up to date", (await p.locator("#image-update .image-upd-chip").innerText().catch(() => "")).includes("Up to date"));
  check("pin: a floating tag offers to find its version", await p.locator("#image-find-version").count() === 1);
  await p.click("#image-find-version");
  await p.waitForSelector("#image-update .ver-find__pin", { timeout: 15000 }).catch(() => {});
  const found = (await p.locator("#image-update .ver-find").innerText().catch(() => "")).replace(/\s+/g, " ");
  check("pin: latest is 2.1.1 (also 2.1, 2)", found.includes("Same image as 2.1.1") && found.includes("(also 2.1, 2)"), found);
  const asked = read(REG_CALLS).split("\n").filter(l => l.startsWith("digest pinapp ")).map(l => l.slice(14));
  // The first batch (2, 2.1, 2.1.1) is asked in parallel, so the log order
  // within it is random: exactly these three show the floating tags come
  // first (2.1.0 is not asked) and the search stops at the exact version
  check("pin: floating tags first, rc and nightly not asked, stops at the exact version", JSON.stringify([ ...asked ].sort()) === JSON.stringify([ "2", "2.1", "2.1.1" ]), asked);
  await p.locator("#image-update").screenshot({ path: path.join(S, "updates-pin-card.png") });
  await p.click("#image-update .ver-find__pin");
  await p.waitForSelector("#editor-file-compose .cm-content", { timeout: 15000 }).catch(() => {});
  await p.waitForTimeout(800);
  const pinned = await p.locator("#editor-file-compose .cm-content").innerText().catch(() => "");
  check("pin: the stack editor has the version written", pinned.includes("image: localhost:5055/pinapp:2.1.1"), pinned);
  check("pin: a version tag offers no search", await (async () => { await p.goto(BASE + "/images/" + encodeURIComponent("sha256:upd1")); await p.waitForSelector(".image-page__title"); await p.waitForTimeout(500); return await p.locator("#image-find-version").count() === 0; })());

  // The stack's details list its images, linked to their pages
  await p.goto(BASE + "/compose/updtest");
  await p.waitForSelector(".stack-images__ref[href]", { timeout: 15000 }).catch(() => {});
  const imgRows = await p.locator(".stack-images__row").allInnerTexts();
  check("stack details: one row per image, with both services and the newer version", imgRows.length === 1 && /app, other/.test(imgRows[0]) && imgRows[0].includes("1.6.0"), imgRows);
  check("stack details: the image links to its page", (await p.locator(".stack-images__ref").first().getAttribute("href") ?? "").includes("/images/sha256%3Aupd1"));
  await p.locator(".stack-images__ref").first().click();
  await p.waitForSelector(".image-page__facts", { timeout: 10000 }).catch(() => {});
  check("stack details: the link opens the image page", (await p.innerText(".image-page__title").catch(() => "")).includes("kontama:1.5.0"), [ p.url(), await p.innerText(".image-page__title").catch(e => e.message.slice(0, 200)) ]);

  await p.goto(BASE + "/compose/nextcloud");
  await p.waitForSelector(".stack-images__ref[href]", { timeout: 15000 }).catch(() => {});
  await p.locator("section[aria-labelledby=stack-details-title]").screenshot({ path: path.join(S, "updates-stack-images.png") }).catch(() => {});

  fs.rmSync(STACK, { recursive: true, force: true });
  fs.rmSync(PINSTACK, { recursive: true, force: true });
  check("no page errors", errors.length === 0, errors);
  console.log(fails ? fails + " FAILED" : "ALL PASS");
  await b.close();
  process.exit(fails ? 1 : 0);
})();

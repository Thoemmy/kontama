const { chromium } = require("playwright");
const fs = require("fs");
const IMAGES = process.env.E2E_WORK + "/images.jsonl";
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
(async () => {
  const b = await chromium.launch(); const errors = [];
  const login = async (opts, url) => { const ctx = await b.newContext(opts); const p = await ctx.newPage();
    p.on("pageerror", e => errors.push(e.message)); p.on("console", m => m.type() === "error" && errors.push(m.text()));
    await p.goto("http://localhost:5001" + url);
    await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
    return p; };
  const p = await login({ viewport: { width: 1440, height: 1000 } }, "/images");
  await p.waitForSelector(".images-table tbody tr"); await p.waitForTimeout(400);
  const rows = () => p.locator(".images-table tbody tr");
  const tile = (i) => p.locator(".tile").nth(i);
  check("12 images in 11 rows: nextcloud's two versions are one group", await rows().count() === 11, await rows().count());
  check("tiles: all 12 · 6.73 GB", (await tile(0).innerText()).replace(/\s+/g, " ").includes("12 6.73 GB"), await tile(0).innerText());
  check("rail item active", await p.locator(".rail__item.active[href='/images']").count() === 1, null);
  check("breadcrumb", (await p.locator(".topbar").innerText()).includes("Images"), null);
  check("two tags on one row", (await rows().filter({ hasText: "7-alpine" }).innerText()).includes("latest"), null);
  check("stack link", await rows().filter({ hasText: "mariadb" }).locator("a[href='/compose/nextcloud']").count() === 1, null);
  check("stopped user: hollow dot", await rows().filter({ hasText: "paperless" }).locator(".image-users__dot--running").count() === 0, null);
  check("non-compose container by name", (await rows().filter({ hasText: "portainer-ce" }).innerText()).includes("portainer"), null);
  // A container removed between "ps" and "inspect" (10.2): the others still count
  const W = process.env.E2E_WORK;
  fs.writeFileSync(W + "/ps-gone", "");
  await p.reload(); await p.waitForSelector(".images-table tbody tr"); await p.waitForTimeout(400);
  check("vanished container: users still known", await rows().filter({ hasText: "mariadb" }).locator("a[href='/compose/nextcloud']").count() === 1 && await p.locator(".images-users-unknown").count() === 0);
  fs.unlinkSync(W + "/ps-gone");
  // Containers can't be read at all: no image counts as unused
  fs.writeFileSync(W + "/ps-broken", "");
  await p.reload(); await p.waitForSelector(".images-table tbody tr"); await p.waitForTimeout(400);
  check("unreadable containers: hint shown", (await p.locator(".images-users-unknown").innerText().catch(() => "")).includes("can't tell which images are in use"));
  await p.click("button:has-text('Clean up')"); await p.waitForTimeout(200);
  const allUnused = p.locator(".dropdown-item:has-text('Remove all unused')");
  check("unreadable containers: cleanup off", (await allUnused.getAttribute("class") ?? "").includes("disabled") && (await allUnused.innerText()).includes("0 B"), await allUnused.innerText());
  await p.keyboard.press("Escape");
  fs.unlinkSync(W + "/ps-broken");
  await p.reload(); await p.waitForSelector(".images-table tbody tr"); await p.waitForTimeout(400);
  // A repository with several versions: one row, closed while nothing needs attention
  const group = p.locator(".images-group", { hasText: "nextcloud" });
  const gText = (await group.innerText()).replace(/\s+/g, " ");
  check("group: versions, size, tags, usage", gText.includes("2 versions") && gText.includes("2.39 GB") && gText.includes("29-apache") && gText.includes("28-apache") && gText.includes("1 of 2 in use"), gText);
  check("group: closed", await group.locator(".images-group__toggle[aria-expanded=false]").count() === 1 && await p.locator(".images-table__child").count() === 0);
  const cols = () => p.$$eval(".images-table thead th", ths => ths.map(th => Math.round(th.getBoundingClientRect().left)).join(","));
  const colsBefore = await cols();
  await group.locator(".images-group__toggle").click();
  check("opening a group doesn't move the columns", await cols() === colsBefore, [ colsBefore, await cols() ]);
  const kids = p.locator(".images-table__child");
  check("group opened: both versions, newest first", await kids.count() === 2 && (await kids.nth(0).innerText()).includes("29-apache") && (await kids.nth(1).innerText()).includes("28-apache"), await kids.allInnerTexts());
  await p.screenshot({ path: "img-group.png" });
  await group.locator(".images-group__toggle").click();
  check("group closed again", await kids.count() === 0);
  // Row actions: the same ⋯ menu everywhere
  const more = async text => { await rows().filter({ hasText: text }).first().locator(".image-more button").first().click(); await p.waitForTimeout(200);
    return rows().filter({ hasText: text }).first().locator(".image-more .dropdown-menu"); };
  const mm = await more("mariadb");
  const mItems = (await mm.locator(".dropdown-item").allInnerTexts()).map(x => x.trim());
  check("⋯ menu: open, pull, copy", mItems.includes("Open image page") && mItems.includes("Pull tag again") && mItems.includes("Copy reference") && mItems.includes("Copy image ID"), mItems);
  check("⋯ menu: no remove for a used image", await mm.locator(".image-more__remove").count() === 0);
  check("⋯ menu: no scan or signature while off", await mm.locator(".image-more__scan, .image-more__sig, .image-more__sbom").count() === 0);
  await p.screenshot({ path: "img-more.png" });
  await p.keyboard.press("Escape");
  check("no update button without an update", await rows().filter({ hasText: "mariadb" }).locator(".image-update-menu").count() === 0);
  const dots = await p.$$eval(".images-table .image-more > button", bs => bs.map(b => ({ text: b.textContent.trim(), right: Math.round(b.getBoundingClientRect().right), gap: b.querySelector("svg").classList.contains("me-1") })));
  check("⋯ is icon-only and centred", dots.every(d => d.text === "" && !d.gap), dots[0]);
  check("⋯ lines up on the right in every row", new Set(dots.map(d => d.right)).size === 1, dots.map(d => d.right));
  const tb = await p.$$eval(".images-toolbar .btn", bs => bs.map(b => b.className.includes("btn-outline-neutral") || b.className.includes("btn-sm")));
  check("toolbar: all actions are the same kind of button", tb.length >= 2 && tb.every(Boolean), tb);
  check("one actions column: every row has ⋯", await p.locator(".images-table tbody tr:not(.images-group) .image-more").count() === 10, await p.locator(".images-table tbody tr:not(.images-group) .image-more").count());
  // filters
  await tile(2).click();
  check("unused filter: 4", await rows().count() === 4, await rows().count());
  await p.check(".images-table thead .dk-table__check input");
  check("tick all: bulk bar offers removing the unused ones", (await p.innerText(".dk-table__bulk")).includes("Remove 4 unused"), await p.innerText(".dk-table__bulk"));
  await p.click(".dk-table__bulk-clear");
  await tile(3).click();
  check("dangling filter: 2", await rows().count() === 2, null);
  await tile(3).click();
  check("click again: back to all", await rows().count() === 11, null);
  // sort by size
  await p.click(".images-table__sort:has-text('Size')");
  check("sort by size, largest first: the group by its total", (await rows().first().innerText()).includes("nextcloud") && (await rows().nth(1).innerText()).includes("jellyfin"), await rows().first().innerText());
  check("aria-sort", await p.locator("th[aria-sort=descending]").innerText().then(t => t.includes("Size")), null);
  // search
  await p.fill(".images-toolbar__search input", "nextcloud");
  check("search by name and stack, the group opened", await rows().count() === 5 && await p.locator(".images-table__child").count() === 2, await rows().count());
  await p.fill(".images-toolbar__search input", "nothing-like-this"); await p.waitForTimeout(200);
  check("no match: empty state", (await p.innerText("[data-testid=empty-state]")).includes("Nothing matches"), null);
  await p.click("[data-testid=empty-state] button:has-text('Clear filters')"); await p.waitForTimeout(200);
  check("clear filters brings all rows back", await p.inputValue(".images-toolbar__search input") === "" && await rows().count() === 11, await rows().count());
  // remove one
  await (await more("postgres")).locator(".image-more__remove").click();
  check("remove dialog says freed size", (await p.locator(".modal").innerText()).includes("412 MB"), null);
  await p.click(".modal .btn-danger");
  await p.waitForFunction(() => document.querySelectorAll(".images-table tbody tr").length === 10);
  check("removed: 11 left", true, null);
  // prune dangling
  await p.click("button:has-text('Clean up')");
  await p.click(".dropdown-item:has-text('Remove dangling')");
  const pm = await p.locator(".modal").innerText();
  check("prune confirm: count + size + list", pm.includes("2 images") && pm.includes("534 MB") && pm.includes("jjj0"), pm);
  await p.click(".modal .btn-danger");
  // A long task: the result goes to the notification centre
  const lastTask = () => p.evaluate(() => JSON.parse(localStorage.getItem("kontama.tasks") || "[]")[0] ?? {});
  await p.waitForFunction(() => JSON.parse(localStorage.getItem("kontama.tasks") || "[]")[0]?.kind === "prune", null, { timeout: 8000 });
  const toast = (await lastTask()).result ?? "";
  check("result: freed 534 MB", toast.includes("Removed unused") && toast.includes("534 MB"), toast);
  await p.waitForFunction(() => document.querySelectorAll(".images-table tbody tr").length === 8);
  check("dangling gone", true, null);
  // Remove the older unused versions of a repository
  await group.locator(".images-group__menu button").first().click(); await p.waitForTimeout(200);
  await group.locator(".images-group__remove-older").click();
  const om = await p.locator(".modal").innerText();
  check("remove older: lists 28-apache and the size", om.includes("nextcloud:28-apache") && om.includes("1.18 GB") && !om.includes("29-apache"), om);
  await p.click(".modal .btn-danger");
  await p.waitForSelector(".Vue-Toastification__toast:has-text(\"Removed 1 versions\")", { timeout: 8000 });
  await p.waitForFunction(() => document.querySelectorAll(".images-group").length === 0);
  check("remove older: one version left, no group", await rows().filter({ hasText: "29-apache" }).count() === 1 && await rows().filter({ hasText: "28-apache" }).count() === 0);
  // update check
  await p.click("#upd-check");
  await p.waitForFunction(() => document.querySelectorAll(".upd-cell--update").length > 0, null, { timeout: 30000 });
  check("update shown after check", (await rows().filter({ has: p.locator(".upd-cell--update") }).innerText()).includes("jellyfin"), null);
  check("updates tile counts it", (await tile(4).innerText()).replace(/\s+/g, " ").includes("1 1 stack"), await tile(4).innerText());
  await p.screenshot({ path: "img-after.png" });
  // A narrow window that isn't a phone: the table scrolls in its panel, not the page
  await p.setViewportSize({ width: 820, height: 1000 }); await p.waitForTimeout(300);
  check("narrow: no page scrollbar", await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), await p.evaluate(() => [ document.documentElement.scrollWidth, innerWidth ]));
  check("narrow: the table scrolls in its panel", await p.evaluate(() => { const w = document.querySelector(".images-page .dk-table__scroll"); return w && w.scrollWidth > w.clientWidth; }));
  await p.screenshot({ path: "img-narrow.png" });
  await p.setViewportSize({ width: 1440, height: 1000 });
  // palette
  await p.keyboard.press("Control+k"); await p.keyboard.type("images"); await p.waitForTimeout(300);
  check("palette has Images", (await p.locator("[role=option]").first().innerText()).includes("Images"), null);
  await p.keyboard.press("Escape");
  // Reproducible builds (ko, distroless) record the zero time: no "2025 y ago"
  const imagesBefore = fs.readFileSync(IMAGES, "utf-8");
  fs.appendFileSync(IMAGES, '{"ID":"sha256:zero1","Repository":"ghcr.io/sigstore/cosign/cosign","Tag":"v3.0.4","Size":"135MB","CreatedAt":"0001-01-01 00:00:00 +0000 UTC"}\n');
  await p.reload(); await p.waitForSelector(".images-table tbody tr"); await p.waitForTimeout(400);
  const zero = rows().filter({ hasText: "cosign" });
  const zText = (await zero.innerText()).replace(/\s+/g, " ");
  check("zero creation time: shown as unknown, not years ago", zText.includes("—") && !/y ago|years/.test(zText), zText);
  check("zero creation time: tooltip says why", ((await zero.locator("td [title*='reproducible']").count()) === 1), null);
  await p.goto("http://localhost:5001/images/" + encodeURIComponent("sha256:zero1"));
  await p.waitForSelector("dd[title*='reproducible']", { timeout: 10000 }).catch(() => {});
  const dText = (await p.locator("body").innerText()).replace(/\s+/g, " ");
  check("image page: zero creation time unknown", !/\d{3,} y ago|years ago/.test(dText) && await p.locator("dd[title*='reproducible']").count() === 1, dText.slice(0, 400));
  // "Remove all unused" keeps pinned images (10.1): cosign is one of Kontama's own
  fs.appendFileSync(IMAGES, '{"ID":"sha256:old9","Repository":"example/old","Tag":"1.0","Size":"50MB","CreatedAt":"2024-01-01 00:00:00 +0000 UTC"}\n');
  await p.goto("http://localhost:5001/images"); await p.waitForSelector(".images-table tbody tr"); await p.waitForTimeout(400);
  await p.click("button:has-text('Clean up')");
  await p.click(".dropdown-item:has-text('Remove all unused')");
  const am = await p.locator(".modal").innerText();
  check("remove all unused: lists the unpinned one, not cosign", am.includes("example/old") && !am.includes("cosign"), am);
  const tasksBefore = await p.evaluate(() => JSON.parse(localStorage.getItem("kontama.tasks") || "[]").length);
  await p.click(".modal .btn-danger");
  await p.waitForFunction(n => JSON.parse(localStorage.getItem("kontama.tasks") || "[]").length > n && JSON.parse(localStorage.getItem("kontama.tasks") || "[]")[0].kind === "prune", tasksBefore, { timeout: 8000 });
  await p.waitForTimeout(800);
  const left = fs.readFileSync(IMAGES, "utf-8");
  check("remove all unused: cosign still there, the other gone", left.includes("sha256:zero1") && !left.includes("sha256:old9"), left);
  check("remove all unused: used images stay", left.includes("sha256:aaa1") && left.includes("sha256:hhh8"), left);
  fs.writeFileSync(IMAGES, imagesBefore);
  await p.goto("http://localhost:5001/images");
  // phone
  const m = await login({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, "/images");
  await m.waitForSelector(".image-card"); await m.waitForTimeout(400);
  check("phone: bottom nav has Images", await m.locator(".bottom-nav a[href='/images']").count() === 1, null);
  check("phone: no horizontal scroll", await m.evaluate(() => document.documentElement.scrollWidth <= 390 && innerWidth === 390), null);
  check("phone: ⋯ on each card", await m.locator(".image-card .image-more").count() === await m.locator(".image-card:not(.image-card--group)").count());
  await m.screenshot({ path: "img-mob.png" });
  check("no page errors", errors.length === 0, errors);
  console.log(fails ? fails + " FAILED" : "ALL PASS");
  await b.close();
})();

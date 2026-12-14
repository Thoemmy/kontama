// Backups page: every volume backup on one page with size, age, retention
// (backup job keeps N) and space used; restore test into a throwaway
// volume (passes for a good backup, fails for a damaged one); filters,
// search, delete, download, German and phone.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { execSync } = require("child_process");
const { chromium } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const BASE = "http://localhost:5001";
const VOL = "bk-test_data";
const GONE = "bk-gone_data";
const ROOT = path.join(S, "dk-data", "backups", "volumes");

/**
 * Put a backup into the data folder, as Kontama would have made it
 * @param volume Volume
 * @param createdAt ISO time
 * @param reason Reason
 * @param tarFile The .tar.gz to use
 * @returns Backup id
 */
function seed(volume, createdAt, reason, tarFile) {
  const dir = path.join(ROOT, volume);
  fs.mkdirSync(dir, { recursive: true });
  const id = createdAt.replace(/[:.]/g, "-");
  fs.copyFileSync(tarFile, path.join(dir, id + ".tar.gz"));
  const size = fs.statSync(path.join(dir, id + ".tar.gz")).size;
  fs.writeFileSync(path.join(dir, id + ".json"), JSON.stringify({ id, volume, createdAt, sizeBytes: size, reason }));
  return id;
}

(async () => {
  // A real archive (two files, 5 + 7 bytes) and a damaged one
  const src = path.join(S, "bk-src");
  fs.rmSync(src, { recursive: true, force: true });
  fs.mkdirSync(path.join(src, "sub"), { recursive: true });
  fs.writeFileSync(path.join(src, "a.txt"), "hello");
  fs.writeFileSync(path.join(src, "sub", "b.txt"), "goodbye");
  const good = path.join(S, "bk-good.tar.gz");
  execSync(`tar -czf ${good} -C ${src} .`);
  const bad = path.join(S, "bk-bad.tar.gz");
  fs.writeFileSync(bad, zlib.gzipSync(Buffer.alloc(40000, 7)).subarray(0, 300));

  const b = await chromium.launch(); const errors = [];
  const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const p = await ctx.newPage();
  p.on("pageerror", e => errors.push(e.message));
  p.on("console", m => m.type() === "error" && (m.location().url ?? "").startsWith(BASE) && errors.push(`${m.text()} ${m.location().url}`));
  await p.goto(BASE + "/");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
  await p.waitForSelector(".rail__item", { timeout: 15000 });
  const agent = (...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", ...a, r)), args);
  const main = (...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.getSocket().emit(...a, r)), args);

  // A volume with three scheduled backups, one manual and one damaged; a
  // backup of a volume that no longer exists; a job that keeps two
  await agent("createVolume", VOL);
  const s1 = seed(VOL, "2026-01-03T03:00:00.000Z", "scheduled", good);
  const s2 = seed(VOL, "2026-01-02T03:00:00.000Z", "scheduled", good);
  const s3 = seed(VOL, "2026-01-01T03:00:00.000Z", "scheduled", good);
  const manual = seed(VOL, "2026-01-04T10:00:00.000Z", "manual", good);
  const damaged = seed(VOL, "2025-12-31T10:00:00.000Z", "uploaded", bad);
  const gone = seed(GONE, "2026-01-05T10:00:00.000Z", "manual", good);
  const job = await agent("saveJob", null, { kind: "backup", targetType: "volume", target: VOL, frequency: "daily", time: "03:00", weekday: 0, keep: 2, olderThanDays: 30, backup: false, enabled: false });
  check("job saved", job.ok, job);

  // ---- API
  let r = await agent("backupOverview");
  const mine = (r.backups ?? []).filter(x => x.volume === VOL);
  const byId = Object.fromEntries(mine.map(x => [ x.id, x ]));
  check("overview lists the volume's backups, newest first", r.ok && mine.length === 5 && mine[0].id === manual, mine.map(x => x.id));
  check("scheduled: kept by the job, ranked", byId[s1]?.retention?.type === "job" && byId[s1].retention.keep === 2 && byId[s1].retention.rank === 1 && byId[s2]?.retention?.rank === 2 && byId[s3]?.retention?.rank === 3, [ byId[s1]?.retention, byId[s2]?.retention, byId[s3]?.retention ]);
  check("manual: kept until deleted", byId[manual]?.retention?.type === "manual" && byId[damaged]?.retention?.type === "manual");
  check("volume exists / gone", byId[manual]?.volumeExists === true && (r.backups ?? []).find(x => x.id === gone && x.volume === GONE)?.volumeExists === false);
  check("space used and free", r.usedBytes > 0 && r.freeBytes > 0 && r.totalBytes >= r.freeBytes, [ r.usedBytes, r.freeBytes, r.totalBytes ]);
  check("volumes without backup listed, not this one", Array.isArray(r.volumesWithoutBackup) && !r.volumesWithoutBackup.includes(VOL) && r.volumesWithoutBackup.length > 0, r.volumesWithoutBackup);
  check("backup jobs listed", (r.jobs ?? []).some(j => j.target === VOL && j.keep === 2));
  check("nothing tested yet", mine.every(x => !x.test));

  r = await agent("testBackupRestore", VOL, s1);
  check("restore test passes", r.ok && r.test?.ok === true && r.test.files === 2 && r.test.bytes === 12 && r.test.expectedFiles === 2 && r.test.expectedBytes === 12 && r.test.sizeChecked, r);
  const saved = JSON.parse(fs.readFileSync(path.join(ROOT, VOL, s1 + ".json"), "utf-8"));
  check("result kept with the backup", saved.test?.ok === true && !!saved.test.at, saved.test);
  const vols = await agent("volumeList", false);
  check("throwaway volume removed and never listed", vols.ok && !(vols.volumes ?? []).some(v => v.name.startsWith("kontama-restore-test-")) && !fs.readFileSync(path.join(S, "volumes.jsonl"), "utf-8").includes("kontama-restore-test-"));
  r = await agent("testBackupRestore", VOL, damaged);
  check("damaged backup fails the test", r.ok && r.test?.ok === false && /damaged/i.test(r.test.error ?? ""), r);
  r = await agent("testBackupRestore", VOL, "../x");
  check("bad backup id refused", !r.ok, r);
  r = await agent("testBackupRestore", "bad name", s1);
  check("bad volume refused", !r.ok, r);
  r = await main("auditPage", { category: "data", search: VOL });
  check("restore test audited", (r.entries ?? []).some(e => e.action === "backup_tested" && e.target === VOL && e.username === "admin"), (r.entries ?? []).map(e => e.action));

  // ---- Page
  await p.click(".rail__item[aria-label='Backups']");
  await p.waitForSelector(`.backups-group[data-volume='${VOL}']`, { timeout: 15000 });
  check("rail item active", await p.$eval(".rail__item[aria-label='Backups']", x => x.classList.contains("active")));
  check("top bar crumb", /Backups/.test(await p.innerText(".topbar__crumbs")));
  const group = p.locator(`.backups-group[data-volume='${VOL}']`);
  const head = await group.locator(".backups-group__head").innerText();
  check("group head: count, size, job", /5 backups/.test(head) && /job keeps the last 2/i.test(head), head);
  check("rows newest first", (await group.locator(".backups-row[data-backup]").evaluateAll(xs => xs.map(x => x.dataset.backup))).join() === [ manual, s1, s2, s3, damaged ].join());
  const row = id => group.locator(`.backups-row[data-backup='${id}']`);
  check("row: local time, UTC, size, reason", /UTC/.test(await row(manual).innerText()) && /2026-01-04 10:00:00 UTC/.test(await row(manual).innerText()) && /manual/i.test(await row(manual).innerText()), await row(manual).innerText());
  check("retention texts", /1 of 2 kept by the job/.test(await row(s1).innerText()) && /2 of 2: removed at the next run/.test(await row(s2).innerText()) && /until deleted/.test(await row(manual).innerText()), [ await row(s1).innerText(), await row(s2).innerText() ]);
  check("test states", await row(s1).getAttribute("data-test") === "ok" && await row(damaged).getAttribute("data-test") === "failed" && await row(manual).getAttribute("data-test") === "never");
  check("failed test shows why", /damaged/i.test(await row(damaged).innerText()));
  check("volume links to its backups", (await group.locator("a.backups-group__name").getAttribute("href")).includes(`/volumes/${VOL}`) && (await group.locator("a.backups-group__name").getAttribute("href")).includes("tab=backups"));
  check("gone volume marked, no link", /Volume gone/.test(await p.locator(`.backups-group[data-volume='${GONE}']`).innerText()) && await p.locator(`.backups-group[data-volume='${GONE}'] a.backups-group__name`).count() === 0);
  check("space line", /Backups use .+ · .+ free of/.test(await p.innerText(".backups-space")), await p.innerText(".backups-space"));
  const tileText = await p.innerText(".tiles");
  check("tiles", /Not tested/.test(tileText) && /Test failed/.test(tileText) && /Without backup/.test(tileText), tileText);
  await p.screenshot({ path: S + "/backups-page.png" });

  // Test restore from the page
  await row(manual).locator("button.backups-test").click();
  await p.waitForFunction(id => document.querySelector(`.backups-row[data-backup='${id}']`)?.dataset.test === "ok", manual, { timeout: 20000 });
  check("page test passes, toast", /restores/.test(await row(manual).innerText()) && /restores: 2 files/.test(await p.innerText("body")), await row(manual).innerText());

  // Filters, kept in the address
  await p.click(".tile:has-text('Test failed')");
  await p.waitForTimeout(300);
  check("failed filter", await group.locator(".backups-row[data-backup]").count() === 1 && await row(damaged).count() === 1 && p.url().includes("filter=failed"));
  await p.reload();
  await p.waitForSelector(`.backups-row[data-backup='${damaged}']`, { timeout: 15000 });
  check("filter kept after reload", await p.$eval(".tile.active", x => x.innerText).then(t => /Test failed/.test(t)) && await p.locator(`.backups-row[data-backup='${manual}']`).count() === 0);
  await p.click(".tile:has-text('Volume gone')");
  await p.waitForTimeout(300);
  check("gone filter", await p.locator(".backups-group").count() >= 1 && await p.locator(`.backups-group[data-volume='${VOL}']`).count() === 0 && await p.locator(`.backups-group[data-volume='${GONE}']`).count() === 1);
  await p.click(".tile:has-text('Without backup')");
  await p.waitForSelector(".backups-unprotected__item");
  const unprotectedText = await p.innerText(".backups-unprotected");
  check("without-backup list with links", !unprotectedText.includes(VOL) && await p.locator(".backups-unprotected__item a").first().getAttribute("href").then(h => h.includes("tab=backups")), unprotectedText.slice(0, 200));
  await p.click(".tile:has-text('Backups')");
  await p.fill("#backups-search", "bk-gone");
  await p.waitForTimeout(500);
  check("search", await p.locator(".backups-group").count() === 1 && await p.locator(`.backups-group[data-volume='${GONE}']`).count() === 1 && p.url().includes("q=bk-gone"));
  await p.fill("#backups-search", "");
  await p.waitForTimeout(500);

  // Download and delete
  const [ dl ] = await Promise.all([ p.waitForEvent("download"), row(s3).locator("button.backups-download").click() ]);
  const file = S + "/bk-dl.tar.gz";
  await dl.saveAs(file);
  check("download", dl.suggestedFilename() === `${VOL}-${s3}.tar.gz` && zlib.gunzipSync(fs.readFileSync(file)).subarray(257, 262).toString() === "ustar", dl.suggestedFilename());
  await row(s3).locator("button.backups-delete").click();
  await p.waitForSelector(".dk-modal .modal-footer");
  check("delete asks first", /The backup of bk-test_data/.test(await p.innerText(".dk-modal")));
  await p.click(".dk-modal .modal-footer .btn-danger");
  await p.waitForFunction(id => !document.querySelector(`.backups-row[data-backup='${id}']`), s3, { timeout: 10000 });
  check("deleted", !fs.existsSync(path.join(ROOT, VOL, s3 + ".tar.gz")) && /4 backups/.test(await group.locator(".backups-group__head").innerText()));

  // Palette
  await p.keyboard.press("Control+k"); await p.waitForTimeout(500);
  await p.keyboard.type("backups");
  await p.waitForTimeout(300);
  check("palette entry", /Backups/.test(await p.innerText(".dk-palette")));
  await p.keyboard.press("Escape");

  // German
  await p.evaluate(() => localStorage.setItem("locale", "de"));
  await p.reload();
  await p.waitForSelector(`.backups-group[data-volume='${VOL}']`, { timeout: 15000 });
  const de = await p.innerText(".backups-page");
  check("German", /Wiederherstellung testen/.test(de) && /bis zum Löschen/.test(de) && /Job behält die letzten 2/.test(de) && /Nicht getestet|lässt sich wiederherstellen/.test(de), de.slice(0, 300));
  await p.evaluate(() => localStorage.setItem("locale", "en"));

  // Phone
  const m = await (await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await ctx.storageState() })).newPage();
  await m.goto(BASE + "/backups");
  await m.waitForSelector(`.backups-group[data-volume='${VOL}']`, { timeout: 15000 });
  check("phone: storage switch has Backups", /Backups/.test(await m.innerText(".storage-switch")) && await m.$eval(".storage-switch a.active", x => x.innerText).then(t => /Backups/.test(t)));
  check("phone: no sideways scroll", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await m.screenshot({ path: S + "/backups-phone.png" });
  await m.close();

  // Clean up
  await agent("deleteJob", job.job.id);
  await agent("removeVolume", VOL);
  fs.rmSync(path.join(ROOT, VOL), { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, GONE), { recursive: true, force: true });

  check("no page errors", errors.length === 0, errors);
  console.log(`backups: fails=${fails}`); await b.close(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

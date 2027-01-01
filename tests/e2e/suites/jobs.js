// Scheduled jobs (Settings → Scheduled jobs): stack and volume backups with
// retention, image cleanup with pinned images, stack updates, the schedule
// and the activity log. Runs last: the cleanup removes images.
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const BASE = "http://localhost:5001";
const DOCKER_CALLS = path.join(S, "docker-calls.log");
const BACKUPS = path.join(S, "dk-data", "backups", "volumes");
const read = f => { try { return fs.readFileSync(f, "utf-8"); } catch (e) { return ""; } };
const backupsOf = (volume, reason) => {
  const dir = path.join(BACKUPS, volume);
  if (!fs.existsSync(dir)) { return []; }
  return fs.readdirSync(dir).filter(f => f.endsWith(".json")).map(f => JSON.parse(read(path.join(dir, f)))).filter(b => !reason || b.reason === reason);
};

// Images for the cleanup: Kontama's Trivy image (always pinned), an old
// unused one to pin by hand, and an old unused one to go
fs.appendFileSync(path.join(S, "images.jsonl"),
  '{"ID":"sha256:job1","Repository":"aquasec/trivy","Tag":"0.77.0","Size":"180MB","CreatedAt":"2026-01-01 09:00:00 +0100 CET"}\n' +
  '{"ID":"sha256:job2","Repository":"keepme/tool","Tag":"2","Size":"20MB","CreatedAt":"2026-01-01 09:00:00 +0100 CET"}\n' +
  '{"ID":"sha256:job3","Repository":"oldjunk/app","Tag":"1","Size":"30MB","CreatedAt":"2026-01-01 09:00:00 +0100 CET"}\n');

(async () => {
  const b = await chromium.launch(); const errors = [];
  const ctx = await b.newContext({ viewport: { width: 1400, height: 1000 } });
  const p = await ctx.newPage();
  p.on("pageerror", e => errors.push(e.message));
  p.on("console", m => m.type() === "error" && (m.location().url ?? "").startsWith(BASE) && errors.push(`${m.text()} ${m.location().url}`));
  await p.goto(BASE + "/settings/jobs");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
  await p.waitForSelector(".jobs-page", { timeout: 15000 });
  const agent = (...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", ...a, r)), args);
  const row = id => `.job-row[data-job='${id}']`;
  /** Wait until a job has run (asks the server; the page polls only after its own Run now) */
  const waitRun = async (id, since) => {
    for (let i = 0; i < 60; i++) {
      const job = (await agent("listJobs")).jobs.find(j => j.id === id);
      if (job && !job.running && job.lastRunAt && job.lastRunAt !== since) { return job; }
      await p.waitForTimeout(500);
    }
    return null;
  };
  const waitDone = async id => p.waitForFunction(sel => { const el = document.querySelector(sel); return el && !el.querySelector(".jobs__last--running") && el.querySelector(".job-last"); }, row(id), { timeout: 30000 }).catch(() => {});

  await p.waitForSelector(".jobs__empty, .job-row", { timeout: 10000 });
  check("empty at first", (await p.innerText(".jobs-page")).includes("No jobs yet"));
  check("in the settings menu", await p.locator(".settings a[href*='/settings/jobs'], .settings__nav a:has-text('Scheduled jobs')").count() >= 1);
  // The pins come with their own request, after the job list
  await p.waitForSelector(".pin-row", { timeout: 10000 }).catch(() => {});
  const corePins = await p.locator(".pin-row").evaluateAll(rows => rows.map(r => r.dataset.repo + (r.querySelector(".pin-remove") ? "" : " core")));
  check("Kontama's images pinned from the start", corePins.includes("aquasec/trivy core") && corePins.includes("ghcr.io/sigstore/cosign/cosign core") && corePins.includes("busybox core"), corePins);

  // A weekly backup of the nextcloud stack, keeping 2
  await p.click("#job-add");
  await p.waitForSelector(".job-form");
  check("dialog: server time zone named", (await p.innerText(".job-form")).includes("Server time"));
  await p.selectOption("#job-target", "nextcloud");
  await p.selectOption("#job-frequency", "weekly");
  await p.selectOption("#job-weekday", "0");
  await p.fill("#job-time", "04:30");
  await p.fill("#job-keep", "2");
  await p.screenshot({ path: path.join(S, "jobs-dialog.png") });
  await p.click(".modal-footer >> text=Save");
  await p.waitForSelector(".job-row", { timeout: 5000 });
  let list = await agent("listJobs");
  const stackJob = list.jobs[0];
  check("saved: stack backup", list.ok && stackJob.kind === "backup" && stackJob.targetType === "stack" && stackJob.target === "nextcloud" && stackJob.keep === 2, list);
  const next = new Date(stackJob.nextRunAt);
  check("next run: a Sunday at 04:30, within a week", next.getDay() === 0 && next.getHours() === 4 && next.getMinutes() === 30 && next - Date.now() > 0 && next - Date.now() <= 7 * 864e5, stackJob.nextRunAt);
  const text = await p.innerText(row(stackJob.id));
  check("row: title and schedule", text.includes("Back up stack nextcloud") && text.includes("Every Sunday at 04:30, keeps 2") && await p.locator(`${row(stackJob.id)} .job-next`).count() === 1, text);

  // A backup made by hand stays, whatever the retention
  await agent("backupVolume", "nextcloud_db");
  const manual = backupsOf("nextcloud_db").length;

  // 5.11 A finished one-off container (a migration) doesn't make the stack count as stopped
  const LS = path.join(S, "ls.json");
  fs.writeFileSync(LS, JSON.stringify([ [ "demo", "running(1)" ], [ "nextcloud", "exited(1), running(3)" ], [ "jellyfin", "exited(1), running(2)" ], [ "paperless", "exited(1)" ] ]
    .map(([ Name, Status ]) => ({ Name, Status, ConfigFiles: `/x/${Name}/compose.yaml` }))));

  // Run it three times: two scheduled backups per volume are kept
  for (let i = 0; i < 3; i++) {
    await p.click(`${row(stackJob.id)} .job-run`);
    await p.waitForSelector(`${row(stackJob.id)} .jobs__last--running`, { timeout: 3000 }).catch(() => {});
    await waitDone(stackJob.id);
    await p.waitForTimeout(1100);
  }
  const last = (await p.innerText(`${row(stackJob.id)} .job-last`)).trim();
  check("ran: both volumes, old ones removed", last.startsWith("Ran") && last.includes("2 volumes backed up") && last.includes("2 old removed"), last);
  check("retention: 2 scheduled backups per volume", backupsOf("nextcloud_db", "scheduled").length === 2 && backupsOf("nextcloud_nextcloud-data", "scheduled").length === 2,
    [ backupsOf("nextcloud_db", "scheduled").length, backupsOf("nextcloud_nextcloud-data", "scheduled").length ]);
  check("retention: the hand-made backup stays", backupsOf("nextcloud_db").filter(b => b.reason !== "scheduled").length === manual && manual >= 1, manual);
  check("backups say which stack", backupsOf("nextcloud_db", "scheduled").every(b => b.stack === "nextcloud"));
  check("stack stopped for the backup", read(DOCKER_CALLS).split("\n").some(l => l.startsWith("nextcloud compose") && l.includes(" stop")));
  check("5.11 only the services that ran start again", read(DOCKER_CALLS).split("\n").some(l => /^nextcloud compose .*start app db redis$/.test(l)), read(DOCKER_CALLS).split("\n").filter(l => l.includes(" start")));
  await p.screenshot({ path: path.join(S, "jobs.png") });

  // A daily backup of one volume
  await p.click("#job-add");
  await p.selectOption("#job-target-type", "volume");
  await p.selectOption("#job-target", "paperless_data");
  await p.fill("#job-keep", "1");
  await p.click(".modal-footer >> text=Save");
  await p.waitForTimeout(500);
  list = await agent("listJobs");
  const volJob = list.jobs.find(j => j.targetType === "volume");
  check("saved: volume backup, daily at 03:00", volJob && volJob.target === "paperless_data" && volJob.frequency === "daily" && volJob.time === "03:00", volJob);
  const firstRun = await (agent("runJob", volJob.id), waitRun(volJob.id, null)); await p.waitForTimeout(1100);
  await agent("runJob", volJob.id); await waitRun(volJob.id, firstRun?.lastRunAt);
  check("volume backup: keeps 1", backupsOf("paperless_data", "scheduled").length === 1, backupsOf("paperless_data").length);
  check("volume backup: stack not stopped", !read(DOCKER_CALLS).split("\n").some(l => l.startsWith("paperless compose") && l.includes(" stop")));

  // Wrong input is refused
  const bad = await agent("saveJob", null, { kind: "backup", targetType: "volume", target: "x; rm -rf /", frequency: "daily", time: "03:00" });
  const badTime = await agent("saveJob", null, { kind: "image_cleanup", frequency: "daily", time: "25:00" });
  check("invalid volume and time refused", !bad.ok && !badTime.ok, [ bad, badTime ]);

  // Pin an image on its page
  await p.goto(BASE + "/images/sha256:job2");
  await p.waitForSelector(".image-page__facts", { timeout: 10000 });
  await p.click(".image-page__more button");
  await p.click(".image-page__pin");
  await p.waitForSelector(".image-page__pinned", { timeout: 5000 }).catch(() => {});
  check("image page: pinned chip", (await p.locator(".image-page__pinned").innerText().catch(() => "")).includes("Pinned"));
  await p.goto(BASE + "/images/sha256:job1");
  await p.waitForSelector(".image-page__facts", { timeout: 10000 });
  await p.click(".image-page__more button");
  check("image page: Kontama's own can't be unpinned", await p.locator(".image-page__pin").count() === 0 && await p.locator(".image-page__pinned").count() === 1);
  await p.keyboard.press("Escape");

  // Clean up unused images older than 30 days
  await p.goto(BASE + "/settings/jobs");
  await p.waitForSelector(".job-row", { timeout: 10000 });
  // The pins load on their own, after the jobs
  await p.waitForSelector(".pin-row[data-repo='keepme/tool'] .pin-remove", { timeout: 5000 }).catch(() => {});
  check("jobs page lists the new pin", await p.locator(".pin-row[data-repo='keepme/tool'] .pin-remove").count() === 1);
  await p.click("#job-add");
  await p.selectOption("#job-kind", "image_cleanup");
  check("cleanup: days field", await p.locator("#job-days").inputValue() === "30");
  await p.click(".modal-footer >> text=Save");
  await p.waitForTimeout(500);
  list = await agent("listJobs");
  const cleanJob = list.jobs.find(j => j.kind === "image_cleanup");
  await agent("runJob", cleanJob.id); await waitRun(cleanJob.id, null);
  const imgs = read(path.join(S, "images.jsonl"));
  check("cleanup: old unused image removed", !imgs.includes("oldjunk/app"));
  check("cleanup: pinned and Kontama's images kept", imgs.includes("keepme/tool") && imgs.includes("aquasec/trivy"));
  check("cleanup: images in use kept", imgs.includes("sha256:aaa1") && imgs.includes("sha256:eee5"));
  await p.reload(); await p.waitForSelector(`${row(cleanJob.id)} .job-last`, { timeout: 10000 }).catch(() => {});
  const cleanText = await p.innerText(`${row(cleanJob.id)} .job-last`).catch(() => "");
  check("cleanup: says what it freed", /\d+ images? removed, .+ freed/.test(cleanText), cleanText);

  // Update a stack: only when an image has a new image for its tag
  const upd = await agent("saveJob", null, { kind: "stack_update", target: "jellyfin", frequency: "daily", time: "05:00", backup: true });
  check("saved: stack update", upd.ok && upd.job.targetType === "stack" && upd.job.backup === true, upd);
  const before = read(DOCKER_CALLS).split("\n").filter(l => l.startsWith("jellyfin compose") && l.includes(" up ")).length;
  await agent("runJob", upd.job.id);
  const updDone = await waitRun(upd.job.id, null) ?? {};
  check("update: ran", updDone.lastResult === "ok" && (updDone.lastSummary?.images ?? []).includes("localhost:5055/jellyfin:latest"), updDone);
  check("update: restarted", read(DOCKER_CALLS).split("\n").filter(l => l.startsWith("jellyfin compose") && l.includes(" up ")).length > before);
  check("5.11 update: stopped for the backup", read(DOCKER_CALLS).split("\n").some(l => l.startsWith("jellyfin compose") && l.includes(" stop")));
  check("update: backup first", backupsOf("jellyfin_config", "before-update").length >= 1);
  const upToDate = await agent("saveJob", null, { kind: "stack_update", target: "demo", frequency: "daily", time: "05:00", backup: false });
  await agent("runJob", upToDate.job.id);
  const skipped = await waitRun(upToDate.job.id, null) ?? {};
  check("update: up to date, nothing to do", skipped.lastResult === "skipped" && skipped.lastSummary?.key === "upToDate", skipped);

  fs.unlinkSync(LS);

  // Off and on, edit, delete
  await p.reload(); await p.waitForSelector(".job-row", { timeout: 10000 });
  await p.click(`${row(stackJob.id)} .job-enabled`);
  await p.waitForTimeout(500);
  list = await agent("listJobs");
  check("turned off: no next run", list.jobs.find(j => j.id === stackJob.id).enabled === false && list.jobs.find(j => j.id === stackJob.id).nextRunAt === null);
  check("turned off: row says no next run", await p.locator(`${row(stackJob.id)} .job-next`).count() === 0);
  await p.click(`${row(stackJob.id)} .job-enabled`);
  await p.waitForTimeout(500);
  list = await agent("listJobs");
  check("turned on again: next run", list.jobs.find(j => j.id === stackJob.id).nextRunAt !== null);
  await p.click(`${row(volJob.id)} .job-menu button`);
  await p.locator("[role=menuitem]:visible", { hasText: "Edit" }).click();
  await p.fill("#job-time", "02:15");
  await p.click(".modal-footer >> text=Save");
  await p.waitForTimeout(500);
  check("edited: new time", (await p.innerText(row(volJob.id))).includes("Daily at 02:15"));
  await p.click(`${row(volJob.id)} .job-menu button`);
  await p.locator("[role=menuitem]:visible", { hasText: "Delete job" }).click();
  await p.click(".modal-footer >> text=Delete job");
  await p.waitForTimeout(500);
  check("deleted", await p.locator(row(volJob.id)).count() === 0 && (await agent("listJobs")).jobs.every(j => j.id !== volJob.id));
  check("deleted: its backups stay", backupsOf("paperless_data", "scheduled").length === 1);

  // Unpin on the jobs page
  await p.click(".pin-row[data-repo='keepme/tool'] .pin-remove");
  await p.waitForTimeout(400);
  check("unpinned", await p.locator(".pin-row[data-repo='keepme/tool']").count() === 0);

  // Activity log on the home page
  await p.goto(BASE + "/");
  await p.waitForSelector(".activity", { timeout: 10000 }).catch(() => {});
  const activity = await p.locator(".activity").innerText().catch(() => "");
  check("activity: scheduled backup and update", activity.includes("nextcloud scheduled backup") && activity.includes("jellyfin scheduled update"), activity.slice(0, 600));
  check("activity: cleanup without a stack", activity.includes("Scheduled image cleanup"), activity.slice(0, 600));

  // German
  await p.evaluate(() => localStorage.setItem("locale", "de"));
  await p.goto(BASE + "/settings/jobs"); await p.waitForSelector(".job-row", { timeout: 10000 });
  // The German texts load after the page; wait for them
  await p.waitForFunction(() => document.querySelector(".jobs-page")?.innerText.includes("Geplante Jobs"), null, { timeout: 10000 }).catch(() => {});
  const de = await p.innerText(".jobs-page");
  check("German", de.includes("Geplante Jobs") && de.includes("Jeden Sonntag um 04:30") && de.includes("2 Volumes gesichert") && de.includes("Nichts zu tun") && de.includes("aktuell"), de.slice(0, 800));
  await p.screenshot({ path: path.join(S, "jobs-de.png") });
  await p.evaluate(() => localStorage.setItem("locale", "en"));

  // Phone
  const m = await (await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await ctx.storageState() })).newPage();
  await m.goto(BASE + "/settings/jobs"); await m.waitForSelector(".job-row", { timeout: 10000 });
  check("phone: no sideways scroll", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await m.screenshot({ path: path.join(S, "jobs-phone.png") });

  // 14.1 Each job's retention counts only its own backups (daily keep 1, weekly keep 3)
  const mk = async (frequency, keep) => (await agent("saveJob", null, { kind: "backup", targetType: "volume", target: "paperless_data", frequency, weekday: 0, time: "04:00", keep })).job.id;
  const dailyId = await mk("daily", 1);
  const weeklyId = await mk("weekly", 3);
  const runTwice = async id => { let run = null; for (let i = 0; i < 2; i++) { run = await (agent("runJob", id), waitRun(id, run?.lastRunAt)); await p.waitForTimeout(1100); } };
  const ofJob = id => backupsOf("paperless_data", "scheduled").filter(b => b.job === id).length;
  await runTwice(dailyId);
  await runTwice(weeklyId);
  check("14.1 second job keeps its own and leaves the first job's", ofJob(weeklyId) === 2 && ofJob(dailyId) === 1, backupsOf("paperless_data", "scheduled").map(b => b.job));
  await runTwice(dailyId);
  check("14.1 daily job (keep 1) no longer removes the weekly backups", ofJob(weeklyId) === 2 && ofJob(dailyId) === 1, backupsOf("paperless_data", "scheduled").map(b => b.job));
  const ov = (await agent("backupOverview")).backups?.filter(b => b.volume === "paperless_data" && b.reason === "scheduled" && [ dailyId, weeklyId ].includes(b.job)) ?? [];
  check("14.1 backup overview: retention per job", ov.filter(b => b.job === weeklyId).every(b => b.retention?.jobId === weeklyId && b.retention.keep === 3)
    && ov.filter(b => b.job === dailyId).every(b => b.retention?.jobId === dailyId && b.retention.keep === 1) && ov.length === 3, ov.map(b => b.retention));
  await agent("deleteJob", dailyId); await agent("deleteJob", weeklyId);

  // 5.16 The folder isn't called like the compose project: an upper case letter, or a name the compose file sets
  fs.writeFileSync(LS, JSON.stringify([ { Name: "jellyfin", Status: "exited(1), running(2)", ConfigFiles: "/x/jellyfin/compose.yaml" } ]));
  const stacks = path.join(S, "dk-stacks");
  const jellyYAML = read(path.join(stacks, "jellyfin", "compose.yaml"));
  let folder = "jellyfin";
  for (const [ name, prefix ] of [ [ "Jellyfin", "" ], [ "media", "name: jellyfin\n" ] ]) {
    fs.renameSync(path.join(stacks, folder), path.join(stacks, name));
    folder = name;
    fs.writeFileSync(path.join(stacks, name, "compose.yaml"), prefix + jellyYAML);
    const mine = () => read(DOCKER_CALLS).split("\n").filter(l => l.startsWith(`${name} compose`));
    const res = await agent("updateStack", name, { backup: true });
    const ran = mine();
    check(`5.16 ${name}: update stops, backs up and starts the running stack`, res.ok && ran.some(l => l.includes(" stop")) && ran.some(l => l.includes(" up ")) && backupsOf("jellyfin_config", "before-update").some(x => x.stack === name), [ res, ran ]);
    const made = await agent("saveJob", null, { kind: "backup", targetType: "stack", target: name, frequency: "daily", time: "03:00", keep: 1 });
    await agent("runJob", made.job.id);
    const done = await waitRun(made.job.id, null) ?? {};
    const after = mine().slice(ran.length);
    check(`5.16 ${name}: scheduled backup stops the stack and starts what ran`, done.lastResult === "ok" && after.some(l => l.includes(" stop")) && after.some(l => / start jellyfin worker$/.test(l)), [ done, after ]);
    await agent("deleteJob", made.job.id);
  }
  fs.renameSync(path.join(stacks, folder), path.join(stacks, "jellyfin"));
  fs.writeFileSync(path.join(stacks, "jellyfin", "compose.yaml"), jellyYAML);
  fs.unlinkSync(LS);

  check("no page errors", errors.length === 0, errors);
  await b.close();
  console.log(fails ? `${fails} FAILED` : "all passed");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

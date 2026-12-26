// Headless agents: install dialog, join with a token, stacks through the link, reconnect, removal
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const { io } = require("socket.io-client");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const PW = "Sh0tsPassw0rd!x";
const BASE = "http://localhost:5001";
const W = process.env.E2E_WORK;
const REPO = process.env.E2E_REPO;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(250); } return null; };

const DATA = path.join(W, "agent-data");
const STACKS = path.join(W, "agent-stacks");
let agentProc = null;
let agentLog = "";
const startAgent = (env) => {
  agentLog = "";
  // Its own process group: npx doesn't pass signals on to tsx
  agentProc = spawn("npx", [ "tsx", path.join(REPO, "backend/agent.ts") ], {
    cwd: REPO,
    detached: true,
    env: { ...process.env, PATH: `${W}/fakebin:${process.env.PATH}`, KONTAMA_DATA_DIR: DATA, KONTAMA_STACKS_DIR: STACKS, KONTAMA_CONTROL_URL: BASE, KONTAMA_AGENT_CONTAINER: "kontama-agent-e2e", ...env },
  });
  agentProc.stdout.on("data", d => { agentLog += d; });
  agentProc.stderr.on("data", d => { agentLog += d; });
};
const stopAgent = async () => {
  if (agentProc && agentProc.exitCode === null) {
    const done = new Promise(r => agentProc.once("exit", r));
    process.kill(-agentProc.pid, "SIGTERM");
    await Promise.race([ done, sleep(8000) ]);
    if (agentProc.exitCode === null) process.kill(-agentProc.pid, "SIGKILL");
  }
  agentProc = null;
};

(async () => {
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.rmSync(STACKS, { recursive: true, force: true });
  fs.mkdirSync(path.join(STACKS, "edgeapp"), { recursive: true });
  fs.writeFileSync(path.join(STACKS, "edgeapp", "compose.yaml"), "services:\n  web:\n    image: nginx:1.27\n");

  const b = await chromium.launch(); const errors = [];
  const p = await (await b.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  p.on("pageerror", e => errors.push(e.message));
  await p.goto(BASE + "/settings/hosts");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", PW); await p.click("button[type=submit]");
  await p.waitForSelector(".hosts__row", { timeout: 15000 });
  const root = "document.querySelector('#app')._vnode.component.proxy";
  const main = (...x) => p.evaluate(([r, x]) => new Promise(res => eval(r).getSocket().emit(...x, res)), [ root, x ]);
  const agent = (...x) => p.evaluate(([r, x]) => new Promise(res => eval(r).emitAgent(...x, res)), [ root, x ]);
  const row = () => p.$$eval(".hosts__row", els => els.map(e => e.textContent.replace(/\s+/g, " ").trim()).find(t => t.includes("Edge Box")) ?? "");

  // One host: nothing to switch
  await p.goto(BASE + "/images"); await p.waitForSelector(".topbar__search");
  check("one host: no host switcher", await p.waitForFunction(r => eval(r).agentCount === 1, root).then(() => p.locator(".host-switcher").count()) === 0);
  await p.goto(BASE + "/settings/hosts"); await p.waitForSelector(".hosts__row", { timeout: 15000 });

  // Install dialog: a name, then the compose file with a join token
  await p.click(".hosts__install");
  check("install dialog opens", await p.isVisible("#agent-install-name"));
  await p.click(".modal-footer button:has-text('Create join token')");
  check("a name is required", await p.isVisible("#agent-install-name"));
  await p.fill("#agent-install-name", "Edge Box");
  await p.click(".modal-footer button:has-text('Create join token')");
  await p.waitForSelector("#agent-compose", { timeout: 8000 });
  const compose = await p.textContent("#agent-compose");
  const token = /KONTAMA_JOIN_TOKEN: (kj_\S+)/.exec(compose)?.[1];
  check("compose file has the control URL", compose.includes(`KONTAMA_CONTROL_URL: ${BASE}`), compose);
  check("compose file has a join token", !!token, compose);
  check("compose file uses the agent image", compose.includes("image: ghcr.io/thoemmy/kontama-agent:1"), compose);
  check("compose file mounts the Docker socket", compose.includes("/var/run/docker.sock:/var/run/docker.sock"), compose);
  check("endpoint is shown", (await p.textContent(".hosts__install-result")).includes("edge-box"));
  await p.click(".modal-footer button:has-text('Close')");
  check("dialog closes", await p.waitForSelector("#agent-compose", { state: "detached", timeout: 5000 }).then(() => true, () => false));

  const taken = await main("agentJoinToken", { name: "Edge Box" });
  check("open token for the same name is replaced", taken.ok && taken.endpoint === "edge-box", taken);
  const second = taken.token;
  const bad = await main("agentJoinToken", { name: "!!!" });
  check("name without letters refused", !bad.ok && bad.msg === "agentNameInvalid", bad);

  // The first token was replaced: it doesn't work any more
  const tryJoin = (auth) => new Promise(res => {
    const s = io(BASE + "/agent-link", { transports: [ "websocket" ], reconnection: false, auth });
    s.on("connect", () => { s.disconnect(); res("connected"); });
    s.on("connect_error", e => res(e.message));
  });
  check("replaced token refused", await tryJoin({ token }) === "joinTokenInvalid");
  check("unknown agent refused", await tryJoin({ id: 999, secret: "x" }) === "agentUnknown");

  // Start the agent with the valid token
  startAgent({ KONTAMA_JOIN_TOKEN: second });
  const online = await until(async () => (await row()).includes("1 stack") || (await row()).match(/\d+ stacks?/) ? await row() : null, 40000);
  check("agent appears online without a reload", !!online, [ await row(), agentLog.slice(-800) ]);
  check("labelled as Agent", (online ?? "").includes("Agent"), online);
  check("host name shown", (online ?? "").includes("edge-box ·"), online);
  const creds = JSON.parse(fs.readFileSync(path.join(DATA, "agent-credentials.json"), "utf8"));
  check("agent keeps id and secret", creds.endpoint === "edge-box" && typeof creds.secret === "string" && creds.secret.length > 20, { ...creds, secret: "…" });
  check("credentials readable only by the agent", (fs.statSync(path.join(DATA, "agent-credentials.json")).mode & 0o077) === 0);
  check("token used once", await tryJoin({ token: second }) === "joinTokenInvalid");

  // Stacks through the link
  const listed = await until(() => p.evaluate(r => Object.keys(eval(r).allAgentStackList["edge-box"]?.stackList ?? {}), root).then(l => l.includes("edgeapp") ? l : null));
  check("agent stack in the lists", !!listed, listed);
  const st = await agent("edge-box", "getStack", "edgeapp");
  check("getStack through the link", st.ok && st.stack?.name === "edgeapp" && st.stack?.endpoint === "edge-box", st);
  await p.goto(BASE + "/compose/edgeapp/edge-box");
  check("stack page opens", await p.waitForSelector(".stack-toolbar", { timeout: 15000 }).then(() => true, () => false));
  const yaml = await until(() => p.evaluate(() => document.body.innerText.includes("nginx:1.27")));
  check("compose file of the agent shown", !!yaml);
  const up = await agent("edge-box", "startStack", "edgeapp");
  check("start a stack on the agent", up.ok, up);
  // Containers without a stack, through the link
  const loose = await agent("edge-box", "containerList");
  check("containers without a stack on the agent", loose.ok && loose.containers.some(c => c.name === "portainer"), loose);
  const cStop = await agent("edge-box", "stopContainer", "portainer");
  const cStart = await agent("edge-box", "startContainer", "portainer");
  check("stop and start one on the agent", cStop.ok && cStart.ok, [ cStop, cStart ]);
  const cLogs = await agent("edge-box", "containerLogs", "portainer");
  check("its logs open on the agent", cLogs.ok && cLogs.terminal === "container-logs-edge-box-portainer", cLogs);
  // The agent signed the session in as the same user, with the same role
  const users = await new Promise(res => {
    const sqlite = require(path.join(REPO, "node_modules/@louislam/sqlite3"));
    const db = new sqlite.Database(path.join(DATA, "kontama.db"));
    db.all("SELECT username, role, auth_source FROM user", (e, rows) => { db.close(); res(rows ?? [ String(e) ]); });
  });
  check("agent has the user with the role from the main instance", users.some(u => u.username === "admin" && u.role === "admin" && u.auth_source === "control"), users);

  // A long answer: 4000 vulnerabilities are more than socket.io's 1 MB default, which ended the link
  const agentDb = (sql, params) => new Promise((res, rej) => {
    const sqlite = require(path.join(REPO, "node_modules/@louislam/sqlite3"));
    const db = new sqlite.Database(path.join(DATA, "kontama.db"));
    db.run(sql, params, e => { db.close(); e ? rej(e) : res(); });
  });
  const findings = JSON.stringify(Array.from({ length: 4000 }, (_, i) => ({
    id: `CVE-2020-${10000 + i}`, pkg: `package-${i}`, installed: "1.0.0", fixed: "1.0.1", severity: "high",
    title: `Finding ${i} `.padEnd(200, "x"), url: `https://example.com/CVE-2020-${10000 + i}`, target: "debian", cvss: 7.5,
  })));
  await agentDb("INSERT INTO image_scan (image_id, image_ref, scanned_at, high, findings) VALUES (?, ?, ?, ?, ?)",
    [ "sha256:aaa1", "nextcloud:29-apache", new Date().toISOString(), 4000, findings ]);
  const long = await Promise.race([ agent("edge-box", "securityOverview"), sleep(15000).then(() => null) ]);
  const longSize = JSON.stringify(long ?? "").length;
  check("an answer over 1 MB comes through the link", long?.ok && long.overview.vulns.length === 4000 && longSize > 1e6, [ long?.msg, long?.overview?.vulns?.length, longSize ]);
  check("the link stays up", !agentLog.includes("Disconnected from"), agentLog.slice(-600));
  await agentDb("DELETE FROM image_scan WHERE image_id = ?", [ "sha256:aaa1" ]);

  // A viewer: the main instance refuses before the agent sees it
  const vera = await main("addUser", { username: "vera", password: PW + "v", role: "viewer" });
  // Overview: CPU and memory of the agent too. Made-up figures, as both run on this machine
  await p.goto(BASE + "/"); await p.waitForSelector(".hosts__row:has-text('Edge Box') .hosts__load", { timeout: 20000 });
  await p.evaluate(r => {
    const o = eval(r); const real = o.emitAgent.bind(o);
    const figures = { "": [ 10, 4, 2e9 ], "edge-box": [ 90, 12, 9.5e9 ] };
    o.emitAgent = (endpoint, event, ...rest) => {
      if (event !== "hostOverview") return real(endpoint, event, ...rest);
      const [ percent, cores, usedBytes ] = figures[endpoint];
      rest.at(-1)({ ok: true, overview: { cpu: { percent, cores, load: 1 }, memory: { usedBytes, totalBytes: 10e9 }, containers: [] } });
    };
    document.dispatchEvent(new Event("visibilitychange"));
  }, root);
  const kpi = n => p.$eval(`.kpi >> nth=${n}`, e => e.textContent.replace(/\s+/g, " ").trim());
  await until(async () => (await kpi(2)).includes("70"), 8000);
  check("overview: CPU of all hosts, by cores", /CPU, 2 hosts\s*70\s*%/.test(await kpi(2)), await kpi(2));
  check("overview: busiest host named", (await kpi(2)).includes("max. 90% · Edge Box"), await kpi(2));
  check("overview: memory of all hosts", /Memory, 2 hosts\s*11\.5\s*\/ 20\.0 GB/.test(await kpi(3)) && (await kpi(3)).includes("max. 95% · Edge Box"), await kpi(3));
  check("overview: a busy host sets the colour", await p.locator(".kpi__fill--warning").count() === 2);
  check("overview: load in the agent's row", /90%.*9\.5 \/ 10\.0 GB/.test(await row()), await row());

  await p.evaluate(r => { eval(r).agentStatusList["edge-box"] = "offline"; }, root);
  await until(async () => (await kpi(2)).includes("Host CPU"), 3000);
  check("overview: an offline host doesn't count", /Host CPU\s*10\s*%/.test(await kpi(2)) && await p.locator(".hosts__load").count() === 1, await kpi(2));
  await p.goto(BASE + "/settings/hosts"); await p.waitForSelector(".hosts__row");

  const v = await (await b.newContext()).newPage();
  await v.goto(BASE + "/stacks");
  await v.fill("#floatingInput", "vera"); await v.fill("#floatingPassword", PW + "v"); await v.click("button[type=submit]");
  await v.waitForSelector(".rail__item", { timeout: 15000 });
  const vAgent = (...x) => v.evaluate(([r, x]) => new Promise(res => eval(r).emitAgent(...x, res)), [ root, x ]);
  await until(() => v.evaluate(r => eval(r).agentStatusList["edge-box"] === "online", root));
  const vSee = await vAgent("edge-box", "getStack", "edgeapp");
  check("viewer: can read on the agent", vSee.ok, vSee);
  const vStop = await vAgent("edge-box", "stopStack", "edgeapp");
  check("viewer: stopping refused", !vStop?.ok, vStop);
  await v.context().close();
  await main("deleteUser", vera.user?.id);

  // Host switcher: in the top bar, on pages that belong to a host
  const sw = ".topbar .host-switcher";
  const at = () => p.evaluate(() => location.pathname + location.search);
  const goes = url => p.waitForURL(BASE + url, { timeout: 5000 }).then(() => true, () => false);
  const nav = to => p.click(`.rail__item[href^='${to}']`);
  const shows = () => p.locator(`${sw} .host-switcher__btn`).innerText();
  const pick = async (page, scope, host) => { await page.click(`${scope} .host-switcher__btn`); await page.click(`${scope} [data-host='${host}']`); };
  await nav("/images"); await p.waitForSelector(sw);
  check("switcher starts on this host", await shows() === "This host" && await at() === "/images", [ await shows(), await at() ]);
  await pick(p, sw, "edge-box");
  check("switcher: another host goes into the address", await goes("/images?host=edge-box") && await shows() === "Edge Box", [ await at(), await shows() ]);
  await nav("/volumes");
  check("the host stays on the next page", await goes("/volumes?host=edge-box") && await shows() === "Edge Box", await at());
  await p.click(".vol-table a[href^='/volumes/'], a[href^='/volumes/old-wiki_data']");
  check("a volume's page is on the host", await p.waitForURL(u => u.pathname.startsWith("/volumes/") && u.searchParams.get("host") === "edge-box", { timeout: 5000 }).then(() => true, () => false), await at());
  await pick(p, sw, "local");
  check("on a volume's page another host opens its list", await goes("/volumes"), await at());
  await pick(p, sw, "edge-box"); await goes("/volumes?host=edge-box");
  await nav("/stacks"); await p.waitForURL(BASE + "/stacks");
  check("no switcher on pages of all hosts without a filter", await p.locator(".host-switcher").count() === 0);
  await p.reload(); await p.waitForSelector(".rail__item");
  await nav("/console");
  check("console opens on the chosen host, after a reload too", await goes("/console/edge-box") && await p.waitForSelector(sw).then(shows) === "Edge Box", await at());
  await pick(p, sw, "local");
  check("console on this host", await goes("/console"), await at());
  await p.goto(BASE + "/settings/jobs?host=edge-box"); await p.waitForSelector(sw);
  check("an address with a host still works", await shows() === "Edge Box", await shows());
  await p.click(".settings__link[href^='/settings/registries']");
  check("settings pages keep the host", await goes("/settings/registries?host=edge-box"), await at());
  await p.click(".settings__link[href^='/settings/general']"); await p.waitForURL(BASE + "/settings/general");
  check("no switcher on settings of the main instance", await p.locator(".host-switcher").count() === 0);

  // Pages for all hosts: "All hosts" until one is picked
  await nav("/backups"); await p.waitForSelector(sw);
  check("backups start with all hosts", await shows() === "All hosts" && await at() === "/backups", [ await shows(), await at() ]);
  const spaces = n => p.waitForFunction(n => document.querySelectorAll(".backups-space__host").length === n, n, { timeout: 8000 }).then(() => true, () => false);
  check("backups of both hosts", await spaces(2));
  await pick(p, sw, "local");
  check("backups of this host only", await goes("/backups?host=") && await spaces(1) && await p.locator(".backups-space__host[data-host='local']").count() === 1, await at());
  await p.fill("#backups-search", "wiki");
  check("the search keeps the host", await goes("/backups?host=&q=wiki"), await at());
  await p.reload(); await p.waitForSelector(sw);
  check("this host is kept after a reload", await shows() === "This host", await shows());
  await pick(p, sw, "*");
  check("back to all hosts", await goes("/backups?q=wiki") && await spaces(2), await at());
  await p.goto(BASE + "/logs/activity?host=edge-box"); await p.waitForSelector(".logs-row__host");
  check("activity of one host", (await p.locator(".logs-row__host").allInnerTexts()).every(h => h === "Edge Box"));
  await p.click("#logs-tab-server");
  check("server log on the chosen host", await goes("/logs/server?host=edge-box") && await shows() === "Edge Box", await at());
  await p.waitForFunction(() => document.querySelectorAll(".server-log [role=row], .server-line, .logs-row").length > 0, undefined, { timeout: 8000 }).catch(() => undefined);
  await p.click("#logs-tab-audit"); await p.waitForURL(BASE + "/logs/audit");
  check("no switcher on the audit log", await p.locator(".host-switcher").count() === 0);

  // Keyboard, and the search with many hosts
  await p.goto(BASE + "/networks"); await p.waitForSelector(sw);
  await p.focus(`${sw} .host-switcher__btn`);
  await p.keyboard.press("ArrowDown"); await p.waitForSelector(`${sw} [role=listbox]`);
  check("few hosts: no search field", await p.locator(`${sw} .host-switcher__search`).count() === 0);
  await p.keyboard.press("ArrowDown"); await p.keyboard.press("Enter");
  check("keyboard: pick a host", await goes("/networks?host=edge-box"), await at());
  check("keyboard: focus back on the button", await p.evaluate(() => document.activeElement?.className.includes("host-switcher__btn")));
  await p.keyboard.press("Enter"); await p.waitForSelector(`${sw} [role=listbox]`); await p.keyboard.press("Escape");
  check("keyboard: Escape closes", await p.locator(`${sw} [role=listbox]`).count() === 0 && await at() === "/networks?host=edge-box");
  await p.evaluate(r => { const o = eval(r); for (let i = 1; i <= 6; i++) { o.agentList[`rack-${i}`] = { endpoint: `rack-${i}`, name: `Rack ${i}`, url: "" }; o.agentStatusList[`rack-${i}`] = i === 3 ? "offline" : "online"; } }, root);
  await p.click(`${sw} .host-switcher__btn`);
  await p.fill(`${sw} .host-switcher__search`, "rack");
  check("search narrows the hosts", await p.locator(`${sw} [role=option]`).count() === 6);
  const down = p.locator(`${sw} [data-host='rack-3']`);
  check("offline host says so and can't be picked", await down.getAttribute("aria-disabled") === "true" && (await down.innerText()).includes("offline"));
  await down.dispatchEvent("click");
  check("clicking an offline host changes nothing", await at() === "/networks?host=edge-box", await at());
  await p.fill(`${sw} .host-switcher__search`, "zzz");
  check("search without a match", await p.isVisible(`${sw} .host-switcher__empty`));
  await p.keyboard.press("Escape");

  // A host that isn't connected here: said, never replaced silently
  await p.goto(BASE + "/images?host=gone-box");
  const gone = await p.waitForSelector(".host-gone", { timeout: 8000 }).then(e => e.innerText(), () => "");
  check("unknown host: said so", gone.includes("gone-box"), gone);
  await p.click(".host-gone button");
  check("unknown host: back to this host", await goes("/images") && await p.locator(".host-gone").count() === 0, await at());

  // Phone: the switcher under the header
  const phone = await (await b.newContext({ viewport: { width: 390, height: 844 }, storageState: await p.context().storageState() })).newPage();
  phone.on("pageerror", e => errors.push(e.message));
  await phone.goto(BASE + "/images"); await phone.waitForSelector(".mobile-host");
  await pick(phone, ".mobile-host", "edge-box");
  check("phone: pick a host", await phone.waitForURL(BASE + "/images?host=edge-box", { timeout: 5000 }).then(() => true, () => false));
  await phone.click(".bottom-nav a[href^='/volumes']");
  check("phone: the tab bar keeps the host", await phone.waitForURL(BASE + "/volumes?host=edge-box", { timeout: 5000 }).then(() => true, () => false), phone.url());
  check("phone: nothing sticks out", await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await phone.context().close();

  // Reconnect: the agent goes away and comes back with its saved key
  await p.goto(BASE + "/volumes?host=edge-box"); await p.waitForSelector(sw);
  await until(async () => await shows() === "Edge Box");
  await stopAgent();
  const offBanner = await p.waitForSelector(".host-gone", { timeout: 20000 }).then(e => e.innerText(), () => "");
  check("host goes offline: said on its page", offBanner.includes("Edge Box") && (await shows()).includes("offline"), [ offBanner, await shows() ]);
  await nav("/images");
  check("an offline host is not swapped for this one", await goes("/images?host=edge-box"), await at());
  await p.goto(BASE + "/settings/hosts"); await p.waitForSelector(".hosts__row");
  const off = await until(async () => /Offline, seen/.test(await row()) ? await row() : null);
  check("offline with last seen", !!off, await row());
  startAgent({});
  const back = await until(async () => /\d+ stacks?/.test(await row()) ? await row() : null, 40000);
  check("back online without a token", !!back, [ await row(), agentLog.slice(-600) ]);

  // Files over the link: backups down and up, a volume folder, in several chunks
  const crypto = require("crypto");
  const { execSync } = require("child_process");
  const backup = await agent("edge-box", "backupVolume", "old-wiki_data");
  check("backup on the agent", backup.ok && !!backup.backup?.id, backup);
  const dlTicket = await agent("edge-box", "volumeBackupDownload", "old-wiki_data", backup.backup?.id);
  const dl = await p.request.get(`${BASE}/api/volume-backups/download/${dlTicket.ticket}?endpoint=edge-box`);
  const dlBody = await dl.body();
  check("backup download through the link", dl.status() === 200 && require("zlib").gunzipSync(dlBody).subarray(257, 262).toString() === "ustar", [ dl.status(), dlBody.length ]);
  check("download name kept", /old-wiki_data-.+\.tar\.gz/.test(dl.headers()["content-disposition"] ?? ""), dl.headers());
  const twice = await p.request.get(`${BASE}/api/volume-backups/download/${dlTicket.ticket}?endpoint=edge-box`);
  check("ticket works once through the link", twice.status() === 403, twice.status());
  // About 3 MB that doesn't compress: six chunks
  const big = path.join(W, "agent-big");
  fs.rmSync(big, { recursive: true, force: true }); fs.mkdirSync(big);
  fs.writeFileSync(path.join(big, "noise.bin"), crypto.randomBytes(3 * 1024 * 1024));
  execSync(`tar czf ${W}/agent-big.tar.gz -C ${big} .`);
  const bigFile = fs.readFileSync(`${W}/agent-big.tar.gz`);
  const hash = b => crypto.createHash("sha256").update(b).digest("hex");
  const upTicket = await agent("edge-box", "volumeBackupUpload", "old-wiki_data");
  const bigUp = await p.request.put(`${BASE}/api/volume-backups/upload/${upTicket.ticket}?endpoint=edge-box&name=big.tar.gz`, { data: bigFile, headers: { "content-type": "application/octet-stream" } });
  const upRes = await bigUp.json().catch(() => ({}));
  check("large upload through the link", bigUp.status() === 200 && upRes.ok && upRes.backup?.sizeBytes === bigFile.length, [ bigUp.status(), upRes, bigFile.length ]);
  const backDl = await agent("edge-box", "volumeBackupDownload", "old-wiki_data", upRes.backup?.id);
  const bigBack = await p.request.get(`${BASE}/api/volume-backups/download/${backDl.ticket}?endpoint=edge-box`);
  check("large download through the link, byte for byte", bigBack.status() === 200 && hash(await bigBack.body()) === hash(bigFile), bigBack.status());
  const junkTicket = await agent("edge-box", "volumeBackupUpload", "old-wiki_data");
  const junk = await p.request.put(`${BASE}/api/volume-backups/upload/${junkTicket.ticket}?endpoint=edge-box&name=junk.tar.gz`, { data: Buffer.from("not a backup") });
  check("agent's refusal reaches the browser", junk.status() === 400 && /not a volume backup/.test((await junk.json()).msg), junk.status());
  const folder = await agent("edge-box", "volumeFileDownload", "old-wiki_data", "");
  const folderDl = await p.request.get(`${BASE}/api/volume-files/download/${folder.ticket}?endpoint=edge-box`);
  check("volume folder download through the link", folderDl.status() === 200 && (await folderDl.body()).length > 0, folderDl.status());
  for (const id of [ backup.backup?.id, upRes.backup?.id ]) await agent("edge-box", "deleteVolumeBackup", "old-wiki_data", id);
  fs.rmSync(big, { recursive: true, force: true }); fs.rmSync(`${W}/agent-big.tar.gz`, { force: true });

  // An agent older than this instance is marked
  check("same version: no hint", !await p.isVisible(".hosts__row:has-text('Edge Box') .hosts__outdated"));
  await p.evaluate(r => { eval(r).agentList["edge-box"].version = "0.9.0"; }, root);
  const hint = await p.waitForSelector(".hosts__row:has-text('Edge Box') .hosts__outdated", { timeout: 5000 }).then(h => h.getAttribute("title"), () => null);
  check("older agent marked", (hint ?? "").includes("v0.9.0"), hint);

  // Update from the main instance: the image is the newest, then a new one comes
  const updateLog = () => fs.existsSync(`${W}/agent-update.log`) ? fs.readFileSync(`${W}/agent-update.log`, "utf8") : "";
  fs.rmSync(`${W}/agent-update.log`, { force: true });
  fs.rmSync(`${W}/agent-image-new`, { force: true });
  const same = await main("agentSelfUpdate", "edge-box");
  check("update: already the newest image", same.ok && same.status === "upToDate", same);
  check("update: the agent found its container and pulled its image", updateLog().includes("inspect kontama-agent-e2e") && updateLog().includes("pull localhost:5055/kontama-agent:1"), updateLog());
  check("update: no restart when nothing is new", !updateLog().includes("run "), updateLog());
  fs.writeFileSync(`${W}/agent-image-new`, "sha256:new\n");
  await p.click(".hosts__row:has-text('Edge Box') .hosts__update");
  await p.waitForSelector("#agent-action-text");
  check("update dialog names the agent", (await p.textContent("#agent-action-text")).includes("Edge Box"));
  await p.click(".dk-modal .modal-footer button:has-text('Update agent')");
  check("update dialog closes", await p.waitForSelector("#agent-action-text", { state: "detached", timeout: 15000 }).then(() => true, () => false));
  const helper = updateLog().split("\n").find(l => l.startsWith("run ")) ?? "";
  check("update: helper recreates the compose service", /--name kontama-agent-update-\d+/.test(helper) && helper.includes("compose -p kontama-agent -f /opt/kontama-agent/compose.yaml up -d --no-deps --force-recreate kontama-agent"), helper);
  check("update: helper gets the Docker socket and the project folder", helper.includes("/var/run/docker.sock:/var/run/docker.sock") && helper.includes("/opt/kontama-agent:/opt/kontama-agent"), helper);
  check("update: helper uses the new image", helper.includes(" localhost:5055/kontama-agent:1 "), helper);
  fs.rmSync(`${W}/agent-image-new`, { force: true });
  check("update refused for an unknown host", !(await main("agentSelfUpdate", "nope")).ok);

  // A new key: the agent saves it, the old one stops working
  const credsFile = path.join(DATA, "agent-credentials.json");
  const before = JSON.parse(fs.readFileSync(credsFile, "utf8"));
  await p.click(".hosts__row:has-text('Edge Box') .hosts__rekey");
  await p.waitForSelector("#agent-action-text");
  await p.click(".dk-modal .modal-footer button:has-text('New key')");
  await p.waitForSelector("#agent-action-text", { state: "detached", timeout: 15000 }).catch(() => undefined);
  const after = await until(() => { const c = JSON.parse(fs.readFileSync(credsFile, "utf8")); return c.secret !== before.secret ? c : null; });
  check("agent saved a new key", !!after && after.id === before.id && after.endpoint === before.endpoint);
  check("new key file still private", (fs.statSync(credsFile).mode & 0o077) === 0);
  check("old key refused", !!await until(async () => await tryJoin({ id: before.id, secret: before.secret }) === "agentUnknown", 5000));
  await stopAgent();
  await until(async () => /Offline, seen/.test(await row()));
  startAgent({});
  const rekeyed = await until(async () => /\d+ stacks?/.test(await row()) ? await row() : null, 40000);
  check("agent comes back with its new key", !!rekeyed, [ await row(), agentLog.slice(-600) ]);
  await stopAgent();
  await until(async () => /Offline, seen/.test(await row()));
  const offlineKey = await main("agentRotateKey", "edge-box");
  check("new key refused while the agent is offline", !offlineKey.ok && offlineKey.msg === "agentLinkOffline", offlineKey);
  check("update button off while offline", await p.isDisabled(".hosts__row:has-text('Edge Box') .hosts__update"));
  startAgent({});
  await until(async () => /\d+ stacks?/.test(await row()) ? await row() : null, 40000);

  // Remove: the agent loses its access
  await p.click(".hosts__row:has-text('Edge Box') button[aria-label^='Remove host']");
  await p.waitForSelector(".dk-modal .modal-footer");
  const impact = await p.textContent(".dk-modal");
  check("removal says the agent loses its access", impact.includes("loses its access"), impact);
  const confirm = await p.$(".dk-danger__confirm");
  if (confirm) await confirm.fill("Edge Box");
  await p.click(".dk-modal .modal-footer .btn-danger");
  check("row gone", !!await until(async () => (await row()) === ""));
  await nav("/images");
  check("removed host: back to this one", await goes("/images"), await at());
  await p.goto(BASE + "/settings/hosts"); await p.waitForSelector(".hosts__row");
  const refused = await until(() => agentLog.includes("was removed on the main Kontama"), 20000);
  check("agent refused after removal", !!refused, agentLog.slice(-600));
  await stopAgent();

  // Added again: the new join token wins over the old saved key
  const again = await main("agentJoinToken", { name: "Edge Box" });
  check("new join token after removal", again.ok && again.endpoint === "edge-box", again);
  startAgent({ KONTAMA_JOIN_TOKEN: again.token });
  const rejoined = await until(async () => /\d+ stacks?/.test(await row()) ? await row() : null, 40000);
  check("removed agent joins again with a new token", !!rejoined, [ await row(), agentLog.slice(-600) ]);
  const fresh = JSON.parse(fs.readFileSync(path.join(DATA, "agent-credentials.json"), "utf8"));
  check("rejoined agent got a new id", fresh.id !== before.id, [ fresh.id, before.id ]);
  await stopAgent();
  const rejoinedUrl = await p.evaluate(r => eval(r).agentList["edge-box"]?.url, root);
  const cleanup = await main("removeAgent", rejoinedUrl);
  check("cleanup: removed again", cleanup.ok, cleanup);

  // Audit log
  const audit = await main("auditPage", { category: "hosts", limit: 50 });
  const actions = (audit.entries ?? []).map(e => e.action);
  check("audit: token, join, refused join, update, new key, removal", [ "agent_join_token_created", "agent_joined", "agent_join_refused", "agent_update_started", "agent_key_rotated", "agent_removed" ].every(a => actions.includes(a)), actions);
  check("audit never shows the token or a key", !JSON.stringify(audit).includes(second) && !JSON.stringify(audit).includes(before.secret) && !JSON.stringify(audit).includes(after?.secret ?? "-"));

  check("no page errors", errors.length === 0, errors);
  await b.close();
  console.log(fails ? `${fails} failed` : "all passed");
  process.exit(fails ? 1 : 0);
})().catch(async e => { console.log("FAIL crashed: " + e.stack); await stopAgent(); process.exit(1); });

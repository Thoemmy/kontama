// Git auto-deploy and .env.example check
const { chromium } = require("playwright");
const { execSync } = require("child_process");
const fs = require("fs");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const sh = (c) => execSync(c, { cwd: S, encoding: "utf8" });
const { io } = require("socket.io-client");
let client;
const connect = () => new Promise((resolve) => { client = io("http://localhost:5001", { transports: [ "websocket" ] });
  client.on("connect", () => client.emit("login", { username: "admin", password: "Sh0tsPassw0rd!x", token: "" }, resolve)); });
const sock = (ev, ...a) => new Promise((resolve) => client.emit("agent", "", ev, ...a, resolve));
const commit = (cmd, msg) => sh(`cd gitsrv/work && ${cmd} && git add -A && git commit -qm '${msg}' && git push -q ../repos/homelab.git main 2>/dev/null`);
const calls = () => fs.existsSync(S + "/docker-calls.log") ? fs.readFileSync(S + "/docker-calls.log", "utf8") : "";
/** Wait until something is so, at most 15 s; the check after it says whether it was */
const until = async (fn) => { for (let i = 0; i < 60 && !await fn(); i++) { await new Promise(r => setTimeout(r, 250)); } };
const LS = '[{"Name":"web","Status":"running(1)","ConfigFiles":"/x/web/compose.yaml"},{"Name":"demo","Status":"running(1)","ConfigFiles":"/x/demo/compose.yaml"}]';
(async () => {
  sh("./gitreset.sh");
  await connect();
  commit("printf '# Needed by the app\\nTZ=Europe/Berlin\\nexport DB_PASSWORD=\\n' > apps/web/.env.example", "Add env example");
  const repo = await sock("gitAddRepo", { url: "http://localhost:5050/homelab.git" });
  const id = (await sock("gitRepoList")).repos[0].id;
  await sock("gitImportStacks", id, [{ path: "apps/web", name: "web" }]);
  fs.writeFileSync(S + "/ls.json", LS);
  fs.writeFileSync(S + "/docker-calls.log", "");

  const b = await chromium.launch(); const errors = [];
  const p = await (await b.newContext({ viewport: { width: 1440, height: 1100 } })).newPage();
  p.on("pageerror", e => errors.push(e.message)); p.on("console", m => m.type() === "error" && errors.push(m.text()));
  await p.goto("http://localhost:5001/compose/web");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
  await p.waitForSelector(".stack-git"); await p.waitForTimeout(800);

  // .env.example check
  const env = await p.textContent(".stack-git__env");
  check("env: missing vars listed", env.includes("TZ") && env.includes("DB_PASSWORD") && env.includes(".env.example"), env);
  check("env: edit link", await p.$(".stack-git__env-link") !== null);
  check("auto-deploy off by default", !(await p.isChecked("#git-auto-deploy")));
  check("no backup option while off", await p.$("#git-backup-first") === null);
  await p.screenshot({ path: S + "/auto-env.png" });

  // Turn on
  await p.click("#git-auto-deploy"); await p.waitForTimeout(800);
  check("auto-deploy on", await p.isChecked("#git-auto-deploy"));
  check("backup option shown", await p.$("#git-backup-first") !== null);
  await p.click("#git-backup-first"); await p.waitForTimeout(600);
  check("backup first saved", (await sock("gitStackStatus", "web")).status.backupFirst === true);

  // New commit while .env lacks variables: waits
  commit("sed -i 's/nginx:1.27/nginx:1.28/' apps/web/compose.yaml", "Update nginx to 1.28");
  await p.click(".stack-git__head [aria-label='Check for changes']");
  await until(async () => (await p.textContent(".stack-git__auto")).includes("misses TZ, DB_PASSWORD"));
  check("waits for env", (await p.textContent(".stack-git__auto")).includes("misses TZ, DB_PASSWORD"), await p.textContent(".stack-git__auto"));
  check("not synced while waiting", fs.readFileSync(S + "/dk-stacks/web/compose.yaml", "utf8").includes("nginx:1.27"));
  check("not deployed while waiting", !calls().includes("up"), calls());
  await p.screenshot({ path: S + "/auto-waiting.png" });

  // Edit .env in the editor: saving catches up at once
  await p.click(".stack-git__env-link"); await p.waitForTimeout(800);
  check("edit link opens the compose tab", p.url().includes("tab=compose"), p.url());
  fs.writeFileSync(S + "/dk-stacks/web/.env", "TZ=UTC\nDB_PASSWORD=x\n");
  const status = (await sock("gitStackStatus", "web")).status;
  check("env complete after edit", status.envMissing.length === 0, status.envMissing);
  await p.goto("http://localhost:5001/compose/web"); await p.waitForSelector(".stack-git");
  await p.click(".stack-git__head [aria-label='Check for changes']");
  await until(async () => (await p.textContent(".stack-git__auto")).includes("Auto-deployed"));
  check("synced to the new commit", fs.readFileSync(S + "/dk-stacks/web/compose.yaml", "utf8").includes("nginx:1.28"));
  check("deployed (up -d)", /web compose .*up -d/.test(calls()), calls());
  const autoText = await p.textContent(".stack-git__auto");
  check("card: auto-deployed", autoText.includes("Auto-deployed"), autoText);
  check("env all set", (await p.textContent(".stack-git__env")).includes("are set"));
  check("pill synced", (await p.textContent(".stack-head__git")).includes("synced"));
  await p.screenshot({ path: S + "/auto-deployed.png" });

  // Local change: waits, keeps the change
  fs.appendFileSync(S + "/dk-stacks/web/compose.yaml", "# local\n");
  fs.writeFileSync(S + "/docker-calls.log", "");
  commit("echo 'worker_processes 2;' > apps/web/config/nginx.conf", "Two workers");
  await p.click(".stack-git__head [aria-label='Check for changes']");
  await until(async () => /Waiting to deploy .*local changes/.test(await p.textContent(".stack-git__auto")));
  check("waits for drift", /Waiting to deploy .*local changes/.test(await p.textContent(".stack-git__auto")), await p.textContent(".stack-git__auto"));
  check("local change kept", fs.readFileSync(S + "/dk-stacks/web/compose.yaml", "utf8").includes("# local"));
  check("no deploy on drift", calls() === "", calls());

  // Sync by hand clears it; stack not running: files only
  sh("git -C gitsrv/work log -1 --format=%h");
  fs.unlinkSync(S + "/ls.json");
  await sock("gitSyncStack", "web", false);
  commit("echo 'worker_processes 3;' > apps/web/config/nginx.conf", "Three workers");
  await sock("gitRefresh");
  check("not running: synced, not deployed", fs.readFileSync(S + "/dk-stacks/web/config/nginx.conf", "utf8").includes("3") && calls() === "", calls());
  check("status: synced only", (await sock("gitStackStatus", "web")).status.lastAuto.result === "synced");

  // Off: next commit waits for a click
  await p.reload(); await p.waitForSelector("#git-auto-deploy"); await p.waitForTimeout(500);
  await p.click("#git-auto-deploy"); await p.waitForTimeout(600);
  commit("echo 'worker_processes 4;' > apps/web/config/nginx.conf", "Four workers");
  await sock("gitRefresh");
  check("off: not synced", fs.readFileSync(S + "/dk-stacks/web/config/nginx.conf", "utf8").includes("3"));

  // Activity, Git page chip
  await p.goto("http://localhost:5001/"); await p.waitForTimeout(1500);
  const act = await p.textContent(".activity, body");
  check("activity: auto-deployed", act.includes("auto-deployed from Git") && act.includes("auto-deploy waiting") && act.includes("auto-deploy turned on"));
  await sock("gitSetAutoDeploy", "web", { autoDeploy: true, backupFirst: false });
  await p.goto("http://localhost:5001/git"); await p.waitForSelector(".git-stack");
  await p.waitForFunction(() => document.querySelector(".git-stack")?.textContent.includes("auto-deploy"), null, { timeout: 15000 }).catch(() => {});
  check("git page: auto chip", (await p.textContent(".git-stack")).includes("auto-deploy"), await p.textContent(".git-stack"));

  // 5.16 The compose file sets its own project name: Docker lists the stack under that
  commit("sed -i '1i name: websrv' apps/web/compose.yaml", "Name the project");
  await sock("gitRefresh");
  await until(() => fs.readFileSync(S + "/dk-stacks/web/compose.yaml", "utf8").includes("websrv"));
  fs.writeFileSync(S + "/ls.json", LS.replace('"web"', '"websrv"'));
  fs.writeFileSync(S + "/docker-calls.log", "");
  commit("echo 'worker_processes 3; # again' > apps/web/config/nginx.conf", "Three workers again");
  await sock("gitRefresh");
  await until(() => /web compose .*up -d/.test(calls()));
  check("5.16 running under another project name: deployed", /web compose .*up -d/.test(calls()), [ calls(), (await sock("gitStackStatus", "web")).status.lastAuto ]);
  fs.unlinkSync(S + "/ls.json");

  check("no page errors", errors.length === 0, errors);
  await b.close();
  client.close();
  sh("./gitreset.sh");
  console.log(fails ? `${fails} FAILED` : "ALL PASS");
})();

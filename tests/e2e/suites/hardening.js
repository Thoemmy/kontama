// Hardening checks (#89): severities per rule, a grade per stack in the stack list
// (worst finding wins, hidden hints left out, reliability hints not counted), the
// root check from the image's user, the grade on the stack page, in the stacks
// table and in the editor's hints panel
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const BASE = "http://localhost:5001";
const NAME = "hardentest";
const USERS = path.join(S, "image-users.json");

// portainer runs as root (fake docker reads image-users.json), traefik as www-data,
// example.com/ghost is not on the host
const RISKY = `services:
  app:
    image: traefik:v3
    privileged: true
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
    cap_add: [NET_ADMIN]
    network_mode: host
    pid: host
    ipc: host
  rooted:
    image: portainer/portainer-ce:latest
  sockro:
    image: traefik:v3
    user: root
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
    cap_add: [SYS_ADMIN]
  ghost:
    image: example.com/ghost:1
  safe:
    image: traefik:v3
    user: "1000:1000"
    read_only: true
    security_opt: ["no-new-privileges:true"]
    restart: unless-stopped
    mem_limit: 256m
    healthcheck:
      test: ["CMD", "true"]
`;
const SAFE = RISKY.slice(RISKY.indexOf("  safe:")).replace(/^/, "services:\n");

(async () => {
  fs.writeFileSync(USERS, JSON.stringify({ "portainer/portainer-ce:latest": "" }));
  const b = await chromium.launch(); const errors = [];
  const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
  const p = await ctx.newPage();
  p.on("pageerror", e => errors.push(e.message));
  p.on("console", m => m.type() === "error" && (m.location().url ?? "").startsWith(BASE) && errors.push(`${m.text()} ${m.location().url}`));
  await p.goto(BASE + "/");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
  await p.waitForSelector(".rail__item", { timeout: 15000 });
  await p.evaluate(() => { localStorage.removeItem("kontama.editorView"); localStorage.removeItem("kontama.composeHintsOpen"); });
  const agent = (...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", ...a, r)), args);
  const listed = () => p.evaluate(n => document.querySelector("#app")._vnode.component.proxy.stackList[n]?.security, NAME);
  const waitGrade = async grade => {
    for (let i = 0; i < 30 && (await listed())?.grade !== grade; i++) {
      await p.waitForTimeout(300);
    }
    return listed();
  };

  // ---- Stack list: grade and counts
  let r = await agent("saveStack", NAME, RISKY, "", true);
  check("stack saved", r.ok, r);
  let sec = await waitGrade("F");
  check("grade F: critical findings", sec?.grade === "F", sec);
  check("counts: 3 critical (privileged, socket, SYS_ADMIN), 4 high (host network, host PID, NET_ADMIN, socket :ro), 3 medium (host IPC, root image, user: root)",
    sec?.counts?.critical === 3 && sec?.counts?.high === 4 && sec?.counts?.medium === 3, sec);
  check("low findings counted", sec?.counts?.low > 0, sec);
  const demo = await p.evaluate(() => document.querySelector("#app")._vnode.component.proxy.stackList.demo?.security);
  check("other stacks graded too", /^[ABCDF]$/.test(demo?.grade ?? ""), demo);

  // ---- The image's user
  r = await agent("imageUsers", [ "portainer/portainer-ce:latest", "traefik:v3", "example.com/ghost:1", 42 ]);
  check("imageUsers: root image, normal image, unknown left out",
    r.ok && r.users["portainer/portainer-ce:latest"] === "" && r.users["traefik:v3"] === "www-data" && !("example.com/ghost:1" in r.users) && Object.keys(r.users).length === 2, r);
  r = await agent("imageUsers", "not a list");
  check("imageUsers: bad input gives nothing", r.ok && Object.keys(r.users).length === 0, r);

  // ---- Stack page chip
  await p.goto(BASE + "/compose/" + NAME);
  await p.waitForSelector("#stack-security-grade", { timeout: 10000 });
  check("stack page: grade chip", await p.getAttribute("#stack-security-grade", "data-grade") === "F" && /Security F/.test(await p.innerText("#stack-security-grade")), await p.innerText("#stack-security-grade"));
  check("stack page: chip title lists the findings", /3 Critical.*4 High.*3 Medium/.test(await p.getAttribute("#stack-security-grade", "title")), await p.getAttribute("#stack-security-grade", "title"));

  // ---- Stacks table: column, sorted worst first
  await p.goto(BASE + "/stacks");
  await p.waitForSelector(".dk-table__sort:has-text('Hardening')", { timeout: 10000 });
  await p.click(".dk-table__sort:has-text('Hardening')"); await p.waitForTimeout(300);
  const first = await p.locator(".stacks-panel tbody tr").first().innerText();
  check("table: sorted by grade, worst first", first.includes(NAME) && /\bF\b/.test(first), first);
  await p.screenshot({ path: S + "/hardening-table.png" });

  // ---- Editor: groups, severities, examples
  await p.goto(BASE + "/compose/" + NAME);
  await p.click(".stack-toolbar >> text=Edit");
  await p.waitForSelector(".compose-hints", { timeout: 10000 });
  await p.waitForFunction(() => !!document.querySelector(".compose-hint[data-hint='root:rooted'][data-severity='medium']"), null, { timeout: 5000 }).catch(() => {});
  const sevOf = id => p.getAttribute(`.compose-hint[data-hint='${id}']`, "data-severity").catch(() => null);
  check("privileged: critical", await sevOf("privileged:app") === "critical");
  check("docker socket: critical", await sevOf("docker_socket:app") === "critical");
  check("cap_add NET_ADMIN: high", await sevOf("cap_add:app") === "high");
  check("host network and PID: high", await sevOf("network_host:app") === "high" && await sevOf("pid_host:app") === "high");
  check("host IPC: medium", await sevOf("ipc_host:app") === "medium");
  check("root from the image's user: medium", await sevOf("root:rooted") === "medium");
  check("docker socket read-only: high", await sevOf("docker_socket:sockro") === "high");
  check("cap_add SYS_ADMIN: critical", await sevOf("cap_add:sockro") === "critical");
  check("user: root in compose: medium", await sevOf("root:sockro") === "medium");
  check("no no-new-privileges: low", await sevOf("no_new_privileges:app") === "low");
  check("no read_only: low", await sevOf("read_only:app") === "low");
  const noExample = await p.locator(".compose-hints__list[data-group='security'] .compose-hint:not([data-severity='info'])").evaluateAll(xs => xs.filter(x => !x.querySelector(".compose-hint__example")).map(x => x.dataset.hint));
  check("every security finding has a fix example", noExample.length === 0, noExample);
  const ghost = await p.locator(".compose-hint[data-rule='root']").filter({ hasText: "ghost" });
  check("unknown image: root as info, not counted", await ghost.count() === 1 && await ghost.getAttribute("data-severity") === "info" && /may run as root/.test(await ghost.innerText()));
  check("nothing for the hardened service", await p.locator(".compose-hint .compose-hint__service:text-is('safe')").count() === 0);
  const groups = await p.locator(".compose-hints__group").allInnerTexts();
  check("groups: security first, then reliability", groups.map(g => g.toLowerCase()).join() === "security,reliability", groups);
  check("reliability hints have no severity label", await p.locator(".compose-hints__list[data-group='reliability'] .compose-hint__sev").count() === 0);
  const rootHint = p.locator(".compose-hint[data-rule='root'][data-severity='medium']").first();
  check("fix example shown", /user: "1000:1000"/.test(await rootHint.locator(".compose-hint__example").innerText().catch(() => "")));
  check("panel grade", await p.getAttribute("#compose-hints-grade", "data-grade") === "F");
  const sevOrder = await p.locator(".compose-hints__list[data-group='security'] .compose-hint").evaluateAll(xs => xs.map(x => x.dataset.severity));
  const rank = [ "critical", "high", "medium", "low", "info" ];
  check("worst first", sevOrder.every((s, i) => i === 0 || rank.indexOf(sevOrder[i - 1]) <= rank.indexOf(s)), sevOrder);
  await p.screenshot({ path: S + "/hardening-editor.png" });

  // ---- Hidden hints do not count
  for (const id of [ "privileged:app", "docker_socket:app", "cap_add:sockro" ]) {
    r = await agent("setComposeHintHidden", NAME, id, true);
    check("hidden " + id, r.ok, r);
  }
  sec = await waitGrade("D");
  check("hidden criticals left out: grade D (2+ high)", sec?.grade === "D" && sec.counts.critical === 0, sec);
  await p.click(".stack-toolbar >> text=Discard").catch(() => {}); await p.waitForTimeout(800);
  await p.goto(BASE + "/compose/" + NAME); await p.waitForTimeout(1000);
  await p.click(".stack-toolbar >> text=Edit");
  await p.waitForSelector("#compose-hints-grade", { timeout: 10000 });
  await p.waitForTimeout(800);
  check("panel grade leaves hidden hints out too", await p.getAttribute("#compose-hints-grade", "data-grade") === "D");
  await p.click(".stack-toolbar >> text=Discard").catch(() => {}); await p.waitForTimeout(800);

  // ---- A save updates the grade
  r = await agent("saveStack", NAME, SAFE, "", false);
  check("hardened version saved", r.ok, r);
  sec = await waitGrade("A");
  check("grade A after the save", sec?.grade === "A" && Object.values(sec.counts).every(n => n === 0), sec);

  // ---- German
  await p.evaluate(() => localStorage.setItem("locale", "de"));
  await p.goto(BASE + "/compose/" + NAME);
  await p.waitForSelector("#stack-security-grade", { timeout: 10000 });
  check("German", /Sicherheit A/.test(await p.innerText("#stack-security-grade")) && /Keine offenen/.test(await p.getAttribute("#stack-security-grade", "title")), await p.innerText("#stack-security-grade"));
  await p.evaluate(() => localStorage.setItem("locale", "en"));

  // ---- Clean up
  r = await agent("deleteStack", NAME);
  check("stack deleted", r.ok, r);
  r = await agent("composeHintsHidden", NAME);
  check("hidden hints forgotten with the stack", r.ok && r.hidden.length === 0, r);
  fs.rmSync(USERS, { force: true });

  check("no page errors", errors.length === 0, errors);
  console.log(`hardening: fails=${fails}`); await b.close(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); fs.rmSync(USERS, { force: true }); process.exit(1); });

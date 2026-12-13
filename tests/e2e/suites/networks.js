const { chromium, devices } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
(async () => {
  const b = await chromium.launch(); const errors = [];
  const login = async (opts, url) => { const ctx = await b.newContext(opts); const p = await ctx.newPage();
    p.on("pageerror", e => errors.push(e.message)); p.on("console", m => m.type() === "error" && errors.push(m.text()));
    await p.goto("http://localhost:5001" + url);
    await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
    return p; };
  const S = process.env.E2E_WORK;
  const rows = async p => p.$$eval(".networks-table tbody tr", r => r.map(x => x.dataset.network));
  const p = await login({ viewport: { width: 1440, height: 1000 } }, "/networks");
  await p.waitForSelector(".networks-table tbody tr"); await p.waitForTimeout(500);
  await p.screenshot({ path: S + "/net-desk.png", fullPage: true });
  const all = await rows(p);
  console.log(all.join(", "));
  check("own networks listed, builtin hidden", all.length === 7 && !all.includes("bridge"), all);
  check("rail item active", await p.$(".rail__item.active[href='/networks']") !== null);
  const jf = await p.innerText("tr[data-network='jellyfin_default']");
  console.log(jf.replace(/\s+/g, " "));
  check("subnet shown", /\d+\.\d+\.\d+\.\d+\/\d+/.test(jf), jf);
  check("in use", jf.includes("In use"));
  check("stack link", await p.$("tr[data-network='jellyfin_default'] .network-name__stack a") !== null);
  check("internal chip", (await p.innerText("tr[data-network='test-net']")).includes("internal"));
  check("idle paperless", (await p.innerText("tr[data-network='paperless_default']")).includes("Idle"));
  check("no delete on in-use", await p.$("tr[data-network='jellyfin_default'] button[aria-label^='Remove network']") === null);
  // filters
  await p.click(".tile:has-text('Unused')"); await p.waitForTimeout(200);
  check("unused filter", JSON.stringify((await rows(p)).sort()) === JSON.stringify(["old-wiki_default", "test-net"]), await rows(p));
  await p.click(".tile:has-text(\"Docker's own\")"); await p.waitForTimeout(200);
  check("builtin filter", (await rows(p)).length === 3, await rows(p));
  check("no delete on builtin", await p.$("tr[data-network='bridge'] button[aria-label^='Remove network']") === null);
  await p.click(".tile:has-text('All networks')"); await p.waitForTimeout(200);
  await p.fill(".networks-toolbar input[type=search]", "nextcloud"); await p.waitForTimeout(200);
  check("search", JSON.stringify(await rows(p)) === JSON.stringify(["nextcloud_default", "proxy"]), await rows(p));
  await p.fill(".networks-toolbar input[type=search]", "");
  // create: gateway disabled without subnet, bad subnet refused
  await p.click("button:has-text('Create network')");
  check("gateway disabled w/o subnet", await p.isDisabled("#network-gateway"));
  await p.fill("#network-name", "lan-test"); await p.fill("#network-subnet", "nonsense");
  await p.click(".dk-modal .modal-footer button:has-text('Create')"); await p.waitForTimeout(1000);
  check("bad subnet error toast", (await p.innerText("body")).includes("subnet must look like"));
  await p.fill("#network-subnet", "172.40.0.0/16"); await p.fill("#network-gateway", "172.40.0.1"); await p.check("#network-internal");
  await p.screenshot({ path: S + "/net-create.png" });
  await p.click(".dk-modal .modal-footer button:has-text('Create')"); await p.waitForTimeout(1500);
  const lan = await p.$("tr[data-network='lan-test']");
  check("created", lan !== null);
  if (lan) { const tx = await lan.innerText(); check("created subnet+internal", tx.includes("172.40.0.0/16") && tx.includes("internal"), tx); }
  // remove it
  await p.click("tr[data-network='lan-test'] button[aria-label^='Remove network']");
  await p.click(".dk-modal .modal-footer .btn-danger"); await p.waitForTimeout(1500);
  check("removed", await p.$("tr[data-network='lan-test']") === null);
  // prune: only networks compose made for a stack (13.1). A hand-made network
  // (test-net) and one a stack uses as external (edge_default) stay
  const fs = require("fs");
  fs.appendFileSync(S + "/networks.jsonl", JSON.stringify({ Name: "edge_default", Id: "0b".repeat(32), Created: "2026-09-20T10:00:00Z", Driver: "bridge", IPAM: [], Internal: false, Labels: { "com.docker.compose.project": "edge", "com.docker.compose.network": "default" } }) + "\n");
  fs.mkdirSync(S + "/dk-stacks/edge-user", { recursive: true });
  fs.writeFileSync(S + "/dk-stacks/edge-user/compose.yaml", "services:\n  app:\n    image: nginx\n    networks: [edge]\nnetworks:\n  edge:\n    external: true\n    name: ${EDGE_NET}\n");
  fs.writeFileSync(S + "/dk-stacks/edge-user/.env", "EDGE_NET=edge_default\n");
  await p.reload(); await p.waitForSelector(".networks-table tbody tr"); await p.waitForTimeout(500);
  await p.click("button:has-text('Remove unused')"); await p.waitForTimeout(300);
  const body = await p.innerText(".dk-modal .modal-body");
  check("prune lists only the stack's leftover network", body.includes("old-wiki_default") && !body.includes("test-net") && !body.includes("edge_default") && !body.includes("bridge"), body);
  check("prune hint names what stays", body.includes("external"), body);
  await p.screenshot({ path: S + "/net-prune.png" });
  await p.click(".dk-modal .modal-footer .btn-danger"); await p.waitForTimeout(1500);
  const left = await rows(p);
  check("pruned", !left.includes("old-wiki_default") && left.includes("test-net") && left.includes("edge_default") && left.includes("jellyfin_default"), left);
  check("prune toast", (await p.innerText("body")).includes("Removed 1 network"));
  check("prune disabled after", await p.isDisabled("button:has-text('Remove unused')"));
  check("hand-made network still removable one by one", await p.$("tr[data-network='test-net'] button[aria-label^='Remove network']") !== null);
  fs.rmSync(S + "/dk-stacks/edge-user", { recursive: true, force: true });
  // remove selected: in-use rows cannot be picked
  check("in-use row not selectable", await p.isDisabled("tr[data-network='jellyfin_default'] .dk-table__check input"));
  await p.check("tr[data-network='test-net'] .dk-table__check input");
  check("bulk bar", (await p.innerText(".dk-table__bulk")).includes("1 selected"));
  await p.click(".dk-table__bulk button:has-text('Remove 1 selected')");
  check("bulk dialog lists it", (await p.innerText(".dk-modal .modal-body")).includes("test-net"));
  await p.click(".dk-modal .modal-footer .btn-danger"); await p.waitForTimeout(1500);
  check("bulk removed", !(await rows(p)).includes("test-net"), await rows(p));
  check("selection gone", await p.$(".dk-table__bulk") === null);
  // palette
  await p.keyboard.press("Control+k"); await p.keyboard.type("networks"); await p.waitForTimeout(300);
  check("palette entry", (await p.innerText("body")).includes("Networks"));
  await p.keyboard.press("Escape");
  // phone
  const m = await login({ ...devices["iPhone 13"] }, "/networks");
  await m.waitForSelector(".network-card"); await m.waitForTimeout(500);
  await m.screenshot({ path: S + "/net-phone.png", fullPage: true });
  check("phone cards", (await m.$$(".network-card")).length >= 4);
  check("bottom nav active", await m.$("a.active[href='/volumes']") !== null);
  await m.click(".storage-switch a:has-text('Volumes')"); await m.waitForTimeout(800);
  check("switch to volumes", m.url().includes("/volumes") && await m.$(".storage-switch a.active:has-text('Volumes')") !== null, m.url());
  await m.click(".storage-switch a:has-text('Networks')"); await m.waitForTimeout(800);
  check("switch back", m.url().includes("/networks"));
  await m.evaluate(() => { localStorage.locale = "de"; }); await m.reload(); await m.waitForSelector(".network-card"); await m.waitForTimeout(400);
  check("german", (await m.innerText("body")).includes("In Benutzung"));
  await m.screenshot({ path: S + "/net-phone-de.png", fullPage: true });
  await m.evaluate(() => { localStorage.locale = "en"; });
  check("no page errors", errors.length === 0, errors);
  console.log(`networks: fails=${fails}`); await b.close(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

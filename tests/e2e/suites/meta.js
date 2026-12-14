// Metadata line on stack, image and volume pages: who changed it last and when
const { chromium } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
(async () => {
  const b = await chromium.launch(); const errors = [];
  const p = await (await b.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  p.on("pageerror", e => errors.push(e.message));
  await p.goto("http://localhost:5001/stacks");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
  await p.waitForSelector(".stacks-table tbody tr");
  const root = "document.querySelector('#app')._vnode.component.proxy";
  const agent = (...a) => p.evaluate(([r, a]) => new Promise(res => eval(r).emitAgent(...a, res)), [ root, a ]);
  const main = (...a) => p.evaluate(([r, a]) => new Promise(res => eval(r).getSocket().emit(...a, res)), [ root, a ]);
  const line = async () => (await p.innerText("[data-testid=meta-line]").catch(() => "")).replace(/\s+/g, " ");

  // Stack: the last update, with the user
  const up = await agent("", "updateStack", "jellyfin", {});
  check("update ran", up.ok, up);
  await p.goto("http://localhost:5001/compose/jellyfin");
  await p.waitForSelector("[data-testid=meta-line]", { timeout: 15000 });
  let text = await line();
  check("stack: updated by admin", /Updated by admin (just now|\d+ s ago)/.test(text), text);
  check("stack: exact time in tooltip", !!await p.getAttribute("[data-testid=meta-line] .dk-meta-line__item--changed", "title"));
  check("stack: one host, no host item", await p.$("[data-testid=meta-line] .dk-meta-line__item--host") === null);
  const ch = await agent("", "stackLastChange", "jellyfin");
  check("stackLastChange answers", ch.ok && ch.change?.action === "update" && ch.change?.username === "admin", ch);
  // A deploy from the page replaces it
  const de = await agent("", "stackLastChange", "no-such-stack");
  check("unknown stack: no change", de.ok && de.change === null, de);

  // Image: who pulled it
  const pull = await agent("", "pullImage", "nginx:alpine", { force: false });
  check("pull ran", pull.ok, pull);
  const list = await agent("", "imageList");
  const img = (list.images ?? []).find(i => (i.tags ?? []).includes("nginx:alpine"));
  check("image found", !!img, (list.images ?? []).map(i => i.tags));
  await p.goto("http://localhost:5001/images/" + encodeURIComponent(img.id));
  await p.waitForFunction(() => /Pulled by admin/.test(document.querySelector("[data-testid=meta-line]")?.innerText ?? ""), null, { timeout: 15000 }).catch(() => {});
  text = await line();
  check("image: pulled by admin", /Pulled by admin/.test(text), text);

  // Volume: last backup, then the line follows a new one without a reload
  await p.goto("http://localhost:5001/volumes/old-wiki_data");
  await p.waitForSelector("[data-testid=meta-line]", { timeout: 15000 });
  text = await line();
  check("volume: created", /Created .*ago|Created by/.test(text), text);
  await p.click(".volume-page__actions button:has-text('Back up now')");
  await p.waitForFunction(() => /Last backup by admin/.test(document.querySelector("[data-testid=meta-line]")?.innerText ?? ""), null, { timeout: 20000 }).catch(() => {});
  text = await line();
  check("volume: last backup by admin, live", /Last backup by admin/.test(text), text);

  // Audit log has both, and the query only gives name and time
  const audit = await main("auditPage", { category: "data", limit: 20 });
  const actions = (audit.entries ?? []).map(e => e.action);
  check("audit: image_pulled and backup_created", actions.includes("image_pulled") && actions.includes("backup_created"), actions);
  const last = await main("objectLastChange", { kind: "volume", endpoint: "", targets: [ "old-wiki_data" ] });
  check("objectLastChange: no address or browser", last.ok && last.change && !("ip" in last.change) && !("userAgent" in last.change), last);
  const bad = await main("objectLastChange", { kind: "network", endpoint: "", targets: [ "x" ] });
  check("objectLastChange: unknown kind gives nothing", bad.ok && bad.change === null, bad);

  // German
  await p.evaluate(() => localStorage.setItem("locale", "de"));
  await p.goto("http://localhost:5001/compose/jellyfin");
  await p.waitForSelector("[data-testid=meta-line]", { timeout: 15000 });
  text = await line();
  check("German: Aktualisiert von admin", text.includes("Aktualisiert von admin"), text);
  await p.evaluate(() => localStorage.setItem("locale", "en"));

  check("no page errors", errors.length === 0, errors);
  await b.close();
  console.log(fails ? `${fails} FAILED` : "ALL OK");
  process.exit(fails ? 1 : 0);
})();

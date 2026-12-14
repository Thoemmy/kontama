// Stacks table: actions on each row
const { chromium } = require("playwright");
const fs = require("fs");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const CALLS = S + "/docker-calls.log";
const TMP = S + "/dk-stacks/rowtest";
(async () => {
  fs.mkdirSync(TMP, { recursive: true });
  fs.writeFileSync(TMP + "/compose.yaml", "services:\n  a:\n    image: nginx:alpine\n");
  fs.writeFileSync(CALLS, "");
  const b = await chromium.launch(); const errors = [];
  const p = await (await b.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
  p.on("pageerror", e => errors.push(e.message));
  await p.goto("http://localhost:5001/stacks");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
  await p.waitForSelector(".stacks-table tbody tr");
  await p.waitForFunction(() => [ ...document.querySelectorAll(".stacks-table__name") ].some(x => x.textContent.trim() === "rowtest"), null, { timeout: 30000 });
  const row = name => p.locator(".stacks-table tbody tr", { has: p.locator(".stacks-table__name", { hasText: new RegExp(`^${name}$`) }) });
  const statusOf = async name => (await row(name).locator("td:not(.dk-table__check)").first().innerText()).trim();

  // Buttons by state
  check("running stack: restart + stop", await row("jellyfin").locator("button[aria-label='Restart jellyfin']").count() === 1 && await row("jellyfin").locator("button[aria-label='Stop jellyfin']").count() === 1);
  check("inactive stack: start", await row("rowtest").locator("button[aria-label='Start rowtest']").count() === 1);
  const dim = await p.locator(".stacks-table__row--dim").count();
  check("unmanaged stacks: no actions", await p.locator(".stacks-table__row--dim .row-actions").count() === 0, dim);
  check("one dialog at most in the page", await p.locator(".dk-modal").count() <= 1, await p.locator(".dk-modal").count());
  await p.screenshot({ path: S + "/rowactions.png" });

  // Start: runs compose up on the host, stays on the page
  await row("rowtest").locator("button[aria-label='Start rowtest']").click();
  await p.waitForTimeout(2500);
  check("start ran compose up", fs.readFileSync(CALLS, "utf-8").includes("rowtest compose") && fs.readFileSync(CALLS, "utf-8").includes(" up"), fs.readFileSync(CALLS, "utf-8"));
  check("still on /stacks", p.url().endsWith("/stacks"));

  // Stop on a running stack
  await row("jellyfin").locator("button[aria-label='Stop jellyfin']").click();
  await p.waitForTimeout(2500);
  check("stop ran compose stop", /jellyfin compose .*stop/.test(fs.readFileSync(CALLS, "utf-8")), fs.readFileSync(CALLS, "utf-8"));

  // Menu: Logs and Edit open the stack page there
  await row("demo").locator("button[aria-label='More actions for demo']").click();
  const items = await p.locator("[role=menuitem]:visible").allInnerTexts();
  console.log(items.map(x => x.trim()).filter(Boolean).join(" | "));
  await p.screenshot({ path: S + "/rowactions-menu.png" });
  await p.locator("[role=menuitem]:visible", { hasText: "Logs" }).first().click();
  await p.waitForURL(/\/compose\/demo\?tab=logs/, { timeout: 10000 });
  check("logs opens the logs tab", true);
  await p.goto("http://localhost:5001/stacks"); await p.waitForSelector(".stacks-table tbody tr");
  await row("demo").locator("button[aria-label='More actions for demo']").click();
  await p.locator("[role=menuitem]:visible", { hasText: "Edit" }).first().click();
  await p.waitForURL(/\/compose\/demo$/, { timeout: 10000 });
  await p.waitForSelector("button:has-text('Save draft')", { timeout: 10000 });
  check("edit opens the editor, ?edit removed", !p.url().includes("edit="), p.url());
  await p.click("button:has-text('Discard')").catch(() => {});

  // Delete with confirmation
  await p.goto("http://localhost:5001/stacks"); await p.waitForSelector(".stacks-table tbody tr");
  await row("rowtest").locator("button[aria-label='More actions for rowtest']").click();
  await p.locator("[role=menuitem]:visible", { hasText: "Delete" }).first().click();
  await p.waitForSelector(".modal-content:visible");
  check("delete asks first", (await p.innerText(".modal-content:visible")).includes("Delete rowtest?"));
  await p.fill(".modal-content:visible .dk-danger__confirm", "rowtest"); await p.click(".modal-content:visible .modal-footer button:has-text('Delete')");
  await p.waitForTimeout(3000);
  check("stack deleted", !fs.existsSync(TMP));
  check("row gone", await row("rowtest").count() === 0);

  // A click on the action cell doesn't open the stack; elsewhere on the row it does
  await row("demo").locator(".dk-table__actions").click({ position: { x: 2, y: 2 } }); await p.waitForTimeout(400);
  check("action cell doesn't navigate", p.url().endsWith("/stacks"));

  // Several at once: tick, the bulk bar acts on each one
  check("unmanaged stacks can't be ticked", await p.locator(".stacks-table__row--dim .dk-table__check input:not([disabled])").count() === 0);
  const demoUps = () => fs.readFileSync(CALLS, "utf-8").split("\n").filter(l => l.startsWith("demo compose up")).length;
  const upsBefore = demoUps();
  await row("demo").locator(".dk-table__check input").check(); await p.waitForTimeout(200);
  check("ticking doesn't navigate", p.url().endsWith("/stacks"));
  check("bulk bar", (await p.innerText(".dk-table__bulk")).includes("1 selected"));
  await p.click(".dk-table__bulk button:has-text('Update')");
  await p.waitForSelector(".modal-content:visible");
  check("bulk update asks first", (await p.innerText(".modal-content:visible")).includes("demo"));
  await p.uncheck("#stacks-bulk-backup");
  await p.click(".modal-content:visible .modal-footer button:has-text('Update')");
  await p.waitForFunction(() => JSON.parse(localStorage.getItem("kontama.tasks") || "[]")[0]?.kind === "bulk_updateStack", null, { timeout: 20000 }).catch(() => {});
  check("bulk update recreated demo", demoUps() === upsBefore + 1, [ upsBefore, demoUps() ]);
  check("selection cleared after", await p.$(".dk-table__bulk") === null);

  // Scan stacks folder sits in the page's ⋯ menu, not in the global top bar
  check("no scan button in top bar", await p.locator(".topbar button", { hasText: "Scan stacks folder" }).count() === 0);
  await p.click(".stacks-head__more .dropdown-toggle");
  await p.click(".stacks-head__more [role=menuitem]:has-text('Scan stacks folder')");
  const toast = await p.waitForSelector(".Vue-Toastification__toast--success", { timeout: 10000 }).then(() => true).catch(() => false);
  check("scan from the ⋯ menu answers", toast);

  fs.rmSync(TMP, { recursive: true, force: true });
  check("no page errors", errors.length === 0, errors);
  await b.close(); console.log(`rowactions: fails=${fails}`); process.exit(fails ? 1 : 0);
})().catch(e => { fs.rmSync(TMP, { recursive: true, force: true }); console.error(e); process.exit(1); });

// Compose hints in the editor: the rules (latest, ports, restart,
// healthcheck, memory), following edits, hiding a hint per stack (kept on
// the host, compose.yaml unchanged), jumping to the service, German, phone.
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const BASE = "http://localhost:5001";

(async () => {
  const b = await chromium.launch(); const errors = [];
  const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
  const p = await ctx.newPage();
  p.on("pageerror", e => errors.push(e.message));
  p.on("console", m => m.type() === "error" && (m.location().url ?? "").startsWith(BASE) && errors.push(`${m.text()} ${m.location().url}`));
  p.on("dialog", d => d.accept());
  await p.goto(BASE + "/");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
  await p.waitForSelector(".rail__item", { timeout: 15000 });
  await p.evaluate(() => { localStorage.removeItem("kontama.editorView"); localStorage.removeItem("kontama.composeHintsOpen"); });
  const agent = (...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", ...a, r)), args);
  const composeFile = path.join(S, "dk-stacks", "demo", "compose.yaml");
  const composeBefore = fs.readFileSync(composeFile, "utf-8");

  // ---- API
  let r = await agent("composeHintsHidden", "demo");
  check("nothing hidden at first", r.ok && Array.isArray(r.hidden) && r.hidden.length === 0, r);
  r = await agent("setComposeHintHidden", "../x", "memory:web", true);
  check("bad stack refused", !r.ok, r);
  r = await agent("setComposeHintHidden", "demo", "not a hint", true);
  check("bad hint refused", !r.ok, r);

  // ---- Editor
  const openEditor = async (label = "Edit") => {
    await p.goto(BASE + "/compose/demo");
    await p.click(`.stack-toolbar >> text=${label}`);
    await p.waitForSelector(".compose-hints", { timeout: 10000 });
  };
  await openEditor();
  const ids = async () => p.locator(".compose-hints__list:not(.compose-hints__list--hidden) .compose-hint").evaluateAll(xs => xs.map(x => x.dataset.hint));
  // The image's user comes from the host; it runs as www-data, so no root hint
  await p.waitForFunction(() => document.querySelectorAll(".compose-hint").length > 0 && !document.querySelector(".compose-hint[data-rule='root']"), null, { timeout: 5000 }).catch(() => {});
  let list = await ids();
  check("hints for demo: security first, then reliability", list.join() === "no_new_privileges:web,read_only:web,ports:web:8080,restart:web,healthcheck:web,memory:web", list);
  check("open by default, with count", await p.getAttribute("#compose-hints-toggle", "aria-expanded") === "true" && /6/.test(await p.innerText("#compose-hints-tab-open")));
  check("at the bottom of the compose file, above its status bar", await p.evaluate(() => {
    const panel = document.querySelector(".editor-file .compose-hints"); const status = document.querySelector(".editor-file__status");
    return !!panel && panel.nextElementSibling === status;
  }));
  check("status bar chip", /6 hints/.test(await p.innerText("#compose-hints-chip")));
  check("count in the service list", (await p.innerText(".editor-nav__item:has-text('web') .editor-nav__hints")).trim().startsWith("6"));
  const portText = await p.innerText(".compose-hint[data-hint='ports:web:8080']");
  check("hint text with service, value and fix", /web/.test(portText) && /publishes port 8080 on all interfaces/.test(portText) && /127\.0\.0\.1/.test(portText), portText);
  check("deploy not blocked", await p.locator(".stack-toolbar .btn:has-text('Save & deploy')").isEnabled());
  await p.screenshot({ path: S + "/hints-editor.png" });

  // The hints follow edits
  await p.fill("#image-web", "nginx"); await p.waitForTimeout(400);
  list = await ids();
  check("image without tag: latest hint", list.includes("latest:web") && /uses nginx without a fixed version/.test(await p.innerText(".compose-hint[data-hint='latest:web']")), list);
  await p.fill("#image-web", "nginx:latest"); await p.waitForTimeout(400);
  check(":latest too", (await ids()).includes("latest:web"));
  await p.fill("#image-web", "nginx:1.27-alpine"); await p.waitForTimeout(400);
  check("pinned version: no latest hint", !(await ids()).includes("latest:web"));
  await p.click(".segmented__item >> text=Unless stopped"); await p.waitForTimeout(400);
  check("restart policy set: hint gone", !(await ids()).includes("restart:web") && /6 hints/.test(await p.innerText("#compose-hints-chip")));

  // Hide one: kept on the host, compose.yaml unchanged
  await p.click(".compose-hint[data-hint='memory:web'] .compose-hint__hide");
  await p.waitForFunction(() => !document.querySelector(".compose-hints__list:not(.compose-hints__list--hidden) .compose-hint[data-hint='memory:web']"), null, { timeout: 5000 });
  check("hidden: count and tab", /5 hints/.test(await p.innerText("#compose-hints-chip")) && /Hidden\s*1/i.test(await p.innerText("#compose-hints-tab-hidden")));
  r = await agent("composeHintsHidden", "demo");
  check("host remembers it", r.ok && r.hidden.join() === "memory:web", r);
  await p.click(".stack-toolbar >> text=Discard"); await p.waitForTimeout(1000);
  check("compose.yaml unchanged", fs.readFileSync(composeFile, "utf-8") === composeBefore);
  await openEditor();
  check("still hidden after reload", !(await ids()).includes("memory:web") && /1/.test(await p.innerText("#compose-hints-tab-hidden")));
  await p.click("#compose-hints-tab-hidden");
  await p.waitForSelector(".compose-hint--hidden[data-hint='memory:web']");
  await p.click(".compose-hint--hidden[data-hint='memory:web'] .compose-hint__unhide");
  await p.waitForFunction(() => !!document.querySelector(".compose-hints__list:not(.compose-hints__list--hidden) .compose-hint[data-hint='memory:web']"), null, { timeout: 5000 });
  r = await agent("composeHintsHidden", "demo");
  check("shown again", r.ok && r.hidden.length === 0 && !(await p.isVisible("#compose-hints-tab-hidden")), r);

  // The service name leads to the service, also from the YAML view
  await p.click(".view-switch__item >> text=YAML"); await p.waitForTimeout(300);
  await p.click(".compose-hint[data-hint='restart:web'] .compose-hint__service");
  await p.waitForTimeout(400);
  check("service shown in split view", (await p.innerText(".view-switch__item.active")).trim() === "Split" && (await p.innerText(".inspector__title")) === "web");

  // Collapse, remembered
  await p.click("#compose-hints-toggle");
  check("collapsed", await p.getAttribute("#compose-hints-toggle", "aria-expanded") === "false" && !(await p.isVisible("#compose-hints-list")) && await p.isVisible("#compose-hints-tab-open"));
  await p.click("#compose-hints-chip");
  check("chip opens it", await p.isVisible("#compose-hints-list"));
  await p.click("#compose-hints-chip");
  check("chip closes it", !(await p.isVisible("#compose-hints-list")));
  await p.click(".stack-toolbar >> text=Discard"); await p.waitForTimeout(800);
  await openEditor();
  check("collapse remembered", await p.getAttribute("#compose-hints-toggle", "aria-expanded") === "false");
  await p.click("#compose-hints-toggle");

  // Form view: the hints sit at the bottom of the form
  await p.click(".view-switch__item >> text=Form"); await p.waitForTimeout(300);
  check("form view: hints under the form", await p.locator(".stack-editor__inspector .compose-hints .compose-hint").count() === 6 && await p.locator(".editor-file").count() === 0);
  await p.click(".view-switch__item >> text=Split");

  // German
  await p.evaluate(() => localStorage.setItem("locale", "de"));
  await openEditor("Bearbeiten");
  await p.waitForFunction(() => !document.querySelector(".compose-hint[data-rule='root']"), null, { timeout: 5000 }).catch(() => {});
  const de = await p.innerText(".compose-hints") + await p.innerText("#compose-hints-chip");
  check("German", /6 Hinweise/.test(de) && /Nichts davon blockiert das Deploy/.test(de) && /veröffentlicht Port 8080 auf allen Schnittstellen/.test(de) && /keine Neustart-Regel/.test(de) && /Ausblenden/.test(de), de.slice(0, 300));
  await p.evaluate(() => localStorage.setItem("locale", "en"));
  await p.click(".stack-toolbar >> text=Verwerfen").catch(() => {}); await p.waitForTimeout(800);

  // Phone
  const m = await (await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await ctx.storageState() })).newPage();
  m.on("dialog", d => d.accept());
  await m.goto(BASE + "/compose/demo");
  await m.waitForTimeout(1500);
  await m.click(".mobile-top .dropdown-toggle"); await m.click(".mobile-top [role=menuitem] >> text=Edit");
  await m.waitForSelector(".compose-hints", { timeout: 10000 });
  await m.waitForTimeout(1000);
  check("phone: hints shown", await m.locator(".compose-hint").count() === 6);
  check("phone: no sideways scroll", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await m.screenshot({ path: S + "/hints-phone.png" });

  check("no page errors", errors.length === 0, errors);
  console.log(`hints: fails=${fails}`); await b.close(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

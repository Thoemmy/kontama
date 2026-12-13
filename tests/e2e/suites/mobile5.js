// Part 5: phones — action bar, top menu, service cards, list summaries
const { chromium, devices } = require("playwright");
const BASE = "http://localhost:5001";
let fails = 0;
const check = (name, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  (" + extra + ")" : ""}`); if (!ok) fails++; };
(async () => {
    const b = await chromium.launch();
    const c = await b.newContext({ ...devices["iPhone 13"] });
    const p = await c.newPage();
    const errors = []; p.on("pageerror", e => errors.push(String(e)));
    p.on("console", m => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
    await p.goto(BASE + "/"); await p.waitForTimeout(1500);
    await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x");
    await p.click("button[type=submit]"); await p.waitForTimeout(2000);

    // list
    await p.goto(BASE + "/stacks"); await p.waitForTimeout(2500);
    const sub = async (name) => (await p.locator(".item", { hasText: name }).locator(".item__sub").innerText()).trim();
    check("running summary", /^1 running · 0\.1% CPU$/.test(await sub("demo")), await sub("demo"));
    check("degraded summary", /^2\/3 up · 12\.3% CPU$/.test(await sub("nextcloud")), await sub("nextcloud"));
    check("degraded shape", await p.locator(".item", { hasText: "nextcloud" }).locator(".dk-status--warning").count() === 1);
    check("stopped stays a word", await sub("paperless") === "stopped");
    check("square new button", (await p.locator(".stacks-head__new").getAttribute("aria-label")) === "New stack");
    check("tab bar on list", await p.locator(".bottom-nav").count() === 1);

    // stack page
    await p.goto(BASE + "/compose/nextcloud"); await p.waitForTimeout(2500);
    check("no tab bar on stack page", await p.locator(".bottom-nav").count() === 0);
    const bar = (await p.locator(".action-bar > .btn").allInnerTexts()).map(s => s.trim()).join(",");
    check("bar actions (running)", bar === "Stop,Update,Restart", bar);
    check("bar is pinned", await p.locator(".action-bar").evaluate(el => getComputedStyle(el).position) === "fixed");
    check("no header toolbar", await p.locator(".stack-head .stack-toolbar").count() === 0);
    const tabsFit = await p.locator(".stack-tabs").evaluate(el => el.scrollWidth <= el.clientWidth + 1);
    check("tabs fit", tabsFit);
    check("compact cards", await p.locator(".service-card").count() === 3 && await p.locator(".service-card .service-actions").count() === 0);
    await p.locator(".service-card", { hasText: "app" }).locator(".dropdown-toggle").click(); await p.waitForTimeout(200);
    const items = (await p.locator(".service-card .dropdown-menu.show [role=menuitem]").allInnerTexts()).map(s => s.trim()).join(",");
    check("service menu", items === "Logs,Shell,Restart,Stop", items);
    await p.locator(".service-card .dropdown-menu.show [role=menuitem] >> text=Shell").click(); await p.waitForTimeout(500);
    check("shell from card", p.url().includes("tab=terminal") && p.url().includes("service=app"));
    await p.goto(BASE + "/compose/nextcloud"); await p.waitForTimeout(2000);
    await p.click(".mobile-top .dropdown-toggle"); await p.waitForTimeout(200);
    const more = (await p.locator(".mobile-top [role=menuitem]").allInnerTexts()).map(s => s.trim()).join(",");
    check("top menu", more === "Edit,Stop & set inactive,Link to Git,Delete", more);
    await p.click(".mobile-top [role=menuitem] >> text=Delete"); await p.waitForTimeout(300);
    check("delete dialog", await p.locator(".modal.show, [role=dialog]").first().isVisible());
    await p.keyboard.press("Escape"); await p.waitForTimeout(300);
    await p.click(".mobile-top .dropdown-toggle"); await p.click(".mobile-top [role=menuitem] >> text=Edit"); await p.waitForTimeout(500);
    const ebar = (await p.locator(".action-bar > .btn").allInnerTexts()).map(s => s.trim()).join(",");
    check("bar actions (editing)", ebar === "Discard,Save draft,Save & deploy", ebar);
    check("no top menu while editing", await p.locator(".mobile-top .dropdown-toggle").count() === 0);
    const clipped = await p.locator(".action-bar > .btn").evaluateAll(els => els.some(el => el.scrollWidth > el.clientWidth + 1));
    check("bar labels not clipped", !clipped);
    // content not hidden behind the bar
    await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await p.waitForTimeout(200);
    const gap = await p.evaluate(() => { const bar = document.querySelector(".action-bar").getBoundingClientRect(); const last = [...document.querySelectorAll(".inspector__field")].pop().getBoundingClientRect(); return bar.top - last.bottom; });
    check("last field above the bar", gap >= 0, String(gap));
    await p.click(".action-bar >> text=Discard"); await p.waitForTimeout(1500);

    // stopped stack
    await p.goto(BASE + "/compose/paperless"); await p.waitForTimeout(2000);
    const sbar = (await p.locator(".action-bar > .btn").allInnerTexts()).map(s => s.trim()).join(",");
    check("bar actions (stopped)", sbar === "Edit,Update,Start", sbar);
    // deploy output above bar
    await p.goto(BASE + "/compose/demo"); await p.waitForTimeout(2000);
    await p.click(".action-bar >> text=Update"); await p.waitForTimeout(1500);
    const overlap = await p.evaluate(() => { const o = document.querySelector(".output").getBoundingClientRect(); const bar = document.querySelector(".action-bar").getBoundingClientRect(); return o.bottom - bar.top; });
    check("output drawer above the bar", overlap <= 1, String(overlap));
    await p.screenshot({ path: process.env.E2E_WORK + "/shots5/drawer.png" });
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    check("no sideways scroll", overflow <= 0, String(overflow));

    check("no page errors", errors.length === 0, errors.join(" | "));
    console.log(fails ? `${fails} FAILED` : "ALL PASS");
    await b.close();
})();

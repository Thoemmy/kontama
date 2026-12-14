// Stack page: tabs, services table, details, shell tab, edit mode
const { chromium } = require("playwright");
const BASE = "http://localhost:5001";
let fails = 0;
const check = (name, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  (" + extra + ")" : ""}`); if (!ok) fails++; };

(async () => {
    const browser = await chromium.launch();
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    p.on("pageerror", e => errors.push(String(e)));
    p.on("console", m => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
    await p.goto(BASE + "/"); await p.waitForTimeout(1500);
    await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x");
    await p.click("button[type=submit]"); await p.waitForTimeout(2000);

    await p.goto(BASE + "/compose/nextcloud"); await p.waitForTimeout(2500);
    const selected = async () => (await p.locator("[role=tab][aria-selected=true]").innerText()).trim();

    // header
    check("degraded pill", /Degraded \(2\/3\)/.test(await p.locator(".stack-head__title").innerText()));
    check("url chip", (await p.locator(".stack-head__link").getAttribute("href")) === "http://cloud.home.lan");
    const actions = (await p.locator(".stack-toolbar > .btn").allInnerTexts()).map(s => s.trim());
    check("view actions", actions.join(",") === "Edit,Update,Stop,Restart", actions.join(","));
    check("one primary button", await p.locator(".stack-toolbar .btn-primary").count() === 1);

    // table
    check("overview selected by default", await selected() === "Overview");
    const rows = p.locator(".services tbody tr:not(.services__details)");
    check("3 service rows", await rows.count() === 3);
    const statuses = (await p.locator(".services tbody .dk-status__label").allInnerTexts()).join(",");
    check("live statuses", statuses === "Healthy,Unhealthy,Running", statuses);
    check("unhealthy is a warning shape", await p.locator(".services .dk-status--warning").count() === 1);
    const appRow = (await rows.first().innerText()).replace(/\s+/g, " ");
    check("cpu and memory", appRow.includes("8.2%") && appRow.includes("883 MB"), appRow);
    check("image", appRow.includes("nextcloud:29-apache"));
    check("port link", (await rows.first().locator(".services__ports a").getAttribute("href")).endsWith(":8081"));
    await rows.first().locator("button[aria-label='Show details']").click(); await p.waitForTimeout(300);
    check("details row shows I/O", (await p.locator(".services__details").innerText()).includes("12.0 MB / 3.00 MB"), (await p.locator(".services__details").innerText()).replace(/\s+/g, " "));

    // details
    const details = (await p.locator(".details").innerText()).replace(/\s+/g, " ");
    check("details panel", details.includes("1 bind · 0 named") && details.includes("Unless stopped") && details.includes("default"), details);

    // tabs: address, keyboard, no remount
    await p.evaluate(() => { window.__logs = document.querySelector("#stack-panel-logs"); });
    await p.locator("[role=tab]", { hasText: "Logs" }).click(); await p.waitForTimeout(500);
    check("logs tab in address", new URL(p.url()).searchParams.get("tab") === "logs");
    check("logs visible", await p.locator("#stack-panel-logs").isVisible());
    const termWidth = await p.locator("#stack-panel-logs .logs__body").evaluate(el => el.offsetWidth);
    check("logs list full width", termWidth > 800, String(termWidth));
    check("page not remounted on tab change", await p.evaluate(() => window.__logs === document.querySelector("#stack-panel-logs")));
    await p.keyboard.press("ArrowRight"); await p.waitForTimeout(500);
    check("ArrowRight moves to next tab", await selected() === "Storage");
    check("focus follows", await p.evaluate(() => document.activeElement?.getAttribute("role") === "tab"));
    await p.keyboard.press("ArrowRight"); await p.waitForTimeout(500);
    check("compose editor read-only", await p.locator("section[aria-labelledby=stack-file-compose] .cm-content").getAttribute("contenteditable") === "false");
    await p.keyboard.press("End"); await p.waitForTimeout(300);
    check("End goes to last tab", await selected() === "History");
    await p.goBack(); await p.waitForTimeout(500);
    check("back returns to previous tab", await selected() === "Compose", await selected());
    await p.reload(); await p.waitForTimeout(2500);
    check("reload keeps tab", await selected() === "Compose");
    check("compose tab shows .env too", (await p.locator("section[aria-labelledby=stack-file-env] .cm-content").innerText()).includes("DB_NAME"));
    check("no .env tab any more", await p.locator("[role=tab]", { hasText: ".env" }).count() === 0);
    check("page not capped in width", await p.evaluate(() => getComputedStyle(document.querySelector(".stack-page")).maxWidth) === "none");

    // shell from the table
    await p.locator("[role=tab]", { hasText: "Overview" }).click(); await p.waitForTimeout(500);
    check("overview has no tab query", !new URL(p.url()).searchParams.has("tab"));
    check("one labelled Logs button per row", (await rows.nth(2).locator(".services__logs").innerText()).trim() === "Logs" && await rows.nth(2).locator("button[aria-label='Logs of redis']").count() === 1);
    await rows.nth(2).locator("button[aria-label='Actions for redis']").click();
    const items = await p.locator("[role=menuitem]:visible").allInnerTexts();
    check("the rest in the menu, with words", [ "Shell", "Restart", "Stop" ].every(w => items.some(i => i.trim() === w)), items);
    await p.locator("[role=menuitem]:visible", { hasText: "Shell" }).click(); await p.waitForTimeout(800);
    check("shell button opens terminal tab", new URL(p.url()).searchParams.get("service") === "redis" && await selected() === "Terminal");
    check("service preselected", await p.inputValue("#stack-shell-service") === "redis");
    check("interactive terminal", await p.locator("#stack-panel-terminal [data-terminal-input]").count() === 1);
    await p.locator(".shell__shell", { hasText: "sh" }).last().click(); await p.waitForTimeout(300);
    check("shell switch", await p.locator(".shell__shell.active").innerText() === "sh");

    // edit mode
    await p.locator(".stack-toolbar .btn", { hasText: "Edit" }).click(); await p.waitForTimeout(500);
    check("edit mode hides tabs", await p.locator("#stack-tab-overview").count() === 0);
    check("edit mode shows form and editors", await p.locator(".editor-nav").count() === 1 && await p.locator(".inspector").count() === 1 && await p.locator(".cm-editor").count() === 2);
    const editActions = (await p.locator(".stack-toolbar > .btn").allInnerTexts()).map(s => s.trim()).join(",");
    check("edit actions", editActions === "Discard,Save draft,Save & deploy", editActions);
    await p.locator(".stack-toolbar .btn", { hasText: "Discard" }).click(); await p.waitForTimeout(800);
    check("discard returns to tabs", await p.locator("[role=tablist]").count() === 1);

    // palette tab commands
    // the Terminal tab's shell has focus and keeps Ctrl+K, so open the palette from the sidebar
    await p.click(".search__kbd"); await p.waitForTimeout(400);
    await p.keyboard.type("> show logs"); await p.waitForTimeout(200);
    await p.keyboard.press("Enter"); await p.waitForTimeout(500);
    check("palette Show Logs", await selected() === "Logs");

    // exited stack: Start is primary, service has a start button
    await p.goto(BASE + "/compose/paperless"); await p.waitForTimeout(2500);
    check("exited: Start primary", (await p.locator(".stack-toolbar .btn-primary").innerText()).trim() === "Start");
    await p.click(".services button[aria-label='Actions for paperless']");
    check("exited service: Start in the menu", (await p.locator("[role=menuitem]:visible").allInnerTexts()).map(x => x.trim()).join() === "Start");
    await p.keyboard.press("Escape");
    check("exited status square", await p.locator(".services .dk-status--exited").count() === 1);

    // not managed
    await p.goto(BASE + "/compose/traefik"); await p.waitForTimeout(2000);
    check("unmanaged: no tabs", await p.locator("[role=tablist]").count() === 0);
    check("unmanaged: message", (await p.locator("main").innerText()).includes("not managed"));

    // new stack
    await p.goto(BASE + "/compose"); await p.waitForTimeout(1500);
    check("new stack title", (await p.locator("h1").innerText()).trim().startsWith("New stack"));
    const addActions = (await p.locator(".stack-toolbar > .btn").allInnerTexts()).map(s => s.trim()).join(",");
    check("new stack actions", addActions === "Save draft,Save & deploy", addActions);

    // mobile
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto(BASE + "/compose/nextcloud"); await p.waitForTimeout(2500);
    check("mobile cards", await p.locator(".service-card").count() === 3);
    check("mobile toolbar fits", await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

    check("no console errors", errors.length === 0, errors.join(" | "));
    console.log(fails ? `${fails} FAILED` : "ALL PASS");
    await browser.close();
})();

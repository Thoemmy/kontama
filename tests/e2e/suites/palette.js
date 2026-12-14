// Command palette + mobile navigation checks
const { chromium } = require("playwright");
const BASE = "http://localhost:5001";
let fails = 0;
const check = (name, ok, extra = "") => {
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  (" + extra + ")" : ""}`);
    if (!ok) fails++;
};

(async () => {
    const browser = await chromium.launch();
    const p = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const errors = [];
    p.on("pageerror", e => errors.push(String(e)));
    p.on("console", m => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
    await p.goto(BASE + "/"); await p.waitForTimeout(1500);
    await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x");
    await p.click("button[type=submit]"); await p.waitForTimeout(2000);

    const dialog = p.locator(".dk-palette");
    const open = async () => (await dialog.count()) > 0 && await dialog.isVisible();
    const sections = async () => (await p.locator(".dk-palette__section").allInnerTexts()).join(",");

    // --- desktop, stack page (combined terminal has focus)
    await p.goto(BASE + "/compose/demo"); await p.waitForTimeout(1800);
    await p.keyboard.press("Control+k"); await p.waitForTimeout(500);
    check("Ctrl+K opens on stack page", await open());
    check("focus in search input", await p.evaluate(() => document.activeElement?.classList.contains("dk-palette__input")));
    check("sections without query", (await sections()).toLowerCase() === "actions,stacks,go to", await sections());
    const first = await p.getAttribute(".dk-palette__input", "aria-activedescendant");
    await p.keyboard.press("ArrowDown");
    const second = await p.getAttribute(".dk-palette__input", "aria-activedescendant");
    check("ArrowDown moves active option", first && second && first !== second);
    await p.keyboard.press("ArrowUp");
    check("ArrowUp moves back", await p.getAttribute(".dk-palette__input", "aria-activedescendant") === first);
    await p.keyboard.type(">");
    check("> hides stacks", !(await sections()).toLowerCase().includes("stacks"), await sections());
    await p.keyboard.press("Backspace");
    await p.keyboard.type("zzzzqq");
    check("no results message", await p.locator(".dk-palette__empty").isVisible());
    await p.keyboard.press("Escape"); await p.waitForTimeout(500);
    check("Escape closes", !(await open()));

    await p.keyboard.press("Control+k"); await p.waitForTimeout(400);
    check("query cleared on reopen", await p.inputValue(".dk-palette__input") === "");
    await p.keyboard.press("Control+k"); await p.waitForTimeout(500);
    check("Ctrl+K toggles closed", !(await open()));

    // run action
    await p.keyboard.press("Control+k"); await p.waitForTimeout(400);
    await p.keyboard.type("> update");
    const label = (await p.locator(".dk-palette__item.active .dk-palette__label").innerText()).trim();
    check("action match", label === "Update", label);
    await p.keyboard.press("Enter"); await p.waitForTimeout(1500);
    check("action closes palette", !(await open()));
    // A long task: it shows in the notification centre, not as a toast
    const task = await p.evaluate(() => JSON.parse(localStorage.getItem("kontama.tasks") || "[]")[0]?.kind ?? "") || (await p.$("[data-testid=notify-running]") ? "running" : "");
    check("action ran (task)", task === "update" || task === "running", task);

    // navigate to a stack
    await p.click(".search__kbd"); await p.waitForTimeout(400);
    check("sidebar shortcut button opens", await open());
    await p.keyboard.type("jelly");
    await p.keyboard.press("Enter"); await p.waitForTimeout(1500);
    check("Enter navigates to stack", p.url().endsWith("/compose/jellyfin"), p.url());

    // mouse
    await p.keyboard.press("Control+k"); await p.waitForTimeout(400);
    await p.keyboard.type("appearance");
    await p.locator(".dk-palette__item").first().click(); await p.waitForTimeout(1200);
    check("click runs go-to", p.url().endsWith("/settings/account"), p.url());

    // edit mode actions
    await p.goto(BASE + "/compose/demo"); await p.waitForTimeout(1500);
    await p.locator("button:has-text('Edit')").first().click(); await p.waitForTimeout(400);
    await p.keyboard.press("Control+k"); await p.waitForTimeout(400);
    await p.keyboard.type(">");
    const labels = (await p.locator(".dk-palette__section:has-text('Actions') ~ .dk-palette__item .dk-palette__label").allInnerTexts()).join(",");
    check("edit-mode actions", labels === "Deploy,Save,Discard", labels);
    await p.keyboard.press("Escape"); await p.waitForTimeout(400);

    check("/stacks shows the stacks table on desktop", await (async () => { await p.goto(BASE + "/stacks"); await p.waitForSelector(".stacks-table", { timeout: 5000 }).catch(() => {}); return new URL(p.url()).pathname === "/stacks" && await p.locator(".stacks-table").isVisible(); })(), p.url());
    check("no tab bar on desktop", (await p.locator(".bottom-nav").count()) === 0);

    // --- mobile
    await p.setViewportSize({ width: 390, height: 844 }); await p.waitForTimeout(500);
    check("tab bar appears on resize", await p.locator(".bottom-nav").isVisible());
    check("desktop rail and sidebar hidden", (await p.locator(".rail, .sidebar").count()) === 0);
    await p.locator(".bottom-nav a", { hasText: "Stacks" }).click(); await p.waitForTimeout(1000);
    check("Stacks tab -> /stacks", p.url().endsWith("/stacks"));
    await p.locator(".status-chip", { hasText: /^\s*running/i }).click(); await p.waitForTimeout(300);
    const names = await p.locator(".stack-list .item__name").allInnerTexts();
    const activeCount = Number(await p.locator(".status-chip", { hasText: /^\s*running/i }).locator(".status-chip__count").innerText());
    check("active chip filters", names.length === activeCount && !names.includes("paperless"), names.join("|"));
    await p.locator(".stack-list a", { hasText: "jellyfin" }).first().click(); await p.waitForTimeout(1500);
    check("stack opens", p.url().endsWith("/compose/jellyfin"));
    check("bottom nav hidden on stack page (action bar instead)", await p.locator(".bottom-nav").count() === 0);
    check("Home tab not active on stack page", await p.locator(".bottom-nav a.active", { hasText: "Home" }).count() === 0);
    check("stack header visible at top", (await p.locator("h1").first().boundingBox()).y < 200);
    check("mobile shows service cards", await p.locator(".service-card").first().isVisible());
    await p.locator("[role=tab]", { hasText: "compose" }).click(); await p.waitForTimeout(400);
    check("compose tab shows editor", await p.locator(".cm-editor").first().isVisible());
    check("service cards hidden", (await p.locator(".service-card").count()) === 0);
    await p.locator(".mobile-back").click(); await p.waitForTimeout(1000);
    check("back link -> /stacks", p.url().endsWith("/stacks"));
    await p.locator(".bottom-nav a", { hasText: "Settings" }).click(); await p.waitForTimeout(1500);
    check("settings menu on mobile", await p.locator(".settings__link").first().isVisible());
    await p.locator(".settings__link", { hasText: "General" }).click(); await p.waitForTimeout(1000);
    check("settings back link", await p.locator(".settings__back").isVisible());
    await p.locator(".mobile-header__search").click(); await p.waitForTimeout(400);
    check("mobile search opens palette", await open());
    await p.keyboard.press("Escape"); await p.waitForTimeout(400);

    await p.setViewportSize({ width: 1400, height: 900 }); await p.waitForTimeout(500);
    check("back to desktop: rail, no sidebar on settings", await p.locator(".rail").isVisible() && await p.locator(".sidebar").count() === 0);
    await p.goto(BASE + "/compose/demo"); await p.waitForSelector(".sidebar .search__kbd");
    check("sidebar on a stack page", await p.locator(".sidebar .search__kbd").isVisible());

    // sidebar: search filters, chips, host group, scan folder
    await p.waitForTimeout(800);
    await p.fill(".sidebar .search__input", "jelly"); await p.waitForTimeout(300);
    const found = (await p.locator(".sidebar .item__name").allInnerTexts()).join("|");
    check("sidebar search filters", found === "jellyfin", found);
    await p.click(".sidebar .search__clear"); await p.waitForTimeout(200);
    await p.locator(".sidebar .status-chip", { hasText: "stopped" }).click(); await p.waitForTimeout(200);
    const exited = (await p.locator(".sidebar .item__name").allInnerTexts()).join("|");
    check("sidebar stopped chip", exited === "paperless", exited);
    check("host group heading", /this host/i.test(await p.locator(".host-group__head").first().innerText()));
    await p.goto(BASE + "/"); await p.waitForTimeout(1000);
    check("breadcrumb on home", (await p.locator(".topbar__crumbs").innerText()).trim() === "Overview");
    await p.goto(BASE + "/compose/nextcloud"); await p.waitForTimeout(1200);
    check("breadcrumb on stack", (await p.locator(".topbar__crumbs li").allInnerTexts()).join("/") === "Stacks/nextcloud");
    check("rail Stacks active on stack page", await p.locator(".rail__item.active").count() === 1 && (await p.locator(".rail__item.active").getAttribute("aria-label")) === "Stacks");
    // Scan stacks folder moved to the Stacks page's ⋯ menu (checked in rowactions)
    await p.click(".topbar__search"); await p.waitForTimeout(400);
    check("top bar search opens the palette", await p.locator(".dk-palette").isVisible());
    await p.keyboard.press("Escape"); await p.waitForTimeout(300);
    await p.click(".topbar__help [data-dk-menu-trigger]"); await p.waitForTimeout(200);
    const help = (await p.locator(".topbar__help [role=menuitem]").allInnerTexts()).map(x => x.trim());
    check("help menu", help[0] === "Documentation" && help.includes("About Kontama"), help);
    await p.keyboard.press("Escape");
    check("no scan button in the top bar", await p.locator(".topbar button", { hasText: "Scan" }).count() === 0);

    check("no console errors", errors.length === 0, errors.join(" | "));
    console.log(fails ? `${fails} FAILED` : "ALL PASS");
    await browser.close();
})();

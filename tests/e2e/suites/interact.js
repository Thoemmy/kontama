// Keyboard/mouse behaviour checks for DkModal and DkMenu
const { chromium } = require("playwright");
const BASE = "http://localhost:5001";
const results = [];
const check = (name, ok, extra = "") => results.push(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  (" + extra + ")" : ""}`);
(async () => {
    const browser = await chromium.launch();
    const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const errors = [];
    p.on("pageerror", e => errors.push(String(e)));
    p.on("console", m => { if (m.type() === "error" || m.type() === "warning") errors.push(m.text()); });
    await p.goto(BASE + "/"); await p.waitForTimeout(1200);
    await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x");
    await p.click("button[type=submit]"); await p.waitForTimeout(1500);

    // ---------- Modal ----------
    await p.goto(BASE + "/compose/demo"); await p.waitForTimeout(1500);
    // Delete is in the "more actions" menu
    const del = { click: async () => {
        await p.locator(".page__body [data-dk-menu-trigger]").first().click(); await p.waitForTimeout(150);
        await p.locator(".page__body [role=menuitem]:has-text('Delete')").click();
    } };
    await del.click(); await p.waitForTimeout(400);
    const dialog = p.locator("[role=dialog]");
    check("modal opens", await dialog.isVisible());
    check("modal has accessible name", !!(await dialog.getAttribute("aria-label") || await dialog.getAttribute("aria-labelledby")));
    check("focus moved into modal", await p.evaluate(() => !!document.activeElement.closest("[role=dialog]")));
    check("body scroll locked", await p.evaluate(() => document.body.style.overflow === "hidden"));
    // Tab cycling stays inside
    let inside = true;
    for (let i = 0; i < 8; i++) {
        await p.keyboard.press("Tab");
        inside = inside && await p.evaluate(() => !!document.activeElement.closest("[role=dialog]"));
    }
    check("Tab stays inside modal", inside);
    await p.keyboard.press("Shift+Tab"); await p.keyboard.press("Shift+Tab");
    check("Shift+Tab stays inside modal", await p.evaluate(() => !!document.activeElement.closest("[role=dialog]")));
    await p.keyboard.press("Escape"); await p.waitForTimeout(450);
    check("Escape closes modal", await dialog.count() === 0);
    check("focus returns to the menu trigger", await p.evaluate(() => document.activeElement?.hasAttribute("data-dk-menu-trigger")));
    check("scroll lock released", await p.evaluate(() => document.body.style.overflow === ""));
    // backdrop click
    await del.click(); await p.waitForTimeout(400);
    await p.mouse.click(30, 850); await p.waitForTimeout(450);
    check("backdrop click closes modal", await dialog.count() === 0);
    // cancel button
    await del.click(); await p.waitForTimeout(400);
    await p.locator("[role=dialog] button:has-text('Cancel')").click(); await p.waitForTimeout(450);
    check("Cancel closes modal", await dialog.count() === 0);
    // close (X) button
    await del.click(); await p.waitForTimeout(400);
    await p.locator("[role=dialog] .btn-close").click(); await p.waitForTimeout(450);
    check("close button closes modal", await dialog.count() === 0);
    // stack still exists (we never pressed Delete)
    check("stack not deleted", (await p.locator("main h1:has-text('demo')").count()) === 1);

    // ---------- Menu (Compose "more actions") ----------
    const trig = p.locator(".page__body [data-dk-menu-trigger]").first();
    const menu = p.locator(".page__body [role=menu]").first();
    check("menu trigger has aria-haspopup", (await trig.getAttribute("aria-haspopup")) === "menu");
    await trig.click(); await p.waitForTimeout(150);
    check("click opens menu", await menu.isVisible());
    check("aria-expanded true when open", (await trig.getAttribute("aria-expanded")) === "true");
    await p.mouse.click(1000, 700); await p.waitForTimeout(150);
    check("click outside closes menu", !(await menu.isVisible()));
    await trig.focus(); await p.keyboard.press("ArrowDown"); await p.waitForTimeout(150);
    check("ArrowDown opens menu", await menu.isVisible());
    check("ArrowDown focuses first item", await p.evaluate(() => document.activeElement?.getAttribute("role") === "menuitem"));
    await p.keyboard.press("Escape"); await p.waitForTimeout(150);
    check("Escape closes menu", !(await menu.isVisible()));
    check("focus returns to trigger", await p.evaluate(() => document.activeElement?.hasAttribute("data-dk-menu-trigger")));
    await p.keyboard.press("Enter"); await p.waitForTimeout(150);
    check("Enter on trigger opens menu", await menu.isVisible());
    await p.keyboard.press("Tab"); await p.waitForTimeout(150);
    check("Tab closes menu", !(await menu.isVisible()));

    // ---------- Profile menu ----------
    const ptrig = p.locator(".topbar__user [data-dk-menu-trigger]");
    await ptrig.click(); await p.waitForTimeout(150);
    const pmenu = p.locator(".topbar__user [role=menu]");
    check("profile menu opens", await pmenu.isVisible());
    check("menu shows name and role", (await p.locator(".topbar__who").innerText()).replace(/\s+/g, " ").trim() === "admin Admin", await p.locator(".topbar__who").innerText());
    const items = await p.locator(".topbar__user [role=menuitem]").allTextContents();
    check("account menu items", items.map(s => s.trim()).join(" | ") === "My profile | Settings | Logout", items.map(s => s.trim()).join(" | "));
    await p.keyboard.press("ArrowDown"); await p.keyboard.press("ArrowDown"); await p.keyboard.press("ArrowDown"); await p.keyboard.press("ArrowDown");
    const focused = await p.evaluate(() => document.activeElement?.textContent.trim());
    check("arrow keys wrap around items", focused.includes("My profile"), focused);
    await p.keyboard.press("End");
    check("End focuses last item", (await p.evaluate(() => document.activeElement?.textContent.trim())).includes("Logout"));
    await p.locator(".topbar__user [role=menuitem]:has-text('Settings')").click(); await p.waitForTimeout(800);
    check("menu item navigates to settings", p.url().includes("/settings/general"));
    await p.goto("http://localhost:5001/settings/account"); await p.waitForSelector(".settings-card"); await p.waitForTimeout(300);
    await ptrig.click(); await p.waitForTimeout(150);
    check("no menu item marked active on My profile", await p.locator(".topbar__user .dropdown-item.active").count() === 0);
    await p.keyboard.press("Escape");
    check("menu closes after selection", !(await pmenu.isVisible()));

    // ---------- Confirm (Disable Auth) ----------
    await p.goto(BASE + "/settings/security"); await p.waitForTimeout(1500);
    await p.locator("button:has-text('Disable Auth')").click(); await p.waitForTimeout(400);
    check("confirm dialog opens with title", await p.locator("[role=dialog] .modal-title:has-text('Confirm')").isVisible());
    await p.locator("[role=dialog] button:has-text('Leave')").click(); await p.waitForTimeout(450);
    check("confirm 'No' closes dialog", await p.locator("[role=dialog]").count() === 0);
    check("auth still enabled", await p.locator("button:has-text('Disable Auth')").isVisible());

    // ---------- System banner: lost connection ----------
    check("no banner while connected", await p.locator(".banners .lost-connection").count() === 0);
    await p.evaluate(() => document.querySelector("#app")._vnode.component.proxy.getSocket().disconnect()); await p.waitForTimeout(400);
    const lost = p.locator(".banners .lost-connection");
    check("lost connection shows as a banner under the top bar", await lost.isVisible() && (await lost.getAttribute("role")) === "alert" && /Lost connection/.test(await lost.innerText()));
    await p.evaluate(() => document.querySelector("#app")._vnode.component.proxy.getSocket().connect()); await p.waitForTimeout(1500);
    check("banner goes when connected again", await lost.count() === 0);

    console.log(results.join("\n"));
    const relevant = errors.filter(e => !/i18n|Not found|docker/i.test(e));
    console.log("console errors/warnings:", relevant.length ? relevant : "none");
    await browser.close();
})();

const { chromium } = require("playwright");
let fails = 0;
const check = (n, ok, x = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${x ? "  (" + x + ")" : ""}`); if (!ok) fails++; };
(async () => {
    const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
    const errors = []; p.on("pageerror", e => errors.push(String(e)));
    await p.addInitScript(() => { if (!sessionStorage.seeded) { localStorage.theme = "dark"; sessionStorage.seeded = 1; } });
    await p.goto("http://localhost:5001/"); await p.waitForTimeout(1500);
    await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x");
    await p.click("button[type=submit]"); await p.waitForTimeout(2000);
    await p.goto("http://localhost:5001/compose/demo?tab=compose"); await p.waitForTimeout(2000);

    const setTheme = (t) => p.evaluate(t => { document.querySelector("#app")._vnode.component.proxy.userTheme = t; }, t);
    const state = () => p.evaluate(() => {
        const key = [...document.querySelectorAll(".cm-line span")].find(s => s.textContent.startsWith("services"));
        return {
            body: document.body.className,
            viewport: getComputedStyle(document.querySelector(".xterm-viewport")).backgroundColor,
            cursor: getComputedStyle(document.querySelector(".xterm-cursor, .xterm-cursor-block") || document.body).backgroundColor,
            key: key && getComputedStyle(key).color,
            meta: document.querySelector("#theme-color").getAttribute("content"),
            cmDark: document.querySelector(".cm-editor").classList.length,
        };
    });

    let s = await state();
    check("dark: terminal black", s.viewport === "rgb(0, 0, 0)", s.viewport);
    check("dark: yaml key dracula green", s.key === "rgb(80, 250, 123)", s.key);
    check("dark: theme-color", s.meta === "#08101c", s.meta);

    await setTheme("light"); await p.waitForTimeout(500);
    s = await state();
    check("light: body class", s.body.includes("light") && !s.body.includes("dark"), s.body);
    check("light: terminal recoloured live", s.viewport === "rgb(246, 248, 250)", s.viewport);
    check("light: yaml key light green", s.key === "rgb(17, 99, 41)", s.key);
    check("light: theme-color", s.meta === "#eef2f7", s.meta);
    const termBg = await p.evaluate(() => getComputedStyle(document.querySelector(".xterm-rows")).color);
    check("light: terminal text dark", termBg === "rgb(36, 41, 47)", termBg);

    await setTheme("auto");
    await p.emulateMedia({ colorScheme: "dark" }); await p.waitForTimeout(500);
    check("auto + system dark", (await state()).body.includes("dark"));
    await p.emulateMedia({ colorScheme: "light" }); await p.waitForTimeout(500);
    s = await state();
    check("auto follows system to light live", s.body.includes("light") && !s.body.includes("dark"), s.body);
    check("auto light: terminal light", s.viewport === "rgb(246, 248, 250)", s.viewport);

    await setTheme("dark"); await p.waitForTimeout(500);
    s = await state();
    check("back to dark: terminal black", s.viewport === "rgb(0, 0, 0)", s.viewport);

    // Global .env editor follows too
    await setTheme("light"); await p.goto("http://localhost:5001/settings/globalEnv"); await p.waitForTimeout(1500);
    const envFg = await p.evaluate(() => getComputedStyle(document.querySelector(".cm-editor")).color);
    check("light: global .env editor text", envFg === "rgb(36, 41, 47)", envFg);

    // Without a choice the theme follows the system
    for (const scheme of [ "light", "dark" ]) {
        const c = await b.newContext({ colorScheme: scheme }); const q = await c.newPage();
        await q.goto("http://localhost:5001/"); await q.waitForSelector("#floatingInput");
        const r = await q.evaluate(() => ({ stored: localStorage.theme, body: document.body.className }));
        check(`default theme: auto, system ${scheme}`, r.stored === "auto" && r.body.includes(scheme), JSON.stringify(r));
        await c.close();
    }

    check("no page errors", errors.length === 0, errors.join("|"));
    console.log(fails ? `${fails} FAILED` : "ALL PASS");
    await b.close();
})();

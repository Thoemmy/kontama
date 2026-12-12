// SBOM: package lists from the scans, the Packages tab of the findings
// dialog, CycloneDX and SPDX downloads, package search on the Security page
const fs = require("fs");
const path = require("path");
const { chromium, devices } = require("playwright");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
const S = process.env.E2E_WORK;
const BASE = "http://localhost:5001";
const CALLS = path.join(S, "scan-calls.log");

(async () => {
  const b = await chromium.launch(); const errors = []; global.pageErrors = errors;
  const login = async (opts, url) => { const ctx = await b.newContext({ acceptDownloads: true, ...opts }); const p = await ctx.newPage();
    p.on("pageerror", e => errors.push(e.message));
    p.on("console", m => m.type() === "error" && (m.location().url ?? "").startsWith(BASE) && !(m.location().url ?? "").includes("/api/sbom/download/") && errors.push(`${m.text()} ${m.location().url}`));
    await p.goto(BASE + url);
    await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
    return p; };
  const agent = (p, ...args) => p.evaluate(a => new Promise(r => document.querySelector("#app")._vnode.component.proxy.emitAgent("", ...a, r)), args);
  const calls = () => { try { return fs.readFileSync(CALLS, "utf-8").trim().split("\n").filter(Boolean); } catch (e) { return []; } };
  const waitIdle = async (p, ms = 60000) => { const end = Date.now() + ms; while (Date.now() < end) { const s = (await agent(p, "scanStatus")).status; if (!s.scanning && s.queued.length === 0) return true; await p.waitForTimeout(500); } return false; };

  const p = await login({ viewport: { width: 1440, height: 1000 } }, "/images");
  await p.waitForSelector(".images-table", { timeout: 15000 }); await p.waitForTimeout(600);

  // Off: no SBOM
  await agent(p, "setScanSetting", "enabled", false);
  const off = await agent(p, "sbomTicket", "sha256:ddd4", "cyclonedx");
  check("off: no SBOM", !off.ok && off.msg === "scansOff", off);

  // Scans list the packages
  await agent(p, "setScanSetting", "enabled", true);
  const before = calls().length;
  await agent(p, "scanImages", "all");
  check("scans finish", await waitIdle(p));
  check("scans list all packages", calls().slice(before).every(c => c.includes("--list-all-pkgs")), calls().slice(before, before + 2));
  const pk = (await agent(p, "imagePackages", "sha256:ddd4")).packages;
  check("packages stored, duplicates once", pk.length === 8, pk.map(x => x.name));
  check("package fields", pk.some(x => x.name === "openssl" && x.version === "3.3.2-r0" && x.type === "alpine" && x.licenses === "Apache-2.0" && x.purl === "pkg:generic/openssl@3.3.2-r0"), pk.find(x => x.name === "openssl"));
  check("language packages typed", pk.some(x => x.name === "golang.org/x/net" && x.type === "gobinary"));
  const deb = (await agent(p, "imagePackages", "sha256:aaa1")).packages.find(x => x.name === "openssl");
  check("release joined to the version", deb?.version === "3.0.15-1~deb12u1", deb);
  check("scan reports its package count", (await agent(p, "imageScan", "sha256:ddd4")).scan.packages === 8);

  // Search
  const s1 = await agent(p, "searchPackages", "openssl");
  check("search: both versions", s1.ok && s1.matches.length === 2 && s1.matches.every(m => m.images.length === 1), s1.matches?.map(m => [ m.version, m.images ]));
  const s2 = await agent(p, "searchPackages", "openssl@3.0");
  check("search: name@version", s2.matches.length === 1 && s2.matches[0].images[0].ref === "nextcloud:29-apache", s2.matches);
  check("search: by purl", (await agent(p, "searchPackages", "pkg:generic/zlib")).matches.length === 1);
  check("search: case-insensitive", (await agent(p, "searchPackages", "OPENSSL")).matches.length === 2);
  check("search: wildcards are literal", (await agent(p, "searchPackages", "%")).matches.length === 0);
  check("search: exact name first", (await agent(p, "searchPackages", "pkg1")).matches[0].name === "pkg1");
  check("search: too long refused", !(await agent(p, "searchPackages", "x".repeat(201))).ok);

  // Tickets and the download route
  check("ticket: bad format refused", !(await agent(p, "sbomTicket", "sha256:ddd4", "xml")).ok);
  check("ticket: bad image refused", !(await agent(p, "sbomTicket", "../etc", "spdx")).ok);
  const expired = await p.evaluate(u => fetch(u).then(r => r.status), BASE + "/api/sbom/download/nope");
  check("unknown ticket: 403", expired === 403, expired);
  const failed = await agent(p, "sbomTicket", "sha256:fff6", "cyclonedx");
  check("failing SBOM: refused with Trivy's reason, no ticket", !failed.ok && !failed.ticket && (failed.msg ?? "").includes("no space left"), failed);
  const good = await agent(p, "sbomTicket", "sha256:ddd4", "spdx");
  check("ticket comes with the file name", good.ok && good.ticket && /\.spdx\.json$/.test(good.file ?? ""), good);
  const fetched = await p.evaluate(u => fetch(u).then(async r => [ r.status, r.headers.get("content-disposition"), (await r.json()).spdxVersion ]), BASE + "/api/sbom/download/" + good.ticket);
  check("ticket download: the made file", fetched[0] === 200 && (fetched[1] ?? "").includes(good.file) && !!fetched[2], fetched);
  const again = await p.evaluate(u => fetch(u).then(r => r.status), BASE + "/api/sbom/download/" + good.ticket);
  check("ticket download: works only once", again === 403, again);

  // Findings dialog: Packages tab and downloads
  await p.reload(); await p.waitForSelector(".images-table"); await p.waitForTimeout(800);
  await p.locator(".images-table tbody tr:has-text('localhost:5055/nginx') .scan-cell__open").click(); await p.waitForSelector(".scan-finding");
  check("dialog: packages tab with count", (await p.innerText("#scan-dialog-tab-packages")).includes("Packages (8)"));
  await p.click("#scan-dialog-tab-packages"); await p.waitForSelector(".scan-package");
  check("dialog: packages listed", await p.locator(".scan-package").count() === 8);
  await p.fill(".modal .scan-search", "mit"); await p.waitForTimeout(300);
  check("dialog: search by license", await p.locator(".scan-package").count() === 2);
  await p.fill(".modal .scan-search", "");
  await p.screenshot({ path: S + "/sbom-dialog.png" });

  await p.click(".sbom-menu__menu button");
  const [ dl ] = await Promise.all([ p.waitForEvent("download", { timeout: 20000 }), p.click(".sbom-cyclonedx") ]);
  const cdx = JSON.parse(fs.readFileSync(await dl.path(), "utf-8"));
  check("CycloneDX file name", dl.suggestedFilename() === "localhost_5055_nginx_alpine.cdx.json", dl.suggestedFilename());
  check("CycloneDX content", cdx.bomFormat === "CycloneDX" && cdx.components.length > 0, cdx.bomFormat);
  await p.click(".sbom-menu__menu button");
  const [ dl2 ] = await Promise.all([ p.waitForEvent("download", { timeout: 20000 }), p.click(".sbom-spdx") ]);
  const spdx = JSON.parse(fs.readFileSync(await dl2.path(), "utf-8"));
  check("SPDX file", dl2.suggestedFilename().endsWith(".spdx.json") && spdx.spdxVersion === "SPDX-2.3", [ dl2.suggestedFilename(), spdx.spdxVersion ]);
  check("SBOM asks Trivy for the format", calls().some(c => c.includes("--format cyclonedx")) && calls().some(c => c.includes("--format spdx-json")));
  await p.keyboard.press("Escape"); await p.waitForTimeout(300);

  // Security page: package search
  await p.goto(BASE + "/security?tab=packages"); await p.waitForSelector("#security-panel-packages"); await p.waitForTimeout(600);
  check("search: hint before typing", (await p.innerText("#security-panel-packages")).includes("Find out which images contain a package"));
  await p.fill("#package-search", "openssl"); await p.waitForSelector(".security-pkg"); await p.waitForTimeout(500);
  check("page: both versions", await p.locator(".security-pkg").count() === 2);
  check("page: count", (await p.innerText(".security-count")).includes("2 package versions in 2 images"));
  check("page: query in the address", p.url().includes("pkg=openssl"));
  await p.screenshot({ path: S + "/sbom-search.png", fullPage: true });
  await p.fill("#package-search", "libxml2@2.9"); await p.waitForTimeout(800);
  check("page: version narrows", await p.locator(".security-pkg").count() === 1 && (await p.innerText(".security-pkg")).includes("nextcloud:29-apache"));
  await p.locator(".security-pkg .security-image-chip").first().click(); await p.waitForSelector(".scan-finding");
  check("page: image opens findings", (await p.innerText(".modal")).includes("nextcloud:29-apache"));
  await p.keyboard.press("Escape"); await p.waitForTimeout(300);
  await p.fill("#package-search", "nothing-like-this"); await p.waitForTimeout(800);
  check("page: no match", (await p.innerText("#security-panel-packages")).includes("No package matches"));
  await p.reload(); await p.waitForSelector("#security-panel-packages"); await p.waitForTimeout(1000);
  check("page: search restored from the address", (await p.inputValue("#package-search")) === "nothing-like-this");

  // German
  await p.evaluate(() => { localStorage.locale = "de"; }); await p.goto(BASE + "/security?tab=packages&pkg=openssl"); await p.waitForSelector(".security-pkg"); await p.waitForTimeout(600);
  check("german", (await p.innerText("#security-panel-packages")).includes("Paketversionen") && (await p.innerText(".security-pkgs thead")).includes("Lizenzen"));
  await p.evaluate(() => { localStorage.locale = "en"; });

  // Phone
  const m = await login({ ...devices["iPhone 13"] }, "/security?tab=packages&pkg=openssl");
  await m.waitForSelector(".security-pkg", { timeout: 15000 }); await m.waitForTimeout(800);
  check("phone: no sideways scroll", !(await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
  await m.screenshot({ path: S + "/sbom-phone.png", fullPage: true });

  // Leave scans off for any later run
  await agent(p, "setScanSetting", "enabled", false);

  check("no page errors", errors.length === 0, errors.slice(0, 3));
  await b.close();
  console.log(fails ? `${fails} FAILED` : "PASS all");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log("FAIL crashed", e.message, JSON.stringify((global.pageErrors ?? []).slice(0, 3))); process.exit(1); });

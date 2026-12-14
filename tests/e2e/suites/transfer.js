const { chromium } = require("playwright");
const fs = require("fs");
const zlib = require("zlib");
const { execSync } = require("child_process");
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : "  -> " + JSON.stringify(x))); if (!ok) fails++; };
(async () => {
  const S = process.env.E2E_WORK;
  const b = await chromium.launch(); const errors = [];
  const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const p = await ctx.newPage();
  p.on("pageerror", e => errors.push(e.message));
  p.on("console", m => m.type() === "error" && !m.text().includes("400") && errors.push(m.text()));
  await p.goto("http://localhost:5001/volumes");
  await p.fill("#floatingInput", "admin"); await p.fill("#floatingPassword", "Sh0tsPassw0rd!x"); await p.click("button[type=submit]");
  await p.waitForSelector(".volumes-table tbody tr");
  await p.locator("tr", { hasText: "old-wiki_data" }).locator(".volumes-table__backups").click();
  await p.waitForSelector(".volume-backups__panel"); await p.waitForTimeout(800);
  // A fresh run has no backups yet: make one to download
  if (await p.$$eval(".volume-backup", x => x.length) === 0) {
    await p.click(".volume-backups__panel button:has-text('Back up now')");
  }
  await p.waitForSelector(".volume-backup", { timeout: 20000 }); await p.waitForTimeout(300);
  const before = await p.$$eval(".volume-backup", x => x.length);

  // download the newest backup
  const [ dl ] = await Promise.all([ p.waitForEvent("download"), p.click(".volume-backup >> nth=0 >> button[aria-label='Download backup']") ]);
  const file = S + "/dl-test.tar.gz";
  await dl.saveAs(file);
  check("download name", /^old-wiki_data-.+\.tar\.gz$/.test(dl.suggestedFilename()), dl.suggestedFilename());
  const buf = fs.readFileSync(file);
  check("download is a tar.gz", buf.length > 0 && zlib.gunzipSync(buf).subarray(257, 262).toString() === "ustar", buf.length);
  const again = (await p.request.get(dl.url())).status();
  check("download link works only once", again === 403, again);

  // upload it again under another name
  const up = S + "/my-upload.tar.gz";
  fs.copyFileSync(file, up);
  await p.setInputFiles(".volume-backups__panel input[type=file]", up);
  await p.waitForFunction(n => document.querySelectorAll(".volume-backup").length === n + 1, before, { timeout: 10000 });
  const text = await p.innerText(".volume-backups__panel");
  check("uploaded listed with name", text.includes("my-upload.tar.gz"), text.slice(0, 400));
  check("uploaded reason", text.toLowerCase().includes("uploaded"));
  check("success toast", (await p.innerText("body")).includes("my-upload.tar.gz"));
  await p.screenshot({ path: S + "/transfer-dialog.png" });

  // junk upload refused, list unchanged
  const junk = S + "/junk.tar.gz";
  fs.writeFileSync(junk, zlib.gzipSync(Buffer.from("not a tar file")));
  await p.setInputFiles(".volume-backups__panel input[type=file]", junk);
  await p.waitForTimeout(2000);
  check("junk refused", (await p.$$eval(".volume-backup", x => x.length)) === before + 1);
  check("junk error toast", /not|tar/i.test(await p.innerText(".toast-container, body")));

  // clean up the uploaded one
  const idx = await p.$$eval(".volume-backup", xs => xs.findIndex(x => x.innerText.includes("my-upload.tar.gz")));
  await p.click(`.volume-backup >> nth=${idx} >> button[aria-label='Delete backup']`); await p.click(".dk-modal .modal-footer .btn-danger"); await p.waitForTimeout(800);
  check("cleanup", (await p.$$eval(".volume-backup", x => x.length)) === before);
  check("no page errors", errors.length === 0, errors);
  console.log(`transfer: fails=${fails}`); await b.close(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

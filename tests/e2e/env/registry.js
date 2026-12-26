// Fake registries for the image update check and registry logins.
//   localhost:5055: token auth like Docker Hub. Anonymous tokens read everything
//                   but private/*, which needs the login reguser / regpass.
//   localhost:5056: Basic auth, login reguser / regpass for everything.
// 5055 also serves the threat feeds and, under /github/, the template catalog.
const http = require("http");
const { serveGitHub } = require("./catalog.js");
const LOGIN = "Basic " + Buffer.from("reguser:regpass").toString("base64");

const digestOf = (repo) => repo === "nginx" ? "sha256:same" : "sha256:new";

// Signatures (fakeimg.py's RepoDigests are sha256 of the image ID):
//   nginx (sha256:ddd4)     a cosign .sig tag
//   jellyfin (sha256:eee5)  a Sigstore bundle as an OCI referrer
//   anything else           not signed
const hexOf = (id) => require("crypto").createHash("sha256").update(id).digest("hex");
const SIG_TAGS = new Set([ hexOf("sha256:ddd4") ]);
const BUNDLES = new Set([ hexOf("sha256:eee5") ]);
// Bundles hold signatures or attestations, told by their predicate type:
//   jellyfin  referrers API: an old bundle (no annotation, a signature),
//             an SLSA provenance and an SBOM attestation
//   nginx     no referrers API, like GHCR: the fallback tag sha256-<hex>
//             lists an SLSA provenance
//   ghcrapp   no referrers API: a cosign 3 signature bundle in the fallback tag
//   keyapp    no referrers API: a signature bundle made with a key (no
//             certificate) and a keyless SLSA provenance, like Arcane on GHCR
const NO_REFERRERS = new Set([ "nginx", "ghcrapp", "keyapp" ]);
const bundle = (type, digest = "sha256:" + "b".repeat(64)) => ({ mediaType: "application/vnd.oci.image.manifest.v1+json", digest, size: 100,
  artifactType: "application/vnd.dev.sigstore.bundle.v0.3+json", ...(type ? { annotations: { "dev.sigstore.bundle.predicateType": type } } : {}) });
const SLSA = "https://slsa.dev/provenance/v1";
// ghcrapp's bundle can be read: its manifest, then the bundle blob with a
// keyless certificate like Fulcio's (signer URI, OIDC issuer extension),
// for the signer cosign 3 doesn't print
const GHCRAPP_BUNDLE = "sha256:" + "e".repeat(64);
const GHCRAPP_BLOB = "sha256:" + "f".repeat(64);
const KEYAPP_BUNDLE = "sha256:" + "c".repeat(64);
const KEYAPP_BLOB = "sha256:" + "d".repeat(64);
const KEYAPP_PROV = "sha256:" + "a".repeat(64);
const KEYAPP_PROV_BLOB = "sha256:" + "9".repeat(64);
const KEYAPP_STATEMENT = Buffer.from(JSON.stringify({ predicateType: "https://slsa.dev/provenance/v1", predicate: {
  buildDefinition: { externalParameters: { workflow: { repository: "https://github.com/acme/keyapp", path: ".github/workflows/release.yml", ref: "refs/heads/main" } },
    resolvedDependencies: [ { uri: "git+https://github.com/acme/keyapp@refs/heads/main", digest: { gitCommit: "b2ab33208e8e0000000000000000000000000000" } } ] },
  runDetails: { builder: { id: "https://github.com/actions/runner" }, metadata: { invocationId: "https://github.com/acme/keyapp/actions/runs/1" } } } })).toString("base64");
const BLOB_OF = { [GHCRAPP_BUNDLE]: GHCRAPP_BLOB, [KEYAPP_BUNDLE]: KEYAPP_BLOB, [KEYAPP_PROV]: KEYAPP_PROV_BLOB };
const fulcioCert = (() => {
  const os = require("os"), path = require("path"), cp = require("child_process");
  const dir = require("fs").mkdtempSync(path.join(os.tmpdir(), "fulcio-"));
  try {
    cp.execFileSync("openssl", [ "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1",
      "-keyout", path.join(dir, "k.pem"), "-out", path.join(dir, "c.der"), "-outform", "DER", "-subj", "/O=sigstore.dev",
      "-addext", "subjectAltName=URI:https://github.com/acme/app/.github/workflows/release.yml@refs/tags/v1",
      "-addext", "1.3.6.1.4.1.57264.1.8=ASN1:UTF8String:https://token.actions.githubusercontent.com" ], { stdio: "ignore" });
    return require("fs").readFileSync(path.join(dir, "c.der")).toString("base64");
  } catch (e) {
    return "";
  } finally {
    require("fs").rmSync(dir, { recursive: true, force: true });
  }
})();
const FALLBACK = {
  [hexOf("sha256:ddd4")]: [ bundle(SLSA) ],
  [hexOf("sha256:gha1")]: [ bundle("https://sigstore.dev/cosign/sign/v1", GHCRAPP_BUNDLE) ],
  [hexOf("sha256:kya1")]: [ bundle("https://sigstore.dev/cosign/sign/v1", KEYAPP_BUNDLE), bundle(SLSA, KEYAPP_PROV) ],
};

// Tag lists for newer versions (updates suite):
//   kontama 1.5.0  -> 1.6.0 in the same major, 2.1.0 later; rc, dates and latest don't count
//   pg 17-alpine   -> only 18-alpine, a later major
const TAGS = {
  kontama: [ "1.4.0", "1.5.0", "1.5.2", "1.6.0", "1.7.0-rc1", "2.0.0", "2.1.0", "latest", "20240101", "v9.0.0" ],
  pg: [ "16-alpine", "17-alpine", "18-alpine", "18", "17", "latest" ],
  // pinapp latest is 2.1.1 (and 2.1, 2): to find its version and pin it
  pinapp: [ "2.0.0", "2.1.0", "2.1.1", "2.2.0-rc1", "2.1", "2", "1.9.0", "latest", "nightly" ],
};
const PINAPP_SAME = new Set([ "latest", "2.1.1", "2.1", "2" ]);
const fs_log = (line) => require("fs").appendFileSync(require("path").join(process.env.E2E_WORK ?? __dirname, "registry-calls.log"), line + "\n");

// Threat feeds for the Security page (KONTAMA_KEV_URL / KONTAMA_EPSS_URL)
const KEV = {
  vulnerabilities: [
    { cveID: "CVE-2026-1001", dateAdded: "2026-11-01", dueDate: "2026-11-22", knownRansomwareCampaignUse: "Known" },
    { cveID: "CVE-2025-2000", dateAdded: "2026-12-01", dueDate: "2099-12-22", knownRansomwareCampaignUse: "Unknown" },
    { cveID: "CVE-2019-0001", dateAdded: "2019-01-01", dueDate: "2019-02-01", knownRansomwareCampaignUse: "Unknown" },
  ],
};
const EPSS = { "CVE-2026-1001": "0.94", "CVE-2026-1002": "0.32", "CVE-2026-1003": "0.002", "CVE-2025-2001": "0.15" };
const feedLog = (line) => require("fs").appendFileSync(require("path").join(process.env.E2E_WORK ?? __dirname, "feed-calls.log"), line + "\n");

http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost:5055");
  if (url.pathname === "/kev.json") {
    feedLog("kev");
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify(KEV));
  }
  if (url.pathname === "/epss") {
    const cves = (url.searchParams.get("cve") ?? "").split(",").filter(Boolean);
    feedLog("epss " + cves.length);
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify({ data: cves.filter(c => EPSS[c]).map(c => ({ cve: c, epss: EPSS[c], percentile: "0.9" })) }));
  }
  if (url.pathname.startsWith("/github/")) {
    return serveGitHub(decodeURIComponent(url.pathname.slice("/github/".length)), res);
  }
  if (url.pathname === "/token") {
    const scope = url.searchParams.get("scope") ?? "";
    const auth = req.headers.authorization;
    if (auth && auth !== LOGIN) { res.statusCode = 401; return res.end('{"details":"incorrect username or password"}'); }
    if (!auth && (scope.includes("private/") || scope === "")) { res.statusCode = 401; return res.end('{"details":"login required"}'); }
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify({ token: auth ? "p" : "t" }));
  }
  const bearer = req.headers.authorization;
  if (url.pathname === "/v2/") {
    if (bearer === "Bearer p") { return res.end("{}"); }
    res.statusCode = 401;
    res.setHeader("www-authenticate", 'Bearer realm="http://localhost:5055/token",service="fake"');
    return res.end();
  }
  const m = url.pathname.match(/^\/v2\/(.+)\/(manifests|referrers|tags|blobs)\/(.+)$/);
  if (!m) { res.statusCode = 404; return res.end(); }
  const ok = m[1].startsWith("private/") ? bearer === "Bearer p" : (bearer === "Bearer t" || bearer === "Bearer p");
  if (!ok) {
    res.statusCode = 401;
    res.setHeader("www-authenticate", 'Bearer realm="http://localhost:5055/token",service="fake",scope="repository:' + m[1] + ':pull"');
    return res.end();
  }
  if (m[2] === "tags") {
    // Four tags a page, with a Link to the next, as registries page them
    const all = TAGS[m[1]] ?? [];
    const last = url.searchParams.get("last");
    const start = last ? all.indexOf(last) + 1 : 0;
    const page = all.slice(start, start + 4);
    if (start + 4 < all.length) {
      res.setHeader("link", `</v2/${m[1]}/tags/list?n=4&last=${encodeURIComponent(page[page.length - 1])}>; rel="next"`);
    }
    fs_log("tags " + m[1] + " " + (last ?? ""));
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify({ name: m[1], tags: page }));
  }
  if (m[2] === "manifests" && BLOB_OF[m[3]]) {
    fs_log("bundle " + m[1]);
    res.setHeader("content-type", "application/vnd.oci.image.manifest.v1+json");
    return res.end(JSON.stringify({ schemaVersion: 2, mediaType: "application/vnd.oci.image.manifest.v1+json",
      layers: [ { mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json", digest: BLOB_OF[m[3]], size: 100 } ] }));
  }
  if (m[2] === "blobs" && m[3] !== "sha256:" + "c1".repeat(32)) {
    if (!Object.values(BLOB_OF).includes(m[3])) { res.statusCode = 404; return res.end(); }
    res.setHeader("content-type", "application/vnd.dev.sigstore.bundle.v0.3+json");
    return res.end(JSON.stringify({ mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
      verificationMaterial: m[3] === KEYAPP_BLOB ? { publicKey: { hint: "keyapp" } } : { certificate: { rawBytes: fulcioCert } },
      dsseEnvelope: { payload: m[3] === KEYAPP_PROV_BLOB ? KEYAPP_STATEMENT : "", payloadType: "application/vnd.in-toto+json", signatures: [] } }));
  }
  if (m[2] === "referrers") {
    if (NO_REFERRERS.has(m[1])) { res.statusCode = 404; res.setHeader("content-type", "application/json"); return res.end('{"errors":[{"code":"MANIFEST_UNKNOWN"}]}'); }
    const hex = m[3].replace(/^sha256:/, "");
    res.setHeader("content-type", "application/vnd.oci.image.index.v1+json");
    return res.end(JSON.stringify({ schemaVersion: 2, mediaType: "application/vnd.oci.image.index.v1+json",
      manifests: BUNDLES.has(hex) && !require("fs").existsSync(require("path").join(process.env.E2E_WORK ?? __dirname, "registry-unsigned"))
        ? [ bundle(), bundle(SLSA), bundle("https://spdx.dev/Document/v2.3") ] : [] }));
  }
  const fallback = m[2] === "manifests" && m[3].match(/^sha256-([a-f0-9]{64})$/);
  if (fallback) {
    if (!FALLBACK[fallback[1]]) { res.statusCode = 404; return res.end(); }
    res.setHeader("content-type", "application/vnd.oci.image.index.v1+json");
    return res.end(JSON.stringify({ schemaVersion: 2, mediaType: "application/vnd.oci.image.index.v1+json", manifests: FALLBACK[fallback[1]] }));
  }
  const sig = m[3].match(/^sha256-([a-f0-9]{64})\.sig$/);
  if (sig) {
    // registry-nosig hides the .sig tags: an image with only a provenance, like many built with actions/attest
    if (!SIG_TAGS.has(sig[1]) || require("fs").existsSync(require("path").join(process.env.E2E_WORK ?? __dirname, "registry-nosig"))) { res.statusCode = 404; return res.end(); }
    res.setHeader("docker-content-digest", "sha256:" + "c".repeat(64));
    return res.end();
  }
  // kontama 1.6.0 for the update comparison: an index for two platforms,
  // amd64's manifest with three layers, and its config. The first two layers
  // are fakeimg.py's (111…, 222…), so only the third is to download.
  const KONTAMA_INDEX = { schemaVersion: 2, mediaType: "application/vnd.oci.image.index.v1+json", manifests: [
    { mediaType: "application/vnd.oci.image.manifest.v1+json", digest: "sha256:" + "a1".repeat(32), size: 500, platform: { os: "linux", architecture: "arm64", variant: "v8" } },
    { mediaType: "application/vnd.oci.image.manifest.v1+json", digest: "sha256:" + "a2".repeat(32), size: 500, platform: { os: "linux", architecture: "amd64" } },
    { mediaType: "application/vnd.oci.image.manifest.v1+json", digest: "sha256:" + "a3".repeat(32), size: 500, platform: { os: "unknown", architecture: "unknown" } } ] };
  const KONTAMA_CONFIG = "sha256:" + "c1".repeat(32);
  if (req.method === "GET" && m[1] === "kontama" && m[2] === "manifests" && m[3] === "1.6.0") {
    fs_log("manifest kontama 1.6.0");
    // registry-kontama-local: the 1.6.0 pulled earlier is what the tag points to
    const pulled = "sha256:" + hexOf("sha256:" + require("crypto").createHash("sha256").update("localhost:5055/kontama:1.6.0").digest("hex").slice(0, 4));
    res.setHeader("docker-content-digest", require("fs").existsSync(require("path").join(process.env.E2E_WORK ?? __dirname, "registry-kontama-local")) ? pulled : "sha256:" + "a0".repeat(32));
    res.setHeader("content-type", KONTAMA_INDEX.mediaType);
    return res.end(JSON.stringify(KONTAMA_INDEX));
  }
  if (m[1] === "kontama" && m[2] === "manifests" && m[3] === KONTAMA_INDEX.manifests[1].digest) {
    fs_log("manifest kontama amd64");
    res.setHeader("content-type", "application/vnd.oci.image.manifest.v1+json");
    return res.end(JSON.stringify({ schemaVersion: 2, mediaType: "application/vnd.oci.image.manifest.v1+json",
      config: { mediaType: "application/vnd.oci.image.config.v1+json", digest: KONTAMA_CONFIG, size: 1000 },
      layers: [ 30e6, 20e6, 12.5e6 ].map((size, i) => ({ mediaType: "application/vnd.oci.image.layer.v1.tar+gzip", digest: "sha256:" + String(i + 5).repeat(64), size })) }));
  }
  if (m[1] === "kontama" && m[2] === "blobs" && m[3] === KONTAMA_CONFIG) {
    res.setHeader("content-type", "application/vnd.oci.image.config.v1+json");
    return res.end(JSON.stringify({ architecture: "amd64", os: "linux", rootfs: { type: "layers", diff_ids: [ "sha256:" + "1".repeat(64), "sha256:" + "2".repeat(64), "sha256:" + "4".repeat(64) ] } }));
  }
  if (m[1] === "pinapp") { fs_log("digest pinapp " + m[3]); }
  res.setHeader("docker-content-digest", m[1] === "pinapp" ? (PINAPP_SAME.has(m[3]) ? "sha256:" + hexOf("sha256:pin1") : "sha256:other") : digestOf(m[1]));
  res.end();
}).listen(5055, () => console.log("registry up"));

http.createServer((req, res) => {
  if (req.headers.authorization !== LOGIN) {
    res.statusCode = 401;
    res.setHeader("www-authenticate", 'Basic realm="fake"');
    return res.end();
  }
  const m = req.url.match(/^\/v2\/(.+)\/manifests\/(.+)$/);
  if (req.url === "/v2/") { return res.end("{}"); }
  if (!m) { res.statusCode = 404; return res.end(); }
  res.setHeader("docker-content-digest", "sha256:new");
  res.end();
}).listen(5056, () => console.log("basic registry up"));

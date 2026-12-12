# 15 — Vulnerability scans, SBOM and threat intel

**Files reviewed:** `backend/scans.ts`, `backend/sbom.ts`, `backend/threat-intel.ts`,
`backend/tool-container.ts`, `backend/agent-socket-handlers/scan-socket-handler.ts`, and the
Trivy parts of `backend/update-compare.ts`.

Done well: the Trivy image and DB repository settings are checked with regexes that rule out
option injection. Registry passwords reach Trivy through `-e NAME` (not on the command line).
The default Trivy image is pinned to a version (`aquasec/trivy:0.77.0`), not `latest`. Scans
run one at a time with timeouts. Custom CAs are copied into the tool containers. Package search
escapes `LIKE` wildcards.

---

## 15.1 Trivy runs with the Docker socket; the tool image decides who is root on the host — Medium (design)

`runTrivy()` and `makeSbom()` start the Trivy container with
`-v /var/run/docker.sock:/var/run/docker.sock`, which is full root on the host. So:

- **Supply chain:** whoever can publish `aquasec/trivy:0.77.0` on Docker Hub (or tamper with it
  on the way, see 10.7/11.1 for plain-HTTP registries) controls the host the next time a scan
  runs. Tags are mutable, and Trivy itself has been the target of supply-chain attacks.
  Pinning by **digest** (`aquasec/trivy:0.77.0@sha256:…`) would close the "tag moved" part.
- **Admin setting:** `vulnScanImage` accepts any image from any registry (`/^[a-z0-9][a-z0-9._/:@-]*$/`),
  including `:latest`. Admins are trusted, but a hijacked admin session (no session expiry, see
  1.1) turns this into persistent host root through a harmless-looking setting.
- **DB repositories:** `vulnScanDbRepository` / `vulnScanJavaDbRepository` can point to any OCI
  repository. Trivy doesn't verify the DB's origin, so a malicious DB can make every scan come
  back clean. That silently disables enforcement (area 17), which relies on these results.

Trivy only needs to *read* local images. `docker save <id> | trivy image --input -`, or a
`docker save` into a temp file mounted read-only, works without the socket.

**Fix:** scan without the socket (`--input`), pin the default image by digest, and show a
prominent warning when the image or DB repository is changed from the default.

## 15.2 Viewers can start unlimited SBOM runs — Medium (DoS)

`sbomTicket` is a **viewer** event. Each call runs a full Trivy container (up to `SBOM_TIMEOUT` =
20 min), and the queue (`queue = queue.then(...)`) is unbounded. Each finished SBOM document,
up to the 256 MB `maxBuffer`, stays **in memory** for 5 minutes. A viewer script calling
`sbomTicket` in a loop for the biggest image:
- keeps the host's CPU and disk busy with Trivy indefinitely,
- piles up promises and multi-MB strings in Kontama's heap until it runs out of memory,
- blocks SBOM downloads for everyone else.

**Fix:** allow one pending SBOM per user (or per image) and reject the rest. Cache the result per
`(imageId, format)` for the ticket lifetime. Stream the document to a temp file instead of
holding it in memory. Possibly make SBOM an editor action.

## 15.3 SBOM and scans run Trivy at the same time on the same cache — Low/Medium (bug)

Scans and update comparisons serialize through `VulnScanner.withTrivy()`, but `makeSbom()` has
its own queue. An SBOM requested during a scan run (a scan of all images can take an hour) starts
a second Trivy on the same `kontama-trivy-cache` volume. Trivy keeps its DB and fanal cache in
bbolt files with an exclusive lock, so one of the two waits and then fails with a cache lock
timeout. The user sees random "scan failed" or "SBOM failed" errors that go away on retry.

**Fix:** run `makeSbom` through `VulnScanner.instance.withTrivy()` as well.

## 15.4 If the KEV download fails, EPSS scores are never fetched either — Low/Medium (bug)

```ts
if (Date.now() - kevUpdated >= DAY) {
    await updateKev();          // throws → skips the next line
}
await updateEpss(cves);
```

Both feeds share one `try`. If `cisa.gov` is unreachable (blocked outside the US by some
networks, rate limited, behind a proxy that only allows some hosts), `updateKev()` throws, and
EPSS is skipped too. Since `threatKevUpdated` stays old, it fails the same way on every run. The
priority score then works without any threat data, and only a feed error hints at it. Within EPSS,
one failing batch of 50 also stops all following batches.

**Fix:** update the two feeds in separate `try` blocks and keep going on a failed batch.
Remember the KEV failure time so the download isn't retried after every scan.

## 15.5 The host's CVE list goes to a third party, with no opt-out — Low (privacy)

`updateEpss()` sends every CVE found on the host to `api.first.org` in batches of 50, from the
host's own IP. That's an inventory of the host's unpatched vulnerabilities, sent to an outside
service. The data is low-sensitivity on its own, but some organizations don't allow it, and
air-gapped installs log a warning on every run. There's no setting to switch threat feeds off
(only the URLs via `KONTAMA_KEV_URL` / `KONTAMA_EPSS_URL`, meant for tests).

**Fix:** add a "threat feeds" on/off setting (default on is fine), and document both env
variables as the way to point at internal mirrors.

## 15.6 Results are only as fresh as the last scheduled scan — Low

Scans are stored per image ID and refreshed on the schedule (weekly by default) or after an
update. A CVE published on Monday for an image scanned on Sunday shows up only the next Sunday.
Enforcement (area 17) and the security overview use these stored results, so a "clean" status can
be up to a week old. The UI shows `scannedAt`, but the overview doesn't say how stale its numbers
are.

**Fix:** show the age of the oldest scan on the overview and, for enforcement, consider results
older than N days as "unknown" (rescan before deciding).

## 15.7 Large reports are parsed twice in the main process — Low

`scanOne()` calls `parseTrivyReport(raw)` (which runs `JSON.parse`) and then `JSON.parse(raw)`
again for the packages. With `--list-all-pkgs`, reports for big images (JDKs, CUDA, full distros)
run to tens of MB, and the 256 MB `maxBuffer` allows far more. Two full parses on the event loop
block every socket for seconds and double the peak memory.

**Fix:** parse once and pass the object to both functions. Consider streaming or a size cap.

## 15.8 SBOM download links work for anyone for 5 minutes — Low

**Status: ✅ Fixed.** The SBOM ticket is deleted on its first use; the route is rate-limited (#69).

Same pattern as 12.11: the `/api/sbom/download/:ticket` link is not tied to a session or used up
after one download. An SBOM is a complete package inventory of an internal image (useful
reconnaissance), and the URL ends up in browser history and proxy logs. The ticket has 192 bits
of randomness, so guessing it is not a concern.

**Fix:** delete the ticket after the first download.

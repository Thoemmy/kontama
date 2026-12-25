/**
 * Public threat data for the CVEs the vulnerability scans find:
 *
 * - CISA KEV, the list of vulnerabilities known to be exploited, with the
 *   date by which US agencies must fix them;
 * - FIRST EPSS, the probability that a CVE is exploited in the next 30 days.
 *
 * Downloaded only while scans are on: the KEV list once a day (about 1 MB),
 * EPSS scores for the CVEs of this host only, 50 per request, once a day
 * each. Stored in the table threat_data.
 */
import { db } from "./database";
import type { Knex } from "knex";
import { log } from "./log";
import { withCertificateHint } from "./tool-container";
import { Settings } from "./settings";

// Overridable for the UI tests, which serve fake feeds
const KEV_URL = process.env.KONTAMA_KEV_URL || "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json";
const EPSS_URL = process.env.KONTAMA_EPSS_URL || "https://api.first.org/data/v1/epss";
const TIMEOUT = 60_000;
const DAY = 24 * 3600_000;
const EPSS_BATCH = 50;

export interface ThreatInfo {
    kev: boolean;
    kevAdded?: string;
    kevDue?: string;
    ransomware: boolean;
    /** 0..1 */
    epss?: number;
    epssPercentile?: number;
}

export interface FeedStatus {
    /** ISO time of the last KEV download */
    kevUpdated: string | null;
    /** ISO time EPSS scores were last fetched */
    epssUpdated: string | null;
    /** Why the last update failed */
    error: string | null;
}

let lastError: string | null = null;
let running: Promise<void> | null = null;

/**
 * When the feeds were last updated
 * @returns Status
 */
export async function feedStatus(): Promise<FeedStatus> {
    const [ kev, epss ] = await Promise.all([ Settings.get("threatKevUpdated"), Settings.get("threatEpssUpdated") ]);
    return {
        kevUpdated: typeof kev === "string" ? kev : null,
        epssUpdated: typeof epss === "string" ? epss : null,
        error: lastError,
    };
}

/**
 * Fetch JSON
 * @param url Address
 * @returns Parsed body
 */
async function getJSON(url: string): Promise<unknown> {
    const res = await fetch(url, {
        headers: { "User-Agent": "Kontama" },
        signal: AbortSignal.timeout(TIMEOUT),
    });
    if (!res.ok) {
        throw new Error(`${new URL(url).host} answered ${res.status}`);
    }
    return res.json();
}

/** Download the KEV list and mark its CVEs */
async function updateKev() {
    const data = await getJSON(KEV_URL) as { vulnerabilities?: Record<string, unknown>[] };
    const list = Array.isArray(data?.vulnerabilities) ? data.vulnerabilities : [];
    if (list.length === 0) {
        throw new Error("the KEV list is empty");
    }
    const rows = list
        .filter(v => typeof v.cveID === "string" && /^CVE-\d{4}-\d+$/.test(v.cveID))
        .map(v => ({
            cve: String(v.cveID),
            kev: true,
            kev_added: typeof v.dateAdded === "string" ? v.dateAdded.slice(0, 10) : null,
            kev_due: typeof v.dueDate === "string" ? v.dueDate.slice(0, 10) : null,
            ransomware: String(v.knownRansomwareCampaignUse ?? "").toLowerCase() === "known",
        }));
    await db.transaction(async (trx: Knex.Transaction) => {
        await trx("threat_data").update({
            kev: false,
            kev_added: null,
            kev_due: null,
            ransomware: false,
        });
        for (let i = 0; i < rows.length; i += 200) {
            await trx("threat_data").insert(rows.slice(i, i + 200)).onConflict("cve").merge([ "kev", "kev_added", "kev_due", "ransomware" ]);
        }
    });
    await Settings.set("threatKevUpdated", new Date().toISOString(), "general");
    log.info("threats", `KEV list: ${rows.length} known exploited vulnerabilities`);
}

/**
 * Fetch EPSS scores for CVEs that have none from today
 * @param cves CVE IDs found by the scans
 */
async function updateEpss(cves: string[]) {
    const wanted = [ ...new Set(cves.filter(cve => /^CVE-\d{4}-\d+$/.test(cve))) ];
    if (wanted.length === 0) {
        return;
    }
    const since = new Date(Date.now() - DAY).toISOString();
    const fresh = new Set<string>();
    for (let i = 0; i < wanted.length; i += 500) {
        const rows = await db("threat_data").select("cve").whereIn("cve", wanted.slice(i, i + 500)).where("epss_checked", ">", since);
        rows.forEach((row: { cve: string }) => fresh.add(row.cve));
    }
    const todo = wanted.filter(cve => !fresh.has(cve));
    const now = new Date().toISOString();
    for (let i = 0; i < todo.length; i += EPSS_BATCH) {
        const batch = todo.slice(i, i + EPSS_BATCH);
        const url = new URL(EPSS_URL);
        url.searchParams.set("cve", batch.join(","));
        const data = await getJSON(url.toString()) as { data?: { cve?: string; epss?: string; percentile?: string }[] };
        const scores = new Map((Array.isArray(data?.data) ? data.data : []).map(item => [ String(item.cve), item ]));
        const rows = batch.map((cve) => {
            const score = scores.get(cve);
            return {
                cve,
                epss: score ? Number(score.epss) : null,
                epss_percentile: score ? Number(score.percentile) : null,
                epss_checked: now,
            };
        });
        await db("threat_data").insert(rows).onConflict("cve").merge([ "epss", "epss_percentile", "epss_checked" ]);
    }
    if (todo.length > 0) {
        await Settings.set("threatEpssUpdated", now, "general");
        log.info("threats", `EPSS: scores for ${todo.length} CVEs`);
    }
}

/**
 * Update the feeds: the KEV list when it's a day old, EPSS for these CVEs
 * when theirs are. A running update is reused. Never throws.
 * @param cves CVE IDs found by the scans
 * @returns When done
 */
export function updateThreatData(cves: string[]): Promise<void> {
    if (!running) {
        running = (async () => {
            try {
                const kevUpdated = Date.parse(String(await Settings.get("threatKevUpdated") ?? "")) || 0;
                if (Date.now() - kevUpdated >= DAY) {
                    await updateKev();
                }
                await updateEpss(cves);
                lastError = null;
            } catch (e) {
                const cause = (e as { cause?: { code?: string; message?: string } })?.cause;
                lastError = withCertificateHint(e instanceof Error ? e.message + (cause ? ` (${cause.code ?? cause.message})` : "") : String(e));
                log.warn("threats", "Could not update the threat data: " + lastError);
            }
        })().finally(() => {
            running = null;
        });
    }
    return running;
}

/**
 * Threat data of these CVEs
 * @param cves CVE IDs
 * @returns By CVE; CVEs without data are missing
 */
export async function threatInfo(cves: string[]): Promise<Map<string, ThreatInfo>> {
    const info = new Map<string, ThreatInfo>();
    const list = [ ...new Set(cves) ];
    for (let i = 0; i < list.length; i += 500) {
        const rows = await db("threat_data").whereIn("cve", list.slice(i, i + 500));
        for (const row of rows) {
            info.set(row.cve, {
                kev: !!row.kev,
                kevAdded: row.kev_added ?? undefined,
                kevDue: row.kev_due ?? undefined,
                ransomware: !!row.ransomware,
                epss: row.epss ?? undefined,
                epssPercentile: row.epss_percentile ?? undefined,
            });
        }
    }
    return info;
}

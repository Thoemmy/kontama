/**
 * The address of the browser, for logs, the audit log and per-client limits.
 *
 * Behind reverse proxies the TCP peer is the nearest proxy. Each proxy
 * appends the address it saw to X-Forwarded-For, so the browser is the entry
 * as many places from the right as there are trusted proxies. Entries further
 * left are whatever the client sent and can be anything.
 *
 * How many proxies to trust: KONTAMA_TRUST_PROXY (a number of hops, "true"
 * for one; 0, the default, trusts none). The old trustProxy setting from
 * Uptime Kuma still counts as one hop.
 */
import { IncomingHttpHeaders, IncomingMessage } from "http";
import { Settings } from "./settings";

const MAX_HOPS = 10;

/**
 * How many reverse proxies in front of Kontama are trusted
 * @returns Hops, 0 for none
 */
export async function proxyHops(): Promise<number> {
    const raw = process.env.KONTAMA_TRUST_PROXY?.trim().toLowerCase();
    if (raw) {
        if (raw === "true") {
            return 1;
        }
        if (raw === "false") {
            return 0;
        }
        const n = Number(raw);
        if (Number.isInteger(n) && n >= 0 && n <= MAX_HOPS) {
            return n;
        }
    }
    return await Settings.get("trustProxy") ? 1 : 0;
}

/**
 * The browser's address
 * @param remote The TCP peer
 * @param headers Request headers
 * @param hops Trusted proxies, from proxyHops()
 * @returns Address, "" when unknown
 */
export function clientAddress(remote: string | undefined, headers: IncomingHttpHeaders, hops: number): string {
    const plain = (value: string) => value.trim().replace(/^::ffff:/, "");
    if (hops <= 0) {
        return plain(remote ?? "");
    }
    const forwarded = headers["x-forwarded-for"];
    const list = (Array.isArray(forwarded) ? forwarded.join(",") : forwarded ?? "")
        .split(",").map(item => item.trim()).filter(Boolean);
    if (list.length > 0) {
        return plain(list[Math.max(0, list.length - hops)]);
    }
    const real = headers["x-real-ip"];
    if (typeof real === "string" && real.trim()) {
        return plain(real);
    }
    return plain(remote ?? "");
}

/**
 * The browser's address for an HTTP request or a socket handshake
 * @param req Request
 * @returns Address
 */
export async function requestAddress(req: IncomingMessage): Promise<string> {
    return clientAddress(req.socket?.remoteAddress, req.headers, await proxyHops());
}

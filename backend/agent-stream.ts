/**
 * Files over the agent link (agent-links.ts, agent-home.ts): a download or
 * upload goes as an HTTP request to the agent's own transfer routes, and
 * the bytes travel in chunks that the other side confirms. At most a few
 * chunks are unconfirmed at a time, so a slow browser or disk slows the
 * sender down instead of filling memory.
 */

/** Bytes per message; below socket.io's 1 MB limit for one message */
export const LINK_CHUNK = 512 * 1024;

/** Unconfirmed chunks in flight */
const WINDOW = 4;

/** How long one chunk may wait for its confirmation */
export const CHUNK_TIMEOUT_MS = 60000;

/**
 * Send a stream in chunks of up to LINK_CHUNK bytes, each confirmed by the
 * other side, with a few in flight
 * @param source Bytes to send
 * @param send Sends one chunk; resolves when the other side confirmed it
 */
export async function sendChunks(source: AsyncIterable<Buffer | string>, send: (chunk: Buffer) => Promise<void>) {
    const pending = new Set<Promise<void>>();
    let failed: unknown;
    let buffered: Buffer[] = [];
    let size = 0;
    const flush = async () => {
        const chunk = Buffer.concat(buffered);
        buffered = [];
        size = 0;
        const sent = send(chunk).catch((e) => {
            failed = failed ?? e;
        });
        pending.add(sent);
        sent.finally(() => pending.delete(sent));
        while (pending.size >= WINDOW) {
            await Promise.race(pending);
        }
        if (failed) {
            throw failed;
        }
    };
    for await (const piece of source) {
        let data = typeof piece === "string" ? Buffer.from(piece) : piece;
        while (data.length > 0) {
            const take = Math.min(LINK_CHUNK - size, data.length);
            buffered.push(data.subarray(0, take));
            size += take;
            data = data.subarray(take);
            if (size >= LINK_CHUNK) {
                await flush();
            }
        }
    }
    if (size > 0) {
        await flush();
    }
    await Promise.all(pending);
    if (failed) {
        throw failed;
    }
}

/** A request over the link: method, path with query, and the headers that matter */
export interface LinkRequest {
    method: "GET" | "PUT";
    path: string;
    headers: Record<string, string>;
}

/** Only transfer routes go over the link */
export function isTransferPath(path: unknown): path is string {
    return typeof path === "string" && /^\/api\/(volume-backups|volume-files|sbom)\/(download|upload)\/[^/?#]+(\?[^#]*)?$/.test(path);
}

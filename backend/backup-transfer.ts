/**
 * Downloading and uploading volume backups over HTTP.
 *
 * The browser asks for a ticket over its logged-in socket (the agent that
 * holds the backups makes it), then downloads or uploads with that ticket:
 *
 *   GET /api/volume-backups/download/<ticket>?endpoint=<agent>
 *   PUT /api/volume-backups/upload/<ticket>?endpoint=<agent>   (the file as the body)
 *
 * Files inside a volume (volume-files.ts) work the same way:
 *
 *   GET /api/volume-files/download/<ticket>?endpoint=<agent>   (a file, or a folder as .tar.gz)
 *   PUT /api/volume-files/upload/<ticket>?endpoint=<agent>&name=<file>
 *
 * A ticket names one volume (and backup or path), lasts a few minutes and
 * works once, so a link copied from history or a log is useless. With an endpoint, the Kontama the
 * browser talks to relays the request to that agent, so the browser never
 * needs to reach an agent itself.
 */
import { transferLimit } from "./http-rate-limit";
import crypto from "crypto";
import fs from "fs";
import fsAsync from "fs/promises";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import express, { Express, Request, Response, Router as ExpressRouter } from "express";
import { Router } from "./router";
import { KontamaServer } from "./kontama-server";
import { log } from "./log";
import { getAgentList } from "./models/agent";
import { relayOverLink } from "./agent-links";
import { backupFileFor, checkVolumeName, keepUploadedBackup, uploadTarget } from "./volume-backups";
import { fileName, streamVolumePath, uploadIntoVolume, volumePathType } from "./volume-files";

const TICKET_MS = 5 * 60 * 1000;

interface Ticket {
    kind: "download" | "upload" | "fileDownload" | "fileUpload";
    volume: string;
    /** Backup, for a download */
    id?: string;
    /** Files: the path to download, or the folder to upload into */
    path?: string;
    /** File upload: replace a file of the same name */
    overwrite?: boolean;
    expires: number;
}

const tickets = new Map<string, Ticket>();

/**
 * A ticket for one download or upload
 * @param kind download or upload
 * @param volume Volume
 * @param id Backup, for a download
 * @param files Path and overwrite, for files
 * @returns Ticket
 */
export function createTicket(kind: Ticket["kind"], volume: string, id?: string, files: { path?: string; overwrite?: boolean } = {}): string {
    checkVolumeName(volume);
    const now = Date.now();
    for (const [ key, ticket ] of tickets) {
        if (ticket.expires < now) {
            tickets.delete(key);
        }
    }
    const key = crypto.randomBytes(24).toString("base64url");
    tickets.set(key, { kind,
        volume,
        id,
        ...files,
        expires: now + TICKET_MS });
    return key;
}

/**
 * A valid ticket of that kind; every ticket works once
 * @param key Ticket
 * @param kind Kind
 * @returns Ticket, or undefined
 */
function useTicket(key: string, kind: Ticket["kind"]): Ticket | undefined {
    const ticket = tickets.get(key);
    if (!ticket || ticket.kind !== kind || ticket.expires < Date.now()) {
        return undefined;
    }
    tickets.delete(key);
    return ticket;
}

/**
 * The agent an endpoint names, from this Kontama's agent list
 * @param endpoint Endpoint (host:port)
 * @returns Agent URL, or undefined
 */
async function agentURL(endpoint: string): Promise<string | undefined> {
    const agents = await getAgentList();
    return agents[endpoint]?.url;
}

/**
 * Whether an endpoint is a headless agent, reached over its link instead of HTTP
 * @param url The agent's URL
 * @returns Headless agent
 */
function isHeadless(url: string) {
    return url.startsWith("agent://");
}

/**
 * Answer with an error the frontend can show
 * @param res Response
 * @param status HTTP status
 * @param msg Message
 */
function fail(res: Response, status: number, msg: string) {
    if (!res.headersSent) {
        res.status(status).json({ ok: false,
            msg });
    } else {
        // Half of the file is out already: break the connection, so the
        // browser marks the download as failed instead of waiting
        res.destroy();
    }
}

export class BackupTransferRouter extends Router {
    create(_app: Express, server: KontamaServer): ExpressRouter {
        const router = express.Router();

        router.get("/api/volume-backups/download/:ticket", transferLimit, async (req: Request<{ ticket: string }>, res: Response) => {
            const endpoint = typeof req.query.endpoint === "string" ? req.query.endpoint : "";
            try {
                if (endpoint) {
                    await relayDownload(endpoint, req.params.ticket, res);
                    return;
                }
                const ticket = useTicket(req.params.ticket, "download");
                if (!ticket || !ticket.id) {
                    fail(res, 403, "The download link has expired, please try again");
                    return;
                }
                const file = backupFileFor(server, ticket.volume, ticket.id);
                const stat = await fsAsync.stat(file);
                res.setHeader("Content-Type", "application/gzip");
                res.setHeader("Content-Length", String(stat.size));
                res.setHeader("Content-Disposition", `attachment; filename="${ticket.volume}-${ticket.id}.tar.gz"`);
                await pipeline(fs.createReadStream(file), res);
            } catch (e) {
                log.warn("backupTransfer", "Download failed: " + (e instanceof Error ? e.message : e));
                fail(res, 500, e instanceof Error ? e.message : String(e));
            }
        });

        router.put("/api/volume-backups/upload/:ticket", transferLimit, async (req: Request<{ ticket: string }>, res: Response) => {
            const endpoint = typeof req.query.endpoint === "string" ? req.query.endpoint : "";
            const fileName = typeof req.query.name === "string" ? path.basename(req.query.name) : "backup.tar.gz";
            let partial = "";
            try {
                if (endpoint) {
                    await relayUpload(endpoint, req.params.ticket, fileName, req, res);
                    return;
                }
                const ticket = useTicket(req.params.ticket, "upload");
                if (!ticket) {
                    fail(res, 403, "The upload link has expired, please try again");
                    return;
                }
                partial = await uploadTarget(server, ticket.volume);
                await pipeline(req, fs.createWriteStream(partial));
                const backup = await keepUploadedBackup(server, ticket.volume, partial, fileName);
                res.json({ ok: true,
                    backup });
            } catch (e) {
                if (partial) {
                    await fsAsync.rm(partial, { force: true }).catch(() => {});
                }
                log.warn("backupTransfer", "Upload failed: " + (e instanceof Error ? e.message : e));
                fail(res, 400, e instanceof Error ? e.message : String(e));
            }
        });

        router.get("/api/volume-files/download/:ticket", transferLimit, async (req: Request<{ ticket: string }>, res: Response) => {
            const endpoint = typeof req.query.endpoint === "string" ? req.query.endpoint : "";
            try {
                if (endpoint) {
                    await relayDownload(endpoint, req.params.ticket, res, "/api/volume-files/download/");
                    return;
                }
                const ticket = useTicket(req.params.ticket, "fileDownload");
                if (!ticket || ticket.path === undefined) {
                    fail(res, 403, "The download link has expired, please try again");
                    return;
                }
                const type = await volumePathType(ticket.volume, ticket.path);
                const base = ticket.path ? path.posix.basename(ticket.path) : ticket.volume;
                const name = type === "dir" ? `${base}.tar.gz` : base;
                res.setHeader("Content-Type", type === "dir" ? "application/gzip" : "application/octet-stream");
                res.setHeader("Content-Disposition", `attachment; filename="${name.replace(/["\\\r\n]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`);
                await streamVolumePath(ticket.volume, ticket.path, type, res);
                res.end();
            } catch (e) {
                log.warn("backupTransfer", "File download failed: " + (e instanceof Error ? e.message : e));
                fail(res, 500, e instanceof Error ? e.message : String(e));
            }
        });

        router.put("/api/volume-files/upload/:ticket", transferLimit, async (req: Request<{ ticket: string }>, res: Response) => {
            const endpoint = typeof req.query.endpoint === "string" ? req.query.endpoint : "";
            try {
                const name = fileName(typeof req.query.name === "string" ? req.query.name : "");
                if (endpoint) {
                    await relayUpload(endpoint, req.params.ticket, name, req, res, "/api/volume-files/upload/");
                    return;
                }
                const ticket = useTicket(req.params.ticket, "fileUpload");
                if (!ticket || ticket.path === undefined) {
                    fail(res, 403, "The upload link has expired, please try again");
                    return;
                }
                await uploadIntoVolume(ticket.volume, ticket.path, name, ticket.overwrite === true, req, Number(req.headers["content-length"] ?? NaN));
                res.json({ ok: true });
            } catch (e) {
                log.warn("backupTransfer", "File upload failed: " + (e instanceof Error ? e.message : e));
                fail(res, 400, e instanceof Error ? e.message : String(e));
            }
        });

        return router;
    }
}

/**
 * Pass a download on to the agent that holds the backup
 * @param endpoint Agent
 * @param ticket Ticket the agent made
 * @param res Response to the browser
 * @param route Route on the agent
 */
export async function relayDownload(endpoint: string, ticket: string, res: Response, route = "/api/volume-backups/download/") {
    const base = await agentURL(endpoint);
    if (!base) {
        fail(res, 404, "Unknown agent");
        return;
    }
    if (isHeadless(base)) {
        await relayOverLink(endpoint, { method: "GET",
            path: `${route}${encodeURIComponent(ticket)}`,
            headers: {} }, undefined, res);
        return;
    }
    const upstream = await fetch(new URL(`${route}${encodeURIComponent(ticket)}`, base));
    res.status(upstream.status);
    for (const header of [ "content-type", "content-length", "content-disposition" ]) {
        const value = upstream.headers.get(header);
        if (value) {
            res.setHeader(header, value);
        }
    }
    if (upstream.body) {
        await pipeline(Readable.fromWeb(upstream.body as import("stream/web").ReadableStream), res);
    } else {
        res.end();
    }
}

/**
 * Pass an upload on to the agent that keeps the backup
 * @param endpoint Agent
 * @param ticket Ticket the agent made
 * @param fileName Name of the uploaded file
 * @param req Request from the browser, with the file as the body
 * @param res Response to the browser
 * @param route Route on the agent
 */
async function relayUpload(endpoint: string, ticket: string, fileName: string, req: Request, res: Response, route = "/api/volume-backups/upload/") {
    const base = await agentURL(endpoint);
    if (!base) {
        fail(res, 404, "Unknown agent");
        return;
    }
    const headers: Record<string, string> = { "content-type": "application/octet-stream" };
    if (req.headers["content-length"]) {
        headers["content-length"] = req.headers["content-length"];
    }
    if (isHeadless(base)) {
        await relayOverLink(endpoint, { method: "PUT",
            path: `${route}${encodeURIComponent(ticket)}?name=${encodeURIComponent(fileName)}`,
            headers }, req, res);
        return;
    }
    const url = new URL(`${route}${encodeURIComponent(ticket)}`, base);
    url.searchParams.set("name", fileName);
    const upstream = await fetch(url, {
        method: "PUT",
        headers,
        body: Readable.toWeb(req) as unknown as BodyInit,
        duplex: "half",
    } as RequestInit);
    res.status(upstream.status).type("application/json").send(await upstream.text());
}

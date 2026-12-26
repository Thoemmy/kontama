/**
 * Software bill of materials (SBOM) of the images.
 *
 * - Every vulnerability scan also lists the image's packages (Trivy's
 *   --list-all-pkgs); they are kept in the table image_package, so packages
 *   can be searched across images (and, by the frontend, across hosts).
 * - An SBOM file, CycloneDX or SPDX, is made by Trivy when asked for over
 *   the logged-in socket (the agent that has the image makes it; that can
 *   take a minute). The answer is a ticket for the finished file:
 *
 *     GET /api/sbom/download/<ticket>?endpoint=<agent>
 *
 *   The Kontama the browser talks to relays the download to that agent, as
 *   with volume backups (backup-transfer.ts). The ticket works once. Making the file first keeps
 *   the HTTP request short, so reverse proxies don't cut it off.
 */
import { transferLimit } from "./http-rate-limit";
import crypto from "crypto";
import express, { Express, Request, Response, Router as ExpressRouter } from "express";
import { db } from "./database";
import type { Knex } from "knex";
import { Router } from "./router";
import { KontamaServer } from "./kontama-server";
import { log } from "./log";
import { runToolContainer, trivyDbOptions } from "./tool-container";
import { relayDownload } from "./backup-transfer";
import { ValidationError } from "./util-server";

const TICKET_MS = 5 * 60 * 1000;
const SBOM_TIMEOUT = 20 * 60_000;
const CACHE_VOLUME = "kontama-trivy-cache";
/** Most packages returned by a search */
const SEARCH_LIMIT = 500;

export const SBOM_FORMATS = {
    cyclonedx: { trivy: "cyclonedx",
        ext: "cdx.json" },
    spdx: { trivy: "spdx-json",
        ext: "spdx.json" },
} as const;
export type SbomFormat = keyof typeof SBOM_FORMATS;

export interface ImagePackage {
    name: string;
    version: string;
    /** OS (alpine, debian, ...) or ecosystem (npm, gobinary, ...) */
    type: string;
    purl: string;
    licenses: string;
    /** Where it was found: the OS, or a file in the image */
    target: string;
}

/** A package (name, version, type) and the images that have it */
export interface PackageMatch {
    name: string;
    version: string;
    type: string;
    purl: string;
    licenses: string;
    images: { id: string; ref: string }[];
}

/**
 * The packages in a Trivy JSON report made with --list-all-pkgs
 * @param data Parsed report
 * @returns Packages, each name, version and type once
 */
export function parsePackages(data: unknown): ImagePackage[] {
    const results = (data as { Results?: unknown[] })?.Results;
    const packages: ImagePackage[] = [];
    const seen = new Set<string>();
    for (const result of Array.isArray(results) ? results as Record<string, unknown>[] : []) {
        const list = Array.isArray(result?.Packages) ? result.Packages as Record<string, unknown>[] : [];
        for (const p of list) {
            const name = String(p.Name ?? "").slice(0, 512);
            if (!name) {
                continue;
            }
            const release = typeof p.Release === "string" && p.Release ? `-${p.Release}` : "";
            const pkg: ImagePackage = {
                name,
                version: (String(p.Version ?? "") + release).slice(0, 256),
                type: String(result.Type ?? "").slice(0, 64),
                purl: String((p.Identifier as { PURL?: unknown } | undefined)?.PURL ?? "").slice(0, 1024),
                licenses: (Array.isArray(p.Licenses) ? p.Licenses.map(String).join(", ") : "").slice(0, 512),
                target: String(result.Target ?? "").slice(0, 512),
            };
            const key = `${pkg.type} ${pkg.name} ${pkg.version}`;
            if (seen.has(key)) {
                continue;
            }
            seen.add(key);
            packages.push(pkg);
        }
    }
    return packages.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

/**
 * Replace the stored packages of an image
 * @param imageId Image ID
 * @param packages Packages from its latest scan
 */
export async function storePackages(imageId: string, packages: ImagePackage[]) {
    await db.transaction(async (trx: Knex.Transaction) => {
        await trx("image_package").where("image_id", imageId).delete();
        for (let i = 0; i < packages.length; i += 200) {
            await trx("image_package").insert(packages.slice(i, i + 200).map(p => ({ image_id: imageId,
                ...p })));
        }
    });
}

/**
 * Forget the packages of images that are gone
 * @param imageIds Image IDs
 */
export async function dropPackages(imageIds: string[]) {
    for (let i = 0; i < imageIds.length; i += 500) {
        await db("image_package").whereIn("image_id", imageIds.slice(i, i + 500)).delete();
    }
}

/**
 * The packages of one image
 * @param imageId Image ID
 * @returns Packages, by name
 */
export async function imagePackages(imageId: string): Promise<ImagePackage[]> {
    const rows = await db("image_package")
        .select("name", "version", "type", "purl", "licenses", "target")
        .where("image_id", imageId)
        .orderBy([ "name", "version" ]);
    return rows as ImagePackage[];
}

/**
 * Search the packages of all scanned images by name or package URL
 * @param query Part of the name or purl; "name@version" narrows the version
 * @returns Matches by name, version and type, at most SEARCH_LIMIT, and whether there were more
 */
export async function searchPackages(query: string): Promise<{ matches: PackageMatch[]; more: boolean }> {
    const [ namePart, versionPart ] = query.trim().toLowerCase().split("@", 2);
    if (!namePart) {
        return { matches: [],
            more: false };
    }
    const like = `%${namePart.replace(/[\\%_]/g, c => "\\" + c)}%`;
    const rows = await db("image_package as p")
        .join("image_scan as s", "s.image_id", "p.image_id")
        .select("p.name", "p.version", "p.type", "p.purl", "p.licenses", "p.image_id", "s.image_ref")
        .where((q: Knex.QueryBuilder) => q.whereRaw("lower(p.name) like ? escape '\\'", [ like ]).orWhereRaw("lower(p.purl) like ? escape '\\'", [ like ]))
        .modify((q: Knex.QueryBuilder) => {
            if (versionPart) {
                q.whereRaw("lower(p.version) like ?", [ `${versionPart.replace(/[\\%_]/g, "")}%` ]);
            }
        })
        .orderBy([ "p.name", "p.version" ])
        .limit(20_000);
    const byKey = new Map<string, PackageMatch>();
    for (const row of rows) {
        const key = `${row.type} ${row.name} ${row.version}`;
        let match = byKey.get(key);
        if (!match) {
            match = { name: row.name,
                version: row.version,
                type: row.type,
                purl: row.purl,
                licenses: row.licenses,
                images: [] };
            byKey.set(key, match);
        }
        if (!match.images.some(i => i.id === row.image_id)) {
            match.images.push({ id: row.image_id,
                ref: row.image_ref });
        }
    }
    // Exact names first, then by name
    const exact = (m: PackageMatch) => m.name.toLowerCase() === namePart ? 0 : 1;
    const matches = [ ...byKey.values() ].sort((a, b) => exact(a) - exact(b) || a.name.localeCompare(b.name) || a.version.localeCompare(b.version, undefined, { numeric: true }));
    return { matches: matches.slice(0, SEARCH_LIMIT),
        more: matches.length > SEARCH_LIMIT };
}

// Downloads

interface SbomTicket {
    /** File name */
    file: string;
    /** The SBOM document */
    doc: string;
    expires: number;
}

const tickets = new Map<string, SbomTicket>();

/**
 * Make an image's SBOM and a ticket to download it
 * @param imageId Image ID
 * @param name Image name, for the file name
 * @param format cyclonedx or spdx
 * @param trivyImage Trivy image to run
 * @returns Ticket and file name
 */
export async function createSbomTicket(imageId: string, name: string, format: SbomFormat, trivyImage: string): Promise<{ ticket: string; file: string }> {
    const started = Date.now();
    let doc: string;
    try {
        doc = await makeSbom(imageId, format, trivyImage);
        JSON.parse(doc);
    } catch (e) {
        const msg = trivyError(e);
        log.warn("sbom", `SBOM of ${name} failed: ${msg}`);
        throw new ValidationError(msg);
    }
    log.info("sbom", `SBOM of ${name} (${format}) in ${Math.round((Date.now() - started) / 1000)} s`);
    const now = Date.now();
    for (const [ key, ticket ] of tickets) {
        if (ticket.expires < now) {
            tickets.delete(key);
        }
    }
    const key = crypto.randomBytes(24).toString("base64url");
    const file = sbomFileName(name, format);
    tickets.set(key, { file,
        doc,
        expires: now + TICKET_MS });
    return { ticket: key,
        file };
}

/**
 * Why Trivy failed, in one line
 * @param e Error from the child process
 * @returns Message
 */
function trivyError(e: unknown): string {
    const err = e as { stderr?: unknown; message?: string; killed?: boolean };
    if (err.killed) {
        return "Trivy took too long";
    }
    const lines = typeof err.stderr === "string" ? err.stderr.trim().split("\n").filter(Boolean) : [];
    const last = (lines.pop() ?? "").replace(/^.*?\b(FATAL|Fatal error)\s*/, "").replace(/^(Fatal error|run error:)\s*/i, "").trim();
    return last || (e instanceof SyntaxError ? "Trivy's output isn't JSON" : err.message || String(e));
}

// One SBOM at a time: each runs a Trivy container
let queue: Promise<unknown> = Promise.resolve();

/**
 * Let Trivy make the SBOM of an image
 * @param imageId Image ID
 * @param format Format
 * @param trivyImage Trivy image to run
 * @returns The SBOM document
 */
function makeSbom(imageId: string, format: SbomFormat, trivyImage: string): Promise<string> {
    const run = queue.then(async () => {
        const res = await runToolContainer([
            "-v", "/var/run/docker.sock:/var/run/docker.sock",
            "-v", `${CACHE_VOLUME}:/root/.cache/`,
            "-e", "TRIVY_NO_PROGRESS=true",
            trivyImage,
            "image", "--quiet", "--format", SBOM_FORMATS[format].trivy, "--image-src", "docker",
            ...await trivyDbOptions(),
            imageId,
        ], {
            encoding: "utf-8",
            maxBuffer: 256 * 1024 * 1024,
            timeout: SBOM_TIMEOUT,
        });
        return res.stdout?.toString() ?? "";
    });
    queue = run.catch(() => {});
    return run;
}

/**
 * A file name for an image's SBOM: nginx_1.27-alpine.cdx.json
 * @param name Image name
 * @param format Format
 * @returns File name
 */
export function sbomFileName(name: string, format: SbomFormat): string {
    const base = name.replace(/^sha256:/, "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 120) || "image";
    return `${base}.${SBOM_FORMATS[format].ext}`;
}

export class SbomRouter extends Router {
    create(_app: Express, _server: KontamaServer): ExpressRouter {
        const router = express.Router();
        router.get("/api/sbom/download/:ticket", transferLimit, async (req: Request<{ ticket: string }>, res: Response) => {
            const endpoint = typeof req.query.endpoint === "string" ? req.query.endpoint : "";
            try {
                if (endpoint) {
                    await relayDownload(endpoint, req.params.ticket, res, "/api/sbom/download/");
                    return;
                }
                const ticket = tickets.get(req.params.ticket);
                tickets.delete(req.params.ticket);
                if (!ticket || ticket.expires < Date.now()) {
                    res.status(403).json({ ok: false,
                        msg: "The download link has expired, please try again" });
                    return;
                }
                res.setHeader("Content-Type", "application/json");
                res.setHeader("Content-Disposition", `attachment; filename="${ticket.file}"`);
                res.send(ticket.doc);
            } catch (e) {
                log.warn("sbom", "SBOM download failed: " + (e instanceof Error ? e.message : e));
                if (!res.headersSent) {
                    res.status(500).json({ ok: false,
                        msg: e instanceof Error ? e.message : String(e) });
                }
            }
        });
        return router;
    }
}

/*
 * The session token lives in an HttpOnly cookie, out of reach of page
 * scripts (review 19.2). Socket events can't set cookies, so a socket event
 * that signs in (login, token renewal, password change) answers with a
 * one-time ticket instead of the token; the browser trades it at
 * POST /api/session for the cookie. The socket.io handshake then carries the
 * cookie, and "loginByCookie" signs the socket in with it. Single sign-on
 * sets the cookie directly in its callback (review 3.5).
 *
 * The cookie is SameSite=Strict, so other sites can't make the browser send
 * it, and Secure on HTTPS. /api/session also checks the Origin header, like
 * the socket handshake, so another site can't sign a browser in to an
 * account of its choosing.
 */
import crypto from "crypto";
import express, { Request, Response } from "express";
import type { IncomingHttpHeaders, IncomingMessage } from "http";
import { log } from "./log";
import { envSetting } from "./env";
import { isDev } from "../common/util-common";
import { Settings } from "./settings";
import { sessionLimit } from "./http-rate-limit";

export const COOKIE_NAME = "kontama_session";
const TICKET_TTL = 60 * 1000;
const MAX_TICKETS = 1000;

interface Ticket {
    token: string;
    /** Cookie lifetime in seconds; undefined: until the browser closes */
    maxAge?: number;
    expires: number;
}

const tickets = new Map<string, Ticket>();

/**
 * A one-time ticket for the session cookie
 * @param token The session token
 * @param remember With "Remember me": the cookie outlives the browser session
 * @param lifetime The token's lifetime in seconds
 * @returns The ticket
 */
export function issueCookieTicket(token: string, remember: boolean, lifetime: number): string {
    const now = Date.now();
    for (const [ id, t ] of tickets) {
        if (t.expires < now) {
            tickets.delete(id);
        }
    }
    if (tickets.size >= MAX_TICKETS) {
        // Oldest first: a flood of sign-ins can't grow the map without bounds
        tickets.delete(tickets.keys().next().value as string);
    }
    const id = crypto.randomBytes(24).toString("base64url");
    tickets.set(id, { token,
        maxAge: remember ? lifetime : undefined,
        expires: now + TICKET_TTL });
    return id;
}

/**
 * Take a ticket: it works once and for a minute
 * @param id The ticket
 * @returns The ticket's token and cookie lifetime, or undefined
 */
function redeemTicket(id: unknown): Ticket | undefined {
    if (typeof id !== "string") {
        return undefined;
    }
    const t = tickets.get(id);
    tickets.delete(id);
    return t && t.expires >= Date.now() ? t : undefined;
}

/**
 * The session token from a Cookie header
 * @param header The request's Cookie header
 * @returns The token, or undefined
 */
export function readSessionCookie(header: string | undefined): string | undefined {
    for (const part of (header ?? "").split(";")) {
        const i = part.indexOf("=");
        if (i > 0 && part.slice(0, i).trim() === COOKIE_NAME) {
            const value = part.slice(i + 1).trim();
            return value || undefined;
        }
    }
    return undefined;
}

let legacyWarned = false;

/**
 * Whether the Origin check of the socket handshake and /api/session is off:
 * in development, or with KONTAMA_WS_ORIGIN_CHECK=bypass for reverse proxies
 * that change the Host header. Uptime Kuma's UPTIME_KUMA_WS_ORIGIN_CHECK is no
 * longer read (review 1.12): a copied old config shouldn't turn the check off
 * unnoticed.
 * @returns Bypassed
 */
export function originCheckBypassed(): boolean {
    if (process.env.UPTIME_KUMA_WS_ORIGIN_CHECK && !legacyWarned) {
        legacyWarned = true;
        log.warn("auth", "UPTIME_KUMA_WS_ORIGIN_CHECK is ignored. If your reverse proxy changes the Host header, set KONTAMA_WS_ORIGIN_CHECK=bypass instead");
    }
    return isDev || envSetting("WS_ORIGIN_CHECK") === "bypass";
}

/**
 * Whether a browser request comes from Kontama's own pages: its Origin
 * names the host it was sent to
 * @param req The request
 * @param requireOrigin Refuse requests without an Origin header (browsers
 * always send one with POST and DELETE from fetch)
 * @returns Allowed
 */
export function originAllowed(req: IncomingMessage, requireOrigin: boolean): boolean {
    if (originCheckBypassed()) {
        return true;
    }
    const origin = req.headers.origin;
    if (!origin) {
        if (requireOrigin) {
            log.warn("auth", `Request without Origin refused, IP: ${req.socket.remoteAddress}`);
        }
        return !requireOrigin;
    }
    try {
        if (new URL(origin).host === req.headers.host) {
            return true;
        }
        log.error("auth", `Origin (${origin}) does not match host (${req.headers.host}), IP: ${req.socket.remoteAddress}`);
    } catch {
        log.error("auth", `Invalid origin url (${origin}), IP: ${req.socket.remoteAddress}`);
    }
    return false;
}

/**
 * Whether the browser reached Kontama over HTTPS, directly or through a
 * trusted reverse proxy (Settings → Security → trust proxy)
 * @param secure The connection itself is TLS
 * @param headers Request headers
 * @returns HTTPS
 */
async function overHttps(secure: boolean, headers: IncomingHttpHeaders): Promise<boolean> {
    if (secure) {
        return true;
    }
    const proto = headers["x-forwarded-proto"];
    return typeof proto === "string" && proto.split(",")[0].trim() === "https" && Boolean(await Settings.get("trustProxy"));
}

/**
 * Set the session cookie on a response
 * @param req The request
 * @param res The response
 * @param token The session token
 * @param maxAge Lifetime in seconds; undefined: until the browser closes
 */
export async function setSessionCookie(req: Request, res: Response, token: string, maxAge?: number) {
    const parts = [ `${COOKIE_NAME}=${token}`, "Path=/", "HttpOnly", "SameSite=Strict" ];
    if (maxAge !== undefined) {
        parts.push(`Max-Age=${Math.floor(maxAge)}`);
    }
    if (await overHttps(req.secure, req.headers)) {
        parts.push("Secure");
    }
    res.append("Set-Cookie", parts.join("; "));
}

/**
 * Remove the session cookie
 * @param req The request
 * @param res The response
 */
async function clearSessionCookie(req: Request, res: Response) {
    const parts = [ `${COOKIE_NAME}=`, "Path=/", "HttpOnly", "SameSite=Strict", "Max-Age=0" ];
    if (await overHttps(req.secure, req.headers)) {
        parts.push("Secure");
    }
    res.append("Set-Cookie", parts.join("; "));
}

/**
 * POST /api/session {ticket}: trade a ticket for the cookie.
 * DELETE /api/session: remove the cookie (logging out ends the session on
 * the server already, over the socket).
 * @returns The router
 */
export function sessionCookieRouter() {
    const router = express.Router();
    router.post("/api/session", sessionLimit, express.json({ limit: "1kb" }), async (req: Request, res: Response) => {
        res.setHeader("Cache-Control", "no-store");
        if (!originAllowed(req, true)) {
            res.status(403).json({ ok: false });
            return;
        }
        const ticket = redeemTicket((req.body as Record<string, unknown> | undefined)?.ticket);
        if (!ticket) {
            res.status(403).json({ ok: false });
            return;
        }
        await setSessionCookie(req, res, ticket.token, ticket.maxAge);
        res.status(204).end();
    });
    router.delete("/api/session", sessionLimit, async (req: Request, res: Response) => {
        res.setHeader("Cache-Control", "no-store");
        if (!originAllowed(req, true)) {
            res.status(403).json({ ok: false });
            return;
        }
        await clearSessionCookie(req, res);
        res.status(204).end();
    });
    return router;
}

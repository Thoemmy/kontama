/*
 * Sign-in sessions. A session token is a JWT with an expiry (`exp`) and a
 * session id (`sid`). Without "Remember me" it lasts `sessionHours`
 * (default 24 h), with it `rememberDays` (default 30 days); an open tab
 * renews it while it is in use ("renewToken"). Logging out revokes the
 * session id on the server, so a copy of the token stops working too.
 * Tokens from before this change carry no expiry and are refused: everyone
 * signs in once after the update.
 */
import crypto from "crypto";
import jwt from "jsonwebtoken";
import { R } from "redbean-node";
import { Settings } from "./settings";
import { shake256, SHAKE256_LENGTH } from "./password-hash";
import type { KontamaServer } from "./kontama-server";
import type { KontamaSocket } from "./util-server";
import type { User } from "./models/user";
import { log } from "./log";
import { issueCookieTicket } from "./session-cookie";

export const SESSION_HOURS = [ 8, 24, 72, 168 ];
export const REMEMBER_DAYS = [ 7, 30, 90 ];
const DEFAULT_SESSION_HOURS = 24;
const DEFAULT_REMEMBER_DAYS = 30;

export interface SessionToken {
    username: string;
    h: string;
    /** Session id: the same for the life of a sign-in, renewals included */
    sid: string;
    /** 1 with "Remember me" */
    r: 0 | 1;
    exp: number;
    iat: number;
}

/**
 * How long a new or renewed token lasts, in seconds
 * @param remember With "Remember me"
 */
export async function lifetime(remember: boolean): Promise<number> {
    if (remember) {
        const days = Number(await Settings.get("rememberDays"));
        return (REMEMBER_DAYS.includes(days) ? days : DEFAULT_REMEMBER_DAYS) * 86400;
    }
    const hours = Number(await Settings.get("sessionHours"));
    return (SESSION_HOURS.includes(hours) ? hours : DEFAULT_SESSION_HOURS) * 3600;
}

/**
 * Sign a session token
 * @param server Server (its secret)
 * @param user The account
 * @param remember With "Remember me"
 * @param sid Keep this session id (renewal); a new one otherwise
 */
export async function issueToken(server: KontamaServer, user: User, remember: boolean, sid?: string): Promise<IssuedToken> {
    const id = sid ?? crypto.randomBytes(18).toString("base64url");
    const seconds = await lifetime(remember);
    const iat = Math.floor(Date.now() / 1000);
    const token = jwt.sign({
        username: user.username,
        h: shake256(user.password, SHAKE256_LENGTH),
        sid: id,
        r: remember ? 1 : 0,
        iat,
    }, server.jwtSecret, { expiresIn: seconds });
    return { token,
        sid: id,
        remember,
        lifetime: seconds,
        iat,
        exp: iat + seconds };
}

export interface IssuedToken {
    token: string;
    sid: string;
    remember: boolean;
    /** Seconds */
    lifetime: number;
    iat: number;
    exp: number;
}

/**
 * What a socket event that signs in answers: a ticket for the session cookie
 * (session-cookie.ts) and the session's times, so the tab knows when to renew
 * @param issued A new token
 * @returns The callback fields
 */
export function cookieAnswer(issued: IssuedToken) {
    return { cookieTicket: issueCookieTicket(issued.token, issued.remember, issued.lifetime),
        session: { iat: issued.iat,
            exp: issued.exp } };
}

/**
 * Check a token's signature, expiry and session id. Throws if it can't be used.
 * @param server Server (its secret)
 * @param token The token
 */
export async function verifyToken(server: KontamaServer, token: unknown): Promise<SessionToken> {
    if (typeof token !== "string") {
        throw new Error("No token");
    }
    const decoded = jwt.verify(token, server.jwtSecret) as Partial<SessionToken>;
    if (typeof decoded.exp !== "number" || typeof decoded.sid !== "string" || typeof decoded.username !== "string") {
        throw new Error("Token from before session expiry; sign in again");
    }
    if (await R.findOne("session_revoked", " sid = ? ", [ decoded.sid ])) {
        throw new Error("The session was logged out");
    }
    return decoded as SessionToken;
}

/**
 * Remember on the socket which session it belongs to
 * @param socket The signed-in socket
 * @param sid Session id
 * @param remember With "Remember me"
 */
export function bindSession(socket: KontamaSocket, sid: string, remember: boolean) {
    socket.sessionId = sid;
    socket.sessionRemember = remember;
}

/**
 * End a session: its tokens stop working and every socket signed in with it
 * is disconnected
 * @param server Server
 * @param sid Session id
 * @param exceptSocketID Leave this socket to the caller
 */
export async function revokeSession(server: KontamaServer, sid: string, exceptSocketID?: string) {
    const now = Math.floor(Date.now() / 1000);
    // Kept until the longest possible token from it has expired
    const expires = now + Math.max(...REMEMBER_DAYS) * 86400;
    if (!await R.findOne("session_revoked", " sid = ? ", [ sid ])) {
        const bean = R.dispense("session_revoked");
        bean.sid = sid;
        bean.expires_at = expires;
        await R.store(bean);
    }
    await R.exec("DELETE FROM session_revoked WHERE expires_at < ?", [ now ]);
    for (const raw of server.io.sockets.sockets.values()) {
        const other = raw as KontamaSocket;
        if (other.sessionId === sid && other.id !== exceptSocketID) {
            try {
                other.emit("sessionEnded");
                other.disconnect(true);
            } catch (e) {
                log.debug("auth", e);
            }
        }
    }
}

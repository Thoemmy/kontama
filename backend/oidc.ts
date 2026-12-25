/*
 * Single sign-on with OpenID Connect: Authorization Code flow with PKCE.
 *
 * GET /api/oidc/login sends the browser to the provider; the provider sends
 * it back to GET /api/oidc/callback with a code, which Kontama exchanges for
 * an ID token. Kontama checks the token itself: signature against the
 * provider's published keys (JWKS), issuer, audience, expiry and the nonce
 * of this sign-in. The account is linked to the provider's subject and made
 * on first sign-in with the default role. The callback then sets Kontama's
 * own session cookie (session-cookie.ts) and sends the browser to the app,
 * which signs in with it like after any other sign-in.
 *
 * Second factors are the provider's business: Kontama asks for none.
 * Local accounts (the first admin, accounts for remote hosts) keep working.
 */
import { ssoLimit } from "./http-rate-limit";
import { issueToken } from "./sessions";
import { readCookie, setCookie, setSessionCookie } from "./session-cookie";
import crypto from "crypto";
import express from "express";
import type { Express, Request, Response, Router as ExpressRouter } from "express";
import { db } from "./database";
import { log } from "./log";
import { Settings } from "./settings";
import { requestAddress } from "./client-ip";
import { Router } from "./router";
import type { KontamaServer } from "./kontama-server";
import type { UserRow } from "./models/user";
import { isRole } from "./permissions";
import type { Role } from "./permissions";
import { oidcUser } from "./users";
import { recordAudit } from "./audit";
import { ValidationError } from "./util-server";
import { withCertificateHint } from "./tool-container";

export const CALLBACK_PATH = "/api/oidc/callback";
const USERNAME_CLAIMS = [ "preferred_username", "email", "name", "sub" ] as const;
const DEFAULT_SCOPES = "openid profile email";
const FLOW_TTL = 10 * 60 * 1000;
const DISCOVERY_TTL = 10 * 60 * 1000;
const FETCH_TIMEOUT = 10_000;
const CLOCK_SKEW = 120;

export interface OidcSettings {
    enabled: boolean;
    /** e.g. https://login.example.com/realms/main */
    issuer: string;
    clientId: string;
    /** Whether a client secret is stored; the secret itself never leaves the server */
    hasSecret: boolean;
    scopes: string;
    /** Text on the sign-in button */
    label: string;
    /** Role of accounts made on first sign-in */
    defaultRole: Role;
    /** Claim that becomes the username */
    usernameClaim: typeof USERNAME_CLAIMS[number];
    /** The callback address, as registered at the provider */
    redirectUri: string;
    /** New accounts only for verified e-mail addresses at these domains; empty: everyone */
    allowedDomains: string[];
    /** For providers that never say whether an address is verified (Entra ID): count it for allowedDomains anyway */
    trustUnverified: boolean;
}

interface Discovery {
    issuer: string;
    authorization_endpoint: string;
    token_endpoint: string;
    jwks_uri: string;
    userinfo_endpoint?: string;
    token_endpoint_auth_methods_supported?: string[];
    id_token_signing_alg_values_supported?: string[];
}

interface Flow {
    verifier: string;
    /** The browser that started it: value of its BROWSER_COOKIE (review 3.2) */
    browser: string;
    /** Client address, for the limit per client (review 3.3) */
    ip: string;
    nonce: string;
    /** "Remember me" on the login page */
    remember: boolean;
    created: number;
}

/**
 * A random value in a short-lived cookie that ties a sign-in to the browser
 * that started it: a callback address sent to someone else fails (login
 * CSRF). SameSite=Lax, since the provider sends the browser back from
 * another site.
 */
const BROWSER_COOKIE = "kontama_sso";
/** Open sign-ins per client address, and in all */
const FLOWS_PER_CLIENT = 10;
const FLOWS_MAX = 10000;

/** Sign-ins under way, by state */
const flows = new Map<string, Flow>();
const discoveries = new Map<string, { at: number; doc: Discovery }>();
const jwksCache = new Map<string, { at: number; keys: crypto.JsonWebKey[] }>();

/**
 * A fetch with a time limit; certificate errors get the usual hint
 * @param url Address
 * @param init Options
 * @returns Response
 */
async function fetchWithTimeout(url: string, init: RequestInit = {}): Promise<globalThis.Response> {
    try {
        return await fetch(url, { ...init,
            signal: AbortSignal.timeout(FETCH_TIMEOUT) });
    } catch (e) {
        const err = e as { name?: string; message?: string; cause?: { code?: string; message?: string } };
        if (err.name === "TimeoutError") {
            throw new Error(`${new URL(url).host} did not answer`);
        }
        throw new Error(withCertificateHint(`${new URL(url).host}: ${err.cause?.code ?? err.cause?.message ?? err.message ?? String(e)}`));
    }
}

/**
 * Whether an address may be used for the provider: https, or http on this machine
 * @param value Address
 * @returns Whether it is fine
 */
/**
 * An issuer as typed: also the full address of its configuration, which
 * providers like Entra ID show as "OpenID Connect metadata document"
 * @param value e.g. https://login.microsoftonline.com/<tenant>/v2.0/.well-known/openid-configuration
 * @returns e.g. https://login.microsoftonline.com/<tenant>/v2.0
 */
export function cleanIssuer(value: string): string {
    return value.trim().replace(/\/\.well-known\/openid-configuration\/?$/, "").replace(/\/+$/, "");
}

export function validProviderUrl(value: string): boolean {
    try {
        const url = new URL(value);
        if (url.username || url.password || url.hash) {
            return false;
        }
        return url.protocol === "https:" || (url.protocol === "http:" && [ "localhost", "127.0.0.1", "[::1]" ].includes(url.hostname));
    } catch {
        return false;
    }
}

/**
 * Whether a callback address may be used: http(s), ending in the callback path
 * @param value Address
 * @returns Whether it is fine
 */
function validRedirectUri(value: string): boolean {
    try {
        const url = new URL(value);
        return (url.protocol === "https:" || url.protocol === "http:") && url.pathname.endsWith(CALLBACK_PATH) && !url.search && !url.hash;
    } catch {
        return false;
    }
}

/**
 * The single sign-on settings
 * @returns Settings, with defaults; the secret only as hasSecret
 */
export async function oidcSettings(): Promise<OidcSettings> {
    const get = (key: string) => Settings.get(key);
    const [ enabled, issuer, clientId, secret, scopes, label, defaultRole, usernameClaim, redirectUri, allowedDomains, trustUnverified ] = await Promise.all([
        get("oidcEnabled"), get("oidcIssuer"), get("oidcClientId"), get("oidcClientSecret"), get("oidcScopes"),
        get("oidcLabel"), get("oidcDefaultRole"), get("oidcUsernameClaim"), get("oidcRedirectUri"), get("oidcAllowedDomains"),
        get("oidcTrustUnverified"),
    ]);
    return {
        enabled: enabled === true,
        issuer: typeof issuer === "string" ? issuer : "",
        clientId: typeof clientId === "string" ? clientId : "",
        hasSecret: typeof secret === "string" && secret !== "",
        scopes: typeof scopes === "string" && scopes.trim() ? scopes : DEFAULT_SCOPES,
        label: typeof label === "string" ? label : "",
        defaultRole: isRole(defaultRole) ? defaultRole : "viewer",
        usernameClaim: (USERNAME_CLAIMS as readonly string[]).includes(usernameClaim) ? usernameClaim : "preferred_username",
        redirectUri: typeof redirectUri === "string" ? redirectUri : "",
        allowedDomains: typeof allowedDomains === "string" ? parseDomains(allowedDomains) ?? [] : [],
        trustUnverified: trustUnverified === true,
    };
}

/**
 * Read a list of domains ("example.com, example.org"; a leading @ is fine)
 * @param text The list
 * @returns The domains in lower case, or null if one isn't a domain
 */
export function parseDomains(text: string): string[] | null {
    const list = text.split(/[\s,;]+/).map(d => d.trim().toLowerCase().replace(/^@/, "")).filter(d => d !== "");
    if (list.some(d => d.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(d))) {
        return null;
    }
    return [ ...new Set(list) ];
}

/**
 * Whether a new account may be made for someone (allowed domains). Only an
 * e-mail address the provider vouches for counts: people can choose their own
 * username, or an address that isn't theirs, at some providers.
 * @param s Settings
 * @param claims What the provider says about them
 * @returns "ok", or why not
 */
export function domainCheck(s: OidcSettings, claims: Record<string, unknown>): "ok" | "domain" | "unverified" {
    if (s.allowedDomains.length === 0) {
        return "ok";
    }
    const listed = (value: unknown) => typeof value === "string" && value.includes("@") &&
        s.allowedDomains.includes(value.slice(value.lastIndexOf("@") + 1).toLowerCase());
    // Some providers send the claim as text
    if (claims.email_verified === true || claims.email_verified === "true") {
        return listed(claims.email) ? "ok" : "domain";
    }
    const address = claims.email ?? claims.preferred_username;
    if (!listed(address)) {
        return "domain";
    }
    // The setting is for providers that say nothing, never for one that says no
    return s.trustUnverified && claims.email_verified === undefined ? "ok" : "unverified";
}

/**
 * Whether the settings are complete enough to sign in
 * @param s Settings
 * @returns Whether they are
 */
function ready(s: OidcSettings): boolean {
    return s.enabled && s.issuer !== "" && s.clientId !== "" && s.redirectUri !== "";
}

/**
 * What the sign-in page needs to know
 * @returns Whether single sign-on is on, and the button's text
 */
export async function oidcPublicInfo(): Promise<{ enabled: boolean; label: string }> {
    const s = await oidcSettings();
    return { enabled: ready(s),
        label: s.label };
}

/**
 * Check and save the single sign-on settings
 * @param data Settings as the page sends them; clientSecret undefined keeps
 *             the stored one, "" removes it
 * @returns The settings now
 */
export async function setOidcSettings(data: unknown): Promise<OidcSettings> {
    const d = (data ?? {}) as Record<string, unknown>;
    const text = (v: unknown, max: number) => typeof v === "string" && v.length <= max ? v.trim() : null;
    const typedIssuer = text(d.issuer, 500);
    const issuer = typedIssuer === null ? null : cleanIssuer(typedIssuer);
    const clientId = text(d.clientId, 500);
    const scopes = text(d.scopes, 500);
    const label = text(d.label, 60);
    const redirectUri = text(d.redirectUri, 500);
    if (typeof d.enabled !== "boolean" || issuer === null || clientId === null || scopes === null || label === null || redirectUri === null) {
        throw new ValidationError("Invalid settings");
    }
    if (issuer && !validProviderUrl(issuer)) {
        throw new ValidationError("ssoInvalidIssuer");
    }
    if (redirectUri && !validRedirectUri(redirectUri)) {
        throw new ValidationError("ssoInvalidRedirect");
    }
    if (!isRole(d.defaultRole) || !(USERNAME_CLAIMS as readonly string[]).includes(String(d.usernameClaim))) {
        throw new ValidationError("Invalid settings");
    }
    if (scopes && !scopes.split(/\s+/).includes("openid")) {
        throw new ValidationError("ssoScopesNeedOpenid");
    }
    if (d.enabled && (!issuer || !clientId || !redirectUri)) {
        throw new ValidationError("ssoIncomplete");
    }
    if (d.clientSecret !== undefined && (typeof d.clientSecret !== "string" || d.clientSecret.length > 1000)) {
        throw new ValidationError("Invalid settings");
    }
    // undefined keeps the stored list
    let allowedDomains: string[] | undefined;
    if (d.allowedDomains !== undefined) {
        const parsed = typeof d.allowedDomains === "string" && d.allowedDomains.length <= 2000 ? parseDomains(d.allowedDomains) : null;
        if (parsed === null) {
            throw new ValidationError("ssoInvalidDomains");
        }
        allowedDomains = parsed;
    }
    if (d.trustUnverified !== undefined && typeof d.trustUnverified !== "boolean") {
        throw new ValidationError("Invalid settings");
    }
    await Settings.setSettings("oidc", {
        oidcEnabled: d.enabled,
        oidcIssuer: issuer,
        oidcClientId: clientId,
        oidcScopes: scopes || DEFAULT_SCOPES,
        oidcLabel: label,
        oidcDefaultRole: d.defaultRole,
        oidcUsernameClaim: d.usernameClaim,
        oidcRedirectUri: redirectUri,
        ...(typeof d.clientSecret === "string" ? { oidcClientSecret: d.clientSecret.trim() } : {}),
        ...(allowedDomains ? { oidcAllowedDomains: allowedDomains.join(", ") } : {}),
        ...(typeof d.trustUnverified === "boolean" ? { oidcTrustUnverified: d.trustUnverified } : {}),
    });
    discoveries.clear();
    return oidcSettings();
}

/**
 * The provider's configuration (.well-known/openid-configuration), cached
 * @param issuer Issuer address
 * @param fresh Fetch again even if cached
 * @returns Its endpoints
 */
export async function discover(issuer: string, fresh = false): Promise<Discovery> {
    const cached = discoveries.get(issuer);
    if (cached && !fresh && Date.now() - cached.at < DISCOVERY_TTL) {
        return cached.doc;
    }
    const res = await fetchWithTimeout(`${issuer}/.well-known/openid-configuration`, { headers: { accept: "application/json" } });
    if (!res.ok) {
        throw new Error(`the provider's configuration at ${issuer}/.well-known/openid-configuration: HTTP ${res.status}`);
    }
    const doc = await res.json() as Discovery;
    if (typeof doc?.issuer !== "string" || doc.issuer.replace(/\/+$/, "") !== issuer) {
        throw new Error(`the provider calls itself ${String(doc?.issuer ?? "nothing")}, not ${issuer}`);
    }
    for (const key of [ "authorization_endpoint", "token_endpoint", "jwks_uri" ] as const) {
        if (typeof doc[key] !== "string" || !validProviderUrl(doc[key])) {
            throw new Error(`the provider's configuration has no usable ${key}`);
        }
    }
    discoveries.set(issuer, { at: Date.now(),
        doc });
    return doc;
}

/**
 * The provider's signing keys, cached; fetched again for a key ID not seen
 * yet (at most once a minute)
 * @param uri jwks_uri
 * @param kid Key ID wanted
 * @returns Keys
 */
async function signingKeys(uri: string, kid: string | undefined): Promise<crypto.JsonWebKey[]> {
    const cached = jwksCache.get(uri);
    const known = cached && (!kid || cached.keys.some(k => k.kid === kid));
    if (cached && (known || Date.now() - cached.at < 60_000)) {
        return cached.keys;
    }
    const res = await fetchWithTimeout(uri, { headers: { accept: "application/json" } });
    if (!res.ok) {
        throw new Error(`the provider's keys: HTTP ${res.status}`);
    }
    const body = await res.json() as { keys?: crypto.JsonWebKey[] };
    const keys = Array.isArray(body?.keys) ? body.keys : [];
    jwksCache.set(uri, { at: Date.now(),
        keys });
    return keys;
}

const ALGORITHMS: Record<string, { hash: string; kind: "rsa" | "pss" | "ec" }> = {
    RS256: { hash: "sha256",
        kind: "rsa" },
    RS384: { hash: "sha384",
        kind: "rsa" },
    RS512: { hash: "sha512",
        kind: "rsa" },
    PS256: { hash: "sha256",
        kind: "pss" },
    PS384: { hash: "sha384",
        kind: "pss" },
    PS512: { hash: "sha512",
        kind: "pss" },
    ES256: { hash: "sha256",
        kind: "ec" },
    ES384: { hash: "sha384",
        kind: "ec" },
    ES512: { hash: "sha512",
        kind: "ec" },
};

/**
 * Decode one part of a JWT
 * @param part base64url text
 * @returns The JSON object
 */
function jwtPart(part: string): Record<string, unknown> {
    const value = JSON.parse(Buffer.from(part, "base64url").toString("utf-8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("not a JSON object");
    }
    return value;
}

/**
 * Check an ID token: signature with the provider's keys (no "none", no
 * shared-secret algorithms), issuer, audience, authorized party, times, nonce
 * @param idToken The token
 * @param doc The provider's configuration
 * @param clientId Kontama's client ID
 * @param nonce The nonce of this sign-in
 * @returns Its claims
 */
export async function verifyIdToken(idToken: string, doc: Discovery, clientId: string, nonce: string): Promise<Record<string, unknown>> {
    const parts = idToken.split(".");
    if (parts.length !== 3) {
        throw new Error("the ID token is not a signed JWT");
    }
    const header = jwtPart(parts[0]);
    const claims = jwtPart(parts[1]);
    const alg = String(header.alg ?? "");
    const spec = ALGORITHMS[alg];
    if (!spec) {
        throw new Error(`the ID token is signed with ${alg || "nothing"}, which Kontama doesn't accept`);
    }
    const kid = typeof header.kid === "string" ? header.kid : undefined;
    const keys = (await signingKeys(doc.jwks_uri, kid)).filter(k => (!kid || k.kid === kid) && (k.use === undefined || k.use === "sig") && (spec.kind === "ec" ? k.kty === "EC" : k.kty === "RSA"));
    if (keys.length === 0) {
        throw new Error("the provider publishes no key for the ID token");
    }
    const data = Buffer.from(`${parts[0]}.${parts[1]}`);
    const signature = Buffer.from(parts[2], "base64url");
    const valid = keys.some(jwk => {
        try {
            const key = crypto.createPublicKey({ key: jwk,
                format: "jwk" });
            if (spec.kind === "pss") {
                return crypto.verify(spec.hash, data, { key,
                    padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
                    saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST }, signature);
            }
            if (spec.kind === "ec") {
                return crypto.verify(spec.hash, data, { key,
                    dsaEncoding: "ieee-p1363" }, signature);
            }
            return crypto.verify(spec.hash, data, key, signature);
        } catch {
            return false;
        }
    });
    if (!valid) {
        throw new Error("the ID token's signature is not valid");
    }
    const now = Math.floor(Date.now() / 1000);
    const aud = Array.isArray(claims.aud) ? claims.aud : [ claims.aud ];
    if (String(claims.iss ?? "").replace(/\/+$/, "") !== doc.issuer.replace(/\/+$/, "")) {
        throw new Error("the ID token comes from another issuer");
    }
    if (!aud.includes(clientId)) {
        throw new Error("the ID token is meant for another client");
    }
    if (aud.length > 1 && claims.azp !== undefined && claims.azp !== clientId) {
        throw new Error("the ID token was issued to another client");
    }
    if (typeof claims.exp !== "number" || claims.exp < now - CLOCK_SKEW) {
        throw new Error("the ID token has expired");
    }
    if (typeof claims.iat === "number" && claims.iat > now + CLOCK_SKEW) {
        throw new Error("the ID token was issued in the future (check the clocks)");
    }
    if (claims.nonce !== nonce) {
        throw new Error("the ID token belongs to another sign-in");
    }
    if (typeof claims.sub !== "string" || claims.sub === "") {
        throw new Error("the ID token names no subject");
    }
    return claims;
}

/** Drop sign-ins that took too long */
function pruneFlows() {
    const now = Date.now();
    for (const [ state, flow ] of flows) {
        if (now - flow.created > FLOW_TTL) {
            flows.delete(state);
        }
    }
}

/**
 * The address and browser of a request, for the audit log
 * @param req Request
 * @returns ip and userAgent
 */
async function requestInfo(req: Request): Promise<{ ip: string; userAgent: string }> {
    return { ip: await requestAddress(req),
        userAgent: String(req.headers["user-agent"] ?? "") };
}

/**
 * Back to the sign-in page with a reason
 * @param res Response
 * @param code ssoNotConfigured, ssoExpired, ssoProviderError, ssoFailed or ssoAccountOff
 */
function fail(res: Response, code: string) {
    res.redirect(302, `/?sso_error=${encodeURIComponent(code)}`);
}

/**
 * Exchange the code for tokens at the provider
 * @param doc The provider's configuration
 * @param s Settings
 * @param secret Client secret, "" for a public client
 * @param code The code
 * @param verifier PKCE code verifier
 * @returns The token response
 */
async function exchangeCode(doc: Discovery, s: OidcSettings, secret: string, code: string, verifier: string): Promise<Record<string, unknown>> {
    const body = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: s.redirectUri,
        code_verifier: verifier,
    });
    const headers: Record<string, string> = {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
    };
    const methods = doc.token_endpoint_auth_methods_supported ?? [ "client_secret_basic" ];
    if (secret && !methods.includes("client_secret_basic") && methods.includes("client_secret_post")) {
        body.set("client_id", s.clientId);
        body.set("client_secret", secret);
    } else if (secret) {
        const enc = (v: string) => encodeURIComponent(v).replace(/%20/g, "+");
        headers.authorization = "Basic " + Buffer.from(`${enc(s.clientId)}:${enc(secret)}`).toString("base64");
    } else {
        body.set("client_id", s.clientId);
    }
    const res = await fetchWithTimeout(doc.token_endpoint, { method: "POST",
        headers,
        body });
    const json = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (!res.ok) {
        throw new Error(`the provider refused the code: ${String(json.error ?? `HTTP ${res.status}`)}${json.error_description ? ` (${String(json.error_description).slice(0, 200)})` : ""}`);
    }
    if (typeof json.id_token !== "string") {
        throw new Error("the provider sent no ID token (is the scope openid set?)");
    }
    return json;
}

/**
 * Claims from the userinfo endpoint, for a username claim the ID token lacks
 * @param doc The provider's configuration
 * @param accessToken Access token
 * @param sub Subject the ID token names
 * @returns Claims, or {} when there are none
 */
async function userinfo(doc: Discovery, accessToken: unknown, sub: string): Promise<Record<string, unknown>> {
    if (!doc.userinfo_endpoint || typeof accessToken !== "string") {
        return {};
    }
    try {
        const res = await fetchWithTimeout(doc.userinfo_endpoint, { headers: { authorization: `Bearer ${accessToken}`,
            accept: "application/json" } });
        const json = res.ok ? await res.json() as Record<string, unknown> : {};
        return json.sub === sub ? json : {};
    } catch {
        return {};
    }
}

export class OidcRouter extends Router {
    create(_app: Express, server: KontamaServer): ExpressRouter {
        const router = express.Router();

        router.get("/api/oidc/login", ssoLimit, async (req: Request, res: Response) => {
            res.setHeader("Cache-Control", "no-store");
            try {
                const s = await oidcSettings();
                if (!ready(s)) {
                    return fail(res, "ssoNotConfigured");
                }
                pruneFlows();
                const ip = await requestAddress(req);
                let open = 0;
                for (const flow of flows.values()) {
                    open += flow.ip === ip ? 1 : 0;
                }
                if (open >= FLOWS_PER_CLIENT || flows.size >= FLOWS_MAX) {
                    log.warn("oidc", `Too many open sign-ins (${open} from ${ip}, ${flows.size} in all)`);
                    return fail(res, "ssoFailed");
                }
                const doc = await discover(s.issuer);
                // One value per browser, kept for further tabs while it lasts
                const known = readCookie(req.headers.cookie, BROWSER_COOKIE);
                const browser = known && /^[\w-]{32}$/.test(known) ? known : crypto.randomBytes(24).toString("base64url");
                await setCookie(req, res, BROWSER_COOKIE, browser, { path: "/api/oidc",
                    sameSite: "Lax",
                    maxAge: FLOW_TTL / 1000 });
                const state = crypto.randomBytes(24).toString("base64url");
                const nonce = crypto.randomBytes(24).toString("base64url");
                const verifier = crypto.randomBytes(48).toString("base64url");
                flows.set(state, { verifier,
                    browser,
                    ip,
                    nonce,
                    remember: req.query.remember === "1",
                    created: Date.now() });
                const url = new URL(doc.authorization_endpoint);
                url.searchParams.set("response_type", "code");
                url.searchParams.set("client_id", s.clientId);
                url.searchParams.set("redirect_uri", s.redirectUri);
                url.searchParams.set("scope", s.scopes);
                url.searchParams.set("state", state);
                url.searchParams.set("nonce", nonce);
                url.searchParams.set("code_challenge", crypto.createHash("sha256").update(verifier).digest("base64url"));
                url.searchParams.set("code_challenge_method", "S256");
                res.redirect(302, url.toString());
            } catch (e) {
                log.warn("oidc", "Could not start single sign-on: " + (e instanceof Error ? e.message : e));
                fail(res, "ssoProviderError");
            }
        });

        router.get(CALLBACK_PATH, ssoLimit, async (req: Request, res: Response) => {
            res.setHeader("Cache-Control", "no-store");
            const info = await requestInfo(req);
            const query = req.query as Record<string, unknown>;
            const state = typeof query.state === "string" ? query.state : "";
            const flow = flows.get(state);
            flows.delete(state);
            if (typeof query.error === "string") {
                const reason = `${query.error}${typeof query.error_description === "string" ? `: ${query.error_description.slice(0, 200)}` : ""}`;
                log.warn("oidc", "The provider refused the sign-in: " + reason);
                recordAudit({ action: "sso_login_failed",
                    ok: false,
                    detail: reason,
                    ...info });
                return fail(res, query.error === "access_denied" ? "ssoDenied" : "ssoProviderError");
            }
            if (!flow || Date.now() - flow.created > FLOW_TTL || typeof query.code !== "string") {
                return fail(res, "ssoExpired");
            }
            const browser = Buffer.from(readCookie(req.headers.cookie, BROWSER_COOKIE) ?? "");
            if (browser.length !== Buffer.byteLength(flow.browser) || !crypto.timingSafeEqual(browser, Buffer.from(flow.browser))) {
                log.warn("oidc", "A sign-in came back in another browser than it started in");
                recordAudit({ action: "sso_login_failed",
                    ok: false,
                    detail: "started in another browser",
                    ...info });
                return fail(res, "ssoExpired");
            }
            try {
                const s = await oidcSettings();
                if (!ready(s)) {
                    return fail(res, "ssoNotConfigured");
                }
                const secret = String(await Settings.get("oidcClientSecret") ?? "");
                const doc = await discover(s.issuer);
                const tokens = await exchangeCode(doc, s, secret, query.code, flow.verifier);
                let claims = await verifyIdToken(String(tokens.id_token), doc, s.clientId, flow.nonce);
                const sub = String(claims.sub);
                if (claims[s.usernameClaim] === undefined || claims.email === undefined || (s.allowedDomains.length > 0 && claims.email_verified === undefined)) {
                    claims = { ...await userinfo(doc, tokens.access_token, sub),
                        ...claims };
                }
                const pick = (key: string) => typeof claims[key] === "string" && claims[key] !== "" ? String(claims[key]) : "";
                const name = pick(s.usernameClaim) || pick("preferred_username") || pick("email") || sub;
                const email = pick("email");
                const subject = `${doc.issuer}|${sub}`;
                const domain = domainCheck(s, claims);
                if (domain !== "ok" && !await db("user").where({ oidc_subject: subject }).first()) {
                    const why = domain === "unverified" ? "address not verified by the provider" : "not in the allowed domains";
                    log.warn("oidc", `No account made for ${name}: ${why}. IP=${info.ip}`);
                    recordAudit({ action: "sso_login_failed",
                        ok: false,
                        username: name.slice(0, 255),
                        detail: `${why} (${email || name})`,
                        ...info });
                    return fail(res, domain === "unverified" ? "ssoEmailNotVerified" : "ssoDomainNotAllowed");
                }
                const { user, created } = await oidcUser(subject, name, email, s.defaultRole);
                if (created) {
                    log.info("oidc", `Made the account ${user.username} (${user.role}) for ${name} on first sign-in`);
                    recordAudit({ action: "sso_user_created",
                        ok: true,
                        username: user.username,
                        target: user.username,
                        detail: { role: user.role,
                            claim: name },
                        ...info });
                }
                if (!user.active) {
                    recordAudit({ action: "sso_login_failed",
                        ok: false,
                        username: user.username,
                        detail: "account turned off",
                        ...info });
                    return fail(res, "ssoAccountOff");
                }
                const account: UserRow = await db("user").where({ id: user.id }).first();
                // Sessions from single sign-on expire like any other (sessions.ts), and then go through the provider again
                const issued = await issueToken(server, account, flow.remember === true);
                log.info("oidc", `Signed in ${user.username} through single sign-on. IP=${info.ip}`);
                recordAudit({ action: "sso_login",
                    ok: true,
                    username: user.username,
                    ...info });
                // Straight into the session cookie: no token in the address (review 3.5).
                // SameSite=Strict keeps it off this redirect from the provider's
                // site, but the page's own socket then sends it.
                await setSessionCookie(req, res, issued.token, issued.remember ? issued.lifetime : undefined);
                res.redirect(302, "/");
            } catch (e) {
                const reason = e instanceof Error ? e.message : String(e);
                log.warn("oidc", "Single sign-on failed: " + reason);
                recordAudit({ action: "sso_login_failed",
                    ok: false,
                    detail: reason,
                    ...info });
                fail(res, "ssoFailed");
            }
        });

        return router;
    }
}

/**
 * Check the provider's configuration with the given issuer, for the settings page
 * @param issuer Issuer address
 * @returns The endpoints it names
 */
export async function testProvider(issuer: unknown): Promise<{ authorization: string; token: string; userinfo: string }> {
    if (typeof issuer !== "string" || !validProviderUrl(cleanIssuer(issuer))) {
        throw new ValidationError("ssoInvalidIssuer");
    }
    try {
        const doc = await discover(cleanIssuer(issuer), true);
        return { authorization: doc.authorization_endpoint,
            token: doc.token_endpoint,
            userinfo: doc.userinfo_endpoint ?? "" };
    } catch (e) {
        throw new ValidationError(e instanceof Error ? e.message : String(e));
    }
}

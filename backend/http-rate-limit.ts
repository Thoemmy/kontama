import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { requestAddress } from "./client-ip";

/**
 * A per-address limit for HTTP routes that don't need a login of their own:
 * download and upload links (protected by a short-lived ticket) and the
 * single sign-on routes. Counted per client address, read through trusted
 * reverse proxies as configured (KONTAMA_TRUST_PROXY, see client-ip.ts);
 * IPv6 addresses per /56 network.
 * @param limit Requests per minute
 * @returns The middleware
 */
function perMinute(limit: number) {
    return rateLimit({
        windowMs: 60 * 1000,
        limit,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        message: "Too many requests, please try again in a minute.",
        keyGenerator: async req => ipKeyGenerator(await requestAddress(req)),
        // The address comes from client-ip.ts, not from Express's "trust proxy"
        validate: { xForwardedForHeader: false },
    });
}

/** Download and upload links: volume backups, files in volumes, SBOMs */
export const transferLimit = perMinute(120);

/** Single sign-on: start and callback, two requests per sign-in */
export const ssoLimit = perMinute(60);

/** Trading a sign-in ticket for the session cookie, and removing it */
export const sessionLimit = perMinute(60);

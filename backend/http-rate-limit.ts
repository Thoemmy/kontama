import { rateLimit } from "express-rate-limit";

/**
 * A per-address limit for HTTP routes that don't need a login of their own:
 * download and upload links (protected by a short-lived ticket) and the
 * single sign-on routes. Behind a reverse proxy all requests
 * come from the proxy's address, so the limits are generous.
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
        // Kontama doesn't trust X-Forwarded-For (no "trust proxy"), so the
        // header behind a reverse proxy is expected, not a misconfiguration
        validate: { xForwardedForHeader: false },
    });
}

/** Download and upload links: volume backups, files in volumes, SBOMs */
export const transferLimit = perMinute(120);

/** Single sign-on: start and callback, two requests per sign-in */
export const ssoLimit = perMinute(60);

/** Trading a sign-in ticket for the session cookie, and removing it */
export const sessionLimit = perMinute(60);

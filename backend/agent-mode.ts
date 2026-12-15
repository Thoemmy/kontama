/**
 * Headless agent mode (agent.ts). The agent runs the same server as a full
 * instance, but only on 127.0.0.1, with no pages, no accounts and no setup.
 * The control plane reaches it through the connection the agent opens
 * itself (agent-home.ts); for each browser session there, a bridge opens a
 * local connection to this server and signs in with the bridge secret.
 */
import { createHash, randomBytes, timingSafeEqual } from "crypto";

let agentMode = false;
let bridgeSecret = "";

/** Switch this process to agent mode; before the server starts */
export function enableAgentMode() {
    agentMode = true;
    bridgeSecret = randomBytes(32).toString("hex");
}

/**
 * Whether this process is a headless agent
 * @returns Agent mode
 */
export function isAgentMode() {
    return agentMode;
}

/**
 * The secret the local bridge signs in with; new at every start, never stored
 * @returns Secret
 */
export function getBridgeSecret() {
    return bridgeSecret;
}

/**
 * Compare a secret with the bridge secret in constant time
 * @param secret Secret sent by a client
 * @returns Whether it is the bridge secret
 */
export function isBridgeSecret(secret: unknown) {
    if (!agentMode || typeof secret !== "string" || secret.length !== bridgeSecret.length) {
        return false;
    }
    return timingSafeEqual(Buffer.from(secret), Buffer.from(bridgeSecret));
}

/**
 * SHA-256 of a token or secret, as stored on the control plane
 * @param value Token or secret
 * @returns Hex digest
 */
export function secretHash(value: string) {
    return createHash("sha256").update(value).digest("hex");
}

/**
 * Compare a secret with a stored hash in constant time
 * @param value Secret sent by an agent
 * @param hash Stored hash
 * @returns Whether they match
 */
export function secretMatches(value: unknown, hash: unknown) {
    if (typeof value !== "string" || typeof hash !== "string" || hash.length !== 64) {
        return false;
    }
    return timingSafeEqual(Buffer.from(secretHash(value)), Buffer.from(hash));
}

/**
 * A new random token or secret
 * @param prefix Prefix that tells what it is
 * @returns Token
 */
export function newSecret(prefix = "") {
    return prefix + randomBytes(32).toString("base64url");
}

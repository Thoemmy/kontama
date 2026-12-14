/**
 * Enforcement: an option per host, off by default, that stops containers
 * from starting with images that fail the host's checks:
 *
 * - trust rules: a rule applies to the image and its signature does not
 *   verify (or the image is not from a registry, or the check failed)
 * - known exploited: the image has a critical vulnerability on the KEV list
 *
 * Images are checked before they are used: an image missing on the host is
 * pulled first, an image without a scan is scanned, and an image without a
 * check under the current trust rules is checked, and the deploy waits for
 * that. A check that can't be made (the scan or the registry fails) blocks
 * too. Each part only applies while its check is on for the host (scans for
 * the KEV part, signature checks for the trust rules). A missing KEV list
 * (never downloaded, e.g. without internet) doesn't block.
 *
 * A user can deploy anyway after seeing the reasons; that, and every block,
 * is written to the activity log.
 */
import childProcessAsync from "promisify-child-process";
import yaml from "yaml";
import { Settings } from "./settings";
import { KontamaServer } from "./kontama-server";
import { ValidationError, KontamaSocket } from "./util-server";
import { localImages, scanError, scanSettings, Severity, VulnScanner } from "./scans";
import { signatureSettings, SignatureChecker, SignatureStatus } from "./signatures";
import { threatInfo, updateThreatData } from "./threat-intel";
import { normalizeRef } from "./images";
import { stackImages } from "./image-updates";
import { recordActivity, recordUserActivity } from "./activity";
import type { Stack } from "./stack";
import { Terminal } from "./terminal";
import { getComposeTerminalName } from "../common/util-common";
import { log } from "./log";

export interface EnforcementSettings {
    enabled: boolean;
    /** Block images that fail a trust rule */
    signatures: boolean;
    /** Block images with critical vulnerabilities on the KEV list */
    kev: boolean;
}

/** Why an image is blocked */
export interface BlockReason {
    kind: "signature" | "kev" | "unchecked";
    /** signature: the check's status */
    status?: SignatureStatus | "";
    /** signature: pattern of the rule */
    rule?: string;
    /** signature, unchecked: what went wrong */
    message?: string;
    /** kev: the CVEs */
    cves?: string[];
}

export interface BlockedImage {
    image: string;
    reasons: BlockReason[];
}

/** Thrown when images are blocked; the socket answer carries the reasons */
export class EnforcementBlocked extends Error {
    constructor(readonly blocked: BlockedImage[]) {
        super("enforcementBlocked");
    }
}

/** Actions that start containers and are checked */
export type EnforcedAction = "deploy" | "start" | "restart" | "update" | "start_service" | "restart_service" | "pull" | "job_update" | "git_deploy";

const CRITICAL: Severity = "critical";

/**
 * The enforcement settings of this host
 * @returns Settings, with defaults
 */
export async function enforcementSettings(): Promise<EnforcementSettings> {
    const [ enabled, signatures, kev ] = await Promise.all([
        Settings.get("enforce"),
        Settings.get("enforceSignatures"),
        Settings.get("enforceKev"),
    ]);
    return {
        enabled: enabled === true,
        signatures: signatures !== false,
        kev: kev !== false,
    };
}

/**
 * Check and save one setting
 * @param key enabled, signatures or kev
 * @param value true or false
 */
export async function setEnforcementSetting(key: unknown, value: unknown) {
    const keys: Record<string, string> = {
        enabled: "enforce",
        signatures: "enforceSignatures",
        kev: "enforceKev",
    };
    if (typeof key !== "string" || !Object.hasOwn(keys, key) || typeof value !== "boolean") {
        throw new ValidationError("Invalid setting");
    }
    await Settings.set(keys[key], value, "general");
}

/**
 * What the settings page shows: the settings, and whether the checks they
 * rely on are on
 * @returns Status
 */
export async function enforcementStatus() {
    const [ settings, scans, sigs, kevUpdated ] = await Promise.all([
        enforcementSettings(),
        scanSettings(),
        signatureSettings(),
        Settings.get("threatKevUpdated"),
    ]);
    return {
        settings,
        scansOn: scans.enabled,
        signaturesOn: sigs.enabled,
        kevUpdated: typeof kevUpdated === "string" ? kevUpdated : null,
    };
}

/**
 * Whether any check applies now
 * @returns The parts that apply, or null when nothing is enforced
 */
async function activeChecks(): Promise<{ signatures: boolean; kev: boolean } | null> {
    const settings = await enforcementSettings();
    if (!settings.enabled) {
        return null;
    }
    const signatures = settings.signatures && (await signatureSettings()).enabled;
    const kev = settings.kev && (await scanSettings()).enabled;
    return signatures || kev ? { signatures,
        kev } : null;
}

/**
 * Whether enforcement applies on this host now
 * @returns true when on and at least one of its checks can run
 */
export async function enforcementActive(): Promise<boolean> {
    return (await activeChecks()) !== null;
}

/**
 * Check images on this host
 * @param refs Image references (repo:tag) or image IDs
 * @returns The images that are blocked, with why; empty when all pass or
 * enforcement is off
 */
export async function checkImages(refs: string[]): Promise<BlockedImage[]> {
    const checks = await activeChecks();
    if (!checks || refs.length === 0) {
        return [];
    }
    const { images, byRef } = await localImages();
    if (checks.kev) {
        // The KEV list, if it's a day old; never throws
        await updateThreatData([]);
    }
    const blocked: BlockedImage[] = [];
    for (const ref of [ ...new Set(refs) ]) {
        const id = images.has(ref) ? ref : byRef.get(normalizeRef(ref));
        const reasons: BlockReason[] = [];
        if (!id) {
            reasons.push({
                kind: "unchecked",
                message: "not on this host",
            });
            blocked.push({
                image: ref,
                reasons,
            });
            continue;
        }
        if (checks.signatures) {
            try {
                const verdict = await SignatureChecker.instance.trustVerdict(id);
                if (!verdict.ok) {
                    reasons.push({
                        kind: "signature",
                        status: verdict.status,
                        rule: verdict.rule,
                        message: verdict.message,
                    });
                }
            } catch (e) {
                reasons.push({
                    kind: "unchecked",
                    message: "signature check: " + (e instanceof Error ? e.message : String(e)),
                });
            }
        }
        if (checks.kev) {
            try {
                const scan = await VulnScanner.instance.ensureScan(id, ref);
                const critical = [ ...new Set(scan.findings.filter(f => f.severity === CRITICAL).map(f => f.id)) ];
                const info = await threatInfo(critical);
                const cves = critical.filter(cve => info.get(cve)?.kev).sort();
                if (cves.length > 0) {
                    reasons.push({
                        kind: "kev",
                        cves,
                    });
                }
            } catch (e) {
                reasons.push({
                    kind: "unchecked",
                    message: "scan: " + scanError(e),
                });
            }
        }
        if (reasons.length > 0) {
            blocked.push({
                image: ref,
                reasons,
            });
        }
    }
    return blocked;
}

/**
 * A short line for the activity log
 * @param blocked Blocked images
 * @returns e.g. "nginx:alpine (KEV: CVE-2026-1001)"
 */
export function blockedSummary(blocked: BlockedImage[]): string {
    return blocked.map(item => `${item.image} (${item.reasons.map(r =>
        r.kind === "kev" ? "KEV: " + (r.cves ?? []).join(", ")
            : r.kind === "signature" ? "trust rule: " + (r.status || "failed")
                : "not checked").join("; ")})`).join(", ").slice(0, 500);
}

/** Who asked for the action: a user's socket, or nobody (a job, Git) */
interface Actor {
    socket?: KontamaSocket;
    /** Deploy anyway */
    force?: boolean;
    /** Why the admin went ahead anyway */
    reason?: string;
    /** Don't write to the activity log: the caller does (a scheduled job) */
    quiet?: boolean;
}

/**
 * Record a block, or an override, then throw on a block
 * @param stack Stack name, "" for an image
 * @param action What was asked
 * @param blocked Blocked images
 * @param actor Who asked
 */
async function decide(stack: string, action: EnforcedAction, blocked: BlockedImage[], actor: Actor) {
    if (blocked.length === 0) {
        return;
    }
    const verdict = actor.force && actor.socket ? "enforce_override" : "enforce_blocked";
    const why = verdict === "enforce_override" && actor.reason ? ` · Reason: ${actor.reason.slice(0, 300)}` : "";
    const detail = (blockedSummary(blocked) + why).slice(0, 900);
    if (actor.quiet) {
        // Recorded by the caller
    } else if (actor.socket) {
        await recordUserActivity(actor.socket, stack, verdict, undefined, detail);
    } else {
        await recordActivity({
            stack,
            action: verdict,
            detail,
        });
    }
    log.info("enforcement", `${verdict === "enforce_override" ? "Went ahead anyway" : "Blocked"} (${action}): ${stack ? stack + ": " : ""}${detail}`);
    if (verdict === "enforce_blocked") {
        throw new EnforcementBlocked(blocked);
    }
}

/**
 * Before containers of a stack start: pull its missing images (the output
 * goes to the stack's terminal), check the images and block or allow
 * @param server Server
 * @param stack Stack
 * @param action What was asked
 * @param actor Who asked
 * @param services Only these services' images (one service started)
 * @throws EnforcementBlocked when an image fails and the user didn't choose
 * to deploy anyway
 */
export async function enforceStack(server: KontamaServer, stack: Stack, action: EnforcedAction, actor: Actor, services?: string[]) {
    if (!(await enforcementActive())) {
        return;
    }
    const refs = [ ...new Set(stackImages(stack.composeYAML, stack.composeENV)
        .filter(item => !services || services.includes(item.service))
        .map(item => item.image)) ];
    if (refs.length === 0) {
        return;
    }
    // Images compose would pull: pull them first, so they can be checked
    const { byRef } = await localImages();
    const missing = refs.filter(ref => !byRef.has(normalizeRef(ref)));
    const terminalName = getComposeTerminalName(actor.socket?.endpoint ?? "", stack.name);
    for (const ref of missing) {
        await Terminal.exec(server, actor.socket, terminalName, "docker", [ "pull", ref ], stack.path).catch(() => 1);
    }
    // A service built here has no image to pull: it is checked if it exists
    const { byRef: after } = await localImages();
    const built = new Set(stackBuiltImages(stack));
    const toCheck = refs.filter(ref => after.has(normalizeRef(ref)) || !built.has(ref));
    await decide(stack.name, action, await checkImages(toCheck), actor);
}

/**
 * Images of services that are built here (build: with an image name)
 * @param stack Stack
 * @returns Image references
 */
function stackBuiltImages(stack: Stack): string[] {
    try {
        const config = stack.composeYAML ? (yaml.parse(stack.composeYAML) ?? {}) : {};
        const services = config.services && typeof config.services === "object" ? config.services : {};
        return Object.values(services as Record<string, { image?: unknown; build?: unknown }>)
            .filter(s => s?.build && typeof s.image === "string")
            .map(s => String(s.image));
    } catch (e) {
        return [];
    }
}

/**
 * The image IDs of references, as they are now
 * @param refs Image references
 * @returns By normalized reference; missing ones have no entry
 */
export async function imageIdsOf(refs: string[]): Promise<Map<string, string>> {
    const { byRef } = await localImages();
    const ids = new Map<string, string>();
    for (const ref of refs) {
        const id = byRef.get(normalizeRef(ref));
        if (id) {
            ids.set(normalizeRef(ref), id);
        }
    }
    return ids;
}

/**
 * After a pull: check the images whose tag now points to another image. A
 * blocked image is not used: its tag goes back to the image it had before
 * (or is removed, when there was none), and the new image stays untagged
 * for the cleanup.
 * @param stack Stack name, "" for an image pulled on the Images page
 * @param action What was asked
 * @param before Image IDs before the pull, from imageIdsOf
 * @param refs Image references pulled
 * @param actor Who asked
 * @throws EnforcementBlocked when a new image fails and the user didn't
 * choose to use it anyway
 */
export async function enforcePulled(stack: string, action: EnforcedAction, before: Map<string, string>, refs: string[], actor: Actor) {
    if (!(await enforcementActive())) {
        return;
    }
    const now = await imageIdsOf(refs);
    const changed = [ ...new Set(refs) ].filter(ref => {
        const id = now.get(normalizeRef(ref));
        return id && id !== before.get(normalizeRef(ref));
    });
    const blocked = await checkImages(changed);
    if (blocked.length > 0 && !(actor.force && actor.socket)) {
        for (const item of blocked) {
            const old = before.get(normalizeRef(item.image));
            try {
                if (old) {
                    await childProcessAsync.spawn("docker", [ "image", "tag", old, item.image ]);
                } else {
                    await childProcessAsync.spawn("docker", [ "image", "rm", item.image ]);
                }
            } catch (e) {
                log.warn("enforcement", `Couldn't restore ${item.image}: ${e instanceof Error ? e.message : e}`);
            }
        }
    }
    await decide(stack, action, blocked, actor);
}

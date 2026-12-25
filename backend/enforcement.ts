/**
 * Enforcement: an option per host, off by default, that stops containers
 * from starting with images that fail the host's checks:
 *
 * - trust rules: a rule applies to the image and its signature does not
 *   verify (or the image is not from a registry, or the check failed)
 * - known exploited: the image has a critical vulnerability on the KEV list
 *
 * Images are checked before they are used: an image missing on the host is
 * pulled or built first, an image without a scan is scanned, and an image without a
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
import { Settings } from "./settings";
import { KontamaServer } from "./kontama-server";
import { ValidationError, KontamaSocket } from "./util-server";
import { localImages, scanError, scanSettings, Severity, VulnScanner } from "./scans";
import { signatureSettings, SignatureChecker, SignatureStatus } from "./signatures";
import { threatInfo, updateThreatData } from "./threat-intel";
import { normalizeRef } from "./images";
import { StartImage, startImages } from "./stack-images";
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
export type EnforcedAction = "deploy" | "start" | "restart" | "update" | "start_service" | "restart_service" | "start_container" | "restart_container" | "pull" | "job_update" | "git_deploy";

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
    const [{ images }, ids ] = await Promise.all([ localImages(), imageIdsOf(refs) ]);
    if (checks.kev) {
        // The KEV list, if it's a day old; never throws
        await updateThreatData([]);
    }
    const blocked: BlockedImage[] = [];
    for (const ref of [ ...new Set(refs) ]) {
        const id = images.has(ref) ? ref : ids.get(imageKey(ref));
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
export interface Actor {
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
 * @param container Container without a stack that was to start
 */
async function decide(stack: string, action: EnforcedAction, blocked: BlockedImage[], actor: Actor, container = "") {
    if (blocked.length === 0) {
        return;
    }
    const verdict = goesAhead(actor) ? "enforce_override" : "enforce_blocked";
    const why = verdict === "enforce_override" && actor.reason ? ` · Reason: ${actor.reason.slice(0, 300)}` : "";
    const detail = ((container ? container + ": " : "") + blockedSummary(blocked) + why).slice(0, 900);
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
 * What enforcement let a stack start with. Stack.up needs it: without one,
 * nothing starts while enforcement is on.
 */
export interface StartGate {
    action: EnforcedAction;
    actor: Actor;
    /** Image IDs that were checked, by imageKey */
    ids: Map<string, string>;
}

/** Actions that start the containers that exist, so nothing is pulled anew or built */
const RESTARTS: EnforcedAction[] = [ "restart", "restart_service" ];

/** Policies that make compose pull a tag again although it is here */
const PULLS_AGAIN = /^(always|daily|weekly|every_.*)$/;

/**
 * The services compose starts for some services: those and what they depend on
 * @param images Images of all services
 * @param services Services asked for, undefined for all
 * @param alone Without what they depend on
 * @returns The images used
 */
function imagesFor(images: StartImage[], services: string[] | undefined, alone: boolean): StartImage[] {
    if (!services) {
        return images;
    }
    const wanted = new Set(services);
    if (!alone) {
        // A set also visits what is added on the way
        for (const service of wanted) {
            images.find(item => item.service === service)?.dependsOn.forEach(name => wanted.add(name));
        }
    }
    return images.filter(item => wanted.has(item.service));
}

/**
 * The images a start uses, as compose reads them
 * @param server Server
 * @param stack Stack
 * @param terminalName Terminal that shows why compose can't read the file
 * @param actor Who asked
 * @param services Only these services
 * @returns The images, or null when compose can't read the file
 */
async function readImages(server: KontamaServer, stack: Stack, terminalName: string, actor: Actor, services?: string[]): Promise<StartImage[] | null> {
    // Starting one service by name also starts one whose profile is off
    const images = await startImages(stack, !!services);
    if (!images) {
        await Terminal.exec(server, actor.socket, terminalName, "docker", stack.getComposeOptions("config", "--quiet"), stack.path).catch(() => 1);
    }
    return images;
}

/**
 * Before containers of a stack start: pull and build its images as compose
 * would (the output goes to the stack's terminal), check them and block or
 * allow. Compose then starts exactly these: Stack.up neither pulls nor
 * builds, and checks again what changed in between.
 * @param server Server
 * @param stack Stack
 * @param action What was asked
 * @param actor Who asked
 * @param services Only these services' images (one service started)
 * @throws EnforcementBlocked when an image fails and the user didn't choose
 * to deploy anyway
 */
export async function enforceStack(server: KontamaServer, stack: Stack, action: EnforcedAction, actor: Actor, services?: string[]) {
    stack.gate = null;
    if (!(await enforcementActive())) {
        return;
    }
    const restart = RESTARTS.includes(action);
    const terminalName = getComposeTerminalName(actor.socket?.endpoint ?? "", stack.name);
    const all = await readImages(server, stack, terminalName, actor, services);
    if (!all) {
        await decide(stack.name, action, [ unreadable(stack) ], actor);
    }
    const images = imagesFor(all ?? [], services, restart);
    const refs = [ ...new Set(images.map(item => item.image)) ];
    const before = await imageIdsOf(refs);

    // Images compose would pull: pull them first, so they can be checked
    const pulled = new Set<string>();
    for (const item of images) {
        const here = before.has(imageKey(item.image));
        const wanted = here ? !restart && PULLS_AGAIN.test(item.pullPolicy) : ![ "never", "build" ].includes(item.pullPolicy);
        if (item.named && wanted && !pulled.has(item.image)) {
            pulled.add(item.image);
            const platform = item.platform ? [ "--platform", item.platform ] : [];
            await Terminal.exec(server, actor.socket, terminalName, "docker", [ "pull", ...platform, item.image ], stack.path).catch(() => 1);
        }
    }
    if (!restart) {
        await buildImages(server, stack, terminalName, actor, images);
    }

    const ids = await imageIdsOf(refs);
    // A restart leaves out what was never built here: it has no container either
    const built = new Set(images.filter(item => item.build).map(item => item.image));
    const toCheck = refs.filter(ref => ids.has(imageKey(ref)) || !restart || !built.has(ref));
    const blocked = await checkImages(toCheck);
    if (blocked.length > 0 && !goesAhead(actor)) {
        await restoreTags(blocked, before, false);
    }
    await decide(stack.name, action, blocked, actor);
    stack.gate = {
        action,
        actor,
        ids,
    };
}

/**
 * Right before compose starts the stack: check what isn't what was checked
 * before, e.g. a tag that a job or somebody else pulled in the meantime, or
 * an image that was added to the compose file
 * @param server Server
 * @param stack Stack, with the gate enforceStack or an update left
 * @param services Only these services
 * @throws EnforcementBlocked when an image fails
 */
export async function enforceUnchanged(server: KontamaServer, stack: Stack, services?: string[]) {
    const gate = stack.gate;
    if (!gate || goesAhead(gate.actor) || !(await enforcementActive())) {
        return;
    }
    const terminalName = getComposeTerminalName(gate.actor.socket?.endpoint ?? "", stack.name);
    const all = await readImages(server, stack, terminalName, gate.actor, services);
    const refs = [ ...new Set(imagesFor(all ?? [], services, false).map(item => item.image)) ];
    const now = await imageIdsOf(refs);
    // One that is missing can't start: up doesn't pull
    const changed = refs.filter(ref => now.has(imageKey(ref)) && now.get(imageKey(ref)) !== gate.ids.get(imageKey(ref)));
    const blocked = all ? await checkImages(changed) : [ unreadable(stack) ];
    if (blocked.length > 0) {
        await restoreTags(blocked, gate.ids, false);
    }
    await decide(stack.name, gate.action, blocked, gate.actor);
    for (const ref of changed) {
        gate.ids.set(imageKey(ref), now.get(imageKey(ref)) ?? "");
    }
}

/**
 * Before a container without a stack starts: check the image it was made
 * from. That is an image ID, so a tag that moved since doesn't matter.
 * @param container Container
 * @param container.name Its name
 * @param container.image Image reference it was made with, to show
 * @param container.imageId Image ID it runs
 * @param action What was asked
 * @param actor Who asked
 * @throws EnforcementBlocked when the image fails and the user didn't
 * choose to go ahead anyway
 */
export async function enforceContainer(container: { name: string; image: string; imageId: string }, action: EnforcedAction, actor: Actor) {
    const blocked = await checkImages([ container.imageId ]);
    await decide("", action, blocked.map(item => ({ ...item,
        image: container.image || item.image })), actor, container.name);
}

/**
 * Build the images of services with a build section that aren't here yet, or
 * that ask to be built every time
 * @param server Server
 * @param stack Stack
 * @param terminalName Terminal for the output
 * @param actor Who asked
 * @param images Images of the services
 * @throws When the build fails
 */
export async function buildImages(server: KontamaServer, stack: Stack, terminalName: string, actor: Actor, images: StartImage[]) {
    const here = await imageIdsOf(images.map(item => item.image));
    const services = images.filter(item => item.build && (item.pullPolicy === "build" || !here.has(imageKey(item.image)))).map(item => item.service);
    if (services.length === 0) {
        return;
    }
    const exitCode = await Terminal.exec(server, actor.socket, terminalName, "docker", stack.getComposeOptions("build", ...services), stack.path);
    if (exitCode !== 0) {
        throw new Error("Failed to build, please check the terminal output for more information.");
    }
}

/**
 * The block for a stack whose images aren't known
 * @param stack Stack
 * @returns Block
 */
function unreadable(stack: Stack): BlockedImage {
    return {
        image: stack.composeFileName,
        reasons: [{
            kind: "unchecked",
            message: "docker compose can't read this file",
        }],
    };
}

/**
 * Whether an admin chose to go ahead anyway
 * @param actor Who asked
 * @returns Whether they did
 */
function goesAhead(actor: Actor): boolean {
    return actor.force === true && !!actor.socket;
}

/**
 * Put the tags of blocked images back to the images they had before
 * @param blocked Blocked images
 * @param before Image IDs before
 * @param removeNew Remove the ones that had none
 */
async function restoreTags(blocked: BlockedImage[], before: Map<string, string>, removeNew: boolean) {
    const now = await imageIdsOf(blocked.map(item => item.image));
    for (const { image } of blocked) {
        const old = before.get(imageKey(image));
        if (old === now.get(imageKey(image))) {
            continue;
        }
        try {
            if (old) {
                await childProcessAsync.spawn("docker", [ "image", "tag", old, image ]);
            } else if (removeNew) {
                await childProcessAsync.spawn("docker", [ "image", "rm", image ]);
            }
        } catch (e) {
            log.warn("enforcement", `Couldn't restore ${image}: ${e instanceof Error ? e.message : e}`);
        }
    }
}

/**
 * The key of a reference in the maps of image IDs. A digest names one image,
 * whatever the tag next to it says, so it stays part of the key.
 * @param ref Image reference
 * @returns Key
 */
function imageKey(ref: string): string {
    return ref.includes("@") ? ref : normalizeRef(ref);
}

/**
 * The image IDs of references, as they are now
 * @param refs Image references
 * @returns By imageKey; missing ones have no entry
 */
export async function imageIdsOf(refs: string[]): Promise<Map<string, string>> {
    const { byRef } = await localImages();
    const ids = new Map<string, string>();
    for (const ref of new Set(refs)) {
        const id = ref.includes("@") ? await idOfDigest(ref) : byRef.get(normalizeRef(ref));
        if (id) {
            ids.set(imageKey(ref), id);
        }
    }
    return ids;
}

/**
 * The image a reference with a digest names. The list of images has only
 * tags, so docker is asked.
 * @param ref Image reference with a digest
 * @returns Image ID, undefined when it isn't on this host
 */
async function idOfDigest(ref: string): Promise<string | undefined> {
    try {
        const res = await childProcessAsync.spawn("docker", [ "image", "inspect", "--format", "{{.Id}}", ref ], {
            encoding: "utf-8",
            timeout: 15_000,
        });
        return res.stdout?.toString().trim() || undefined;
    } catch (e) {
        return undefined;
    }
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
        const id = now.get(imageKey(ref));
        return id && id !== before.get(imageKey(ref));
    });
    const blocked = await checkImages(changed);
    if (blocked.length > 0 && !goesAhead(actor)) {
        await restoreTags(blocked, before, true);
    }
    await decide(stack, action, blocked, actor);
}

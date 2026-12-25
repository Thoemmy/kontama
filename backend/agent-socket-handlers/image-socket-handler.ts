import { AgentSocketHandler } from "../agent-socket-handler";
import { KontamaServer } from "../kontama-server";
import { callbackError, callbackResult, checkLogin, KontamaSocket, ValidationError } from "../util-server";
import { AgentSocket } from "../../common/agent-socket";
import { imageDetails, listImages, normalizeRef, pruneDanglingImages, pullImage, removeImage } from "../images";
import { log } from "../log";
import { findVersionTags } from "../image-updates";
import { cachedStackImages } from "../stack-images";
import { Stack } from "../stack";
import { VulnScanner } from "../scans";
import { SignatureChecker } from "../signatures";
import { enforcePulled, imageIdsOf } from "../enforcement";
import { imagePins, removableImages, removeImages, repoOf } from "../jobs";
import { overrideOf } from "./docker-socket-handler";

/** The Images page, per host (each agent answers for its own) */
export class ImageSocketHandler extends AgentSocketHandler {
    create(socket : KontamaSocket, server : KontamaServer, agentSocket : AgentSocket) {

        // All images with size, age, users and update state
        agentSocket.on("imageList", async (callback) => {
            try {
                checkLogin(socket);
                const scanner = VulnScanner.instance;
                const list = await listImages();
                const pinned = new Set((await imagePins()).map(pin => pin.repo));
                callbackResult({
                    ok: true,
                    ...list,
                    images: list.images.map(image => ({ ...image,
                        pinned: image.tags.some(tag => pinned.has(repoOf(tag))) })),
                    // Latest vulnerability scan of each image, and the scan queue
                    scans: scanner ? Object.fromEntries(await scanner.summaries()) : {},
                    scanStatus: scanner ? await scanner.status() : null,
                    // Latest signature check of each image, and the check queue
                    signatures: SignatureChecker.instance ? Object.fromEntries(await SignatureChecker.instance.summaries()) : {},
                    signatureStatus: SignatureChecker.instance ? await SignatureChecker.instance.status() : null,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // One image: config, layers, containers, its latest scan
        agentSocket.on("imageDetails", async (id : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof id !== "string" || id === "") {
                    throw new ValidationError("Image must be a string");
                }
                const image = await imageDetails(id);
                const scanner = VulnScanner.instance;
                callbackResult({
                    ok: true,
                    image,
                    scan: scanner ? (await scanner.summaries()).get(image.id) ?? null : null,
                    scanStatus: scanner ? await scanner.status() : null,
                    signature: SignatureChecker.instance ? await SignatureChecker.instance.imageSignature(image.id) : null,
                    signatureStatus: SignatureChecker.instance ? await SignatureChecker.instance.status() : null,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Remove one image; docker refuses one a container still uses
        agentSocket.on("removeImage", async (ref : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof ref !== "string" || ref === "") {
                    throw new ValidationError("Image must be a string");
                }
                await removeImage(ref);
                log.info("images", `Removed image ${ref}`);
                callbackResult({
                    ok: true,
                    msg: "imageRemoved",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Pull an image: a new image for its tag, or a newer version
        // (ref, callback) or (ref, { force }, callback); with enforcement on,
        // a new image that fails is not used: the tag stays on the old image
        agentSocket.on("pullImage", async (ref : unknown, ...rest : unknown[]) => {
            const callback = rest[rest.length - 1];
            const options = (rest.length > 1 && typeof rest[0] === "object" && rest[0] !== null ? rest[0] : {}) as { force?: unknown; reason?: unknown };
            try {
                checkLogin(socket);
                if (typeof ref !== "string" || ref === "") {
                    throw new ValidationError("Image must be a string");
                }
                const before = await imageIdsOf([ ref ]);
                await pullImage(ref);
                log.info("images", `Pulled image ${ref}`);
                await enforcePulled("", "pull", before, [ ref ], {
                    socket,
                    ...overrideOf(options),
                });
                callbackResult({
                    ok: true,
                    msg: "imagePulled",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // The version tags a floating tag (latest) points to here, to pin it,
        // and the managed stacks that use the image
        agentSocket.on("findVersionTags", async (id : unknown, ref : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof id !== "string" || id === "" || typeof ref !== "string") {
                    throw new ValidationError("Image and tag must be strings");
                }
                const image = await imageDetails(id);
                if (!image.tags.includes(ref)) {
                    throw new ValidationError("The image has no such tag");
                }
                const repo = normalizeRef(ref).replace(/:[^:/]+$/, "");
                const digests = image.digests.filter(d => normalizeRef(d.split("@")[0]) === repo + ":latest").map(d => d.split("@")[1]);
                const search = await findVersionTags(ref, digests, image.labels["org.opencontainers.image.version"] ?? "");
                const wanted = normalizeRef(ref);
                const stacks: string[] = [];
                await Promise.all([ ...await Stack.getStackList(server, true) ].map(async ([ name, stack ]) => {
                    if (stack.isManagedByKontama && (await cachedStackImages(stack)).some(item => normalizeRef(item.image) === wanted)) {
                        stacks.push(name);
                    }
                }));
                callbackResult({
                    ok: true,
                    ...search,
                    stacks: stacks.sort(),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Remove unused images: only dangling ones, or all unused
        agentSocket.on("pruneImages", async (all : unknown, callback) => {
            try {
                checkLogin(socket);
                if (all !== true) {
                    const freed = await pruneDanglingImages();
                    log.info("images", `Pruned dangling images, freed ${freed} bytes`);
                    callbackResult({ ok: true,
                        freedBytes: freed }, callback);
                    return;
                }
                // Not "docker image prune -a": that knows nothing of the pins,
                // so it would take Kontama's own tools and the user's pinned
                // images too. Remove what the cleanup job would remove.
                const { removed, bytes, failed } = await removeImages(await removableImages());
                log.info("images", `Removed ${removed} unused images, freed ${bytes} bytes` + (failed.length > 0 ? `; failed: ${failed.join("; ")}` : ""));
                if (removed === 0 && failed.length > 0) {
                    throw new ValidationError(failed.join("; "));
                }
                callbackResult({
                    ok: true,
                    freedBytes: bytes,
                    failed,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });
    }
}

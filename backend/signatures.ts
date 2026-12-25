/**
 * Image signatures: whether an image is signed with cosign (Sigstore), and
 * whether the signature comes from someone the user trusts.
 *
 * Off by default (Settings → Signatures). For each image that came from a
 * registry (it has a RepoDigest), Kontama asks the registry itself whether
 * a signature exists: the cosign tag sha256-<digest>.sig, or a Sigstore
 * bundle attached as an OCI referrer (read from the referrers API, or from
 * the fallback tag sha256-<digest> on registries without it, like GHCR).
 * No signature: done, no container.
 *
 * Bundles are either signatures or attestations, told apart by their
 * predicate type. An SLSA build provenance attestation (e.g. from GitHub's
 * actions/attest) says which repository, commit and workflow run built the
 * image; it is checked against the same trust rule with cosign
 * verify-attestation and kept next to the signature.
 *
 * A signature alone says little: anyone can sign an image. The user's trust
 * rules say who must have signed which images, either keyless (a certificate
 * identity and issuer, e.g. a GitHub Actions workflow) or with a public key.
 * When a rule applies, cosign verifies the signature in its own short-lived
 * container (like Trivy), so nothing is added to the Kontama image. Keyless
 * checks need Sigstore's servers (the TUF root and the Rekor log), cached in
 * the volume kontama-cosign-cache.
 *
 * Results, one per image ID, are kept in the table image_signature:
 *   verified  a rule applies and cosign accepted the signature
 *   signed    signed, but no rule says whom to trust
 *   invalid   a rule applies and no signature matches it
 *   unsigned  no signature (with rule set when a rule expects one)
 *   local     not from a registry (built here), nothing to check
 *   error     the registry or cosign failed; message says why
 */
import childProcessAsync from "promisify-child-process";
import crypto from "crypto";
import { R } from "redbean-node";
import { log } from "./log";
import { runToolContainer, withCertificateHint } from "./tool-container";
import { Settings } from "./settings";
import { Stack } from "./stack";
import { KontamaServer } from "./kontama-server";
import { parseImageRef } from "./image-updates";
import { stackImages } from "./stack-images";
import { normalizeRef } from "./images";
import { authorize, registryBase, registryCredentials, RegistryLoginError } from "./registries";
import type { RegistryCredentials } from "./registries";
import { ValidationError } from "./util-server";

export const DEFAULT_COSIGN_IMAGE = "ghcr.io/sigstore/cosign/cosign:v3.0.4";
export const SIGNATURE_STATUSES = [ "verified", "signed", "invalid", "unsigned", "local", "error" ] as const;
export const PROVENANCE_STATUSES = [ "verified", "present", "unchecked", "invalid", "error" ] as const;
export type ProvenanceStatus = typeof PROVENANCE_STATUSES[number];

/** Annotation on a bundle referrer naming what it holds */
const PREDICATE_ANNOTATION = "dev.sigstore.bundle.predicateType";
const BUNDLE_TYPE = "application/vnd.dev.sigstore.bundle";
export type SignatureStatus = typeof SIGNATURE_STATUSES[number];

/** Issuer of GitHub Actions' OIDC tokens, the most common keyless signer */
export const GITHUB_ISSUER = "https://token.actions.githubusercontent.com";

const CACHE_VOLUME = "kontama-cosign-cache";
const COSIGN_TIMEOUT = 3 * 60_000;
const REGISTRY_TIMEOUT = 15_000;
const FIRST_SCHEDULE_CHECK = 6 * 60_000;
const SCHEDULE_CHECK = 60 * 60_000;
const DAY = 24 * 3600_000;
const MAX_RULES = 100;

const MANIFEST_TYPES = [
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

export interface SignatureSettings {
    enabled: boolean;
    /** Check the images of a stack after it was updated */
    afterUpdate: boolean;
    /** Cosign image to run */
    image: string;
}

/** Whom to trust for which images */
export interface SignatureRule {
    id: string;
    /** Images it applies to: registry/repository with * for anything, e.g. ghcr.io/myorg/* */
    pattern: string;
    kind: "keyless" | "key";
    /** keyless: regular expression for the certificate identity (e.g. the workflow URL) */
    identity: string;
    /** keyless: the OIDC issuer, e.g. GitHub Actions */
    issuer: string;
    /** key: PEM public key */
    publicKey: string;
    /**
     * key, optional: check the build provenance keyless with this identity
     * and issuer (projects that sign with their own key often attest with
     * GitHub's keyless signing); "" leaves it unchecked
     */
    provIdentity?: string;
    provIssuer?: string;
    /**
     * keyless, optional: a verified build provenance alone doesn't do, the
     * image must be signed (for projects that sign their releases only)
     */
    requireSignature?: boolean;
    /** Optional name to show */
    note: string;
}

export interface ImageSignature {
    imageId: string;
    ref: string;
    /** repo@sha256:... checked, "" for local images */
    digest: string;
    status: SignatureStatus;
    signer: string;
    issuer: string;
    /** Pattern of the rule that applied, "" when none */
    rule: string;
    /** sig or bundle, "" when unsigned */
    format: string;
    message: string;
    checkedAt: string;
    /** Build provenance, null when none was found */
    provenance: ImageProvenance | null;
    /**
     * Not signed, but the build provenance is verified with the signer of a
     * keyless rule that doesn't require a signature: that proves where the
     * image was built as firmly as a keyless signature from the same CI would.
     * Never for key rules: their key stays out of CI, and a provenance from a
     * taken-over CI must not stand in for it.
     */
    attested: boolean;
}

/** Who built an image, from an SLSA provenance attestation */
export interface ImageProvenance {
    status: ProvenanceStatus;
    /** Source repository URL, e.g. https://github.com/owner/repo */
    repository: string;
    /** Workflow file, e.g. .github/workflows/release.yml */
    workflow: string;
    /** Git ref, e.g. refs/tags/v1.6.0 */
    ref: string;
    commit: string;
    /** Link to the build run */
    runUrl: string;
    /** Builder ID */
    builder: string;
    /** Why, for invalid and error */
    message: string;
}

export interface SignatureCheckStatus {
    settings: SignatureSettings;
    rules: SignatureRule[];
    queued: string[];
    checking: string | null;
    lastRun: string | null;
}

/**
 * The signature settings of this host
 * @returns Settings, with defaults
 */
export async function signatureSettings(): Promise<SignatureSettings> {
    const [ enabled, afterUpdate, image ] = await Promise.all([
        Settings.get("sigCheck"),
        Settings.get("sigCheckAfterUpdate"),
        Settings.get("sigCheckImage"),
    ]);
    return {
        enabled: enabled === true,
        afterUpdate: afterUpdate !== false,
        image: typeof image === "string" && validCosignImage(image) ? image : DEFAULT_COSIGN_IMAGE,
    };
}

/**
 * Whether a cosign image reference may be used
 * @param image e.g. ghcr.io/sigstore/cosign/cosign:v2.4.1
 * @returns Whether it looks like an image reference (and not an option)
 */
export function validCosignImage(image: string): boolean {
    return image.length <= 200 && /^[a-z0-9][a-z0-9._/:@-]*$/.test(image);
}

/**
 * Check and save one setting
 * @param key enabled, afterUpdate or image
 * @param value New value
 */
export async function setSignatureSetting(key: unknown, value: unknown) {
    const keys: Record<string, [ string, (v: unknown) => boolean ]> = {
        enabled: [ "sigCheck", v => typeof v === "boolean" ],
        afterUpdate: [ "sigCheckAfterUpdate", v => typeof v === "boolean" ],
        image: [ "sigCheckImage", v => typeof v === "string" && validCosignImage(v.trim()) ],
    };
    if (typeof key !== "string" || !Object.hasOwn(keys, key) || !keys[key][1](value)) {
        throw new ValidationError(key === "image" ? "scanInvalidImage" : "Invalid setting");
    }
    await Settings.set(keys[key][0], typeof value === "string" ? value.trim() : value as boolean, "general");
}

/**
 * A rule's image pattern in full: Docker Hub names get their registry and
 * library/ like image references do
 * @param pattern As typed, e.g. nginx, myorg/*, ghcr.io/myorg/*
 * @returns registry/repository pattern
 */
export function normalizePattern(pattern: string): string {
    const p = pattern.trim().toLowerCase().replace(/^docker\.io\//, "").replace(/^index\.docker\.io\//, "");
    const slash = p.indexOf("/");
    if (slash < 0) {
        return "docker.io/library/" + p;
    }
    const first = p.slice(0, slash);
    if (first.includes(".") || first.includes(":") || first === "localhost") {
        return p;
    }
    return "docker.io/" + p;
}

/**
 * Whether a pattern matches an image's registry/repository
 * @param pattern Normalized pattern, * matches anything (also /)
 * @param name registry/repository
 * @returns Whether it matches
 */
export function patternMatches(pattern: string, name: string): boolean {
    const re = new RegExp("^" + pattern.split("*").map(part => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
    return re.test(name);
}

/**
 * The rules of this host
 * @returns Rules, as saved
 */
export async function signatureRules(): Promise<SignatureRule[]> {
    const raw = await Settings.get("sigRules");
    let list: unknown = raw;
    if (typeof raw === "string") {
        try {
            list = JSON.parse(raw);
        } catch (e) {
            list = [];
        }
    }
    return Array.isArray(list) ? list.filter(rule => rule && typeof rule.id === "string" && typeof rule.pattern === "string") : [];
}

/**
 * The identity pattern as cosign gets it: it must match the whole
 * certificate identity, not just a part of it (cosign's own regexp search
 * is unanchored, so "alice@gmail.com" would accept "malice@gmail.com").
 * A rule that allows anything after a prefix ends in ".*".
 * @param identity The rule's pattern, with or without ^ and $
 * @returns ^(?:pattern)$
 */
export function wholeIdentity(identity: string): string {
    return `^(?:${identity.replace(/^\^/, "").replace(/(?<!\\)\$$/, "")})$`;
}

/**
 * The rule for an image: the most specific (longest) matching pattern
 * @param rules Rules
 * @param name registry/repository
 * @returns Rule, or undefined
 */
export function ruleFor(rules: SignatureRule[], name: string): SignatureRule | undefined {
    return rules
        .filter(rule => patternMatches(normalizePattern(rule.pattern), name))
        .sort((a, b) => normalizePattern(b.pattern).length - normalizePattern(a.pattern).length)[0];
}

/**
 * Check a rule as the settings page sends it
 * @param input Rule fields
 * @returns The rule to save, with an ID
 */
export function validateRule(input: unknown): SignatureRule {
    const r = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const text = (v: unknown, max: number) => typeof v === "string" && v.trim().length <= max ? v.trim() : null;
    const pattern = text(r.pattern, 200);
    if (!pattern || !/^[a-z0-9][a-z0-9.*:/_-]*$/i.test(pattern)) {
        throw new ValidationError("sigRuleBadPattern");
    }
    if (r.kind !== "keyless" && r.kind !== "key") {
        throw new ValidationError("Invalid rule");
    }
    const rule: SignatureRule = {
        id: typeof r.id === "string" && /^[a-f0-9]{8,32}$/.test(r.id) ? r.id : crypto.randomBytes(8).toString("hex"),
        pattern,
        kind: r.kind,
        identity: "",
        issuer: "",
        publicKey: "",
        note: text(r.note, 100) ?? "",
    };
    if (rule.kind === "keyless") {
        const identity = text(r.identity, 500);
        const issuer = text(r.issuer, 300);
        if (!identity) {
            throw new ValidationError("sigRuleBadIdentity");
        }
        try {
            new RegExp(identity);
        } catch (e) {
            throw new ValidationError("sigRuleBadIdentity");
        }
        if (!issuer || !/^https:\/\/[^\s]+$/.test(issuer)) {
            throw new ValidationError("sigRuleBadIssuer");
        }
        rule.identity = identity;
        rule.issuer = issuer;
        if (r.requireSignature === true) {
            rule.requireSignature = true;
        }
    } else {
        const key = typeof r.publicKey === "string" ? r.publicKey.trim() : "";
        if (key.length > 5000 || !/^-----BEGIN PUBLIC KEY-----\s[A-Za-z0-9+/=\s]+-----END PUBLIC KEY-----$/.test(key)) {
            throw new ValidationError("sigRuleBadKey");
        }
        rule.publicKey = key;
        const provIdentity = text(r.provIdentity, 500);
        if (provIdentity) {
            try {
                new RegExp(provIdentity);
            } catch (e) {
                throw new ValidationError("sigRuleBadIdentity");
            }
            const provIssuer = text(r.provIssuer, 300);
            if (!provIssuer || !/^https:\/\/[^\s]+$/.test(provIssuer)) {
                throw new ValidationError("sigRuleBadIssuer");
            }
            rule.provIdentity = provIdentity;
            rule.provIssuer = provIssuer;
        }
    }
    return rule;
}

/**
 * Add a rule, or change the one with its ID
 * @param input Rule fields
 * @returns All rules
 */
export async function saveSignatureRule(input: unknown): Promise<SignatureRule[]> {
    const rule = validateRule(input);
    const rules = await signatureRules();
    const at = rules.findIndex(r => r.id === rule.id);
    if (at >= 0) {
        rules[at] = rule;
    } else {
        if (rules.length >= MAX_RULES) {
            throw new ValidationError("Too many rules");
        }
        rules.push(rule);
    }
    await Settings.set("sigRules", JSON.stringify(rules), "general");
    await Settings.set("sigRulesChangedAt", new Date().toISOString(), "general");
    return rules;
}

/**
 * Remove a rule
 * @param id Rule ID
 * @returns All rules
 */
export async function deleteSignatureRule(id: unknown): Promise<SignatureRule[]> {
    const rules = (await signatureRules()).filter(r => r.id !== id);
    await Settings.set("sigRules", JSON.stringify(rules), "general");
    await Settings.set("sigRulesChangedAt", new Date().toISOString(), "general");
    return rules;
}

/** An image of this host as the check needs it */
interface LocalImage {
    id: string;
    /** First tag, or the ID */
    ref: string;
    /** registry/repository of the digest, "" when local */
    name: string;
    registry: string;
    repository: string;
    /** sha256:..., "" when local */
    digest: string;
}

/**
 * Read images with docker image inspect: their tags and registry digests
 * @param ids Image IDs; all images when undefined
 * @returns Images found
 */
async function inspectImages(ids?: string[]): Promise<LocalImage[]> {
    let idList = ids;
    if (!idList) {
        const res = await childProcessAsync.spawn("docker", [ "image", "ls", "-q", "--no-trunc" ], {
            encoding: "utf-8",
        });
        idList = [ ...new Set((res.stdout?.toString() ?? "").split("\n").map(s => s.trim()).filter(Boolean)) ];
    }
    if (idList.length === 0) {
        return [];
    }
    let stdout = "";
    try {
        const res = await childProcessAsync.spawn("docker", [ "image", "inspect", ...idList ], {
            encoding: "utf-8",
            maxBuffer: 64 * 1024 * 1024,
        });
        stdout = res.stdout?.toString() ?? "";
    } catch (e) {
        // Some IDs are gone: docker still prints the others
        stdout = String((e as { stdout?: unknown }).stdout ?? "");
    }
    let list: Record<string, unknown>[] = [];
    try {
        list = JSON.parse(stdout || "[]");
    } catch (e) {
        list = [];
    }
    return (Array.isArray(list) ? list : []).map((obj) => {
        const tags = Array.isArray(obj.RepoTags) ? obj.RepoTags.map(String) : [];
        const digests = Array.isArray(obj.RepoDigests) ? obj.RepoDigests.map(String) : [];
        const id = String(obj.Id ?? "");
        // The digest of the first tag's repository, else any
        const repoKey = (name: string) => {
            const parsed = parseImageRef(name);
            return `${parsed.registry}/${parsed.repository}`;
        };
        const tagRepo = tags[0] ? repoKey(tags[0]) : "";
        const repoDigest = digests.find(d => repoKey(d.split("@")[0]) === tagRepo) ?? digests[0] ?? "";
        const [ repo, digest ] = repoDigest.split("@");
        if (!repo || !digest || !/^sha256:[a-f0-9]{64}$/.test(digest)) {
            return {
                id,
                ref: tags[0] ?? id,
                name: "",
                registry: "",
                repository: "",
                digest: "",
            };
        }
        const parsed = parseImageRef(repo);
        return {
            id,
            ref: tags[0] ?? repoDigest,
            name: `${parsed.registry}/${parsed.repository}`,
            registry: parsed.registry,
            repository: parsed.repository,
            digest,
        };
    }).filter(image => image.id);
}

/** Talks to one repository of a registry, logging in once when asked */
class RepoClient {
    protected auth?: string;
    creds?: RegistryCredentials;

    constructor(readonly registry: string, readonly repository: string, protected fetchFn: typeof fetch = fetch) {
    }

    /**
     * One request; logs in when the registry asks for it
     * @param path Path after /v2/<repository>/
     * @param method HEAD or GET
     * @param accept Accept header
     * @returns Response
     */
    async request(path: string, method: "HEAD" | "GET", accept: string): Promise<Response> {
        const url = `${registryBase(this.registry)}/v2/${this.repository}/${path}`;
        const send = () => this.fetchFn(url, {
            method,
            headers: {
                Accept: accept,
                ...(this.auth ? { Authorization: this.auth } : {}),
            },
            signal: AbortSignal.timeout(REGISTRY_TIMEOUT),
        });
        let res = await send();
        if (res.status === 401 && !this.auth) {
            this.creds = await registryCredentials(this.registry);
            this.auth = await authorize(res.headers.get("www-authenticate"), `repository:${this.repository}:pull`, this.creds, this.fetchFn);
            res = await send();
            if (res.status === 401 || res.status === 403) {
                throw new RegistryLoginError(this.creds ? "the registry refused the login" : "the registry wants a login");
            }
        }
        return res;
    }

    /** @returns The token Kontama got, for cosign, or undefined */
    bearerToken(): string | undefined {
        return this.auth?.startsWith("Bearer ") ? this.auth.slice(7) : undefined;
    }
}

/** What the registry holds for a digest */
export interface FoundArtifacts {
    /** sig (cosign tag), bundle (Sigstore bundle referrer), or "" for none */
    signature: "sig" | "bundle" | "";
    /** An SLSA build provenance attestation is attached */
    provenance: boolean;
}

/**
 * The referrers of a digest: from the OCI referrers API, or, where the
 * registry has none (GHCR answers 404), from the fallback tag sha256-<hex>,
 * an index that lists them the same way
 * @param client Client for the image's repository
 * @param digest sha256:...
 * @returns Referrer descriptors
 */
async function referrersOf(client: RepoClient, digest: string): Promise<{ artifactType?: string; digest?: string; annotations?: Record<string, string> }[]> {
    const index = "application/vnd.oci.image.index.v1+json";
    let res = await client.request(`referrers/${digest}`, "GET", index);
    if (!res.ok) {
        res = await client.request(`manifests/${digest.replace(":", "-")}`, "GET", index);
        if (!res.ok) {
            return [];
        }
    }
    try {
        const body = await res.json() as { manifests?: unknown };
        return Array.isArray(body.manifests) ? body.manifests : [];
    } catch (e) {
        return [];
    }
}

/**
 * What a bundle referrer holds, by its predicate type
 * @param type Predicate type annotation
 * @returns signature, provenance, or other (an SBOM or another attestation)
 */
export function bundleKind(type: string | undefined): "signature" | "provenance" | "other" {
    if (!type || type.startsWith("https://sigstore.dev/cosign/sign")) {
        // cosign's own signatures; older bundles carry no annotation
        return "signature";
    }
    return /slsa\.dev\/provenance/.test(type) ? "provenance" : "other";
}

/**
 * Whether the registry holds a signature and a build provenance for a digest
 * @param client Client for the image's repository
 * @param digest sha256:...
 * @returns What was found
 */
export async function findArtifacts(client: RepoClient, digest: string): Promise<FoundArtifacts> {
    const found: FoundArtifacts = {
        signature: "",
        provenance: false,
    };
    const tag = digest.replace(":", "-") + ".sig";
    const res = await client.request(`manifests/${tag}`, "HEAD", MANIFEST_TYPES);
    if (res.status === 429) {
        throw new Error("the registry's rate limit was reached; try again later (a registry login raises the limit)");
    }
    if (res.ok) {
        found.signature = "sig";
    } else if (res.status !== 404) {
        throw new Error(`the registry answered ${res.status}`);
    }
    for (const ref of await referrersOf(client, digest)) {
        if (!String(ref.artifactType ?? "").startsWith(BUNDLE_TYPE)) {
            continue;
        }
        const kind = bundleKind(ref.annotations?.[PREDICATE_ANNOTATION]);
        if (kind === "signature" && !found.signature) {
            found.signature = "bundle";
        } else if (kind === "provenance") {
            found.provenance = true;
        }
    }
    return found;
}

/** Fulcio's certificate extensions for the OIDC issuer: v2 (DER string), v1 (raw) */
const ISSUER_V2_OID = Buffer.from([ 0x06, 0x0a, 0x2b, 0x06, 0x01, 0x04, 0x01, 0x83, 0xbf, 0x30, 0x01, 0x08 ]);
const ISSUER_V1_OID = Buffer.from([ 0x06, 0x0a, 0x2b, 0x06, 0x01, 0x04, 0x01, 0x83, 0xbf, 0x30, 0x01, 0x01 ]);

/**
 * Read a DER length
 * @param der Bytes
 * @param at Offset of the length
 * @returns Length and the offset of the content
 */
function derLength(der: Buffer, at: number): { length: number; start: number } {
    const first = der[at];
    if (first < 0x80) {
        return { length: first,
            start: at + 1 };
    }
    const count = first & 0x7f;
    let length = 0;
    for (let i = 1; i <= count; i++) {
        length = length * 256 + der[at + i];
    }
    return { length,
        start: at + 1 + count };
}

/**
 * The value of a Fulcio extension: after the OID, an optional critical
 * flag, then an OCTET STRING
 * @param der The certificate
 * @param oid The extension's OID, DER encoded
 * @returns The bytes inside the OCTET STRING, or undefined
 */
function extensionValue(der: Buffer, oid: Buffer): Buffer | undefined {
    const at = der.indexOf(oid);
    if (at < 0) {
        return undefined;
    }
    let pos = at + oid.length;
    if (der[pos] === 0x01) {
        pos += 3;
    }
    if (der[pos] !== 0x04) {
        return undefined;
    }
    const { length, start } = derLength(der, pos + 1);
    return der.subarray(start, start + length);
}

/**
 * Signer and issuer from a Fulcio (keyless) certificate
 * @param der The certificate, DER
 * @returns Signer (its URI or e-mail) and OIDC issuer, "" where missing
 */
export function certificateIdentity(der: Buffer): { signer: string; issuer: string } {
    let signer = "";
    try {
        const alt = new crypto.X509Certificate(der).subjectAltName ?? "";
        signer = /(?:URI|email):([^,]+)/.exec(alt)?.[1]?.trim() ?? "";
    } catch (e) {
        return { signer: "",
            issuer: "" };
    }
    let issuer = "";
    const v2 = extensionValue(der, ISSUER_V2_OID);
    if (v2 && v2[0] === 0x0c) {
        const { length, start } = derLength(v2, 1);
        issuer = v2.subarray(start, start + length).toString("utf-8");
    } else {
        issuer = extensionValue(der, ISSUER_V1_OID)?.toString("utf-8") ?? "";
    }
    return { signer,
        issuer };
}

/** What a Sigstore bundle in the registry says about itself */
export interface BundleInfo {
    /** From its certificate (keyless), "" when signed with a key */
    signer: string;
    issuer: string;
    /** Signed with a key: no certificate, a public key hint */
    keyed: boolean;
    /** The in-toto statement of an attestation, {} for others */
    statement: Record<string, unknown>;
}

/**
 * Read an image's bundles of one kind from the registry: cosign 3 prints no
 * certificate details, and only the bundle tells keyless from key signing
 * @param client Client for the image's repository
 * @param digest sha256:...
 * @param kind signature or provenance
 * @returns The bundles that could be read
 */
export async function readBundles(client: RepoClient, digest: string, kind: "signature" | "provenance"): Promise<BundleInfo[]> {
    const found: BundleInfo[] = [];
    for (const ref of await referrersOf(client, digest)) {
        if (!String(ref.artifactType ?? "").startsWith(BUNDLE_TYPE) || bundleKind(ref.annotations?.[PREDICATE_ANNOTATION]) !== kind || !ref.digest) {
            continue;
        }
        try {
            const manifest = await (await client.request(`manifests/${ref.digest}`, "GET", "application/vnd.oci.image.manifest.v1+json")).json() as { layers?: { digest?: string }[] };
            const layer = manifest.layers?.[0]?.digest;
            if (!layer) {
                continue;
            }
            const res = await client.request(`blobs/${layer}`, "GET", "*/*");
            if (!res.ok) {
                log.warn("signatures", `Bundle ${ref.digest} of ${digest}: the registry answered ${res.status} for its blob`);
                continue;
            }
            const bundle = await res.json() as {
                verificationMaterial?: { certificate?: { rawBytes?: string }; x509CertificateChain?: { certificates?: { rawBytes?: string }[] }; publicKey?: unknown };
                dsseEnvelope?: { payload?: string };
            };
            const material = bundle.verificationMaterial;
            const raw = material?.certificate?.rawBytes ?? material?.x509CertificateChain?.certificates?.[0]?.rawBytes;
            const identity = raw ? certificateIdentity(Buffer.from(raw, "base64")) : { signer: "",
                issuer: "" };
            let statement: Record<string, unknown> = {};
            try {
                statement = bundle.dsseEnvelope?.payload ? JSON.parse(Buffer.from(bundle.dsseEnvelope.payload, "base64").toString("utf-8")) : {};
            } catch (e) {
                // Not an in-toto statement
            }
            found.push({ ...identity,
                keyed: !raw && !!material?.publicKey,
                statement });
        } catch (e) {
            log.warn("signatures", `Bundle ${ref.digest} of ${digest} couldn't be read: ${e instanceof Error ? e.message : e}`);
        }
    }
    return found;
}

/**
 * Signer and issuer of an image's Sigstore bundle signature
 * @param client Client for the image's repository
 * @param digest sha256:...
 * @returns Signer and issuer, "" where not found; keyOnly when every
 * signature bundle that could be read was signed with a key (no certificate)
 */
export async function bundleIdentity(client: RepoClient, digest: string): Promise<{ signer: string; issuer: string; keyOnly: boolean }> {
    const bundles = await readBundles(client, digest, "signature");
    const keyless = bundles.find(b => b.signer);
    return {
        signer: keyless?.signer ?? "",
        issuer: keyless?.issuer ?? "",
        keyOnly: !keyless && bundles.some(b => b.keyed),
    };
}

/** Why a keyless rule can't pass when the signatures were made with a key */
export const KEY_SIGNED_MESSAGE = "the image's signatures were made with a key, but the trust rule expects a keyless signature (cosign only matched another attestation, such as the build provenance)";

/**
 * The major version of a cosign image, from its tag
 * @param image e.g. ghcr.io/sigstore/cosign/cosign:v3.0.4
 * @returns 3, or 0 when the tag doesn't say
 */
function cosignMajor(image: string): number {
    return Number(/:v?(\d+)\.\d+/.exec(image)?.[1] ?? 0);
}

/**
 * Let cosign verify an image's signature, or its build provenance, against a rule
 * @param cosignImage Cosign image to run
 * @param rule The rule
 * @param image The image
 * @param client Its repository client, for the registry login
 * @param mode signature: cosign verify; provenance: cosign verify-attestation
 * @param format For a signature: sig (old format) or bundle
 * @returns Signer and issuer (or the attestation's statement) when verified;
 *          otherwise invalid or error with cosign's reason
 */
async function runCosign(cosignImage: string, rule: SignatureRule, image: LocalImage, client: RepoClient, mode: "signature" | "provenance" = "signature", format = "sig"):
    Promise<{ status: "verified" | "invalid" | "error"; signer: string; issuer: string; message: string; statement?: Record<string, unknown> }> {
    const base = registryBase(image.registry);
    const local = base.startsWith("http://");
    const ref = `${image.registry === "docker.io" ? "index.docker.io" : image.registry}/${image.repository}@${image.digest}`;
    const args = [
        "--user", "0:0",
        ...(local ? [ "--network", "host" ] : []),
        "-v", `${CACHE_VOLUME}:/cache`,
        "-e", "TUF_ROOT=/cache/tuf",
        ...(rule.kind === "key" ? [ "-e", `COSIGN_PUBLIC_KEY=${rule.publicKey}` ] : []),
        cosignImage,
        ...(mode === "provenance" ? [ "verify-attestation", "--type", "slsaprovenance1" ] : [ "verify" ]),
        "--output", "json",
        ...(local ? [ "--allow-http-registry" ] : []),
    ];
    // cosign 3 reads Sigstore bundles by default; say which format to look
    // for, so old .sig signatures are found too. cosign 2 only knows .sig.
    if (cosignMajor(cosignImage) >= 3) {
        args.push(`--new-bundle-format=${mode === "provenance" || format === "bundle"}`);
    }
    // The login Kontama used for the registry, if any
    const token = client.bearerToken();
    if (client.creds && token) {
        args.push("--registry-token", token);
    } else if (client.creds) {
        args.push("--registry-username", client.creds.username, "--registry-password", client.creds.password);
    }
    if (rule.kind === "keyless") {
        args.push("--certificate-identity-regexp", wholeIdentity(rule.identity), "--certificate-oidc-issuer", rule.issuer);
    } else {
        args.push("--key", "env://COSIGN_PUBLIC_KEY");
    }
    args.push(ref);
    try {
        const res = await runToolContainer(args, {
            encoding: "utf-8",
            maxBuffer: 16 * 1024 * 1024,
            timeout: COSIGN_TIMEOUT,
        });
        const out = res.stdout?.toString() ?? "";
        let signer = rule.kind === "key" ? "key" : "";
        let issuer = "";
        if (mode === "provenance") {
            return {
                status: "verified",
                signer,
                issuer,
                message: "",
                statement: attestationStatement(out),
            };
        }
        try {
            const list = JSON.parse(out.trim().split("\n").find(line => line.trim().startsWith("[")) ?? "[]") as { optional?: Record<string, unknown> }[];
            const first = list[0]?.optional ?? {};
            signer = String(first.Subject ?? first.subject ?? signer);
            issuer = String(first.Issuer ?? first.issuer ?? "");
        } catch (e) {
            // cosign verified, the details are just missing
        }
        return {
            status: "verified",
            signer,
            issuer,
            message: "",
        };
    } catch (e) {
        const err = e as { stderr?: unknown; message?: unknown; killed?: boolean };
        const text = String(err.stderr ?? "").trim() || String(err.message ?? e);
        const message = withCertificateHint(cosignError(text));
        const invalid = /no matching (signatures|attestations)|none of the expected identities|expected identity not found|invalid signature|signature mismatch|failed to verify signature/i.test(text);
        return {
            status: invalid ? "invalid" : "error",
            signer: "",
            issuer: "",
            message: err.killed ? "cosign took too long" : message,
        };
    }
}

/**
 * The useful line of cosign's (or docker's) error output
 * @param text stderr
 * @returns Short message
 */
function cosignError(text: string): string {
    const lines = text.split("\n").map(line => line.trim()).filter(Boolean);
    const line = [ ...lines ].reverse().find(l => /^Error:/i.test(l)) ?? lines[lines.length - 1] ?? "cosign failed";
    return line.replace(/^Error:\s*/i, "").replace(/^main\.go:\d+: error during command execution:\s*/, "").slice(0, 500);
}

/**
 * The in-toto statement cosign verify-attestation printed: one JSON object
 * per line, its payload the base64 of the statement
 * @param out stdout
 * @returns Statement, or {} when unreadable
 */
function attestationStatement(out: string): Record<string, unknown> {
    for (const line of out.split("\n")) {
        try {
            const obj = JSON.parse(line) as { payload?: string; dsseEnvelope?: { payload?: string } };
            const payload = obj.payload ?? obj.dsseEnvelope?.payload;
            if (payload) {
                return JSON.parse(Buffer.from(payload, "base64").toString("utf-8"));
            }
        } catch (e) {
            // Not this line
        }
    }
    return {};
}

/**
 * Who built the image, from an SLSA v1 provenance statement
 * @param statement in-toto statement
 * @returns Repository, workflow, ref, commit, run and builder ("" where missing)
 */
export function provenanceDetails(statement: Record<string, unknown>): Omit<ImageProvenance, "status" | "message"> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const p = (statement.predicate ?? {}) as any;
    const workflow = p.buildDefinition?.externalParameters?.workflow ?? {};
    const source = Array.isArray(p.buildDefinition?.resolvedDependencies) ? p.buildDefinition.resolvedDependencies[0] ?? {} : {};
    const str = (v: unknown) => typeof v === "string" ? v : "";
    return {
        repository: str(workflow.repository) || str(source.uri).replace(/^git\+/, "").replace(/@.*$/, ""),
        workflow: str(workflow.path),
        ref: str(workflow.ref),
        commit: str(source.digest?.gitCommit),
        runUrl: str(p.runDetails?.metadata?.invocationId),
        builder: str(p.runDetails?.builder?.id),
    };
}

/**
 * A row as the frontend gets it
 * @param row Row of image_signature
 * @returns Signature
 */
function signatureOf(row: Record<string, unknown>): ImageSignature {
    return {
        imageId: String(row.image_id),
        ref: String(row.image_ref ?? ""),
        digest: String(row.digest ?? ""),
        status: (SIGNATURE_STATUSES as readonly string[]).includes(String(row.status)) ? row.status as SignatureStatus : "error",
        signer: String(row.signer ?? ""),
        issuer: String(row.issuer ?? ""),
        rule: String(row.rule ?? ""),
        format: String(row.format ?? ""),
        message: String(row.message ?? ""),
        checkedAt: String(row.checked_at ?? ""),
        provenance: provenanceOf(row),
        attested: false,
    };
}

/**
 * Whether an unsigned image counts as attested under the rules as they are now
 * (see ImageSignature.attested)
 * @param sig Signature
 * @param rules Trust rules
 * @returns The signature, attested set
 */
function withAttested(sig: ImageSignature, rules: SignatureRule[]): ImageSignature {
    const rule = sig.rule ? rules.find(r => normalizePattern(r.pattern) === normalizePattern(sig.rule)) : undefined;
    sig.attested = sig.status === "unsigned" && rule?.kind === "keyless" && !rule.requireSignature && sig.provenance?.status === "verified";
    return sig;
}

/**
 * The provenance part of a row
 * @param row Row of image_signature
 * @returns Provenance, or null when none was found
 */
function provenanceOf(row: Record<string, unknown>): ImageProvenance | null {
    const status = String(row.provenance_status ?? "");
    if (!(PROVENANCE_STATUSES as readonly string[]).includes(status)) {
        return null;
    }
    let details: Partial<ImageProvenance> = {};
    try {
        details = JSON.parse(String(row.provenance || "{}"));
    } catch (e) {
        // Only the state then
    }
    const str = (v: unknown) => typeof v === "string" ? v : "";
    return {
        status: status as ProvenanceStatus,
        repository: str(details.repository),
        workflow: str(details.workflow),
        ref: str(details.ref),
        commit: str(details.commit),
        runUrl: str(details.runUrl),
        builder: str(details.builder),
        message: String(row.provenance_message ?? ""),
    };
}

/** The signature check queue and its daily run, for this host */
export class SignatureChecker {
    static instance: SignatureChecker;

    protected queue: string[] = [];
    protected checking: string | null = null;
    protected running: Promise<void> | null = null;
    protected timer: NodeJS.Timeout | null = null;

    constructor(protected server: KontamaServer) {
        SignatureChecker.instance = this;
    }

    /** Check daily, the first time soon after start */
    start() {
        this.timer = setTimeout(() => this.scheduleTick(), FIRST_SCHEDULE_CHECK);
    }

    /** Check all images once a day while the check is on */
    protected async scheduleTick() {
        try {
            if ((await signatureSettings()).enabled) {
                const last = Date.parse(String(await Settings.get("sigCheckLastRun") ?? "")) || 0;
                if (Date.now() - last >= DAY) {
                    await this.checkAll();
                }
            }
        } catch (e) {
            log.warn("signatures", "Scheduled check: " + (e instanceof Error ? e.message : e));
        }
        this.timer = setTimeout(() => this.scheduleTick(), SCHEDULE_CHECK);
    }

    /** @returns Settings, rules and the queue */
    async status(): Promise<SignatureCheckStatus> {
        const lastRun = await Settings.get("sigCheckLastRun");
        return {
            settings: await signatureSettings(),
            rules: await signatureRules(),
            queued: [ ...this.queue ],
            checking: this.checking,
            lastRun: typeof lastRun === "string" ? lastRun : null,
        };
    }

    /**
     * Whether the check is on, or throw
     * @throws ValidationError when it is off
     */
    protected async requireEnabled() {
        if (!(await signatureSettings()).enabled) {
            throw new ValidationError("sigCheckOff");
        }
    }

    /**
     * Queue images to check
     * @param ids Image IDs
     * @returns How many were queued
     */
    async checkImages(ids: string[]): Promise<number> {
        await this.requireEnabled();
        let added = 0;
        for (const id of ids) {
            if (/^sha256:[A-Za-z0-9]+$/.test(id) && !this.queue.includes(id) && this.checking !== id) {
                this.queue.push(id);
                added++;
            }
        }
        this.process();
        return added;
    }

    /**
     * Queue all images, and drop the results of images that are gone
     * @returns How many were queued
     */
    async checkAll(): Promise<number> {
        await this.requireEnabled();
        const res = await childProcessAsync.spawn("docker", [ "image", "ls", "-q", "--no-trunc" ], {
            encoding: "utf-8",
        });
        const ids = [ ...new Set((res.stdout?.toString() ?? "").split("\n").map(s => s.trim()).filter(Boolean)) ];
        const rows = await R.knex("image_signature").select("image_id");
        const gone = rows.map((row: { image_id: string }) => row.image_id).filter((id: string) => !ids.includes(id));
        if (gone.length > 0) {
            await R.knex("image_signature").whereIn("image_id", gone).delete();
        }
        await Settings.set("sigCheckLastRun", new Date().toISOString(), "general");
        return this.checkImages(ids);
    }

    /**
     * After a stack was updated: check its images, if the settings say so
     * @param name Stack name
     */
    async afterUpdate(name: string) {
        const settings = await signatureSettings();
        if (!settings.enabled || !settings.afterUpdate) {
            return;
        }
        const stack = await Stack.getStack(this.server, name);
        const refs = new Set((await stackImages(stack)).map(item => normalizeRef(item.image)));
        const images = await inspectImages();
        const ids = images.filter(image => image.ref && refs.has(normalizeRef(image.ref))).map(image => image.id);
        await this.checkImages(ids);
    }

    /** Work through the queue, one image at a time */
    protected process() {
        if (this.running) {
            return;
        }
        this.running = (async () => {
            for (let id = this.queue.shift(); id; id = this.queue.shift()) {
                this.checking = id;
                try {
                    await this.checkOne(id);
                } catch (e) {
                    log.warn("signatures", `Check of ${id} failed: ${e instanceof Error ? e.message : e}`);
                }
            }
            this.checking = null;
        })().finally(() => {
            this.running = null;
        });
    }

    /**
     * Check one image and store the result
     * @param id Image ID
     */
    protected async checkOne(id: string) {
        const [ image ] = await inspectImages([ id ]);
        if (!image) {
            await R.knex("image_signature").where("image_id", id).delete();
            return;
        }
        const row = {
            image_id: image.id,
            image_ref: image.ref,
            digest: image.digest ? `${image.name}@${image.digest}` : "",
            status: "local" as SignatureStatus,
            signer: "",
            issuer: "",
            rule: "",
            format: "",
            message: "",
            checked_at: new Date().toISOString(),
            provenance_status: "",
            provenance: "",
            provenance_message: "",
        };
        if (image.digest) {
            const rule = ruleFor(await signatureRules(), image.name);
            row.rule = rule?.pattern ?? "";
            const client = new RepoClient(image.registry, image.repository);
            try {
                const found = await findArtifacts(client, image.digest);
                const cosignImage = (await signatureSettings()).image;
                row.format = found.signature;
                if (!row.format) {
                    row.status = "unsigned";
                } else if (!rule) {
                    row.status = "signed";
                } else {
                    const result = await runCosign(cosignImage, rule, image, client, "signature", row.format);
                    row.status = result.status;
                    row.signer = result.signer;
                    row.issuer = result.issuer;
                    row.message = result.message;
                    if (result.status === "verified" && rule.kind === "keyless" && !row.signer) {
                        // cosign 3 prints no certificate details for bundles,
                        // and its keyless verify also accepts an attestation
                        // bundle (a build provenance) as a signature: only a
                        // signature bundle with a certificate counts
                        const identity = row.format === "bundle" ? await bundleIdentity(client, image.digest).catch((e) => {
                            log.warn("signatures", `${image.ref}: signature bundles couldn't be read: ${e instanceof Error ? e.message : e}`);
                            return null;
                        }) : null;
                        if (identity && !identity.signer && !identity.keyOnly) {
                            log.warn("signatures", `${image.ref}: no signature bundle with a certificate or a key could be read`);
                        }
                        if (identity?.keyOnly) {
                            row.status = "invalid";
                            row.signer = "";
                            row.issuer = "";
                            row.message = KEY_SIGNED_MESSAGE;
                        } else {
                            row.signer = identity?.signer ?? "";
                            row.issuer = identity?.issuer || rule.issuer;
                        }
                    }
                }
                if (found.provenance && !rule) {
                    row.provenance_status = "present";
                }
                // A key rule can name a keyless signer for the provenance
                const provRule: SignatureRule | undefined = rule?.kind === "key" && rule.provIdentity
                    ? { ...rule,
                        kind: "keyless",
                        identity: rule.provIdentity,
                        issuer: rule.provIssuer ?? GITHUB_ISSUER }
                    : rule;
                if (found.provenance && provRule) {
                    // A provenance signed the other way than the rule says
                    // (keyless under a key rule, as GitHub's attestations
                    // are) can't be checked with this rule: show what it
                    // says, marked as not checked
                    const bundles = await readBundles(client, image.digest, "provenance").catch(() => []);
                    const other = bundles.length > 0 && bundles.every(b => provRule.kind === "key" ? !b.keyed && b.signer : b.keyed) ? bundles[0] : null;
                    if (other) {
                        row.provenance_status = "unchecked";
                        row.provenance_message = provRule.kind === "key"
                            ? `signed keyless by ${other.signer}${other.issuer ? " (" + other.issuer + ")" : ""}; the trust rule only holds a key, so it can't check this attestation (a keyless signer for the provenance can be added to the rule)`
                            : "signed with a key; the trust rule expects a keyless signature, so it can't check this attestation";
                        row.provenance = JSON.stringify(provenanceDetails(other.statement));
                    }
                }
                if (found.provenance && provRule && !row.provenance_status) {
                    const result = await runCosign(cosignImage, provRule, image, client, "provenance");
                    row.provenance_status = result.status;
                    row.provenance_message = result.message;
                    if (result.statement) {
                        row.provenance = JSON.stringify(provenanceDetails(result.statement));
                    }
                }
            } catch (e) {
                row.status = "error";
                row.message = registryError(e);
            }
        }
        await R.knex("image_signature").insert(row).onConflict("image_id").merge();
        log.info("signatures", `${image.ref}: ${row.status}${row.message ? " (" + row.message + ")" : ""}`);
    }

    /**
     * Whether an image passes its trust rule, for enforcement: a stored check
     * is used when it was made under the same rules, otherwise (and after a
     * failed or erroneous check) the image is checked now
     * @param id Image ID
     * @returns The rule that applies ("" when none), whether it passes, and
     * the check's status and message
     */
    async trustVerdict(id: string): Promise<{ rule: string; ok: boolean; status: SignatureStatus | ""; message: string }> {
        const [ image ] = await inspectImages([ id ]);
        if (!image) {
            throw new Error("image not found");
        }
        const name = image.name || parseImageRef(image.ref).registry + "/" + parseImageRef(image.ref).repository;
        const rule = ruleFor(await signatureRules(), name);
        if (!rule) {
            return { rule: "",
                ok: true,
                status: "",
                message: "" };
        }
        if (!image.digest) {
            // Built here or loaded from a file: nothing in a registry to check
            return { rule: rule.pattern,
                ok: false,
                status: "local",
                message: "" };
        }
        let sig = await this.imageSignature(id);
        const rulesChanged = String(await Settings.get("sigRulesChangedAt") ?? "");
        const passed = sig && (sig.status === "verified" || sig.attested);
        if (!sig || !passed || normalizePattern(sig.rule) !== normalizePattern(rule.pattern) || (rulesChanged && sig.checkedAt < rulesChanged)) {
            await this.checkOne(id);
            sig = await this.imageSignature(id);
        }
        return {
            rule: rule.pattern,
            ok: !!sig && (sig.status === "verified" || sig.attested),
            status: sig?.status ?? "error",
            message: sig?.message ?? "",
        };
    }

    /** @returns The latest check of each image, by image ID */
    async summaries(): Promise<Map<string, ImageSignature>> {
        const rows = await R.knex("image_signature").select();
        const rules = await signatureRules();
        return new Map(rows.map((row: Record<string, unknown>) => [ String(row.image_id), withAttested(signatureOf(row), rules) ]));
    }

    /**
     * The latest check of one image
     * @param id Image ID
     * @returns Signature, or null when not checked
     */
    async imageSignature(id: string): Promise<ImageSignature | null> {
        const row = await R.knex("image_signature").where("image_id", id).first();
        return row ? withAttested(signatureOf(row), await signatureRules()) : null;
    }
}

/**
 * Why asking the registry failed
 * @param e Error
 * @returns Message
 */
function registryError(e: unknown): string {
    if (e instanceof RegistryLoginError) {
        return e.message;
    }
    const err = e as { name?: string; message?: string; cause?: { code?: string; message?: string } };
    if (err.name === "TimeoutError") {
        return "the registry did not answer";
    }
    return withCertificateHint((err.cause?.code ?? err.cause?.message ?? err.message ?? String(e)).slice(0, 300));
}

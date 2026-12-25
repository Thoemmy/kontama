/*
 * Tool containers (Trivy, cosign) and extra CA certificates.
 *
 * Behind a proxy that inspects HTTPS, connections are signed with the
 * company's own root certificate. Node trusts it once NODE_EXTRA_CA_CERTS
 * names its PEM file (Node reads that itself at start). The tool containers
 * are siblings on the host, though, and don't see Kontama's files, so for
 * them Kontama writes a bundle (the system's certificates plus the extra
 * ones) to the data folder, creates the container, copies the bundle in with
 * docker cp and points SSL_CERT_FILE at it (read by Go programs, such as
 * Trivy and cosign). docker cp also works for images without a shell.
 */
import fs from "fs";
import path from "path";
import childProcessAsync from "promisify-child-process";
import type { PromisifySpawnOptions } from "promisify-child-process";
import { log } from "./log";
import { Settings } from "./settings";

/** Where the bundle goes inside a tool container */
export const TOOL_CA_PATH = "/kontama-ca.pem";

/** Label on every short-lived container Kontama starts for its own work, so lists of containers can leave them out */
export const TOOL_LABEL = "kontama.tool";

/** The system's certificates, in Kontama's image (Debian) */
const SYSTEM_BUNDLE = "/etc/ssl/certs/ca-certificates.crt";

export interface ExtraCaStatus {
    /** The file NODE_EXTRA_CA_CERTS names, "" when it isn't set */
    path: string;
    /** Certificates in it */
    count: number;
    /** Why it can't be used, "" when it can */
    error: string;
}

let status: ExtraCaStatus | null = null;
let bundleFile: string | null = null;
let dataDir = "";

/**
 * Note the data folder (for the bundle) and check the extra certificates once at start
 * @param dir Kontama's data folder
 */
export function initToolCa(dir: string) {
    dataDir = dir;
    extraCaStatus();
}

/**
 * Count the PEM certificates in a text
 * @param pem Text
 * @returns Number of certificates
 */
export function countCertificates(pem: string): number {
    return (pem.match(/-----BEGIN CERTIFICATE-----/g) ?? []).length;
}

/**
 * The extra CA certificates Kontama trusts, read once
 * @returns Path, count and any problem
 */
export function extraCaStatus(): ExtraCaStatus {
    if (status) {
        return status;
    }
    const file = (process.env.NODE_EXTRA_CA_CERTS ?? "").trim();
    if (!file) {
        status = { path: "",
            count: 0,
            error: "" };
        return status;
    }
    try {
        const count = countCertificates(fs.readFileSync(file, "utf-8"));
        status = { path: file,
            count,
            error: count === 0 ? "no PEM certificate in the file" : "" };
    } catch (e) {
        status = { path: file,
            count: 0,
            error: (e as NodeJS.ErrnoException).code === "ENOENT" ? "file not found" : String((e as Error).message ?? e).slice(0, 200) };
    }
    if (status.error) {
        log.warn("certificates", `NODE_EXTRA_CA_CERTS=${file}: ${status.error}`);
    } else {
        log.info("certificates", `Trusting ${status.count} extra CA certificate(s) from ${file}, also in Trivy and cosign`);
    }
    return status;
}

/**
 * The bundle for tool containers, written to the data folder on first use
 * @returns Its path, or null without extra certificates
 */
export function toolCaBundle(): string | null {
    if (bundleFile !== null) {
        return bundleFile || null;
    }
    const extra = extraCaStatus();
    bundleFile = "";
    if (!extra.path || extra.error) {
        return null;
    }
    try {
        const system = fs.existsSync(SYSTEM_BUNDLE) ? fs.readFileSync(SYSTEM_BUNDLE, "utf-8") : "";
        const file = path.resolve(dataDir || ".", "tool-ca-bundle.pem");
        fs.writeFileSync(file, `${system.trimEnd()}\n${fs.readFileSync(extra.path, "utf-8").trim()}\n`);
        bundleFile = file;
    } catch (e) {
        log.warn("certificates", `Could not write the CA bundle for Trivy and cosign: ${(e as Error).message ?? e}`);
    }
    return bundleFile || null;
}

/**
 * Run a tool container, as `docker run --rm <args>` would, with the extra
 * CA certificates when there are any
 * @param args What follows `docker run --rm`: options, image, command
 * @param options Spawn options (env, timeout, buffer, encoding)
 * @returns The run's result: stdout, stderr; rejects on a failed run
 */
export async function runToolContainer(args: string[], options: PromisifySpawnOptions) {
    const bundle = toolCaBundle();
    if (!bundle) {
        return childProcessAsync.spawn("docker", [ "run", "--rm", "--label", TOOL_LABEL, ...args ], options);
    }
    const created = await childProcessAsync.spawn("docker", [ "create", "--label", TOOL_LABEL, "-e", `SSL_CERT_FILE=${TOOL_CA_PATH}`, ...args ], {
        env: options.env,
        encoding: "utf-8",
        timeout: 60_000,
    });
    const id = String(created.stdout ?? "").trim().split("\n").pop() ?? "";
    if (!/^[0-9a-f]{12,64}$/.test(id)) {
        throw new Error(`docker create gave no container ID: ${id.slice(0, 100)}`);
    }
    try {
        await childProcessAsync.spawn("docker", [ "cp", bundle, `${id}:${TOOL_CA_PATH}` ], { encoding: "utf-8",
            timeout: 60_000 });
        return await childProcessAsync.spawn("docker", [ "start", "-a", id ], options);
    } finally {
        childProcessAsync.spawn("docker", [ "rm", "-f", id ], { encoding: "utf-8",
            timeout: 60_000 }).catch(() => {});
    }
}

/**
 * A hint for errors that come from an untrusted certificate in the chain
 * @param message Error text
 * @returns The text, with the hint when it fits
 */
export function withCertificateHint(message: string): string {
    if (!/SELF_SIGNED_CERT|UNABLE_TO_GET_ISSUER_CERT|UNABLE_TO_VERIFY_LEAF|CERT_UNTRUSTED|x509:|certificate signed by unknown authority|tls: failed to verify/i.test(message)) {
        return message;
    }
    return `${message} (a certificate in the chain isn't trusted: if a proxy inspects HTTPS, give Kontama its root certificate with NODE_EXTRA_CA_CERTS)`;
}

/**
 * Whether a list of Trivy database repositories may be used
 * @param value e.g. harbor.example.com/proxy/aquasec/trivy-db:2, several
 *              separated by commas, "" for Trivy's default
 * @returns Whether every entry looks like an OCI reference (and none like an option)
 */
export function validDbRepository(value: string): boolean {
    return value === "" || (value.length <= 500 && value.split(",").every(item => /^[a-z0-9][a-z0-9._/:@-]*$/.test(item.trim())));
}

/**
 * Trivy's options for where it downloads its databases from, as set in
 * Settings → Vulnerability scans (a mirror or a registry proxy cache)
 * @returns --db-repository and --java-db-repository, when set
 */
export async function trivyDbOptions(): Promise<string[]> {
    const [ db, javaDb ] = await Promise.all([ Settings.get("vulnScanDbRepository"), Settings.get("vulnScanJavaDbRepository") ]);
    const options: string[] = [];
    if (typeof db === "string" && db && validDbRepository(db)) {
        options.push("--db-repository", db);
    }
    if (typeof javaDb === "string" && javaDb && validDbRepository(javaDb)) {
        options.push("--java-db-repository", javaDb);
    }
    return options;
}

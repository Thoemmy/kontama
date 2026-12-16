/**
 * Hints about a compose file before it is deployed: things that work, but
 * that often cause trouble later. Only hints; nothing blocks a deploy.
 * Shared by the editor (live, as the file is typed) and the server (the
 * stack list).
 *
 * The rules read the compose file as JS, with .env values substituted. Each
 * hint has an ID (rule:service, or rule:service:detail when a service can
 * have several), which is what a user hides per stack.
 */

/** Security rules first, in the order the panel shows them */
export const SECURITY_RULES = [ "privileged", "docker_socket", "cap_add", "network_host", "pid_host", "ipc_host", "root", "no_new_privileges", "read_only", "ports" ] as const;
export const RELIABILITY_RULES = [ "latest", "restart", "healthcheck", "memory" ] as const;
export const HINT_RULES = [ ...SECURITY_RULES, ...RELIABILITY_RULES ] as const;
export type HintRule = typeof HINT_RULES[number];

/**
 * How bad a security hint is. "info" is shown but never counts toward the
 * grade: reliability hints, and a user that can't be known yet.
 */
export type HintSeverity = "critical" | "high" | "medium" | "low" | "info";
export const SEVERITIES: HintSeverity[] = [ "critical", "high", "medium", "low", "info" ];

export type HintGroup = "security" | "reliability";

export interface ComposeHint {
    /** e.g. latest:web, ports:web:8080 */
    id: string;
    rule: HintRule;
    group: HintGroup;
    severity: HintSeverity;
    service: string;
    /** The value the hint is about: an image, a port */
    value: string;
}

/** Security grade of a stack, from its worst open hint */
export type SecurityGrade = "A" | "B" | "C" | "D" | "F";

export interface HintOptions {
    /**
     * The user each image runs as when compose sets none (its USER), by
     * image reference; "" for root. An image missing here isn't on the host
     * (yet), so its user is unknown.
     */
    imageUsers?: Record<string, string>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Service = Record<string, any>;

/** compose.yaml as JS */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ComposeConfig = Record<string, any>;

/** Addresses that mean "all interfaces" */
const ANY_ADDRESS = new Set([ "", "0.0.0.0", "::", "[::]" ]);
const SOCKETS = [ "/var/run/docker.sock", "/run/docker.sock" ];
/** Capabilities that come close to full control of the host */
const CRITICAL_CAPS = new Set([ "ALL", "SYS_ADMIN" ]);
/** Capabilities that open the network, other processes, the kernel or raw devices */
const HIGH_CAPS = new Set([ "NET_ADMIN", "SYS_PTRACE", "SYS_MODULE", "SYS_RAWIO", "DAC_READ_SEARCH", "BPF", "PERFMON" ]);
/** user: values that mean root */
const ROOT_USER = /^(root|0)(:.*)?$/;

/**
 * The tag of an image reference
 * @param image e.g. nginx, nginx:1.27, ghcr.io:443/org/app:v2, app@sha256:…
 * @returns The tag, "" for none, or null when it is pinned by digest
 */
export function imageTag(image: string): string | null {
    if (image.includes("@")) {
        return null;
    }
    const name = image.slice(image.lastIndexOf("/") + 1);
    const colon = name.lastIndexOf(":");
    return colon >= 0 ? name.slice(colon + 1) : "";
}

/**
 * The host address and port of a port mapping, when it is published
 * @param entry An entry of ports: "8080:80", "127.0.0.1:8080:80/tcp", 80, or the long form
 * @returns Host address ("" when none is given) and the published port; null when it can't be read
 */
export function publishedPort(entry: unknown): { hostIp: string; published: string } | null {
    if (typeof entry === "number") {
        // Only the container port: published on a random host port
        return { hostIp: "",
            published: "" };
    }
    if (typeof entry === "string") {
        const spec = entry.replace(/\/(tcp|udp|sctp)$/i, "").trim();
        if (spec === "") {
            return null;
        }
        // An IPv6 address in brackets comes first: [::1]:8080:80
        const bracket = /^(\[[^\]]*\]):(.*)$/.exec(spec);
        if (bracket) {
            const rest = bracket[2].split(":");
            return { hostIp: bracket[1],
                published: rest.length > 1 ? rest[0] : "" };
        }
        const parts = spec.split(":");
        if (parts.length >= 3) {
            return { hostIp: parts.slice(0, parts.length - 2).join(":"),
                published: parts[parts.length - 2] };
        }
        // "8080:80" or only the container port, which publishes a random one
        return { hostIp: "",
            published: parts.length === 2 ? parts[0] : "" };
    }
    if (entry && typeof entry === "object") {
        const port = entry as { host_ip?: unknown; published?: unknown; target?: unknown };
        return { hostIp: typeof port.host_ip === "string" ? port.host_ip : "",
            published: port.published !== undefined && port.published !== null ? String(port.published) : "" };
    }
    return null;
}

/**
 * The source of a volume entry, and whether it is mounted read-only
 * @param entry "src:dst[:mode]" or the long form
 * @returns Source ("" when none) and read-only
 */
function volumeMount(entry: unknown): { source: string; readOnly: boolean } {
    if (typeof entry === "string") {
        const parts = entry.split(":");
        const mode = parts.length >= 3 ? parts[parts.length - 1] : "";
        return { source: parts[0],
            readOnly: mode.split(",").includes("ro") };
    }
    if (entry && typeof entry === "object") {
        const mount = entry as { source?: unknown; read_only?: unknown };
        return { source: typeof mount.source === "string" ? mount.source : "",
            readOnly: mount.read_only === true };
    }
    return { source: "",
        readOnly: false };
}

/**
 * A capability as Docker names it: upper case, without CAP_
 * @param value An entry of cap_add
 * @returns Name
 */
function capName(value: unknown): string {
    return String(value).trim().toUpperCase().replace(/^CAP_/, "");
}

/**
 * Whether security_opt turns on no-new-privileges
 * @param options security_opt
 * @returns On
 */
function noNewPrivileges(options: unknown): boolean {
    return Array.isArray(options) && options.some(option => /^no-new-privileges([:=]true)?$/i.test(String(option).trim()));
}

/**
 * The hints for one service
 * @param name Service name
 * @param service Its config
 * @param options Image users
 * @returns Hints, in the order of HINT_RULES
 */
function serviceHints(name: string, service: Service, options: HintOptions): ComposeHint[] {
    const hints: ComposeHint[] = [];
    const add = (rule: HintRule, severity: HintSeverity, value = "", detail = "") => hints.push({
        id: detail ? `${rule}:${name}:${detail}` : `${rule}:${name}`,
        rule,
        group: (RELIABILITY_RULES as readonly string[]).includes(rule) ? "reliability" : "security",
        severity,
        service: name,
        value,
    });
    const image = typeof service.image === "string" ? service.image.trim() : "";

    // Security

    if (service.privileged === true) {
        add("privileged", "critical");
    }

    if (Array.isArray(service.volumes)) {
        const socket = service.volumes.map(volumeMount).find((mount: { source: string }) => SOCKETS.includes(mount.source));
        if (socket) {
            // Read-only still lets it read every container's settings and secrets
            add("docker_socket", socket.readOnly ? "high" : "critical", socket.source + (socket.readOnly ? ":ro" : ""));
        }
    }

    if (Array.isArray(service.cap_add) && service.cap_add.length > 0) {
        const caps = [ ...new Set<string>(service.cap_add.map(capName)) ].filter(cap => cap !== "");
        if (caps.length > 0) {
            const severity = caps.some(cap => CRITICAL_CAPS.has(cap)) ? "critical" : caps.some(cap => HIGH_CAPS.has(cap)) ? "high" : "low";
            add("cap_add", severity, caps.join(", "));
        }
    }

    if (service.network_mode === "host") {
        add("network_host", "high");
    }
    if (service.pid === "host") {
        add("pid_host", "high");
    }
    if (service.ipc === "host") {
        add("ipc_host", "medium");
    }

    // Root: the user compose sets, else the image's own USER
    if (service.user !== undefined && service.user !== null && String(service.user).trim() !== "") {
        const user = String(service.user).trim();
        if (ROOT_USER.test(user)) {
            add("root", "medium", user);
        }
    } else if (image && options.imageUsers && image in options.imageUsers) {
        const user = options.imageUsers[image].trim();
        if (user === "" || ROOT_USER.test(user)) {
            add("root", "medium", "root");
        }
    } else {
        // Not on the host yet, or built from source: can't tell
        add("root", "info", "?");
    }

    if (!noNewPrivileges(service.security_opt)) {
        add("no_new_privileges", "low");
    }

    if (service.read_only !== true) {
        add("read_only", "low");
    }

    // Host networking ignores ports
    if (service.network_mode !== "host" && Array.isArray(service.ports)) {
        const seen = new Set<string>();
        for (const entry of service.ports) {
            const port = publishedPort(entry);
            if (port && ANY_ADDRESS.has(port.hostIp)) {
                const shown = port.published || String(entry);
                const key = shown.replace(/[^\w.-]/g, "_").slice(0, 100);
                if (!seen.has(key)) {
                    seen.add(key);
                    add("ports", "low", shown, key);
                }
            }
        }
    }

    // Reliability

    if (image) {
        const tag = imageTag(image);
        if (tag === "" || tag === "latest") {
            add("latest", "info", image);
        }
    }

    if (!service.restart && !service.deploy?.restart_policy) {
        add("restart", "info");
    }

    const health = service.healthcheck;
    const healthOff = health && (health.disable === true || (Array.isArray(health.test) && health.test[0] === "NONE"));
    if (!health && !healthOff) {
        add("healthcheck", "info");
    }

    if (!service.mem_limit && !service.deploy?.resources?.limits?.memory) {
        add("memory", "info");
    }

    return hints;
}

/**
 * The hints for a compose file
 * @param config compose.yaml as JS (with .env values substituted)
 * @param options Image users, for the root rule
 * @returns Hints, service by service
 */
export function composeHints(config: ComposeConfig | null | undefined, options: HintOptions = {}): ComposeHint[] {
    const services = config?.services;
    if (!services || typeof services !== "object") {
        return [];
    }
    return Object.entries(services as Record<string, Service>)
        .filter(([ , service ]) => service && typeof service === "object")
        .flatMap(([ name, service ]) => serviceHints(name, service, options));
}

/**
 * The images a compose file runs, for looking up their users
 * @param config compose.yaml as JS
 * @returns Image references
 */
export function composeImages(config: ComposeConfig | null | undefined): string[] {
    const services = config?.services;
    if (!services || typeof services !== "object") {
        return [];
    }
    const images = Object.values(services as Record<string, Service>)
        .map(service => typeof service?.image === "string" ? service.image.trim() : "")
        .filter(image => image !== "");
    return [ ...new Set(images) ];
}

/**
 * Open security hints by severity
 * @param hints Hints not hidden
 * @returns Count per severity (info never counts)
 */
export function severityCounts(hints: ComposeHint[]): Record<Exclude<HintSeverity, "info">, number> {
    const counts = { critical: 0,
        high: 0,
        medium: 0,
        low: 0 };
    for (const hint of hints) {
        if (hint.group === "security" && hint.severity !== "info") {
            counts[hint.severity]++;
        }
    }
    return counts;
}

/**
 * The security grade, from the worst open hint:
 * A nothing or only low, B medium, C one high or four and more medium,
 * D several high, F anything critical
 * @param hints Hints not hidden
 * @returns Grade
 */
export function securityGrade(hints: ComposeHint[]): SecurityGrade {
    const counts = severityCounts(hints);
    if (counts.critical > 0) {
        return "F";
    }
    if (counts.high >= 2) {
        return "D";
    }
    if (counts.high === 1 || counts.medium >= 4) {
        return "C";
    }
    if (counts.medium > 0) {
        return "B";
    }
    return "A";
}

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

export const HINT_RULES = [ "latest", "ports", "privileged", "docker_socket", "restart", "healthcheck", "memory" ] as const;
export type HintRule = typeof HINT_RULES[number];

export interface ComposeHint {
    /** e.g. latest:web, ports:web:8080 */
    id: string;
    rule: HintRule;
    service: string;
    /** The value the hint is about: an image, a port */
    value: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Service = Record<string, any>;

/** compose.yaml as JS */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ComposeConfig = Record<string, any>;

/** Addresses that mean "all interfaces" */
const ANY_ADDRESS = new Set([ "", "0.0.0.0", "::", "[::]" ]);
const SOCKETS = [ "/var/run/docker.sock", "/run/docker.sock" ];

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
 * The source of a volume entry
 * @param entry "src:dst[:mode]" or the long form
 * @returns Source, "" when none
 */
function volumeSource(entry: unknown): string {
    if (typeof entry === "string") {
        return entry.split(":")[0];
    }
    if (entry && typeof entry === "object" && typeof (entry as { source?: unknown }).source === "string") {
        return (entry as { source: string }).source;
    }
    return "";
}

/**
 * The hints for one service
 * @param name Service name
 * @param service Its config
 * @returns Hints, in the order of HINT_RULES
 */
function serviceHints(name: string, service: Service): ComposeHint[] {
    const hints: ComposeHint[] = [];
    const add = (rule: HintRule, value = "", detail = "") => hints.push({
        id: detail ? `${rule}:${name}:${detail}` : `${rule}:${name}`,
        rule,
        service: name,
        value,
    });

    if (typeof service.image === "string" && service.image.trim() !== "") {
        const image = service.image.trim();
        const tag = imageTag(image);
        if (tag === "" || tag === "latest") {
            add("latest", image);
        }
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
                    add("ports", shown, key);
                }
            }
        }
    }

    if (service.privileged === true) {
        add("privileged");
    }

    if (Array.isArray(service.volumes)) {
        const socket = service.volumes.map(volumeSource).find((source: string) => SOCKETS.includes(source));
        if (socket) {
            add("docker_socket", socket);
        }
    }

    if (!service.restart && !service.deploy?.restart_policy) {
        add("restart");
    }

    const health = service.healthcheck;
    const healthOff = health && (health.disable === true || (Array.isArray(health.test) && health.test[0] === "NONE"));
    if (!health && !healthOff) {
        add("healthcheck");
    }

    if (!service.mem_limit && !service.deploy?.resources?.limits?.memory) {
        add("memory");
    }

    return hints;
}

/**
 * The hints for a compose file
 * @param config compose.yaml as JS (with .env values substituted)
 * @returns Hints, service by service
 */
export function composeHints(config: ComposeConfig | null | undefined): ComposeHint[] {
    const services = config?.services;
    if (!services || typeof services !== "object") {
        return [];
    }
    return Object.entries(services as Record<string, Service>)
        .filter(([ , service ]) => service && typeof service === "object")
        .flatMap(([ name, service ]) => serviceHints(name, service));
}

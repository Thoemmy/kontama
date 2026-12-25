/**
 * Turns the output of `docker compose logs -f --timestamps --no-color`
 * (backend/stack.ts, joinCombinedTerminal) into lines with their service:
 *
 *   web-1     | 2026-12-05T10:00:00.123456789Z GET / 200
 *   ticker-1  | 2026-12-05T10:00:01.000000000Z tick
 *   web-1 exited with code 0
 *
 * The output arrives in chunks that can end mid-line, so the parser keeps
 * the unfinished end until the rest comes.
 *
 * `docker logs` of one container has the same lines without the prefix; the
 * parser then gets the container's name.
 */

export type LogLevel = "error" | "warn" | "info";

export interface LogLine {
    /** Running number, for list keys */
    id: number;
    /** Container prefix as compose prints it ("web-1"), "" for compose's own lines */
    container: string;
    /** ISO time from --timestamps, "" when the line has none */
    time: string;
    text: string;
    level: LogLevel;
}

// Escape sequences apps print for colours and cursor moves
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
const PREFIXED = /^(\S+?)\s*\|\s?(.*)$/;
const TIMESTAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d))\s?(.*)$/;
const ERROR = /\b(error|err|fatal|panic|exception|critical|crit)\b/i;
const WARN = /\b(warn|warning)\b/i;

/**
 * How serious a line reads
 * @param text Message
 * @returns Level
 */
export function levelOf(text: string): LogLevel {
    if (ERROR.test(text)) {
        return "error";
    }
    if (WARN.test(text)) {
        return "warn";
    }
    return "info";
}

/**
 * One line of output
 * @param raw Line without its line break
 * @param id Running number
 * @param only The container all lines are from, when they have no prefix
 * @returns Parsed line
 */
export function parseLine(raw: string, id: number, only = ""): LogLine {
    const line = raw.replace(ANSI, "").replace(/\r/g, "");
    const prefixed = only ? [ line, only, line ] : line.match(PREFIXED);
    if (!prefixed) {
        return {
            id,
            container: "",
            time: "",
            text: line,
            level: levelOf(line),
        };
    }
    const [ , container, rest ] = prefixed;
    const stamped = rest.match(TIMESTAMP);
    const text = stamped ? stamped[2] : rest;
    return {
        id,
        container,
        time: stamped ? stamped[1] : "",
        text,
        level: levelOf(text),
    };
}

/** Collects chunks and hands out whole lines */
export class LogParser {
    protected rest = "";
    protected nextId = 1;

    /**
     * @param only The container all lines are from, for output without prefixes
     */
    constructor(protected only = "") {
    }

    /**
     * Add a chunk of output
     * @param chunk Output as it came
     * @returns The lines it completed
     */
    feed(chunk: string): LogLine[] {
        const parts = (this.rest + chunk).split("\n");
        this.rest = parts.pop() ?? "";
        return parts
            .filter(part => part.replace(/\r/g, "").trim() !== "")
            .map(part => parseLine(part, this.nextId++, this.only));
    }

    /** Forget an unfinished line */
    reset() {
        this.rest = "";
    }
}

/**
 * The service a container prefix belongs to
 * @param container Prefix, e.g. "web-1", or a container_name
 * @param services Services of the stack: name and container_name
 * @returns Service name; the prefix itself when none matches
 */
export function serviceOf(container: string, services: { name: string; containerName?: string }[]): string {
    if (container === "") {
        return "";
    }
    const exact = services.find(service => service.name === container || service.containerName === container);
    if (exact) {
        return exact.name;
    }
    const base = container.replace(/-\d+$/, "");
    return services.find(service => service.name === base)?.name ?? base;
}

/**
 * A time as the log list shows it: the time of day, local
 * @param iso ISO time
 * @param locale Locale
 * @returns e.g. "20:41:02"
 */
export function shortTime(iso: string, locale?: string): string {
    if (!iso) {
        return "";
    }
    const date = new Date(iso);
    if (isNaN(date.getTime())) {
        return "";
    }
    return date.toLocaleTimeString(locale, {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
    });
}

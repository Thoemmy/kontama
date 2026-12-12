/**
 * App templates from a catalog in the Portainer template format (version 2
 * or 3), e.g. https://github.com/lissy93/portainer-templates.
 *
 * Compose templates (type 3) point to a compose file in a GitHub repository;
 * container templates (type 1) describe one container, which becomes a
 * compose file here. Swarm templates (type 2) and Windows ones are left out.
 * Variables the template asks for go to the stack's .env. The catalog is
 * kept for a few hours and on disk, so the page opens without waiting and
 * still works when the catalog can't be reached.
 */
import fsAsync from "fs/promises";
import path from "path";
import yaml from "yaml";
import { KontamaServer } from "./kontama-server";
import { Settings } from "./settings";
import { ValidationError } from "./util-server";
import { log } from "./log";

export const DEFAULT_CATALOG = "https://raw.githubusercontent.com/Lissy93/portainer-templates/main/templates.json";
const CATALOG_TTL = 6 * 60 * 60 * 1000;
const MAX_CATALOG_BYTES = 20 * 1024 * 1024;
const MAX_STACKFILE_BYTES = 1024 * 1024;
const TIMEOUT = 20 * 1000;

/** The four groups the page filters by; everything else is "other" */
export type TemplateGroup = "media" | "home" | "network" | "dev" | "other";

export interface TemplateField {
    name: string;
    label: string;
    description: string;
    default: string;
    /** Choices, when the template offers a list */
    select?: { text: string; value: string }[];
    /** Set by the template; not shown in the form */
    preset: boolean;
}

export interface TemplateSummary {
    /** Position in the catalog */
    id: number;
    title: string;
    name: string;
    description: string;
    categories: string[];
    groups: TemplateGroup[];
    logo: string;
    kind: "compose" | "container";
}

export interface TemplateDetail extends TemplateSummary {
    /** Plain text: the catalog's HTML is reduced to text */
    note: string;
    fields: TemplateField[];
    /** Container templates: host:container/protocol */
    ports: string[];
    image: string;
    /** Where the compose file comes from (compose templates) */
    source: string;
    /** Things the template needs that Kontama doesn't copy (build context, files next to the compose file) */
    warnings: TemplateWarning[];
}

export type TemplateWarning = "build" | "repoFiles";

interface RawTemplate {
    type?: number;
    title?: unknown;
    name?: unknown;
    description?: unknown;
    note?: unknown;
    categories?: unknown;
    platform?: unknown;
    logo?: unknown;
    image?: unknown;
    ports?: unknown;
    volumes?: unknown;
    env?: unknown;
    restart_policy?: unknown;
    command?: unknown;
    privileged?: unknown;
    network?: unknown;
    labels?: unknown;
    hostname?: unknown;
    interactive?: unknown;
    repository?: { url?: unknown; stackfile?: unknown };
    /** Arcane registries: the compose file and .env.example by URL */
    composeURL?: string;
    envURL?: string;
    docsURL?: string;
}

interface Catalog {
    url: string;
    /** The catalog's own name, when it gives one (Arcane registries do) */
    name?: string;
    fetchedAt: number;
    templates: RawTemplate[];
}

/** A catalog in the list the page switches between */
export interface CatalogEntry {
    url: string;
    name: string;
    isDefault: boolean;
}

const catalogs = new Map<string, Catalog>();
const loading = new Map<string, Promise<Catalog>>();

const GROUP_WORDS: [ TemplateGroup, RegExp ][] = [
    [ "dev", /develop|database|programming|dev tools|\bcode\b|\bgit|backend|cache|key value|low code|no code|search vector|\bci\b|sql|redis|mongo|postgres|maria/i ],
    [ "media", /media|music|video|photo|audio|book|download|stream|movie|\btv\b|podcast|comic|anime|plex|jellyfin|emby/i ],
    [ "network", /network|proxy|vpn|dns|adblock|monitor|security|firewall|\bweb\b|uptime|dashboard|remote|traefik|nginx/i ],
    [ "home", /productiv|document|finance|home|recipe|note|cloud|wiki|project|calendar|password|bookmark|business|mail|chat|office|storage|backup|file|automation|manage/i ],
];

/**
 * Text without HTML: the catalog's notes and descriptions are written in HTML
 * @param value Text from the catalog
 * @returns Plain text
 */
export function plainText(value: unknown): string {
    if (typeof value !== "string") {
        return "";
    }
    let text = value
        .replace(/<\s*br\s*\/?>/gi, "\n")
        .replace(/<\/\s*(p|div|li|h\d)\s*>/gi, "\n")
        .replace(/<li[^>]*>/gi, "• ");
    // Until no tag is left: removing one can join the text around it into
    // another (<scr<b>ipt>)
    let before;
    do {
        before = text;
        text = text.replace(/<[^>]*>/g, "");
    } while (text !== before);
    return text
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, "\"")
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

/**
 * A stack name from a template's name
 * @param value Name or title
 * @returns Lowercase letters, digits, - and _
 */
export function slug(value: string): string {
    return value.toLowerCase().replace(/\(.*?\)|\{.*?\}/g, "").trim()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 50) || "app";
}

/**
 * Which of the page's groups a template belongs to
 * @param title Title
 * @param categories Catalog categories
 * @returns Groups; ["other"] when none fits
 */
function groupsOf(title: string, categories: string[]): TemplateGroup[] {
    const text = [ title, ...categories ].join(" | ");
    const groups = GROUP_WORDS.filter(([ , words ]) => words.test(text)).map(([ group ]) => group);
    return groups.length > 0 ? groups : [ "other" ];
}

/**
 * Whether Kontama can use a template: compose or container, for Linux
 * @param t Template
 * @returns Usable
 */
function usable(t: RawTemplate): boolean {
    if (t.platform !== undefined && t.platform !== "linux") {
        return false;
    }
    if (t.type === 1) {
        return typeof t.image === "string" && t.image !== "";
    }
    if (t.type === 3) {
        return !!t.composeURL || (typeof t.repository?.url === "string" && typeof t.repository?.stackfile === "string");
    }
    return false;
}

/**
 * A summary of one template for the list
 * @param t Template
 * @param id Position in the catalog
 * @returns Summary
 */
function summary(t: RawTemplate, id: number): TemplateSummary {
    const title = typeof t.title === "string" ? t.title : `Template ${id}`;
    const categories = Array.isArray(t.categories) ? t.categories.filter((c): c is string => typeof c === "string") : [];
    const description = plainText(t.description);
    return {
        id,
        title,
        name: typeof t.name === "string" && t.name ? t.name : slug(title),
        description: description.length > 400 ? description.slice(0, 397) + "…" : description,
        categories,
        groups: groupsOf(title, categories),
        logo: typeof t.logo === "string" && /^https:\/\//.test(t.logo) ? t.logo : "",
        kind: t.type === 3 ? "compose" : "container",
    };
}

/**
 * The fields a template asks for: its env list, or for an Arcane template its .env.example
 * @param t Template
 * @returns Fields
 */
async function fieldsOf(t: RawTemplate): Promise<TemplateField[]> {
    if (t.composeURL) {
        const fields = t.envURL ? envExampleFields(await cachedText(t.envURL)) : [];
        // Arcane keeps app data under /data/compose/<app>; in Kontama it goes in the stack's folder
        for (const field of fields) {
            if (field.name === "BASE_PATH" && /^\/data\/compose\//.test(field.default)) {
                field.default = ".";
                field.description ||= "Folder for the app's data; . is the stack's folder";
            }
        }
        return fields;
    }
    const fields: TemplateField[] = [];
    for (const raw of Array.isArray(t.env) ? t.env : []) {
        if (!raw || typeof raw !== "object" || typeof raw.name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(raw.name)) {
            continue;
        }
        const options: { text: string; value: string; isDefault: boolean }[] | undefined = Array.isArray(raw.select)
            ? (raw.select as unknown[]).filter((option): option is { text?: unknown; value?: unknown; default?: unknown } => !!option && typeof option === "object")
                .map(option => ({
                    text: String(option.text ?? option.value ?? ""),
                    value: String(option.value ?? ""),
                    isDefault: option.default === true,
                }))
            : undefined;
        const chosen = options?.find(option => option.isDefault)?.value;
        fields.push({
            name: raw.name,
            label: typeof raw.label === "string" && raw.label ? raw.label : raw.name,
            description: plainText(raw.description),
            default: chosen ?? (raw.default === undefined || raw.default === null ? "" : String(raw.default)),
            select: options?.map(option => ({ text: option.text,
                value: option.value })),
            preset: raw.preset === true,
        });
    }
    return fields;
}

/**
 * Fetch text, with a time and size limit
 * @param url URL
 * @param maxBytes Most bytes to accept
 * @returns Body
 */
async function fetchText(url: string, maxBytes: number): Promise<string> {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT),
        headers: { accept: "application/json, text/plain, */*",
            "user-agent": "Kontama" } });
    if (!res.ok) {
        throw new ValidationError(`${new URL(url).host} answered ${res.status}`);
    }
    const length = Number(res.headers.get("content-length") ?? 0);
    if (length > maxBytes) {
        throw new ValidationError("The file is too large");
    }
    const text = await res.text();
    if (text.length > maxBytes) {
        throw new ValidationError("The file is too large");
    }
    return text;
}

/**
 * Throw unless the catalog URL is http(s)
 * @param value URL
 * @returns URL
 */
export function checkCatalogURL(value: unknown): string {
    if (typeof value !== "string") {
        throw new ValidationError("Invalid catalog URL");
    }
    const text = value.trim();
    let url: URL;
    try {
        url = new URL(text);
    } catch (e) {
        throw new ValidationError("Invalid catalog URL");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
        throw new ValidationError("The catalog URL must start with https://");
    }
    return text;
}

/**
 * The catalog the page shows
 * @returns URL
 */
export async function catalogURL(): Promise<string> {
    const value = await Settings.get("templateCatalogURL");
    return typeof value === "string" && value ? value : DEFAULT_CATALOG;
}

/**
 * The catalogs added besides the default
 * @returns Catalogs by URL, with the name they were saved with
 */
async function addedCatalogs(): Promise<{ url: string; name: string }[]> {
    const value = await Settings.get("templateCatalogs");
    const list = Array.isArray(value)
        ? value.filter((item): item is { url: string; name?: unknown } => !!item && typeof item.url === "string")
            .map(item => ({ url: item.url,
                name: typeof item.name === "string" ? item.name : "" }))
        : [];
    // A catalog chosen before the list existed
    const active = await catalogURL();
    if (active !== DEFAULT_CATALOG && !list.some(item => item.url === active)) {
        list.push({ url: active,
            name: "" });
    }
    return list;
}

/**
 * A short name for a catalog: its own name, else owner/repo on GitHub, else the host
 * @param url URL
 * @param name Saved name
 * @returns Name
 */
function catalogName(url: string, name = ""): string {
    if (name) {
        return name;
    }
    try {
        const parsed = new URL(url);
        const parts = parsed.pathname.split("/").filter(part => part !== "");
        if ((parsed.host === "raw.githubusercontent.com" || parsed.host === "github.com") && parts.length >= 2) {
            return `${parts[0]}/${parts[1]}`;
        }
        return parsed.host;
    } catch (e) {
        return url;
    }
}

/**
 * The catalogs to switch between and the one shown
 * @returns Catalogs, default first, and the active URL
 */
export async function catalogState(): Promise<{ catalogs: CatalogEntry[]; active: string }> {
    const added = await addedCatalogs();
    return {
        catalogs: [
            { url: DEFAULT_CATALOG,
                name: catalogName(DEFAULT_CATALOG),
                isDefault: true },
            ...added.map(item => ({ url: item.url,
                name: catalogName(item.url, item.name || catalogs.get(item.url)?.name),
                isDefault: false })),
        ],
        active: await catalogURL(),
    };
}

/**
 * Add a catalog after loading it once, and show it
 * @param server Server
 * @param value URL
 */
export async function addCatalog(server: KontamaServer, value: unknown) {
    const url = checkCatalogURL(value);
    const added = await addedCatalogs();
    if (url !== DEFAULT_CATALOG && !added.some(item => item.url === url)) {
        const loaded = await getCatalog(server, url, true);
        added.push({ url,
            name: loaded.name ?? "" });
        await Settings.set("templateCatalogs", added, "general");
    }
    await selectCatalog(url);
}

/**
 * Take a catalog off the list; the default is shown if it was the one shown
 * @param value URL
 */
export async function removeCatalog(value: unknown) {
    if (value === DEFAULT_CATALOG) {
        throw new ValidationError("The default catalog can't be removed");
    }
    const added = await addedCatalogs();
    await Settings.set("templateCatalogs", added.filter(item => item.url !== value), "general");
    if (await catalogURL() === value) {
        await Settings.set("templateCatalogURL", "", "general");
    }
    if (typeof value === "string") {
        catalogs.delete(value);
    }
}

/**
 * Show another catalog of the list
 * @param value URL
 */
export async function selectCatalog(value: unknown) {
    const { catalogs: list } = await catalogState();
    if (!list.some(item => item.url === value)) {
        throw new ValidationError("That catalog isn't in the list");
    }
    await Settings.set("templateCatalogURL", value === DEFAULT_CATALOG ? "" : value as string, "general");
}

/**
 * The templates of a catalog's JSON
 * @param text JSON
 * @returns Templates
 */
function parseCatalog(text: string): { name?: string; templates: RawTemplate[] } {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch (e) {
        throw new ValidationError(/^\s*</.test(text)
            ? "The catalog URL returned a web page, not JSON"
            : "The catalog isn't valid JSON");
    }
    const list = Array.isArray(data) ? data : (data as { templates?: unknown })?.templates;
    if (!Array.isArray(list)) {
        throw new ValidationError("The catalog has no templates (expected the Portainer or Arcane template format)");
    }
    const name = (data as { name?: unknown })?.name;
    return {
        name: typeof name === "string" && name.trim() ? name.trim().slice(0, 80) : undefined,
        templates: list.filter((t): t is Record<string, unknown> => !!t && typeof t === "object")
            .map(t => (typeof t.compose_url === "string" ? arcaneTemplate(t) : t as RawTemplate)),
    };
}

/**
 * A template of an Arcane registry, in the shape of a Portainer compose template
 * @param t Template from registry.json (id, name, compose_url, env_url, icon_url, tags)
 * @returns Template
 */
function arcaneTemplate(t: Record<string, unknown>): RawTemplate {
    const https = (value: unknown) => (typeof value === "string" && /^https?:\/\//.test(value) ? value : undefined);
    return {
        type: 3,
        title: typeof t.name === "string" ? t.name : t.id,
        name: typeof t.id === "string" ? t.id : undefined,
        description: t.description,
        categories: Array.isArray(t.tags) ? t.tags : [],
        logo: t.icon_url,
        composeURL: https(t.compose_url),
        envURL: https(t.env_url),
        docsURL: https(t.documentation_url),
    };
}

/**
 * The variables of a .env.example: each with the comment lines just above it
 * @param text .env.example
 * @returns Fields
 */
export function envExampleFields(text: string): TemplateField[] {
    const fields: TemplateField[] = [];
    let comment: string[] = [];
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (line === "") {
            comment = [];
            continue;
        }
        if (line.startsWith("#")) {
            comment.push(line.replace(/^#+\s?/, ""));
            continue;
        }
        const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
        if (match && !fields.some(field => field.name === match[1])) {
            let value = match[2];
            const quoted = value.match(/^(["'])(.*)\1$/);
            value = quoted ? quoted[2] : value.replace(/\s+#.*$/, "");
            fields.push({ name: match[1],
                label: match[1],
                description: comment.join(" ").slice(0, 300),
                default: value,
                preset: false });
        }
        comment = [];
    }
    return fields;
}

/**
 * The copies of catalogs kept on disk, for when one can't be fetched
 * @param server Server
 * @returns Catalogs by URL
 */
async function keptCatalogs(server: KontamaServer): Promise<Record<string, Catalog>> {
    const data = await fsAsync.readFile(path.join(server.config.dataDir, "templates-cache.json"), "utf-8")
        .then(text => JSON.parse(text) as unknown).catch(() => undefined);
    if (!data || typeof data !== "object") {
        return {};
    }
    // Before several catalogs: one catalog
    if (typeof (data as Catalog).url === "string" && Array.isArray((data as Catalog).templates)) {
        return { [(data as Catalog).url]: data as Catalog };
    }
    return data as Record<string, Catalog>;
}

/**
 * A catalog: from memory, else fetched (and kept on disk), else the copy on disk
 * @param server Server
 * @param url Catalog URL
 * @param fresh Fetch again now
 * @returns Catalog
 */
async function getCatalog(server: KontamaServer, url: string, fresh = false): Promise<Catalog> {
    const cached = catalogs.get(url);
    if (!fresh && cached && Date.now() - cached.fetchedAt < CATALOG_TTL) {
        return cached;
    }
    const pending = loading.get(url);
    if (pending) {
        return pending;
    }
    const job = (async () => {
        try {
            const text = await fetchText(url, MAX_CATALOG_BYTES);
            const { name, templates } = parseCatalog(text);
            const loaded: Catalog = { url,
                name,
                fetchedAt: Date.now(),
                templates };
            catalogs.set(url, loaded);
            // Keep the catalogs of the list on disk
            const { catalogs: list } = await catalogState();
            const kept = await keptCatalogs(server);
            kept[url] = loaded;
            const wanted = Object.fromEntries(Object.entries(kept).filter(([ key ]) => key === url || list.some(item => item.url === key)));
            await fsAsync.writeFile(path.join(server.config.dataDir, "templates-cache.json"), JSON.stringify(wanted)).catch(() => {});
            return loaded;
        } catch (e) {
            // Offline: the last copy of the same catalog
            const kept = (await keptCatalogs(server))[url];
            if (!fresh && kept && Array.isArray(kept.templates)) {
                log.warn("templates", `Using the kept catalog: ${e instanceof Error ? e.message : e}`);
                catalogs.set(url, kept);
                return kept;
            }
            if (e instanceof ValidationError) {
                throw e;
            }
            throw new ValidationError(`The catalog could not be loaded: ${e instanceof Error ? e.message : e}`);
        } finally {
            loading.delete(url);
        }
    })();
    loading.set(url, job);
    return job;
}

/**
 * Every usable template of the catalog
 * @param server Server
 * @param fresh Fetch the catalog again
 * @returns Templates, the catalog URL and when it was fetched
 */
export async function listTemplates(server: KontamaServer, fresh = false) {
    const { url, fetchedAt, templates } = await getCatalog(server, await catalogURL(), fresh);
    return {
        ...await catalogState(),
        url,
        isDefault: url === DEFAULT_CATALOG,
        fetchedAt: new Date(fetchedAt).toISOString(),
        templates: templates.map((t, id) => usable(t) ? summary(t, id) : null).filter((t): t is TemplateSummary => t !== null),
    };
}

/**
 * One template by its position
 * @param server Server
 * @param id Position
 * @returns Template
 */
async function rawTemplate(server: KontamaServer, id: unknown): Promise<RawTemplate> {
    const { templates } = await getCatalog(server, await catalogURL());
    const t = typeof id === "number" && Number.isInteger(id) ? templates[id] : undefined;
    if (!t || !usable(t)) {
        throw new ValidationError("Template not found: the catalog may have changed, reload the page");
    }
    return t;
}

/**
 * What the form shows for one template
 * @param server Server
 * @param id Position
 * @returns Details
 */
export async function templateDetail(server: KontamaServer, id: unknown): Promise<TemplateDetail> {
    const t = await rawTemplate(server, id);
    const index = id as number;
    const warnings = t.type === 3 ? composeWarnings(await stackFile(t)) : [];
    return {
        ...summary(t, index),
        description: plainText(t.description),
        note: plainText(t.note),
        fields: await fieldsOf(t),
        ports: t.type === 1 && Array.isArray(t.ports) ? t.ports.filter((p): p is string => typeof p === "string") : [],
        image: typeof t.image === "string" ? t.image : "",
        source: t.composeURL ? (t.docsURL ?? t.composeURL) : t.type === 3 ? `${t.repository?.url}/blob/HEAD/${t.repository?.stackfile}` : "",
        warnings,
    };
}

const stackFiles = new Map<string, { at: number; text: string }>();

/**
 * A compose template's compose file, fetched from GitHub (kept for a while)
 * @param t Template
 * @returns compose.yaml, as the repository has it
 */
async function stackFile(t: RawTemplate): Promise<string> {
    const url = t.composeURL ?? githubRawURL(t.repository?.url, t.repository?.stackfile);
    const text = await cachedText(url);
    try {
        yaml.parse(text);
    } catch (e) {
        throw new ValidationError("The template's compose file isn't valid YAML");
    }
    return text;
}

/**
 * A template's file by URL (kept for a while)
 * @param url URL
 * @returns Text
 */
async function cachedText(url: string): Promise<string> {
    const kept = stackFiles.get(url);
    if (kept && Date.now() - kept.at < CATALOG_TTL) {
        return kept.text;
    }
    const text = await fetchText(url, MAX_STACKFILE_BYTES);
    stackFiles.set(url, { at: Date.now(),
        text });
    return text;
}

/**
 * What a compose file needs from its repository besides itself
 * @param text compose.yaml
 * @returns Warnings
 */
function composeWarnings(text: string): TemplateWarning[] {
    const config = yaml.parse(text) as { services?: Record<string, Record<string, unknown>>; configs?: unknown; secrets?: unknown } | null;
    const warnings = new Set<TemplateWarning>();
    for (const def of Object.values(config?.services ?? {})) {
        if (!def || typeof def !== "object") {
            continue;
        }
        if (def.build) {
            warnings.add("build");
        }
        // .env is the file Kontama writes; any other env file comes from the repository
        const envFiles = (Array.isArray(def.env_file) ? def.env_file : def.env_file ? [ def.env_file ] : [])
            .map(entry => (typeof entry === "string" ? entry : String((entry as { path?: unknown })?.path ?? "")));
        if (envFiles.some(file => !/^(\.\/)?\.env$/.test(file))) {
            warnings.add("repoFiles");
        }
        for (const entry of Array.isArray(def.volumes) ? def.volumes : []) {
            const source = typeof entry === "string" ? entry.split(":")[0] : entry?.type === "bind" ? String(entry.source ?? "") : "";
            // A file next to the compose file (./nginx.conf), not a data folder Docker creates
            if (/^\.\.?\//.test(source) && /\.[a-z0-9]{1,5}$/i.test(source)) {
                warnings.add("repoFiles");
            }
        }
    }
    if (config?.configs || config?.secrets) {
        warnings.add("repoFiles");
    }
    return [ ...warnings ];
}

/**
 * The compose file without a top-level name: the stack's folder names the project in Kontama
 * @param text compose.yaml
 * @returns compose.yaml
 */
function withoutProjectName(text: string): string {
    const doc = yaml.parseDocument(text);
    if (doc.has("name")) {
        doc.delete("name");
        return doc.toString();
    }
    return text;
}

/**
 * The raw URL of a file in a GitHub repository
 * @param repo Repository URL
 * @param file Path in it
 * @returns URL
 */
export function githubRawURL(repo: unknown, file: unknown): string {
    const match = typeof repo === "string" ? repo.trim().match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/) : null;
    if (!match) {
        throw new ValidationError("Only templates from GitHub repositories are supported");
    }
    if (typeof file !== "string" || file === "" || file.split("/").some(part => part === ".." || part === "")) {
        throw new ValidationError("Invalid compose file in the template");
    }
    return `https://raw.githubusercontent.com/${match[1]}/${match[2]}/HEAD/${file.split("/").map(encodeURIComponent).join("/")}`;
}

/**
 * A host folder for a container path: Portainer's folders become folders in the stack
 * @param bind Host path from the template
 * @param container Path in the container
 * @returns Host path
 */
function hostFolder(bind: string, container: string): string {
    const portainer = bind.match(/^\/portainer\/(?:Files\/AppData\/)?(?:Config\/)?[^/]+\/?(.*)$/i);
    if (portainer) {
        const rest = portainer[1].toLowerCase().replace(/[^a-z0-9/._-]+/g, "-");
        return "./" + (rest || slug(path.posix.basename(container)) || "data");
    }
    return bind;
}

/**
 * A compose file for a container template
 * @param t Template
 * @param service Service name
 * @param ports Host ports chosen in the form, by the template's port
 * @param env Variable names to take from .env
 * @returns compose.yaml
 */
function containerCompose(t: RawTemplate, service: string, ports: Record<string, string>, env: string[]): string {
    const def: Record<string, unknown> = { image: t.image };
    if (typeof t.restart_policy === "string" && t.restart_policy) {
        def.restart = t.restart_policy;
    }
    if (typeof t.network === "string" && t.network) {
        def.network_mode = t.network;
    }
    const portList = (Array.isArray(t.ports) ? t.ports : []).filter((p): p is string => typeof p === "string").map((spec) => {
        const host = ports[spec];
        const [ hostPart, ...rest ] = spec.split(":");
        if (rest.length === 0) {
            return host ? `${host}:${spec}` : spec;
        }
        return host ? [ host, ...rest ].join(":") : [ hostPart, ...rest ].join(":");
    });
    if (portList.length > 0 && def.network_mode !== "host") {
        def.ports = portList;
    }
    const volumes: string[] = [];
    const named: Record<string, null> = {};
    for (const raw of Array.isArray(t.volumes) ? t.volumes : []) {
        if (!raw || typeof raw !== "object" || typeof raw.container !== "string") {
            continue;
        }
        const ro = raw.readonly === true ? ":ro" : "";
        if (typeof raw.bind === "string" && raw.bind) {
            volumes.push(`${hostFolder(raw.bind, raw.container)}:${raw.container}${ro}`);
        } else {
            const key = slug(path.posix.basename(raw.container)) || "data";
            named[key] = null;
            volumes.push(`${key}:${raw.container}${ro}`);
        }
    }
    if (volumes.length > 0) {
        def.volumes = volumes;
    }
    if (env.length > 0) {
        def.environment = Object.fromEntries(env.map(name => [ name, `\${${name}}` ]));
    }
    if (typeof t.command === "string" && t.command) {
        def.command = t.command;
    }
    if (t.privileged === true) {
        def.privileged = true;
    }
    if (t.interactive === true) {
        def.stdin_open = true;
        def.tty = true;
    }
    if (typeof t.hostname === "string" && t.hostname) {
        def.hostname = t.hostname;
    }
    if (Array.isArray(t.labels)) {
        const labels = Object.fromEntries(t.labels.filter(l => l && typeof l.name === "string").map(l => [ l.name, String(l.value ?? "") ]));
        if (Object.keys(labels).length > 0) {
            def.labels = labels;
        }
    }
    const doc: Record<string, unknown> = { services: { [service]: def } };
    if (Object.keys(named).length > 0) {
        doc.volumes = named;
    }
    return yaml.stringify(doc);
}

/**
 * A .env line, quoted when needed. Compose reads double-quoted values with
 * \\, \" and $$ as escapes, so a typed "Pa$sw0rd" stays as typed instead
 * of being interpolated.
 * @param name Name
 * @param value Value
 * @returns Line
 */
function envLine(name: string, value: string): string {
    const clean = value.replace(/\r?\n/g, " ");
    if (/^[\w./:@%+,-]*$/.test(clean)) {
        return `${name}=${clean}`;
    }
    return `${name}="${clean.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\$/g, "$$$$")}"`;
}

export interface BuildInput {
    id?: unknown;
    env?: unknown;
    ports?: unknown;
}

/**
 * The compose file and .env for a template, with the form's values
 * @param server Server
 * @param input Template, variables by name, host ports by the template's port
 * @returns compose.yaml and .env
 */
export async function buildTemplate(server: KontamaServer, input: BuildInput) {
    const t = await rawTemplate(server, input.id);
    const values = (input.env && typeof input.env === "object" ? input.env : {}) as Record<string, unknown>;
    const ports = (input.ports && typeof input.ports === "object" ? input.ports : {}) as Record<string, string>;
    for (const value of Object.values(ports)) {
        if (typeof value !== "string" || (value !== "" && !/^(\d{1,5}(-\d{1,5})?|[\d.:[\]a-f]+:\d{1,5}(-\d{1,5})?)$/i.test(value))) {
            throw new ValidationError("A host port must be a number");
        }
    }

    const fields = await fieldsOf(t);
    const env = fields.map((field) => {
        const value = !field.preset && typeof values[field.name] === "string" ? values[field.name] as string : field.default;
        return envLine(field.name, value);
    });
    const title = typeof t.title === "string" ? t.title : "";
    const header = `# ${title || "Template"}: values from the template form\n`;

    let composeYAML: string;
    if (t.type === 3) {
        composeYAML = withoutProjectName(await stackFile(t));
    } else {
        const service = slug(typeof t.name === "string" && t.name ? t.name : title);
        composeYAML = containerCompose(t, service, ports, fields.map(field => field.name));
    }
    return {
        composeYAML,
        composeENV: fields.length > 0 ? header + env.join("\n") + "\n" : "",
    };
}

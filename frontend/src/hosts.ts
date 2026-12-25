/**
 * Which host a page shows, in one place.
 *
 * The address decides: ?host=<endpoint> (this host without), or the path for
 * the console. The host switcher (components/HostSwitcher.vue) changes the
 * address, and links in the navigation carry the host on with hostLink(), so
 * the choice survives a change of page. A link without a host always means
 * this host, whatever was chosen before.
 */
import { ref } from "vue";
import type { RouteLocationNormalizedLoaded, RouteLocationRaw } from "vue-router";

/** The switcher's value for "All hosts" */
export const ALL_HOSTS = "*";

/** Per browser tab, so two tabs can show two hosts */
const STORAGE_KEY = "host";

/** Pages that show one host */
const ONE_HOST = /^\/(images|volumes|networks|security|templates|settings\/(git|jobs|registries|scans|signatures|enforcement))(\/|$)/;

const chosen = ref(sessionStorage.getItem(STORAGE_KEY) ?? "");

type RoutePart = Pick<RouteLocationNormalizedLoaded, "path" | "params" | "query">;

export interface HostScope {
    /** The host shown: "" for this host, ALL_HOSTS for all */
    host: string;
    /** The page can also show all hosts at once */
    all: boolean;
}

/**
 * The host a page shows, from its ?host=
 * @param value route.query.host
 * @returns Endpoint, "" for this host
 */
export function hostFromRoute(value: unknown): string {
    return typeof value === "string" ? value : "";
}

/**
 * The host a page that starts with all hosts shows, from its ?host=
 * @param value route.query.host; an empty one (?host=) is this host
 * @returns Endpoint, or ALL_HOSTS
 */
export function hostFilterFromRoute(value: unknown): string {
    return typeof value === "string" ? value : ALL_HOSTS;
}

/**
 * Whether a page belongs to a host, and to which
 * @param route Current route
 * @param isAdmin The user may see the audit and server logs; everyone else gets the activity log there
 * @returns The scope, or null when the page doesn't depend on a host
 */
export function hostScope(route: RoutePart, isAdmin: boolean): HostScope | null {
    const { path, params, query } = route;
    if (/^\/console(\/|$)/.test(path)) {
        return { host: hostFromRoute(params.endpoint),
            all: false };
    }
    if (ONE_HOST.test(path) || (isAdmin && path.startsWith("/logs/server"))) {
        return { host: hostFromRoute(query.host),
            all: false };
    }
    if (isAdmin && path.startsWith("/logs/audit")) {
        return null;
    }
    if (/^\/(backups|logs)(\/|$)/.test(path)) {
        return { host: hostFilterFromRoute(query.host),
            all: true };
    }
    return null;
}

/**
 * The address of a page on a host
 * @param path Page, without a query
 * @param host Endpoint, "" for this host
 * @returns Route
 */
function pageOnHost(path: string, host: string): RouteLocationRaw {
    if (path === "/console") {
        return host ? `/console/${encodeURIComponent(host)}` : path;
    }
    return host && (ONE_HOST.test(path) || path === "/logs/server") ? { path,
        query: { host } } : path;
}

/**
 * A link to a page that stays on the chosen host. Pages without a host, and
 * those that start with all hosts, are linked as they are.
 * @param path Page, without a query
 * @returns Route
 */
export function hostLink(path: string): RouteLocationRaw {
    return pageOnHost(path, chosen.value);
}

/**
 * Where the switcher goes for another host: the same page there, or the list
 * when the page is about one image or volume, which the other host may not have
 * @param route Current route
 * @param host Endpoint, "" for this host, ALL_HOSTS for all
 * @param all The page can show all hosts
 * @returns Route
 */
export function switchedTo(route: RoutePart, host: string, all: boolean): RouteLocationRaw {
    const detail = /^\/(images|volumes)\/./.exec(route.path);
    if (detail) {
        return pageOnHost(`/${detail[1]}`, host);
    }
    if (route.path.startsWith("/console")) {
        return pageOnHost("/console", host);
    }
    // On a page for all hosts "this host" has to be said: an empty ?host=
    const value = all ? (host === ALL_HOSTS ? undefined : host) : host || undefined;
    return { path: route.path,
        query: { ...route.query,
            host: value } };
}

/**
 * Remember the host for the next pages in this tab
 * @param host Endpoint, "" for this host
 */
export function rememberHost(host: string) {
    chosen.value = host;
    sessionStorage.setItem(STORAGE_KEY, host);
}

/**
 * Go back to this host when the chosen one was removed. One that is only
 * offline stays: moving to another host by itself could hit the wrong one.
 * @param known Endpoints of all hosts
 */
export function forgetRemovedHost(known: string[]) {
    if (known.length > 0 && !known.includes(chosen.value)) {
        rememberHost("");
    }
}

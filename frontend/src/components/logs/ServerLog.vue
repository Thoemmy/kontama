<template>
    <div class="logs-tab">
        <section class="dk-panel logs-panel">
            <div class="logs-toolbar">
                <div class="logs-toolbar__search">
                    <font-awesome-icon icon="search" class="logs-toolbar__search-icon" aria-hidden="true" />
                    <label class="visually-hidden" for="server-search">{{ $t("serverLogSearch") }}</label>
                    <input id="server-search" v-model="search" type="search" class="form-control form-control-sm" :placeholder="$t('serverLogSearch')" autocomplete="off">
                </div>
                <div class="logs-toolbar__selects">
                    <template v-if="endpoints.length > 1">
                        <label class="visually-hidden" for="server-host">{{ $t("activityFilterHost") }}</label>
                        <select id="server-host" v-model="host" class="form-select form-select-sm">
                            <option v-for="endpoint in endpoints" :key="endpoint" :value="endpoint">{{ hostName(endpoint) }}</option>
                        </select>
                    </template>
                    <label class="visually-hidden" for="server-module">{{ $t("serverLogModule") }}</label>
                    <select id="server-module" v-model="module" class="form-select form-select-sm">
                        <option value="">{{ $t("serverLogAllModules") }}</option>
                        <option v-for="name in modules" :key="name" :value="name">{{ name }}</option>
                    </select>
                    <DkButton id="server-live" size="sm" :variant="live ? 'primary' : 'outline-neutral'" :icon="live ? 'pause' : 'play'" :aria-pressed="live" @click="live = !live">{{ live ? $t("serverLogLive") : $t("serverLogPaused") }}</DkButton>
                    <DkButton id="server-download" size="sm" variant="outline-neutral" icon="download" :loading="downloading" :disabled="lines.length === 0" @click="download">{{ $t("serverLogDownload") }}</DkButton>
                </div>
                <div class="logs-chips" role="radiogroup" :aria-label="$t('serverLogLevel')">
                    <button
                        v-for="item in LEVELS" :id="`server-level-${item.toLowerCase() || 'all'}`" :key="item" type="button" role="radio"
                        class="logs-chip" :class="item ? `server-chip--${item.toLowerCase()}` : ''" :aria-checked="level === item" :aria-pressed="level === item" @click="level = item"
                    >
                        <span v-if="item" class="server-dot" :class="`server-dot--${item.toLowerCase()}`" aria-hidden="true" />
                        {{ item ? $t(`serverLevel_${item.toLowerCase()}`) : $t("serverLogAllLevels") }}
                    </button>
                </div>
            </div>

            <DkSkeleton v-if="loading && lines.length === 0" variant="lines" :rows="8" />
            <DkEmptyState v-else-if="lines.length === 0 && filtered" compact class="logs-empty" :title="$t('noMatchTitle')" :text="$t('activityNoMatch')">
                <DkButton size="sm" variant="outline-neutral" @click="clearFilters">{{ $t("clearFilters") }}</DkButton>
            </DkEmptyState>
            <DkEmptyState v-else-if="lines.length === 0" class="logs-empty" icon="file-lines" :title="$t('serverLogEmptyTitle')" />
            <div v-else class="server-log" role="log" :aria-label="$t('serverLog')" aria-live="off">
                <div class="server-log__head" aria-hidden="true">
                    <span>{{ $t("activityColTime") }} <span v-if="zone" class="logs-table__zone">{{ zone }}</span></span>
                    <span>{{ $t("serverLogLevel") }}</span>
                    <span>{{ $t("serverLogModule") }}</span>
                    <span>{{ $t("serverLogMessage") }}</span>
                    <span class="server-log__utc-head">UTC</span>
                </div>
                <div v-for="line in shown" :key="line.id" class="server-line" :class="`server-line--${line.level.toLowerCase()}`" :data-level="line.level" :data-module="line.module">
                    <time class="server-line__time" :datetime="line.time" :title="line.localFull">{{ line.localTime }}</time>
                    <span class="server-line__level">{{ line.level }}</span>
                    <button type="button" class="server-line__module" :title="$t('serverLogOnlyModule', [ line.module ])" @click="module = line.module">{{ line.module }}</button>
                    <span class="server-line__message">{{ line.message }}</span>
                    <time class="server-line__utc" :datetime="line.time">{{ line.utc }}</time>
                </div>
            </div>

            <div v-if="hasMore" class="logs-more">
                <DkButton id="server-more" size="sm" variant="outline-neutral" icon="chevron-down" :loading="loading" @click="loadMore">{{ $t("activityLoadMore") }}</DkButton>
            </div>
            <p class="logs-end">{{ $t("serverLogKept", [ bufferSize ]) }}</p>
        </section>
    </div>
</template>

<script setup lang="ts">
/**
 * Kontama's own log on one host (backend/log.ts keeps the newest lines in
 * memory): newest first, live while "Live" is on, filtered by the lowest
 * level, module and text (kept in the address), and downloadable as text.
 */
import DkSkeleton from "../ui/DkSkeleton.vue";
import DkEmptyState from "../ui/DkEmptyState.vue";
import { computed, getCurrentInstance, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import DkButton from "../ui/DkButton.vue";
import { localZone, pad, utcText } from "./logTime";

interface ServerLogLine {
    id: number;
    time: string;
    level: string;
    module: string;
    message: string;
}

const LEVELS = [ "", "INFO", "WARN", "ERROR" ];
const PAGE = 200;
/** Lines kept on the page while live; older ones come back with "load more" */
const MAX_SHOWN = 2000;
const POLL_MS = 2000;

const { t, locale } = useI18n();
const route = useRoute();
const router = useRouter();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const text = (v: unknown) => typeof v === "string" ? v : "";
const host = ref(text(route.query.host));
const level = ref(LEVELS.includes(text(route.query.level)) ? text(route.query.level) : "");
const module = ref(text(route.query.module));
const search = ref(text(route.query.q));
const live = ref(route.query.live !== "0");

const lines = ref<ServerLogLine[]>([]);
const modules = ref<string[]>([]);
const hasMore = ref(false);
const lastId = ref(0);
const bufferSize = ref(5000);
const loading = ref(false);
const downloading = ref(false);
let generation = 0;
let timer: ReturnType<typeof setInterval> | undefined;

const zone = localZone();
const endpoints = computed<string[]>(() => root?.loggedIn ? Object.keys(root.agentList ?? {}).filter(e => root.agentStatusList[e] === "online") : []);
const filtered = computed(() => !!level.value || !!module.value || !!search.value.trim());

/**
 * Display name of a host
 * @param endpoint Endpoint, "" for this host
 * @returns Name
 */
function hostName(endpoint: string): string {
    return endpoint ? root.endpointDisplayFunction(endpoint) : t("thisHost");
}

/**
 * Ask the host for lines
 * @param query Cursor and filters
 * @returns The answer, not ok after 20 seconds without one
 */
function request(query: object): Promise<{ ok: boolean; lines?: ServerLogLine[]; hasMore?: boolean; modules?: string[]; lastId?: number; bufferSize?: number; msg?: string }> {
    return new Promise((resolve) => {
        const timeout = setTimeout(() => resolve({ ok: false }), 20_000);
        root.emitAgent(host.value, "serverLogPage", query, (res: { ok: boolean }) => {
            clearTimeout(timeout);
            resolve(res ?? { ok: false });
        });
    });
}

/** The filters as the backend takes them */
const filters = () => ({
    level: level.value || undefined,
    module: module.value || undefined,
    search: search.value.trim() || undefined,
});

/**
 * Load the newest lines, or older ones
 * @param more Older lines after the ones shown
 */
async function load(more: boolean) {
    if (!endpoints.value.includes(host.value)) {
        return;
    }
    const run = ++generation;
    loading.value = true;
    const res = await request({
        ...filters(),
        before: more && lines.value.length > 0 ? lines.value[lines.value.length - 1].id : undefined,
        limit: PAGE,
    });
    if (run !== generation) {
        return;
    }
    loading.value = false;
    if (!res.ok) {
        return;
    }
    lines.value = more ? [ ...lines.value, ...(res.lines ?? []) ] : res.lines ?? [];
    hasMore.value = res.hasMore === true;
    modules.value = res.modules ?? [];
    bufferSize.value = res.bufferSize ?? 5000;
    if (!more) {
        lastId.value = res.lastId ?? 0;
    }
}

/** New lines since the newest shown */
async function poll() {
    if (!live.value || loading.value || document.visibilityState === "hidden" || !endpoints.value.includes(host.value)) {
        return;
    }
    const run = generation;
    const res = await request({ ...filters(),
        after: lastId.value,
        limit: 1000 });
    if (run !== generation || !res.ok) {
        return;
    }
    lastId.value = res.lastId ?? lastId.value;
    modules.value = res.modules ?? modules.value;
    if (res.lines && res.lines.length > 0) {
        const next = [ ...res.lines, ...lines.value ];
        if (next.length > MAX_SHOWN) {
            next.length = MAX_SHOWN;
            hasMore.value = true;
        }
        lines.value = next;
    }
}

/** Start over with the current host and filters */
function reload() {
    load(false);
}

/** Older lines */
function loadMore() {
    load(true);
}

/** Filters into the address */
function syncQuery() {
    const query: Record<string, string> = {};
    if (host.value) {
        query.host = host.value;
    }
    if (level.value) {
        query.level = level.value;
    }
    if (module.value) {
        query.module = module.value;
    }
    if (search.value.trim()) {
        query.q = search.value.trim();
    }
    if (!live.value) {
        query.live = "0";
    }
    router.replace({ query });
}

watch([ host, level, module ], () => {
    syncQuery();
    reload();
});
watch(live, syncQuery);

let searchTimer: ReturnType<typeof setTimeout> | undefined;
watch(search, () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
        syncQuery();
        reload();
    }, 300);
});

// The host chosen goes away, or hosts come online after a reload
watch(() => JSON.stringify(endpoints.value), () => {
    if (endpoints.value.length > 0 && !endpoints.value.includes(host.value)) {
        host.value = endpoints.value.includes("") ? "" : endpoints.value[0];
        return;
    }
    if (lines.value.length === 0) {
        reload();
    }
});

onMounted(() => {
    reload();
    timer = setInterval(poll, POLL_MS);
});

onBeforeUnmount(() => clearInterval(timer));

/**
 * A line as shown: local time with milliseconds, and UTC
 * @param line Line
 * @returns Row
 */
function rowOf(line: ServerLogLine) {
    const date = new Date(line.time);
    return {
        ...line,
        localTime: date.toLocaleTimeString(locale.value, { hour: "2-digit",
            minute: "2-digit",
            second: "2-digit" }) + "." + String(date.getMilliseconds()).padStart(3, "0"),
        localFull: date.toLocaleString(locale.value, { dateStyle: "full",
            timeStyle: "medium" }),
        utc: utcText(date),
    };
}

const shown = computed(() => lines.value.map(rowOf));

/** All lines the host keeps that match the filters, as a text file, oldest first */
async function download() {
    downloading.value = true;
    const all: ServerLogLine[] = [];
    let before: number | undefined;
    for (let page = 0; page < 20; page++) {
        const res = await request({ ...filters(),
            before,
            limit: 1000 });
        if (!res.ok || !res.lines || res.lines.length === 0) {
            break;
        }
        all.push(...res.lines);
        before = res.lines[res.lines.length - 1].id;
        if (!res.hasMore) {
            break;
        }
    }
    downloading.value = false;
    const textLines = all.reverse().map(line => `${line.time} ${line.level.padEnd(5)} [${line.module}] ${line.message}`);
    const url = URL.createObjectURL(new Blob([ textLines.join("\n") + "\n" ], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    const now = new Date();
    const name = host.value ? host.value.replace(/[^\w.-]+/g, "_") : "local";
    a.download = `kontama-${name}-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.log`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** "Clear filters" in the nothing-matches state */
function clearFilters() {
    level.value = "";
    module.value = "";
    search.value = "";
}
</script>

<style scoped lang="scss">
.server-log {
    --server-columns: 7.5rem 4rem 7.5rem minmax(0, 1fr) 10.5rem;

    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-xs);
}

.server-log__head,
.server-line {
    display: grid;
    grid-template-columns: var(--server-columns);
    align-items: baseline;
    gap: var(--dk-space-3);
    padding: 0 var(--dk-space-4);
}

.server-log__head {
    padding-top: var(--dk-space-2);
    padding-bottom: var(--dk-space-2);
    border-bottom: 1px solid var(--dk-color-border);
    color: var(--dk-color-text-muted);
    font-family: var(--dk-font-sans, inherit);
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
}

.server-log__utc-head {
    text-align: right;
}

.server-line {
    padding-top: 3px;
    padding-bottom: 3px;
    padding-left: calc(var(--dk-space-4) - 2px);
    border-left: 2px solid transparent;
    border-bottom: 1px solid color-mix(in srgb, var(--dk-color-border) 55%, transparent);

    &:hover {
        background: var(--dk-color-surface-sunken);
    }

    &--warn {
        border-left-color: var(--dk-color-warning);
    }

    &--error {
        border-left-color: var(--dk-color-danger);
        background: color-mix(in srgb, var(--dk-color-danger) 6%, transparent);
    }
}

.server-line__time,
.server-line__utc {
    color: var(--dk-color-text-muted);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}

.server-line__utc {
    text-align: right;
}

.server-line__level {
    font-weight: 600;

    .server-line--debug & {
        color: var(--dk-color-text-muted);
    }

    .server-line--info & {
        color: var(--dk-color-meter);
    }

    .server-line--warn & {
        color: var(--dk-color-status-warning);
    }

    .server-line--error & {
        color: var(--dk-color-danger);
    }
}

.server-line__module {
    overflow: hidden;
    padding: 0;
    border: 0;
    background: none;
    color: var(--dk-color-text);
    font: inherit;
    text-align: left;
    text-overflow: ellipsis;
    white-space: nowrap;
    cursor: pointer;

    &:hover {
        color: var(--dk-color-text-strong);
        text-decoration: underline;
    }
}

.server-line__message {
    min-width: 0;
    color: var(--dk-color-text-strong);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
}

.server-dot {
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 50%;

    &--info {
        background: var(--dk-color-meter);
    }

    &--warn {
        background: var(--dk-color-status-warning);
    }

    &--error {
        background: var(--dk-color-danger);
    }
}

@media (max-width: 991.98px) {
    .server-log {
        --server-columns: 7.5rem 3.5rem 6.5rem minmax(0, 1fr);
    }

    .server-line__utc,
    .server-log__utc-head {
        display: none;
    }
}

@media (max-width: 767.98px) {
    .server-log__head {
        display: none;
    }

    .server-line {
        grid-template-columns: auto auto 1fr;
        grid-template-areas:
            "time level module"
            "message message message"
            "utc utc utc";
        gap: 2px var(--dk-space-2);
        padding: var(--dk-space-2) var(--dk-space-3);
    }

    .server-line__time {
        grid-area: time;
    }

    .server-line__level {
        grid-area: level;
    }

    .server-line__module {
        grid-area: module;
    }

    .server-line__message {
        grid-area: message;
    }

    .server-line__utc {
        display: block;
        grid-area: utc;
        font-size: 0.65rem;
        text-align: left;

        &::after {
            content: " UTC";
        }
    }
}
</style>

<template>
    <div class="logs-tab">
        <section class="dk-panel logs-panel">
            <div class="logs-toolbar">
                <div class="logs-toolbar__search">
                    <font-awesome-icon icon="search" class="logs-toolbar__search-icon" aria-hidden="true" />
                    <label class="visually-hidden" for="activity-search">{{ $t("activitySearch") }}</label>
                    <input id="activity-search" v-model="search" type="search" class="form-control form-control-sm" :placeholder="$t('activitySearch')" autocomplete="off">
                </div>
                <div class="logs-toolbar__selects">
                    <label class="visually-hidden" for="activity-stack">{{ $t("activityFilterStack") }}</label>
                    <select id="activity-stack" v-model="stack" class="form-select form-select-sm">
                        <option value="">{{ $t("activityAllStacks") }}</option>
                        <option v-for="name in stacks" :key="name" :value="name">{{ name }}</option>
                    </select>
                    <template v-if="endpoints.length > 1">
                        <label class="visually-hidden" for="activity-host">{{ $t("activityFilterHost") }}</label>
                        <select id="activity-host" v-model="host" class="form-select form-select-sm">
                            <option value="*">{{ $t("activityAllHosts") }}</option>
                            <option v-for="endpoint in endpoints" :key="endpoint" :value="endpoint">{{ hostName(endpoint) }}</option>
                        </select>
                    </template>
                    <DkButton id="activity-export" size="sm" variant="outline-neutral" icon="download" :disabled="entries.length === 0" @click="exportCsv">{{ $t("activityExport") }}</DkButton>
                    <DkButton size="sm" variant="outline-neutral" icon="rotate" :title="$t('activityRefresh')" :aria-label="$t('activityRefresh')" :loading="loading" @click="reload" />
                </div>
                <div class="logs-chips" role="group" :aria-label="$t('activityFilterKind')">
                    <button
                        v-for="kind in KIND_CHIPS" :id="`activity-kind-${kind || 'all'}`" :key="kind" type="button"
                        class="logs-chip" :aria-pressed="category === kind"
                        @click="category = kind"
                    >
                        <font-awesome-icon v-if="kind" :icon="KIND_ICONS[kind]" aria-hidden="true" />
                        {{ kind ? $t(`activityKind_${kind}`) : $t("activityAllKinds") }}
                    </button>
                </div>
            </div>

            <DkSkeleton v-if="loading && entries.length === 0" :rows="6" />
            <DkEmptyState v-else-if="entries.length === 0 && filtered" compact class="logs-empty" :title="$t('noMatchTitle')" :text="$t('activityNoMatch')">
                <DkButton size="sm" variant="outline-neutral" @click="clearFilters">{{ $t("clearFilters") }}</DkButton>
            </DkEmptyState>
            <DkEmptyState v-else-if="entries.length === 0" class="logs-empty" icon="list" :title="$t('activityEmptyTitle')" :text="$t('activityEmptyText')" />
            <div v-else class="logs-table" :class="{ 'logs-table--host': showHost, 'logs-table--compact': density === 'compact' }" role="table" :aria-label="$t('activityLog')">
                <div class="logs-table__head" role="row">
                    <span role="columnheader">{{ $t("activityColTime") }} <span v-if="zone" class="logs-table__zone">{{ zone }}</span></span>
                    <span role="columnheader">{{ $t("activityColEvent") }}</span>
                    <span role="columnheader">{{ $t("activityColUser") }}</span>
                    <span v-if="showHost" role="columnheader" class="logs-table__host-head">{{ $t("activityColHost") }}</span>
                    <span role="columnheader" class="logs-table__utc-head">UTC</span>
                </div>
                <div v-for="day in days" :key="day.key" class="logs-day" role="rowgroup" :data-day="day.key">
                    <div class="logs-day__title" role="row">
                        <span role="cell">
                            <strong>{{ day.title }}</strong>
                            <span v-if="day.subtitle" class="logs-day__date">{{ day.subtitle }}</span>
                            <span class="logs-day__count">{{ $t("activityCount", day.rows.length) }}</span>
                        </span>
                    </div>
                    <div
                        v-for="row in day.rows" :key="row.key" class="logs-row" :class="`logs-row--${row.tone}`"
                        role="row" :data-kind="row.kind" :data-action="row.action"
                    >
                        <time role="cell" class="logs-row__time" :datetime="row.time" :title="row.localFull">{{ row.localTime }}</time>
                        <span role="cell" class="logs-row__event">
                            <span class="logs-row__icon" :class="`logs-row__icon--${row.tone}`" :title="$t(`activityKind_${row.kind}`)">
                                <font-awesome-icon :icon="row.icon" aria-hidden="true" />
                            </span>
                            <span class="logs-row__text">
                                <router-link v-if="row.stack" :to="row.to" class="logs-row__stack">{{ row.stack }}</router-link>
                                {{ row.words }}
                                <code v-if="row.detail" class="logs-row__detail" :title="row.detail">{{ row.detail }}</code>
                            </span>
                        </span>
                        <span role="cell" class="logs-row__user" :class="{ 'logs-row__user--system': !row.user }">
                            <span class="logs-row__avatar" aria-hidden="true">
                                <font-awesome-icon v-if="!row.user" icon="server" />
                                <template v-else>{{ row.user.charAt(0).toUpperCase() }}</template>
                            </span>
                            <span class="logs-row__user-name">{{ row.user || $t("activitySystem") }}</span>
                        </span>
                        <span v-if="showHost" role="cell" class="logs-row__host">{{ hostName(row.endpoint) }}</span>
                        <time role="cell" class="logs-row__utc" :datetime="row.time">{{ row.utc }}</time>
                    </div>
                </div>
            </div>

            <div v-if="hasMore" class="logs-more">
                <DkButton id="activity-more" size="sm" variant="outline-neutral" icon="chevron-down" :loading="loading" @click="loadMore">{{ $t("activityLoadMore") }}</DkButton>
            </div>
            <p v-else-if="entries.length > 0" class="logs-end">{{ $t("activityEnd") }}</p>
        </section>
    </div>
</template>

<script setup lang="ts">
/**
 * The activity log of all hosts: what users did, stacks that stopped by
 * themselves, Git syncs, scheduled jobs and enforcement, newest first,
 * grouped by day, in local time and UTC, with search, filters (kind, stack,
 * host) and "load more". The filters are kept in the address, so other pages
 * can link to a stack's log.
 */
import DkSkeleton from "../ui/DkSkeleton.vue";
import DkEmptyState from "../ui/DkEmptyState.vue";
import { computed, getCurrentInstance, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import DkButton from "../ui/DkButton.vue";
import { density } from "../ui/dataTable";
import type { ActivityEntry } from "../dashboard/ActivityList.vue";
import { actionWords, iconOf, kindOf, showsDetail, toneOf } from "../dashboard/activityText";
import type { ActivityKind } from "../dashboard/activityText";
import { dayGroups, localZone, pad, utcText } from "./logTime";

const CATEGORIES: ActivityKind[] = [ "stack", "exited", "git", "jobs", "enforcement" ];
const KIND_CHIPS: (ActivityKind | "")[] = [ "", ...CATEGORIES ];
const KIND_ICONS: Record<ActivityKind, string> = {
    stack: "layer-group",
    exited: "circle-exclamation",
    git: "code-branch",
    jobs: "clock-rotate-left",
    enforcement: "shield-halved",
};
const PAGE = 50;

const { t, locale } = useI18n();
const route = useRoute();
const router = useRouter();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const text = (v: unknown) => typeof v === "string" ? v : "";
const host = ref(text(route.query.host) || "*");
const category = ref<ActivityKind | "">(CATEGORIES.includes(text(route.query.kind) as ActivityKind) ? text(route.query.kind) as ActivityKind : "");
const stack = ref(text(route.query.stack));
const search = ref(text(route.query.q));

const entries = ref<ActivityEntry[]>([]);
const stacksByHost = ref<Record<string, string[]>>({});
/** Per host: the oldest entry loaded, and whether there are older ones */
const cursors = ref<Record<string, { before?: number; hasMore: boolean }>>({});
const loading = ref(false);
let generation = 0;

const zone = localZone();

// From this page's own root, so it follows hosts that connect after a
// reload; none until logged in, as nothing would answer before
const endpoints = computed<string[]>(() => root?.loggedIn ? Object.keys(root.agentList ?? {}).filter(e => root.agentStatusList[e] === "online") : []);
const shownEndpoints = computed(() => host.value === "*" ? endpoints.value : endpoints.value.filter(e => e === host.value));
const showHost = computed(() => endpoints.value.length > 1);
const filtered = computed(() => !!category.value || !!stack.value || !!search.value.trim() || host.value !== "*");
const hasMore = computed(() => shownEndpoints.value.some(e => cursors.value[e]?.hasMore));
const stacks = computed(() => {
    const names = new Set(shownEndpoints.value.flatMap(e => stacksByHost.value[e] ?? []));
    if (stack.value) {
        names.add(stack.value);
    }
    return [ ...names ].sort((a, b) => a.localeCompare(b));
});

/**
 * Display name of a host
 * @param endpoint Endpoint, "" for this host
 * @returns Name
 */
function hostName(endpoint: string): string {
    return endpoint ? root.endpointDisplayFunction(endpoint) : t("thisHost");
}

/**
 * Ask one host for a page of its log
 * @param endpoint Endpoint, "" for this host
 * @param query Cursor and filters
 * @returns The answer, not ok after 20 seconds without one
 */
function requestPage(endpoint: string, query: object): Promise<{ ok: boolean; [key: string]: unknown }> {
    return new Promise((resolve) => {
        const timeout = setTimeout(() => resolve({ ok: false }), 20_000);
        root.emitAgent(endpoint, "activityPage", query, (res: { ok: boolean }) => {
            clearTimeout(timeout);
            resolve(res ?? { ok: false });
        });
    });
}

/**
 * Load a page from each host shown
 * @param more Older entries after the ones loaded; otherwise start over
 */
async function load(more: boolean) {
    const run = ++generation;
    loading.value = true;
    const targets = shownEndpoints.value.filter(e => !more || cursors.value[e]?.hasMore);
    const results = await Promise.all(targets.map(async endpoint => ({
        endpoint,
        res: await requestPage(endpoint, {
            before: more ? cursors.value[endpoint]?.before : undefined,
            limit: PAGE,
            stack: stack.value || undefined,
            category: category.value || undefined,
            search: search.value.trim() || undefined,
        }),
    })));
    if (run !== generation) {
        return;
    }
    const next = more ? [ ...entries.value ] : [];
    const nextCursors = more ? { ...cursors.value } : {};
    for (const { endpoint, res } of results) {
        if (!res.ok) {
            nextCursors[endpoint] = { hasMore: false };
            continue;
        }
        const list = (res.entries as Omit<ActivityEntry, "endpoint">[]).map(entry => ({ ...entry,
            endpoint }));
        next.push(...list);
        nextCursors[endpoint] = {
            before: list.length > 0 ? list[list.length - 1].id : cursors.value[endpoint]?.before,
            hasMore: res.hasMore === true,
        };
        stacksByHost.value = { ...stacksByHost.value,
            [endpoint]: res.stacks as string[] };
    }
    entries.value = next.sort((a, b) => b.time.localeCompare(a.time));
    cursors.value = nextCursors;
    loading.value = false;
}

/** Start over with the current filters */
function reload() {
    load(false);
}

/** Older entries */
function loadMore() {
    load(true);
}

/** Filters into the address */
function syncQuery() {
    const query: Record<string, string> = {};
    if (host.value !== "*") {
        query.host = host.value;
    }
    if (category.value) {
        query.kind = category.value;
    }
    if (stack.value) {
        query.stack = stack.value;
    }
    if (search.value.trim()) {
        query.q = search.value.trim();
    }
    router.replace({ query });
}

watch([ host, category, stack ], () => {
    syncQuery();
    reload();
});

// Search: once typing pauses
let searchTimer: ReturnType<typeof setTimeout> | undefined;
watch(search, () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
        syncQuery();
        reload();
    }, 300);
});

// Hosts that come online later
watch(() => JSON.stringify(endpoints.value), (now, before) => {
    if (before !== undefined) {
        reload();
    }
});

onMounted(reload);

/**
 * An entry as a row of the table
 * @param entry Entry
 * @returns Row
 */
function rowOf(entry: ActivityEntry) {
    const date = new Date(entry.time);
    const words = actionWords(t, entry);
    return {
        key: `${entry.endpoint}#${entry.id}`,
        time: entry.time,
        localTime: date.toLocaleTimeString(locale.value, { hour: "2-digit",
            minute: "2-digit",
            second: "2-digit" }),
        localFull: date.toLocaleString(locale.value, { dateStyle: "full",
            timeStyle: "medium" }),
        utc: utcText(date),
        stack: entry.stack,
        to: `/compose/${entry.stack}` + (entry.endpoint ? `/${entry.endpoint}` : ""),
        // Without a stack (an image cleanup) the words start the line
        words: entry.stack ? words : words.replace(/^./, c => c.toUpperCase()),
        detail: showsDetail(entry) ? entry.detail : "",
        user: entry.username ?? "",
        endpoint: entry.endpoint,
        action: entry.action,
        kind: kindOf(entry.action),
        tone: toneOf(entry.action),
        icon: iconOf(entry.action),
    };
}

/** Entries grouped by local day, newest first */
const days = computed(() => dayGroups(entries.value, rowOf, t, locale.value));

/** The entries loaded, as a CSV file */
function exportCsv() {
    const cell = (v: string) => /[",\n;]/.test(v) ? `"${v.replace(/"/g, "\"\"")}"` : v;
    const lines = [ [ "time_utc", "host", "stack", "action", "service", "user", "detail" ].join(",") ];
    for (const entry of entries.value) {
        lines.push([ new Date(entry.time).toISOString(), entry.endpoint || "local", entry.stack, entry.action, entry.service ?? "", entry.username ?? "", entry.detail ?? "" ].map(v => cell(String(v))).join(","));
    }
    const url = URL.createObjectURL(new Blob([ lines.join("\n") + "\n" ], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    const now = new Date();
    a.download = `activity-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** "Clear filters" in the nothing-matches state */
function clearFilters() {
    category.value = "";
    stack.value = "";
    search.value = "";
    host.value = "*";
}
</script>

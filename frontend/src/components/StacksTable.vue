<template>
    <div class="stacks-table-wrap">
        <FilterTiles v-model="filter" :tiles="tiles" :ariaLabel="$t('filterStacks')" />

        <section class="dk-panel stacks-panel" aria-labelledby="stacks-table-title">
            <header class="dk-panel__head stacks-toolbar">
                <h2 id="stacks-table-title" class="visually-hidden">{{ $t("stacks") }}</h2>
                <div class="stacks-toolbar__search">
                    <font-awesome-icon icon="search" class="stacks-toolbar__search-icon" aria-hidden="true" />
                    <input v-model="search" type="search" class="form-control form-control-sm" :placeholder="$t('searchStacks')" :aria-label="$t('searchStacks')">
                </div>
            </header>

            <DkEmptyState v-if="all.length === 0" class="dk-panel__state" icon="layer-group" :title="$t('noStacksTitle')" :text="$t('noStacksText')">
                <DkButton to="/settings/git" size="sm" variant="outline-neutral" icon="code-branch">{{ $t("gitRepositories") }}</DkButton>
                <DkButton to="/templates" size="sm" variant="outline-neutral" icon="shapes">{{ $t("fromTemplate") }}</DkButton>
                <DkButton v-if="root.can('editor')" to="/compose" size="sm" variant="primary" icon="plus">{{ $t("newStack") }}</DkButton>
            </DkEmptyState>
            <DkEmptyState v-else-if="rows.length === 0" compact class="dk-panel__state" :title="$t('noMatchTitle')" :text="$t('noMatchText')">
                <DkButton size="sm" variant="outline-neutral" @click="clearFilters">{{ $t("clearFilters") }}</DkButton>
            </DkEmptyState>

            <table v-else class="stacks-table">
                <thead>
                    <tr>
                        <th v-for="col in columns" :key="col.key" scope="col" :class="{ num: col.num }" :aria-sort="col.sort && sortKey === col.key ? (sortDesc ? 'descending' : 'ascending') : undefined">
                            <button v-if="col.sort" type="button" class="stacks-table__sort" @click="sortBy(col.key)">
                                {{ col.label }}
                                <font-awesome-icon :icon="sortKey !== col.key ? 'sort' : sortDesc ? 'sort-down' : 'sort-up'" aria-hidden="true" />
                            </button>
                            <template v-else>{{ col.label }}</template>
                        </th>
                        <th scope="col" class="stacks-table__actions"><span class="visually-hidden">{{ $t("actions") }}</span></th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="row in rows" :key="row.key" :class="{ 'stacks-table__row--dim': !row.stack.isManagedByKontama }" @click="open(row, $event)">
                        <th scope="row" class="stacks-table__name">
                            <router-link :to="row.url">{{ row.stack.name }}</router-link>
                        </th>
                        <td>
                            <DkStatus v-if="row.degraded" state="degraded" :label="$t('degradedSummary', [ row.summary?.up, row.summary?.containers ])" pill />
                            <DkStatus v-else :status="row.stack.status" pill />
                        </td>
                        <td class="num stacks-table__mono">{{ row.summary && row.summary.containers > 0 ? `${row.summary.up}/${row.summary.containers}` : "—" }}</td>
                        <td class="num stacks-table__mono">{{ row.cpu === undefined ? "—" : `${row.cpu.toFixed(1)}%` }}</td>
                        <td class="num stacks-table__mono">{{ row.memory === undefined ? "—" : formatBytes(row.memory) }}</td>
                        <td>
                            <GitStatePill v-if="row.stack.git" :summary="row.stack.git" />
                            <span v-else class="stacks-table__none">—</span>
                        </td>
                        <td>
                            <span v-if="row.updates > 0" class="stacks-table__updates">{{ $t("imageUpdateCount", [ row.updates ], row.updates) }}</span>
                            <span v-else class="stacks-table__none">—</span>
                        </td>
                        <td v-if="scansShown" class="stacks-table__vulns">
                            <VulnBadges v-if="row.vulns && row.vulns.scanned > 0" :counts="row.vulns.counts" compact />
                            <span v-else class="stacks-table__none">—</span>
                        </td>
                        <td v-if="$root && $root.agentCount > 1">{{ row.host }}</td>
                        <td class="stacks-table__actions">
                            <StackRowActions v-if="row.stack.isManagedByKontama" :stack="row.stack" :url="row.url" />
                        </td>
                    </tr>
                </tbody>
            </table>
        </section>
    </div>
</template>

<script setup lang="ts">
/**
 * All stacks of all hosts as a table (desktop Stacks page): status,
 * containers up, CPU, memory, Git state and image updates, with filters,
 * search and sorting. A row opens the stack; its last cell has the stack's
 * actions (start, stop, restart, update, …).
 */
import DkEmptyState from "./ui/DkEmptyState.vue";
import DkButton from "./ui/DkButton.vue";
import { computed, getCurrentInstance, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import DkStatus from "./ui/DkStatus.vue";
import FilterTiles from "./FilterTiles.vue";
import GitStatePill from "./git/GitStatePill.vue";
import StackRowActions from "./StackRowActions.vue";
import VulnBadges from "./scans/VulnBadges.vue";
import { severityWeight } from "./scans/scans";
import type { ScanCounts } from "./scans/scans";
import { gitState } from "./git/git";
import type { GitSummary } from "./git/git";
import { onlineEndpoints, releaseHosts, requestAgent, stackSummary, useHosts } from "./hostData";
import type { StackSummary } from "./hostData";
import type { ImageUpdateReport } from "./dashboard/images";
import { formatBytes } from "./stack/stackDetails";
import { EXITED, RUNNING } from "../../../common/util-common";

interface ListStack {
    name: string;
    endpoint?: string;
    status: number;
    isManagedByKontama: boolean;
    git?: GitSummary;
}

interface Row {
    key: string;
    stack: ListStack;
    url: string;
    host: string;
    summary: StackSummary | undefined;
    degraded: boolean;
    cpu: number | undefined;
    memory: number | undefined;
    updates: number;
    /** Findings of its images, from the host's stored scans */
    vulns?: StackScan;
}

interface StackScan {
    counts: ScanCounts;
    images: number;
    scanned: number;
}

type SortKey = "name" | "status" | "containers" | "cpu" | "memory" | "git" | "updates" | "vulns" | "host";

const { t } = useI18n();
const router = useRouter();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

useHosts(root);
onBeforeUnmount(releaseHosts);

// Image updates per stack, from each host's last check
const reports = ref<Record<string, ImageUpdateReport>>({});
let timer: ReturnType<typeof setInterval> | undefined;

// Vulnerability findings per stack, for hosts with scans on
const stackScans = ref<Record<string, Record<string, StackScan>>>({});
const scansShown = computed(() => Object.keys(stackScans.value).length > 0);

/** Load each host's image update report and scan findings */
async function loadReports() {
    const next: Record<string, ImageUpdateReport> = {};
    const scans: Record<string, Record<string, StackScan>> = {};
    await Promise.all(onlineEndpoints().map(async (endpoint) => {
        const [ res, scanRes ] = await Promise.all([
            requestAgent(endpoint, "imageUpdates"),
            requestAgent(endpoint, "stackScans"),
        ]);
        if (res.ok) {
            next[endpoint] = res.report as ImageUpdateReport;
        }
        if (scanRes.ok && scanRes.enabled) {
            scans[endpoint] = scanRes.stacks as Record<string, StackScan>;
        }
    }));
    reports.value = next;
    stackScans.value = scans;
}
onMounted(() => {
    loadReports();
    timer = setInterval(loadReports, 5 * 60_000);
});
// After a page load the hosts come online only after mounting: load again then
// (JSON, not join: this host is the endpoint "", so [] and [""] join alike)
watch(() => JSON.stringify(onlineEndpoints()), () => loadReports());
onBeforeUnmount(() => clearInterval(timer));

const all = computed<Row[]>(() => (Object.values(root.completeStackList ?? {}) as ListStack[]).map((stack) => {
    const endpoint = stack.endpoint ?? "";
    const summary = stackSummary(stack);
    const images = reports.value[endpoint]?.stacks?.[stack.name] ?? [];
    return {
        key: `${stack.name}_${endpoint}`,
        stack,
        url: `/compose/${stack.name}${endpoint ? "/" + endpoint : ""}`,
        host: endpoint ? root.endpointDisplayFunction(endpoint) : t("thisHost"),
        summary,
        degraded: stack.status === RUNNING && !!summary && summary.up < summary.containers,
        cpu: stack.status === RUNNING ? summary?.cpu : undefined,
        memory: stack.status === RUNNING ? summary?.memoryBytes : undefined,
        updates: images.filter(image => image.status === "update").length,
        vulns: stackScans.value[endpoint]?.[stack.name],
    };
}));

// Filters
const filter = ref("all");
const search = ref("");

const group = (row: Row) => row.stack.status === RUNNING ? "active" : row.stack.status === EXITED ? "exited" : "inactive";
const needsLook = (row: Row) => row.degraded || row.stack.status === EXITED || (row.stack.git ? gitState(row.stack.git) !== "synced" : false) || row.updates > 0;

const hostsText = (n: number) => t("hostCount", [ n ], n);

const tiles = computed(() => {
    const count = (fn: (row: Row) => boolean) => all.value.filter(fn).length;
    const running = all.value.filter(row => row.stack.status === RUNNING);
    const cpu = running.reduce((sum, row) => sum + (row.cpu ?? 0), 0);
    const memory = running.reduce((sum, row) => sum + (row.memory ?? 0), 0);
    return [
        { key: "all",
            label: t("allStacks"),
            count: all.value.length,
            sub: hostsText(new Set(all.value.map(row => row.stack.endpoint ?? "")).size) },
        { key: "active",
            label: t("active"),
            count: count(row => group(row) === "active"),
            sub: `${cpu.toFixed(1)}% CPU · ${formatBytes(memory)}` },
        { key: "exited",
            label: t("exited"),
            count: count(row => group(row) === "exited"),
            sub: t("stoppedWithError"),
            tone: count(row => group(row) === "exited") > 0 ? "warning" as const : "" as const },
        { key: "inactive",
            label: t("inactive"),
            count: count(row => group(row) === "inactive"),
            sub: t("notStarted") },
        { key: "attention",
            label: t("needsAttention"),
            count: count(needsLook),
            sub: t("needsAttentionSub"),
            tone: count(needsLook) > 0 ? "attention" as const : "" as const },
    ];
});

// Sorting
const sortKey = ref<SortKey>("status");
const sortDesc = ref(false);
const STATUS_ORDER = [ RUNNING, EXITED ];

/**
 * Sort by a column; again to flip
 * @param key Column
 */
function sortBy(key: SortKey) {
    if (sortKey.value === key) {
        sortDesc.value = !sortDesc.value;
    } else {
        sortKey.value = key;
        // Numbers: biggest first
        sortDesc.value = [ "cpu", "memory", "containers", "updates", "vulns" ].includes(key);
    }
}

const sortValue = (row: Row): string | number => {
    switch (sortKey.value) {
        case "name": return row.stack.name;
        case "status": {
            const index = STATUS_ORDER.indexOf(row.stack.status);
            return (row.degraded ? 0 : 1) + (index === -1 ? STATUS_ORDER.length : index) * 2;
        }
        case "containers": return row.summary?.containers ?? -1;
        case "cpu": return row.cpu ?? -1;
        case "memory": return row.memory ?? -1;
        case "git": return row.stack.git ? [ "error", "both", "behind", "drift", "synced" ].indexOf(gitState(row.stack.git)) : 9;
        case "updates": return row.updates;
        case "vulns": return row.vulns && row.vulns.scanned > 0 ? severityWeight(row.vulns.counts) : -1;
        case "host": return row.host;
    }
};

const rows = computed(() => {
    const query = search.value.trim().toLowerCase();
    const list = all.value.filter((row) => {
        if (query && !row.stack.name.toLowerCase().includes(query)) {
            return false;
        }
        if (filter.value === "attention") {
            return needsLook(row);
        }
        return filter.value === "all" || group(row) === filter.value;
    });
    return list.sort((a, b) => {
        // Stacks Kontama doesn't manage last
        if (a.stack.isManagedByKontama !== b.stack.isManagedByKontama) {
            return a.stack.isManagedByKontama ? -1 : 1;
        }
        const x = sortValue(a);
        const y = sortValue(b);
        const order = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
        return (sortDesc.value ? -order : order) || a.stack.name.localeCompare(b.stack.name);
    });
});

// Every column sorts; numbers align right
const NUMERIC: SortKey[] = [ "containers", "cpu", "memory" ];
const columns = computed(() => {
    const keys: [SortKey, string][] = [
        [ "name", "stack" ],
        [ "status", "Status" ],
        [ "containers", "containers" ],
        [ "cpu", "cpu" ],
        [ "memory", "memory" ],
        [ "git", "git" ],
        [ "updates", "imageUpdates" ],
        ...(scansShown.value ? [ [ "vulns", "vulnerabilities" ] as [SortKey, string] ] : []),
        ...(root.agentCount > 1 ? [ [ "host", "host" ] as [SortKey, string] ] : []),
    ];
    return keys.map(([ key, label ]) => ({
        key,
        label: t(label),
        sort: true,
        num: NUMERIC.includes(key),
    }));
});

/**
 * A click anywhere on the row opens the stack (the name is the real link, for keyboards)
 * @param row Row
 * @param event Click
 */
function open(row: Row, event: MouseEvent) {
    if ((event.target as HTMLElement).closest("a, button, .stacks-table__actions")) {
        return;
    }
    router.push(row.url);
}

/** "Clear filters" in the nothing-matches state */
function clearFilters() {
    search.value = "";
    filter.value = "all";
}
</script>

<style scoped lang="scss">
.stacks-panel {
    overflow-x: auto;
}

.stacks-toolbar__search {
    position: relative;
    flex: 0 1 320px;

    input {
        padding-left: 32px;
    }
}

.stacks-toolbar__search-icon {
    position: absolute;
    top: 50%;
    left: 11px;
    color: var(--dk-color-placeholder);
    font-size: 0.8rem;
    transform: translateY(-50%);
}

.stacks-table {
    width: 100%;
    border-collapse: collapse;

    th,
    td {
        padding: var(--dk-space-2) var(--dk-space-4);
        border-top: 1px solid var(--dk-color-border);
        vertical-align: middle;
        white-space: nowrap;
    }

    thead th {
        border-top: 0;
        color: var(--dk-color-text-muted);
        font-size: var(--dk-font-size-xs);
        font-weight: 500;
    }

    tbody tr {
        cursor: pointer;

        &:hover {
            background: var(--dk-color-hover);
        }
    }

    .num {
        text-align: right;
    }
}

.stacks-table .stacks-table__actions {
    width: 1%;
    padding-right: var(--dk-space-3);
    cursor: default;
}

.stacks-table__sort {
    display: inline-flex;
    align-items: center;
    gap: 0.4em;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;

    svg {
        opacity: 0.6;
    }
}

.stacks-table__name a {
    color: var(--dk-color-text-strong);
    font-weight: 600;
    text-decoration: none;

    &:hover,
    &:focus-visible {
        text-decoration: underline;
    }
}

.stacks-table__row--dim .stacks-table__name a {
    color: var(--dk-color-text-muted);
    font-weight: 500;
}

.stacks-table__mono {
    font-size: var(--dk-font-size-sm);
    font-variant-numeric: tabular-nums;
}

.stacks-table__none {
    color: var(--dk-color-text-faint);
}

.stacks-table__updates {
    padding: 1px 8px;
    border-radius: var(--dk-radius-pill);
    background: color-mix(in srgb, var(--dk-color-action) 18%, transparent);
    color: var(--dk-color-action-text);
    font-size: var(--dk-font-size-xs);
    font-weight: 500;
}
</style>

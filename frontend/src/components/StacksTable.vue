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
                <span class="stacks-toolbar__spacer" />
                <DkTableTools :table="table" />
            </header>

            <DkEmptyState v-if="all.length === 0" class="dk-panel__state" icon="layer-group" :title="$t('noStacksTitle')" :text="$t('noStacksText')">
                <DkButton :to="hostLink('/settings/git')" size="sm" variant="outline-neutral" icon="code-branch">{{ $t("gitRepositories") }}</DkButton>
                <DkButton :to="hostLink('/templates')" size="sm" variant="outline-neutral" icon="shapes">{{ $t("fromTemplate") }}</DkButton>
                <DkButton needs="editor" to="/compose" size="sm" variant="primary" icon="plus">{{ $t("newStack") }}</DkButton>
            </DkEmptyState>
            <DkEmptyState v-else-if="rows.length === 0" compact class="dk-panel__state" :title="$t('noMatchTitle')" :text="$t('noMatchText')">
                <DkButton size="sm" variant="outline-neutral" @click="clearFilters">{{ $t("clearFilters") }}</DkButton>
            </DkEmptyState>

            <DkDataTable
                v-else
                :table="table"
                table-class="stacks-table"
                sort-class="stacks-table__sort"
                :sort-key="sortKey"
                :sort-desc="sortDesc"
                :row-class="row => ({ 'stacks-table__row--dim': !row.stack.isManagedByKontama })"
                :row-attrs="row => ({ 'data-stack': row.stack.name })"
                :select-all-label="$t('selectAllStacks')"
                :select-label="row => $t('selectVolume', [ row.stack.name ])"
                :unselectable-title="root.can('editor') ? () => $t('stackNotManaged') : undefined"
                @sort="sortBy($event as SortKey)"
                @row-click="open"
            >
                <template #bulk="{ rows: picked }">
                    <DkButton size="sm" variant="outline-neutral" icon="play" :disabled="!!working || picked.every(isRunning)" @click="runAll('startStack')">{{ $t("startStack") }}</DkButton>
                    <DkButton size="sm" variant="outline-neutral" icon="stop" :disabled="!!working || !picked.some(isRunning)" @click="runAll('stopStack')">{{ $t("stopStack") }}</DkButton>
                    <DkButton size="sm" variant="outline-neutral" icon="rotate" :disabled="!!working || !picked.some(isRunning)" @click="runAll('restartStack')">{{ $t("restartStack") }}</DkButton>
                    <DkButton size="sm" variant="outline-neutral" icon="cloud-arrow-down" :disabled="!!working" @click="showBulkUpdate = true">{{ $t("updateStack") }}</DkButton>
                    <span v-if="working" class="stacks-table__working" role="status">{{ working }}</span>
                </template>
                <template #cell-name="{ row }"><router-link :to="row.url">{{ row.stack.name }}</router-link></template>
                <template #cell-status="{ row }">
                    <DkStatus v-if="row.degraded" state="degraded" :label="$t('degradedSummary', [ row.summary?.up, row.summary?.containers ])" pill />
                    <DkStatus v-else :status="row.stack.status" pill />
                </template>
                <template #cell-containers="{ row }">{{ row.summary && row.summary.containers > 0 ? `${row.summary.up}/${row.summary.containers}` : "—" }}</template>
                <template #cell-cpu="{ row }">{{ row.cpu === undefined ? "—" : `${row.cpu.toFixed(1)}%` }}</template>
                <template #cell-memory="{ row }">{{ row.memory === undefined ? "—" : formatBytes(row.memory) }}</template>
                <template #cell-git="{ row }">
                    <GitStatePill v-if="row.stack.git" :summary="row.stack.git" />
                    <span v-else class="stacks-table__none">—</span>
                </template>
                <template #cell-updates="{ row }">
                    <span v-if="row.updates > 0" class="stacks-table__updates">{{ $t("imageUpdateCount", [ row.updates ], row.updates) }}</span>
                    <span v-else class="stacks-table__none">—</span>
                </template>
                <template #cell-vulns="{ row }">
                    <VulnBadges v-if="row.vulns && row.vulns.scanned > 0" :counts="row.vulns.counts" compact />
                    <span v-else class="stacks-table__none">—</span>
                </template>
                <template #cell-security="{ row }">
                    <SecurityGrade v-if="row.stack.security" :security="row.stack.security" compact />
                    <span v-else class="stacks-table__none">—</span>
                </template>
                <template #cell-host="{ row }">{{ row.host }}</template>
                <template #actions="{ row }">
                    <StackRowActions v-if="row.stack.isManagedByKontama" :stack="row.stack" :url="row.url" />
                </template>
            </DkDataTable>
        </section>

        <DkModal v-model="showBulkUpdate" :title="$t('bulkUpdateTitle', [ table.selectedRows.value.length ])" :ok-title="$t('updateStack')" @ok="runAll('updateStack', { backup: bulkBackup })">
            <p>{{ $t("bulkUpdateMsg") }}</p>
            <ul class="stacks-bulk-list">
                <li v-for="row in table.selectedRows.value" :key="row.key"><code>{{ row.stack.name }}</code><span v-if="$root && $root.agentCount > 1" class="stacks-table__none"> · {{ row.host }}</span></li>
            </ul>
            <div class="form-check mb-0">
                <input id="stacks-bulk-backup" v-model="bulkBackup" class="form-check-input" type="checkbox">
                <label for="stacks-bulk-backup" class="form-check-label">{{ $t("jobBackupFirst") }}</label>
            </div>
        </DkModal>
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
import DkModal from "./ui/DkModal.vue";
import DkDataTable from "./ui/DkDataTable.vue";
import DkTableTools from "./ui/DkTableTools.vue";
import { useDataTable, type DkColumn } from "./ui/dataTable";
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
import SecurityGrade from "./stack/SecurityGrade.vue";
import type { StackSecurity } from "./stack/SecurityGrade.vue";
import { EXITED, RUNNING } from "../../../common/util-common";
import { finishTask, startTask } from "../tasks";
import { hostLink } from "../hosts";

interface ListStack {
    name: string;
    endpoint?: string;
    status: number;
    isManagedByKontama: boolean;
    git?: GitSummary;
    /** Hardening grade, from hosts that work it out */
    security?: StackSecurity | null;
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

type SortKey = "name" | "status" | "containers" | "cpu" | "memory" | "git" | "updates" | "vulns" | "security" | "host";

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
        sortDesc.value = [ "cpu", "memory", "containers", "updates", "vulns", "security" ].includes(key);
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
        // Worst first when sorted descending; no grade at the end
        case "security": return row.stack.security ? "ABCDF".indexOf(row.stack.security.grade) : -1;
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
const columns = computed((): DkColumn<Row>[] => [
    { key: "name",
        label: t("stack"),
        sortable: true,
        rowHeader: true,
        hideable: false,
        class: "stacks-table__name",
        export: row => row.stack.name },
    { key: "status",
        label: t("Status"),
        sortable: true,
        export: row => row.degraded ? "degraded" : row.stack.status === RUNNING ? "running" : row.stack.status === EXITED ? "exited" : "inactive" },
    { key: "containers",
        label: t("containers"),
        sortable: true,
        num: true,
        class: "stacks-table__mono",
        export: row => row.summary && row.summary.containers > 0 ? `${row.summary.up}/${row.summary.containers}` : "" },
    { key: "cpu",
        label: t("cpu"),
        sortable: true,
        num: true,
        class: "stacks-table__mono",
        export: row => row.cpu === undefined ? "" : Number(row.cpu.toFixed(2)) },
    { key: "memory",
        label: t("memory"),
        sortable: true,
        num: true,
        class: "stacks-table__mono",
        export: row => row.memory ?? "" },
    { key: "git",
        label: t("git"),
        sortable: true,
        export: row => row.stack.git ? gitState(row.stack.git) : "" },
    { key: "updates",
        label: t("imageUpdates"),
        sortable: true,
        export: row => row.updates },
    ...(scansShown.value ? [{ key: "vulns",
        label: t("vulnerabilities"),
        sortable: true,
        class: "stacks-table__vulns",
        export: (row: Row) => row.vulns && row.vulns.scanned > 0 ? JSON.stringify(row.vulns.counts) : "" }] : []),
    { key: "security",
        label: t("securityGradeColumn"),
        sortable: true,
        export: row => row.stack.security?.grade ?? "" },
    ...(root.agentCount > 1 ? [{ key: "host",
        label: t("host"),
        sortable: true }] : []),
]);

const table = useDataTable<Row>({
    id: "stacks",
    columns: () => columns.value,
    rows: () => rows.value,
    rowKey: row => row.key,
    selectable: row => row.stack.isManagedByKontama && root.can("editor"),
    exportName: "stacks",
});

// Actions on the selected stacks
type BulkAction = "startStack" | "stopStack" | "restartStack" | "updateStack";
const working = ref("");
const showBulkUpdate = ref(false);
const bulkBackup = ref(true);
const isRunning = (row: Row) => row.stack.status === RUNNING;

/**
 * Run an action on each selected stack it fits, one after another
 * @param action Socket event
 * @param options Options of the update
 */
async function runAll(action: BulkAction, options?: { backup: boolean }) {
    showBulkUpdate.value = false;
    const picked = table.selectedRows.value.filter(row => action === "startStack" ? !isRunning(row) : action === "updateStack" ? true : isRunning(row));
    // One task in the notification centre for the whole run
    const task = startTask(`bulk_${action}`, "", "", "/stacks");
    task.count = picked.length;
    let done = 0;
    for (const [ index, row ] of picked.entries()) {
        working.value = t("bulkWorking", [ row.stack.name, index + 1, picked.length ]);
        task.progress = t("taskOf", [ index + 1, picked.length ]);
        const args: unknown[] = [ row.stack.name, ...(options ? [ options ] : []) ];
        const res = await new Promise<{ ok: boolean; msg?: string }>(resolve => root.emitAgentUntracked(row.stack.endpoint ?? "", action, ...args, resolve));
        if (res.ok) {
            done++;
        } else {
            root.toastRes({ ok: false,
                msg: `${row.stack.name}: ${res.msg ?? ""}` });
        }
    }
    working.value = "";
    finishTask(task, done === picked.length, t("bulkDone", [ done, picked.length ]));
    table.clearSelection();
}

/**
 * A click anywhere on the row opens the stack (the name is the real link, for keyboards)
 * @param row Row
 * @param event Click
 */
function open(row: Row, event: MouseEvent) {
    if ((event.target as HTMLElement).closest("a, button, input, label, .dk-table__actions, .dk-table__check")) {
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

.stacks-toolbar__spacer {
    flex: 1 1 auto;
}

.stacks-panel :deep(.stacks-table tbody tr) {
    cursor: pointer;
}

.stacks-panel :deep(.stacks-table td),
.stacks-panel :deep(.stacks-table th) {
    white-space: nowrap;
}

.stacks-table__working {
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);
}

.stacks-bulk-list {
    max-height: 200px;
    overflow-y: auto;
}

.stacks-panel :deep(.stacks-table__name) a {
    color: var(--dk-color-text-strong);
    font-weight: 600;
    text-decoration: none;

    &:hover,
    &:focus-visible {
        text-decoration: underline;
    }
}

.stacks-table__row--dim .stacks-panel :deep(.stacks-table__name) a {
    color: var(--dk-color-text-muted);
    font-weight: 500;
}

.stacks-panel :deep(.stacks-table__mono) {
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

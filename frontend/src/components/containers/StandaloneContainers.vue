<template>
    <section v-if="rows.length > 0 || problems.length > 0" class="dk-panel standalone" aria-labelledby="standalone-title" data-testid="standalone-containers">
        <header class="dk-panel__head">
            <h2 id="standalone-title" class="dk-panel__title">
                <button type="button" class="standalone__toggle" :aria-expanded="open" aria-controls="standalone-body" @click="open = !open">
                    <font-awesome-icon :icon="open ? 'chevron-down' : 'chevron-right'" class="standalone__chevron" aria-hidden="true" />
                    {{ $t("standaloneContainers") }} <span class="dk-panel__count">{{ rows.length }}</span>
                </button>
            </h2>
            <template v-if="open && !root.isMobile && rows.length > 0">
                <span class="standalone__spacer" />
                <DkTableTools :table="table" />
            </template>
        </header>

        <div v-if="open" id="standalone-body">
            <p class="standalone__hint">{{ $t("standaloneContainersHint") }}</p>
            <p v-for="problem in problems" :key="problem" class="standalone__problem" role="status">
                <font-awesome-icon icon="triangle-exclamation" aria-hidden="true" /> {{ problem }}
            </p>

            <DkDataTable
                v-if="!root.isMobile && rows.length > 0"
                :table="table"
                table-class="standalone-table"
                :sort-key="sortKey"
                :sort-desc="sortDesc"
                :row-attrs="row => ({ 'data-container': row.name, 'data-host': row.endpoint })"
                @sort="sortBy($event as SortKey)"
            >
                <template #cell-name="{ row }">
                    {{ row.name }}
                    <span v-if="row.own" class="standalone__own" :title="$t('containerOwnTitle')">{{ $t("containerOwn") }}</span>
                </template>
                <template #cell-state="{ row }"><DkStatus :state="shownState(row)" pill /></template>
                <template #cell-image="{ row }"><span class="standalone__mono" :title="row.image">{{ row.image }}</span></template>
                <template #cell-ports="{ row }">
                    <div v-for="port in row.ports" :key="portText(port)" class="standalone__mono standalone__port">{{ portText(port) }}</div>
                    <span v-if="row.ports.length === 0" class="standalone__none">—</span>
                </template>
                <template #cell-cpu="{ row }">{{ row.cpu === undefined ? "—" : `${row.cpu.toFixed(1)}%` }}</template>
                <template #cell-memory="{ row }">{{ row.memory === undefined ? "—" : formatBytes(row.memory) }}</template>
                <template #actions="{ row }">
                    <ContainerActions :container="row" :busy="busy.has(row.key)" @run="run(row, $event)" @remove="removeTarget = row" @logs="logsOf = row" />
                </template>
            </DkDataTable>

            <ul v-else-if="rows.length > 0" class="standalone-cards">
                <li v-for="row in rows" :key="row.key" class="standalone-card" :data-container="row.name" :data-host="row.endpoint">
                    <div class="standalone-card__top">
                        <strong class="standalone-card__name">{{ row.name }}</strong>
                        <span v-if="row.own" class="standalone__own" :title="$t('containerOwnTitle')">{{ $t("containerOwn") }}</span>
                        <DkStatus :state="shownState(row)" pill class="standalone-card__state" />
                    </div>
                    <div class="standalone-card__meta">
                        <span class="standalone__mono">{{ row.image }}</span>
                        <span v-for="port in row.ports" :key="portText(port)" class="standalone__mono">{{ portText(port) }}</span>
                        <span v-if="row.cpu !== undefined">{{ $t("cpu") }} {{ row.cpu.toFixed(1) }}%</span>
                        <span v-if="row.memory !== undefined">{{ formatBytes(row.memory) }}</span>
                        <span v-if="root.agentCount > 1">{{ row.host }}</span>
                    </div>
                    <ContainerActions :container="row" :busy="busy.has(row.key)" @run="run(row, $event)" @remove="removeTarget = row" @logs="logsOf = row" />
                </li>
            </ul>
        </div>

        <ContainerLogs v-if="logsOf" :container="logsOf" @close="logsOf = null" />

        <DkDangerDialog
            :model-value="!!removeTarget"
            :title="$t('containerRemoveTitle', [ removeTarget?.name ])"
            :ok-title="$t('containerRemove')"
            :impact="impact"
            :confirm-text="removeTarget?.name"
            @update:model-value="removeTarget = $event ? removeTarget : null"
            @ok="remove"
        >
            <template v-if="removeTarget && removeTarget.anonymousVolumes.length > 0">
                <p class="mb-1">{{ $t(losesVolumes ? "containerRemoveAutoVolumes" : "containerRemoveKeeps", [ removeTarget.anonymousVolumes.length ], removeTarget.anonymousVolumes.length) }}</p>
                <ul class="standalone__volumes">
                    <li v-for="volume in removeTarget.anonymousVolumes" :key="volume"><code>{{ volume }}</code></li>
                </ul>
            </template>
        </DkDangerDialog>
    </section>
</template>

<script setup lang="ts">
/**
 * The group "Containers without a stack" on the Stacks page: containers of
 * every online host that were made with `docker run` or by another tool,
 * with start, stop, restart, logs and remove. Hidden when there are none.
 * CPU and memory come from the shared host data (hostData.ts).
 */
import { computed, getCurrentInstance, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import DkDangerDialog from "../ui/DkDangerDialog.vue";
import DkDataTable from "../ui/DkDataTable.vue";
import DkStatus from "../ui/DkStatus.vue";
import DkTableTools from "../ui/DkTableTools.vue";
import { reasonArgs } from "../ui/dangerReason";
import { useDataTable, type DkColumn } from "../ui/dataTable";
import { forceOptions, handleBlocked, type BlockedAction } from "../enforcement/enforcement";
import { hosts, memoryBytes, onlineEndpoints, releaseHosts, requestAgent, useHosts } from "../hostData";
import { formatBytes } from "../stack/stackDetails";
import ContainerActions from "./ContainerActions.vue";
import ContainerLogs from "./ContainerLogs.vue";
import { isActive, portText, shownState, type ContainerAction, type ContainerRow, type StandaloneContainer } from "./containers";

type SortKey = "name" | "state" | "image" | "cpu" | "memory" | "host";
type Answer = { ok: boolean; msg?: string; msgi18n?: boolean; blocked?: unknown };

const OPEN_KEY = "kontama.standaloneOpen";
const INTERVAL = 15_000;

const { t, te } = useI18n();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

/** Folded or not, kept in this browser */
const open = ref(localStorage.getItem(OPEN_KEY) !== "0");
watch(open, value => localStorage.setItem(OPEN_KEY, value ? "1" : "0"));

// Loading, per host
const lists = reactive<Record<string, StandaloneContainer[]>>({});
/** Why a host's list is missing: its message, "" when it didn't answer */
const failed = reactive<Record<string, string>>({});
const loading = new Set<string>();
let timer: ReturnType<typeof setInterval> | undefined;

/**
 * Load a host's containers
 * @param endpoint Host
 */
async function load(endpoint: string) {
    if (loading.has(endpoint)) {
        return;
    }
    loading.add(endpoint);
    const res = await requestAgent(endpoint, "containerList");
    loading.delete(endpoint);
    if (res.ok) {
        lists[endpoint] = res.containers as StandaloneContainer[];
        delete failed[endpoint];
    } else {
        const msg = typeof res.msg === "string" ? res.msg : "";
        failed[endpoint] = res.timedOut ? "" : (te(msg) ? t(msg) : msg) || t("actionFailed");
    }
}

/** Load every online host */
function loadAll() {
    if (document.visibilityState !== "hidden") {
        onlineEndpoints().forEach(load);
    }
}

useHosts(root);
onMounted(() => {
    loadAll();
    timer = setInterval(loadAll, INTERVAL);
});
// Hosts come online after the page loaded
watch(() => JSON.stringify(onlineEndpoints()), loadAll);
onBeforeUnmount(() => {
    clearInterval(timer);
    releaseHosts();
});

const hostName = (endpoint: string) => endpoint ? root.endpointDisplayFunction(endpoint) : t("thisHost");

const problems = computed(() => onlineEndpoints().filter(endpoint => endpoint in failed).map(endpoint =>
    failed[endpoint] ? t("containersLoadFailed", [ hostName(endpoint), failed[endpoint] ]) : t("containersNoAnswer", [ hostName(endpoint) ])));

// Sorting
const sortKey = ref<SortKey>("name");
const sortDesc = ref(false);

/**
 * Sort by a column; again to turn the order around
 * @param key Column
 */
function sortBy(key: SortKey) {
    if (sortKey.value === key) {
        sortDesc.value = !sortDesc.value;
    } else {
        sortKey.value = key;
        // Numbers: biggest first
        sortDesc.value = key === "cpu" || key === "memory";
    }
}

const rows = computed<ContainerRow[]>(() => {
    const all = onlineEndpoints().flatMap(endpoint => (lists[endpoint] ?? []).map((container) => {
        const stat = container.state === "running" ? hosts[endpoint]?.stats?.[container.name] : undefined;
        return { ...container,
            key: `${endpoint}/${container.id}`,
            endpoint,
            host: hostName(endpoint),
            cpu: stat ? parseFloat(stat.CPUPerc) || 0 : undefined,
            memory: stat ? memoryBytes(stat) : undefined };
    }));
    const value = (row: ContainerRow) => sortKey.value === "state" ? shownState(row) : row[sortKey.value] ?? -1;
    return all.sort((a, b) => {
        const x = value(a);
        const y = value(b);
        const order = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
        return (sortDesc.value ? -order : order) || a.name.localeCompare(b.name) || a.host.localeCompare(b.host);
    });
});

const columns = computed((): DkColumn<ContainerRow>[] => [
    { key: "name",
        label: t("container", 1),
        sortable: true,
        rowHeader: true,
        hideable: false,
        class: "standalone-table__name" },
    { key: "state",
        label: t("Status"),
        sortable: true,
        export: row => shownState(row) },
    { key: "image",
        label: t("image"),
        sortable: true,
        class: "standalone-table__image" },
    { key: "ports",
        label: t("templatePorts"),
        export: row => row.ports.map(portText).join(", ") },
    { key: "cpu",
        label: t("cpu"),
        sortable: true,
        num: true },
    { key: "memory",
        label: t("memory"),
        sortable: true,
        num: true },
    ...(root.agentCount > 1 ? [{ key: "host",
        label: t("host"),
        sortable: true }] : []),
]);

const table = useDataTable<ContainerRow>({
    id: "standalone",
    columns: () => columns.value,
    rows: () => rows.value,
    rowKey: row => row.key,
    exportName: "containers",
});

// Actions
const busy = reactive(new Set<string>());
const removeTarget = ref<ContainerRow | null>(null);
const logsOf = ref<ContainerRow | null>(null);

/** Actions enforcement may block, and what the dialog calls them */
const GATED: Partial<Record<ContainerAction, BlockedAction>> = {
    startContainer: "start",
    restartContainer: "restart",
};

/**
 * Start, stop or restart a container
 * @param row Container
 * @param action Socket event
 * @param force Go ahead although enforcement blocked it
 */
function run(row: ContainerRow, action: ContainerAction, force = false) {
    busy.add(row.key);
    const gated = GATED[action];
    root.emitAgent(row.endpoint, action, row.name, ...(gated ? [ forceOptions(force) ] : []), (res: Answer) => {
        busy.delete(row.key);
        load(row.endpoint);
        if (gated && handleBlocked(res, gated, () => run(row, action, true))) {
            return;
        }
        root.toastRes(res);
    });
}

/** It stops, and Docker then deletes its anonymous volumes with it */
const losesVolumes = computed(() => !!removeTarget.value?.autoRemove && isActive(removeTarget.value));

const impact = computed(() => {
    const target = removeTarget.value;
    if (!target) {
        return [];
    }
    return [
        ...(isActive(target) ? [ t(target.autoRemove ? "containerRemoveAuto" : "containerRemoveStops") ] : []),
        t("containerRemoveLayer"),
        t("containerRemoveNoFile"),
    ];
});

/**
 * Remove the container in the dialog
 * @param reason Why, optional: into the audit log
 */
function remove(reason: string) {
    const row = removeTarget.value;
    if (!row) {
        return;
    }
    busy.add(row.key);
    root.emitAgent(row.endpoint, "removeContainer", row.name, ...reasonArgs(reason), (res: Answer) => {
        busy.delete(row.key);
        root.toastRes(res);
        load(row.endpoint);
    });
}
</script>

<style scoped lang="scss">
.standalone {
    margin-top: var(--dk-space-4);
}

.standalone__toggle {
    display: inline-flex;
    align-items: center;
    gap: var(--dk-space-2);
    padding: var(--dk-space-1) 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
}

.standalone__chevron {
    width: 12px;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
}

.standalone__spacer {
    flex: 1 1 auto;
}

.standalone__hint,
.standalone__problem {
    margin: 0;
    padding: 0 var(--dk-space-4) var(--dk-space-3);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);
}

.standalone__problem {
    color: var(--dk-color-text);
}

.standalone__own {
    display: inline-block;
    padding: 0 var(--dk-space-2);
    border-radius: var(--dk-radius-pill);
    background: var(--dk-color-hover);
    color: var(--dk-color-text);
    font-size: var(--dk-font-size-xs);
    font-weight: 500;
}

.standalone__mono {
    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-sm);
}

.standalone__port {
    white-space: nowrap;
}

.standalone__none {
    color: var(--dk-color-text-faint);
}

.standalone :deep(.standalone-table__image) {
    max-width: 280px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.standalone__volumes {
    margin: 0;
    padding-left: var(--dk-space-4);
    overflow-wrap: anywhere;
}

.standalone-cards {
    margin: 0;
    padding: 0 var(--dk-space-3) var(--dk-space-3);
    list-style: none;
}

.standalone-card {
    display: flex;
    flex-direction: column;
    gap: var(--dk-space-2);
    padding: var(--dk-space-3);
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-sm);

    & + & {
        margin-top: var(--dk-space-2);
    }
}

.standalone-card__top {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    min-width: 0;
}

.standalone-card__name {
    min-width: 0;
    color: var(--dk-color-text-strong);
    overflow-wrap: anywhere;
}

.standalone-card__state {
    margin-left: auto;
}

.standalone-card__meta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--dk-space-1) var(--dk-space-3);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    overflow-wrap: anywhere;
}
</style>

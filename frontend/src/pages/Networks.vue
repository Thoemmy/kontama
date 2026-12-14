<template>
    <div class="networks-page">
        <DkPageHeader :title="$t('networks')">
            <template #meta><HostPicker /></template>
            <template v-if="$root?.isMobile" #actions><StorageSwitch /></template>
        </DkPageHeader>

        <FilterTiles v-model="filter" :tiles="tiles" :ariaLabel="$t('filterNetworks')" />

        <section class="dk-panel" aria-labelledby="networks-title">
            <header class="dk-panel__head networks-toolbar">
                <h2 id="networks-title" class="visually-hidden">{{ $t("networks") }}</h2>
                <div class="networks-toolbar__search">
                    <font-awesome-icon icon="search" class="networks-toolbar__search-icon" aria-hidden="true" />
                    <input v-model="search" type="search" class="form-control form-control-sm" :placeholder="$t('searchNetworks')" :aria-label="$t('searchNetworks')">
                </div>
                <span class="networks-toolbar__spacer" />
                <DkTableTools v-if="!$root?.isMobile" :table="table" />
                <DkButton needs="editor" size="sm" variant="outline-neutral" icon="broom" :disabled="prunableNets.length === 0 || !!working" @click="showPrune = true">{{ $t("removeUnusedNetworks") }}</DkButton>
                <DkButton needs="editor" size="sm" variant="outline-neutral" icon="plus" @click="openCreate">{{ $t("createNetwork") }}</DkButton>
            </header>

            <DkSkeleton v-if="loading && networks.length === 0" :rows="5" />
            <DkErrorState v-else-if="error" class="dk-panel__state" :title="$t('networksLoadFailed')" :message="error" retry @retry="load" />
            <DkEmptyState v-else-if="shown.length === 0" compact class="dk-panel__state" :title="$t('noMatchTitle')" :text="$t('noMatchText')">
                <DkButton size="sm" variant="outline-neutral" @click="clearFilters">{{ $t("clearFilters") }}</DkButton>
            </DkEmptyState>

            <DkDataTable
                v-else-if="!$root?.isMobile"
                :table="table"
                table-class="networks-table"
                :sort-key="sortKey"
                :sort-desc="sortDesc"
                :row-attrs="net => ({ 'data-network': net.name })"
                :select-all-label="$t('selectAllUnusedNetworks')"
                :select-label="net => $t('selectVolume', [ net.name ])"
                :unselectable-title="() => $t('removeNetworkInUse')"
                @sort="sortBy($event as SortKey)"
            >
                <template v-if="$root.can('editor')" #bulk>
                    <DkButton size="sm" variant="danger" icon="trash" :disabled="!!working" @click="showBulk = true">{{ $t("removeSelected", [ table.selectedRows.value.length ]) }}</DkButton>
                </template>
                <template #cell-name="{ row: net }"><NetworkName :network="net" :endpoint="endpoint" /></template>
                <template #cell-driver="{ row: net }"><span class="networks-mono">{{ net.driver }}</span></template>
                <template #cell-subnet="{ row: net }">
                    <template v-if="net.subnets.length > 0">
                        <div v-for="sub in net.subnets" :key="sub.subnet" class="networks-mono networks-table__subnet">
                            {{ sub.subnet }}<span v-if="sub.gateway" class="networks-muted"> · {{ sub.gateway }}</span>
                        </div>
                    </template>
                    <span v-else class="networks-muted">—</span>
                </template>
                <template #cell-status="{ row: net }"><span class="net-status" :class="`net-status--${net.status}`"><span class="net-status__dot" aria-hidden="true" />{{ $t(`networkStatus_${net.status}`) }}</span></template>
                <template #cell-users="{ row: net }"><NetworkUsers :network="net" :endpoint="endpoint" /></template>
                <template #cell-scope="{ row: net }">{{ net.scope }}</template>
                <template #cell-created="{ row: net }">
                    <span :title="net.createdAt ? localDateTime(net.createdAt) : ''">{{ net.createdAt ? $t("timeAgo", [ ago(net.createdAt) ]) : "—" }}</span>
                </template>
                <template #actions="{ row: net }">
                    <DkButton v-if="canRemove(net) && $root.can('editor')" size="sm" variant="outline-neutral" icon="trash" :disabled="!!working" :title="$t('removeNetwork')" :aria-label="`${$t('removeNetwork')}: ${net.name}`" @click="removeTarget = net" />
                </template>
            </DkDataTable>

            <ul v-else class="network-cards">
                <li v-for="net in shown" :key="net.id" class="network-card" :data-network="net.name">
                    <div class="network-card__top">
                        <NetworkName :network="net" :endpoint="endpoint" />
                        <DkButton v-if="canRemove(net) && $root.can('editor')" size="sm" variant="outline-neutral" icon="trash" :disabled="!!working" :aria-label="`${$t('removeNetwork')}: ${net.name}`" @click="removeTarget = net" />
                    </div>
                    <div class="network-card__meta">
                        <span class="net-status" :class="`net-status--${net.status}`"><span class="net-status__dot" aria-hidden="true" />{{ $t(`networkStatus_${net.status}`) }}</span>
                        <span class="networks-mono">{{ net.driver }}</span>
                        <span v-for="sub in net.subnets" :key="sub.subnet" class="networks-mono">{{ sub.subnet }}</span>
                    </div>
                    <NetworkUsers :network="net" :endpoint="endpoint" />
                </li>
            </ul>
        </section>

        <!-- Create -->
        <DkModal v-model="showCreate" :title="$t('createNetwork')" :ok-title="$t('create')" keep-open-on-ok :busy="working === 'create'" @ok="createNetwork">
            <form class="networks-form" @submit.prevent="createNetwork">
                <div>
                    <label for="network-name" class="form-label">{{ $t("networkName") }}</label>
                    <input id="network-name" v-model="form.name" class="form-control networks-mono" required autocomplete="off">
                </div>
                <div class="networks-form__row">
                    <div>
                        <label for="network-subnet" class="form-label">{{ $t("networkSubnet") }} <span class="networks-muted">{{ $t("optional") }}</span></label>
                        <input id="network-subnet" v-model="form.subnet" class="form-control networks-mono" placeholder="172.30.0.0/16" autocomplete="off">
                    </div>
                    <div>
                        <label for="network-gateway" class="form-label">{{ $t("networkGateway") }} <span class="networks-muted">{{ $t("optional") }}</span></label>
                        <input id="network-gateway" v-model="form.gateway" class="form-control networks-mono" placeholder="172.30.0.1" autocomplete="off" :disabled="!form.subnet">
                    </div>
                </div>
                <div class="form-check">
                    <input id="network-internal" v-model="form.internal" class="form-check-input" type="checkbox">
                    <label for="network-internal" class="form-check-label">{{ $t("networkInternal") }}</label>
                    <p class="form-text mb-0">{{ $t("networkInternalHint") }}</p>
                </div>
                <p class="form-text mb-0">{{ $t("createNetworkHint") }}</p>
            </form>
        </DkModal>

        <!-- Remove one -->
        <DkDangerDialog
            :model-value="!!removeTarget"
            :title="$t('removeNetwork')"
            :ok-title="$t('removeNetwork')"
            :impact="removeTarget ? [ $t('networkRemoveImpact', [ removeTarget.name ]) ] : []"
            keep-open-on-ok
            :busy="working === 'remove'"
            @update:model-value="removeTarget = $event ? removeTarget : null"
            @ok="removeNetwork"
        />

        <!-- Remove selected -->
        <DkDangerDialog
            v-model="showBulk"
            :title="$t('removeSelectedNetworksTitle')"
            :ok-title="$t('removeSelected', [ table.selectedRows.value.length ])"
            :impact="[ $t('networksRemoveImpact', [ table.selectedRows.value.length ], table.selectedRows.value.length) ]"
            keep-open-on-ok
            :busy="working === 'bulk'"
            @ok="removeSelected"
        >
            <ul class="networks-prune-list">
                <li v-for="net in table.selectedRows.value" :key="net.id"><code class="networks-code">{{ net.name }}</code></li>
            </ul>
        </DkDangerDialog>

        <!-- Remove unused -->
        <DkDangerDialog
            v-model="showPrune"
            :title="$t('removeUnusedNetworks')"
            :ok-title="$t('removeUnusedNetworks')"
            :impact="[ $t('pruneNetworksMsg', [ prunableNets.length ], prunableNets.length) ]"
            keep-open-on-ok
            :busy="working === 'prune'"
            @ok="prune"
        >
            <ul class="networks-prune-list">
                <li v-for="net in prunableNets" :key="net.id"><code class="networks-code">{{ net.name }}</code></li>
            </ul>
            <p class="form-text mb-0">{{ $t("pruneNetworksHint") }}</p>
        </DkDangerDialog>
    </div>
</template>

<script setup lang="ts">
/**
 * The networks of a host: driver, subnet, whether running containers use
 * them and which; creating, removing and pruning networks.
 */
import DkSkeleton from "../components/ui/DkSkeleton.vue";
import DkEmptyState from "../components/ui/DkEmptyState.vue";
import DkErrorState from "../components/ui/DkErrorState.vue";
import DkPageHeader from "../components/ui/DkPageHeader.vue";
import DkDataTable from "../components/ui/DkDataTable.vue";
import DkTableTools from "../components/ui/DkTableTools.vue";
import { useDataTable, type DkColumn } from "../components/ui/dataTable";
import { ago } from "../components/volumes/volumes";
import { localDateTime } from "../components/stack/stackDetails";
import { computed, getCurrentInstance, onBeforeUnmount, reactive, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useI18n } from "vue-i18n";
import DkButton from "../components/ui/DkButton.vue";
import DkModal from "../components/ui/DkModal.vue";
import DkDangerDialog from "../components/ui/DkDangerDialog.vue";
import { reasonArgs } from "../components/ui/dangerReason";
import HostPicker, { hostFromRoute } from "../components/HostPicker.vue";
import FilterTiles from "../components/FilterTiles.vue";
import StorageSwitch from "../components/volumes/StorageSwitch.vue";
import NetworkName from "../components/networks/NetworkName.vue";
import NetworkUsers from "../components/networks/NetworkUsers.vue";
import type { NetworkInfo } from "../components/networks/networks";

type Filter = "all" | "inUse" | "idle" | "unused" | "builtin";
type SortKey = "name" | "driver" | "status" | "users" | "scope" | "created";

const { t } = useI18n();
const route = useRoute();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const endpoint = computed(() => hostFromRoute(route.query.host));

const networks = ref<NetworkInfo[]>([]);
const loading = ref(false);
const error = ref("");
/** What runs now: create, remove or prune */
const working = ref("");
let timer: ReturnType<typeof setTimeout> | undefined;

/** Load the list, and again every minute */
function load() {
    clearTimeout(timer);
    loading.value = true;
    const key = endpoint.value;
    root.emitAgent(key, "networkList", (res: { ok: boolean; msg?: string; networks?: NetworkInfo[] }) => {
        if (key !== endpoint.value) {
            return;
        }
        loading.value = false;
        if (res.ok) {
            networks.value = res.networks ?? [];
            error.value = "";
        } else {
            error.value = res.msg ?? t("loadFailed");
        }
        timer = setTimeout(load, 60 * 1000);
    });
}

watch(endpoint, () => {
    networks.value = [];
    load();
}, { immediate: true });
onBeforeUnmount(() => clearTimeout(timer));

// Filters
const filter = ref<Filter>("all");
const search = ref("");
const own = computed(() => networks.value.filter(net => !net.builtin));
const byStatus = (status: string) => own.value.filter(net => net.status === status);

/**
 * Whether a network can be removed from here
 * @param net Network
 * @returns Removable
 */
function canRemove(net: NetworkInfo) {
    return net.status === "unused" && !net.builtin;
}

const removable = computed(() => networks.value.filter(canRemove));
/** What "Remove unused networks" takes: shared and hand-made networks stay */
const prunableNets = computed(() => networks.value.filter(net => net.prunable === true));

const tiles = computed(() => [
    {
        key: "all",
        label: t("allNetworks"),
        count: own.value.length,
        sub: "",
    },
    {
        key: "inUse",
        label: t("networkStatus_inUse"),
        count: byStatus("inUse").length,
        sub: "",
    },
    {
        key: "idle",
        label: t("networkStatus_idle"),
        count: byStatus("idle").length,
        sub: "",
    },
    {
        key: "unused",
        label: t("networkStatus_unused"),
        count: removable.value.length,
        sub: "",
        tone: removable.value.length > 0 ? "warning" as const : "" as const,
    },
    {
        key: "builtin",
        label: t("networkBuiltinTile"),
        count: networks.value.length - own.value.length,
        sub: "",
    },
]);

/**
 * Networks the filter tile and the search let through
 * @returns Networks
 */
function filtered(): NetworkInfo[] {
    const query = search.value.trim().toLowerCase();
    return networks.value.filter((net) => {
        if (filter.value === "builtin") {
            if (!net.builtin) {
                return false;
            }
        } else if (net.builtin || (filter.value !== "all" && net.status !== filter.value)) {
            return false;
        }
        if (query) {
            const text = [ net.name, net.project, net.driver, ...net.subnets.map(sub => sub.subnet),
                ...net.users.map(user => `${user.project} ${user.service} ${user.container} ${user.ip}`) ].join(" ").toLowerCase();
            return text.includes(query);
        }
        return true;
    });
}

// Sorting
const sortKey = ref<SortKey>("name");
const sortDesc = ref(false);
const statusOrder = { inUse: 0,
    idle: 1,
    unused: 2 };

/**
 * Sort by a column; again to turn the order around
 * @param key Column
 */
function sortBy(key: SortKey) {
    if (sortKey.value === key) {
        sortDesc.value = !sortDesc.value;
    } else {
        sortKey.value = key;
        // Most containers, newest first
        sortDesc.value = key === "users" || key === "created";
    }
}

/**
 * Order of two networks by the sort column
 * @param a Network
 * @param b Network
 * @returns Negative when a comes first
 */
function compare(a: NetworkInfo, b: NetworkInfo): number {
    switch (sortKey.value) {
        case "driver":
            return a.driver.localeCompare(b.driver);
        case "status":
            return statusOrder[a.status] - statusOrder[b.status];
        case "users":
            return a.users.length - b.users.length;
        case "scope":
            return a.scope.localeCompare(b.scope);
        case "created":
            return (a.createdAt ?? "").localeCompare(b.createdAt ?? "");
        default:
            return 0;
    }
}

const shown = computed(() => {
    const direction = sortDesc.value ? -1 : 1;
    // Ties by name, A to Z
    return filtered().sort((a, b) => sortKey.value === "name" ? a.name.localeCompare(b.name) * direction : compare(a, b) * direction || a.name.localeCompare(b.name));
});

const columns = computed((): DkColumn<NetworkInfo>[] => [
    { key: "name",
        label: t("network", 1),
        sortable: true,
        rowHeader: true,
        hideable: false,
        class: "networks-table__name" },
    { key: "driver",
        label: t("networkDriver"),
        sortable: true },
    { key: "subnet",
        label: t("networkSubnet"),
        export: net => net.subnets.map(sub => sub.gateway ? `${sub.subnet} (${sub.gateway})` : sub.subnet).join(" ") },
    { key: "status",
        label: t("Status"),
        sortable: true },
    { key: "users",
        label: t("attachedContainers"),
        sortable: true,
        export: net => net.users.map(user => user.ip ? `${user.container} ${user.ip}` : user.container).join(" ") },
    { key: "scope",
        label: t("networkScope"),
        sortable: true,
        defaultHidden: true },
    { key: "created",
        label: t("created"),
        sortable: true,
        defaultHidden: true,
        export: net => net.createdAt ?? "" },
]);

const table = useDataTable<NetworkInfo>({
    id: "networks",
    columns: () => columns.value,
    rows: () => shown.value,
    rowKey: net => net.id,
    selectable: canRemove,
    exportName: "networks",
});
watch(endpoint, () => table.clearSelection());

// Create
const showCreate = ref(false);
const form = reactive({ name: "",
    subnet: "",
    gateway: "",
    internal: false });

/** Open the create dialog */
function openCreate() {
    Object.assign(form, { name: "",
        subnet: "",
        gateway: "",
        internal: false });
    showCreate.value = true;
}

/** Create the network in the dialog */
function createNetwork() {
    const name = form.name.trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) {
        root.toastError(t("invalidNetworkName"));
        return;
    }
    working.value = "create";
    const subnet = form.subnet.trim();
    root.emitAgent(endpoint.value, "createNetwork", {
        name,
        subnet,
        gateway: subnet ? form.gateway.trim() : "",
        internal: form.internal,
    }, (res: { ok: boolean; msg?: string }) => {
        working.value = "";
        root.toastRes(res);
        if (res.ok) {
            showCreate.value = false;
            load();
        }
    });
}

// Remove
const removeTarget = ref<NetworkInfo | null>(null);

/**
 * Remove the network in the dialog
 * @param reason Why, optional: into the audit log
 */
function removeNetwork(reason?: string) {
    const net = removeTarget.value;
    if (!net) {
        return;
    }
    working.value = "remove";
    root.emitAgent(endpoint.value, "removeNetwork", net.name, ...reasonArgs(reason), (res: { ok: boolean; msg?: string }) => {
        working.value = "";
        root.toastRes(res);
        if (res.ok) {
            removeTarget.value = null;
            load();
        }
    });
}

// Prune
const showPrune = ref(false);

/**
 * Remove every unused network
 * @param reason Why, optional: into the audit log
 */
function prune(reason?: string) {
    working.value = "prune";
    root.emitAgent(endpoint.value, "pruneNetworks", ...reasonArgs(reason), (res: { ok: boolean; msg?: string; removed?: string[] }) => {
        working.value = "";
        if (res.ok) {
            const count = res.removed?.length ?? 0;
            root.toastSuccess(t("prunedNetworks", [ count ], count));
            showPrune.value = false;
            load();
        } else {
            root.toastRes(res);
        }
    });
}

// Remove selected
const showBulk = ref(false);

/**
 * Remove the chosen networks one after another
 * @param reason Why, optional: into the audit log
 */
async function removeSelected(reason?: string) {
    const names = table.selectedRows.value.map(net => net.name);
    working.value = "bulk";
    let removed = 0;
    for (const name of names) {
        const res = await new Promise<{ ok: boolean; msg?: string }>(resolve => root.emitAgent(endpoint.value, "removeNetwork", name, ...reasonArgs(reason), resolve));
        if (res.ok) {
            removed++;
        } else {
            root.toastRes({ ok: false,
                msg: `${name}: ${res.msg ?? ""}` });
        }
    }
    working.value = "";
    if (removed > 0) {
        root.toastSuccess(t("prunedNetworks", [ removed ], removed));
    }
    showBulk.value = false;
    table.clearSelection();
    load();
}

/** "Clear filters" in the nothing-matches state */
function clearFilters() {
    search.value = "";
    filter.value = "all";
}
</script>

<style scoped lang="scss">

.networks-toolbar {
    flex-wrap: wrap;
}

.networks-toolbar__search {
    position: relative;
    flex: 0 1 280px;

    input {
        padding-left: 28px;
    }

    @media (max-width: 575.98px) {
        flex: 1 1 100%;
    }
}

.networks-toolbar__search-icon {
    position: absolute;
    top: 50%;
    left: 10px;
    transform: translateY(-50%);
    color: var(--dk-color-placeholder);
    font-size: var(--dk-font-size-xs);
}

.networks-toolbar__spacer {
    flex: 1 1 auto;
}

.networks-page :deep(.networks-table__name) {
    max-width: 300px;
}

.networks-table__subnet {
    font-size: var(--dk-font-size-sm);
    white-space: nowrap;
}

.networks-mono {
    font-family: var(--dk-font-mono);
}

.networks-muted {
    color: var(--dk-color-text-muted);
}

.net-status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 1px 8px;
    border-radius: var(--dk-radius-pill);
    background: var(--dk-color-hover);
    color: var(--dk-color-text);
    font-size: var(--dk-font-size-xs);
    font-weight: 500;
    white-space: nowrap;
}

.net-status__dot {
    width: 7px;
    height: 7px;
    border: 1.5px solid var(--dk-color-status-inactive);
    border-radius: 50%;
}

.net-status--inUse .net-status__dot {
    border-color: var(--dk-color-status-active);
    background: var(--dk-color-status-active);
}

.net-status--unused {
    background: color-mix(in srgb, var(--dk-color-warning, #d97706) 16%, transparent);

    .net-status__dot {
        border-style: dashed;
        border-color: var(--dk-color-warning, #d97706);
    }
}

.networks-form {
    display: flex;
    flex-direction: column;
    gap: var(--dk-space-3);
}

.networks-form__row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--dk-space-3);

    @media (max-width: 575.98px) {
        grid-template-columns: 1fr;
    }
}

.networks-code {
    padding: 1px 5px;
    border-radius: var(--dk-radius-sm);
    background: var(--dk-color-hover);
    color: var(--dk-color-text-strong);
    font-size: 0.9em;
    word-break: break-all;
}

.networks-prune-list {
    display: flex;
    flex-wrap: wrap;
    gap: var(--dk-space-1) var(--dk-space-2);
    margin: 0 0 var(--dk-space-3);
    padding: 0;
    list-style: none;
}

.network-cards {
    margin: 0;
    padding: var(--dk-space-3);
    list-style: none;
}

.network-card {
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

.network-card__top {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--dk-space-3);
    min-width: 0;
}

.network-card__meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-3);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
}
</style>

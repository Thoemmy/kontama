<template>
    <component :is="settings ? SettingsCard : DashPanel" v-bind="settings ? { flush: true, description: $t('hostsListDesc') } : {}" :title="settings ? $t('connectedHosts') : $t('hostsAndAgents')">
        <template #actions>
            <button type="button" class="hosts__add" @click="openAddDialog">
                <font-awesome-icon icon="plus" aria-hidden="true" /> {{ $t("addAgent") }}
            </button>
        </template>

        <ul class="hosts">
            <li v-for="host in hostRows" :key="host.endpoint" class="hosts__row">
                <span class="hosts__dot" :class="`hosts__dot--${host.status}`" aria-hidden="true" />
                <span class="hosts__text">
                    <span class="hosts__name">{{ host.name }}</span>
                    <span class="hosts__url">{{ host.address }}</span>
                </span>
                <span class="hosts__meta">{{ host.meta }}</span>
                <template v-if="host.endpoint !== ''">
                    <button type="button" class="hosts__icon" :title="$t('renameAgent')" :aria-label="`${$t('renameAgent')}: ${host.name}`" @click="openRenameDialog(host)">
                        <font-awesome-icon icon="pen" />
                    </button>
                    <button type="button" class="hosts__icon" :title="$t('removeAgent')" :aria-label="`${$t('removeAgent')}: ${host.name}`" @click="removeTarget = host">
                        <font-awesome-icon icon="trash" />
                    </button>
                </template>
            </li>
        </ul>
    </component>

    <!-- Add an agent -->
    <DkModal v-model="showAddDialog" :title="$t('addAgent')" :ok-title="$t('connect')" keep-open-on-ok :busy="connecting" @ok="addAgent">
        <form id="add-agent-form" @submit.prevent="addAgent">
            <div class="mb-3">
                <label for="agent-url" class="form-label">{{ $t("kontamaURL") }}</label>
                <input id="agent-url" v-model="form.url" type="url" class="form-control" required placeholder="http://">
            </div>
            <div class="mb-3">
                <label for="agent-username" class="form-label">{{ $t("Username") }}</label>
                <input id="agent-username" v-model="form.username" type="text" class="form-control" required autocomplete="off">
            </div>
            <div class="mb-3">
                <label for="agent-password" class="form-label">{{ $t("Password") }}</label>
                <input id="agent-password" v-model="form.password" type="password" class="form-control" required autocomplete="new-password">
            </div>
            <div>
                <label for="agent-name" class="form-label">{{ $t("friendlyName") }}</label>
                <input id="agent-name" v-model="form.name" type="text" class="form-control">
            </div>
            <button type="submit" class="visually-hidden" tabindex="-1">{{ $t("connect") }}</button>
        </form>
    </DkModal>

    <!-- Rename -->
    <DkModal :model-value="!!renameTarget" :title="$t('renameAgent')" :ok-title="$t('Save')" @update:model-value="renameTarget = $event ? renameTarget : null" @ok="renameAgent">
        <label for="agent-new-name" class="form-label">{{ $t("friendlyName") }}</label>
        <input id="agent-new-name" v-model="newName" type="text" class="form-control" @keydown.enter.prevent="renameAgent">
        <p class="form-text mb-0">{{ renameTarget?.address }}</p>
    </DkModal>

    <!-- Remove -->
    <DkDangerDialog :model-value="!!removeTarget" :title="$t('removeAgent')" :ok-title="$t('removeAgent')" :impact="[ $t('removeAgentMsg') ]" @update:model-value="removeTarget = $event ? removeTarget : null" @ok="removeAgent($event)">
        <p><strong>{{ removeTarget?.name }}</strong> · {{ removeTarget?.address }}</p>
    </DkDangerDialog>
</template>

<script setup lang="ts">
/**
 * This host and the agents it connects to, with how many stacks each has,
 * and adding, renaming and removing agents.
 */
import { computed, getCurrentInstance, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import DashPanel from "./DashPanel.vue";
import DkModal from "../ui/DkModal.vue";
import DkDangerDialog from "../ui/DkDangerDialog.vue";
import { reasonArgs } from "../ui/dangerReason";
import SettingsCard from "../settings/SettingsCard.vue";

interface HostRow {
    endpoint: string;
    url: string;
    name: string;
    address: string;
    /** online, offline, connecting */
    status: string;
    meta: string;
}

const props = defineProps<{
    /** Stacks per endpoint; counted from the stack lists when left out */
    stackCounts?: Record<string, number>;
    /** Shown as a card of the settings pages instead of the dashboard */
    settings?: boolean;
}>();

const { t } = useI18n();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const hostRows = computed<HostRow[]>(() => Object.entries(root.agentList as Record<string, { url: string; name: string }>)
    .map(([ endpoint, agent ]) => {
        const status = root.agentStatusList[endpoint] ?? "connecting";
        const count = props.stackCounts
            ? props.stackCounts[endpoint] ?? 0
            : Object.keys((endpoint === "" ? root.stackList : root.allAgentStackList[endpoint]?.stackList) ?? {}).length;
        return {
            endpoint,
            url: agent.url,
            name: endpoint === "" ? t("thisHost") : agent.name || endpoint,
            address: endpoint === "" ? location.host : endpoint,
            status,
            meta: status === "online" ? t("stackCount", [ count ], count) : t(status === "offline" ? "agentOffline" : status),
        };
    })
    .sort((a, b) => (a.endpoint === "" ? -1 : b.endpoint === "" ? 1 : a.name.localeCompare(b.name))));

// Add
const showAddDialog = ref(false);
const connecting = ref(false);
const emptyForm = () => ({
    url: "http://",
    username: "",
    password: "",
    name: "",
});
const form = reactive(emptyForm());

/** Open the add dialog with an empty form */
function openAddDialog() {
    Object.assign(form, emptyForm());
    showAddDialog.value = true;
}

/** Connect to the agent in the form */
function addAgent() {
    const formEl = document.getElementById("add-agent-form") as HTMLFormElement | null;
    if (formEl && !formEl.reportValidity()) {
        return;
    }
    connecting.value = true;
    root.getSocket().emit("addAgent", { ...form }, (res: { ok: boolean }) => {
        root.toastRes(res);
        connecting.value = false;
        if (res.ok) {
            showAddDialog.value = false;
        }
    });
}

// Rename
const renameTarget = ref<HostRow | null>(null);
const newName = ref("");

/**
 * Open the rename dialog
 * @param host Agent
 */
function openRenameDialog(host: HostRow) {
    newName.value = host.name === host.endpoint ? "" : host.name;
    renameTarget.value = host;
}

/** Save the new name */
function renameAgent() {
    const host = renameTarget.value;
    if (!host) {
        return;
    }
    root.getSocket().emit("updateAgent", host.url, newName.value.trim(), (res: { ok: boolean }) => {
        root.toastRes(res);
    });
    renameTarget.value = null;
}

// Remove
const removeTarget = ref<HostRow | null>(null);

/**
 * Remove the agent, and its stacks from the lists
 * @param reason Optional reason for the audit log
 */
function removeAgent(reason?: string) {
    const host = removeTarget.value;
    if (!host) {
        return;
    }
    root.getSocket().emit("removeAgent", host.url, ...reasonArgs(reason), (res: { ok: boolean }) => {
        root.toastRes(res);
        if (res.ok) {
            delete root.allAgentStackList[host.endpoint];
        }
    });
    removeTarget.value = null;
}
</script>

<style scoped lang="scss">
.hosts {
    margin: 0;
    padding: 0;
    list-style: none;
}

.hosts__row {
    display: flex;
    align-items: center;
    gap: var(--dk-space-3);
    padding: var(--dk-space-3) var(--dk-space-4);

    & + & {
        border-top: 1px solid var(--dk-color-border);
    }
}

.hosts__dot {
    flex: 0 0 8px;
    width: 8px;
    height: 8px;
    border-radius: 50%;

    &--online {
        background-color: var(--dk-color-status-active);
    }

    &--offline {
        border-radius: 2px;
        background-color: var(--dk-color-status-exited);
    }

    &--connecting {
        border: 1.5px solid var(--dk-color-status-inactive);
    }
}

.hosts__text {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
}

.hosts__name {
    color: var(--dk-color-text-strong);
    font-size: var(--dk-font-size-sm);
    font-weight: 600;
}

.hosts__url {
    overflow: hidden;
    color: var(--dk-color-text-muted);
    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-xs);
    text-overflow: ellipsis;
    white-space: nowrap;
}

.hosts__meta {
    color: var(--dk-color-text);
    font-size: var(--dk-font-size-xs);
    white-space: nowrap;
}

.hosts__icon {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: var(--dk-radius-xs);
    background: transparent;
    color: var(--dk-color-icon-action);
    font-size: var(--dk-font-size-xs);

    &:hover,
    &:focus-visible {
        background-color: var(--dk-color-hover);
        color: var(--dk-color-text-strong);
    }
}

.hosts__add {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--dk-color-action-text);
    font-size: var(--dk-font-size-xs);

    &:hover {
        text-decoration: underline;
    }
}
</style>

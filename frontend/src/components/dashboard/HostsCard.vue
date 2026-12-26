<template>
    <component :is="settings ? SettingsCard : DashPanel" v-bind="settings ? { flush: true, description: $t('hostsListDesc') } : {}" :title="settings ? $t('connectedHosts') : $t('hostsAndAgents')">
        <template #actions>
            <button type="button" class="hosts__install" @click="openInstallDialog">
                <font-awesome-icon icon="plus" aria-hidden="true" /> {{ $t("installAgent") }}
            </button>
            <button type="button" class="hosts__add" @click="openAddDialog">
                <font-awesome-icon icon="plus" aria-hidden="true" /> {{ $t("addAgent") }}
            </button>
        </template>

        <ul class="hosts">
            <li v-for="host in hostRows" :key="host.endpoint" class="hosts__row">
                <span class="hosts__dot" :class="`hosts__dot--${host.status}`" aria-hidden="true" />
                <span class="hosts__text">
                    <span class="hosts__name">
                        {{ host.name }}
                        <span v-if="host.endpoint !== ''" class="hosts__kind" :data-kind="host.kind">{{ host.kind === "agent" ? $t("hostKindAgent") : $t("hostKindInstance") }}</span>
                        <span v-if="host.outdated" class="hosts__outdated" :title="$t('agentOutdatedTitle', [ host.version, root.info.version ])">{{ $t("agentOutdated") }}</span>
                    </span>
                    <span class="hosts__url" :title="host.detail">{{ host.address }}</span>
                </span>
                <span class="hosts__meta" :title="host.lastSeenFull">{{ host.meta }}</span>
                <template v-if="host.endpoint !== ''">
                    <template v-if="host.kind === 'agent'">
                        <button type="button" class="hosts__icon hosts__update" :disabled="host.status !== 'online'" :title="host.status === 'online' ? $t('agentUpdate') : $t('agentNeedsOnline')" :aria-label="`${$t('agentUpdate')}: ${host.name}`" @click="askAgent(host, 'update')">
                            <font-awesome-icon icon="cloud-arrow-down" />
                        </button>
                        <button type="button" class="hosts__icon hosts__rekey" :disabled="host.status !== 'online'" :title="host.status === 'online' ? $t('agentRotateKey') : $t('agentNeedsOnline')" :aria-label="`${$t('agentRotateKey')}: ${host.name}`" @click="askAgent(host, 'rekey')">
                            <font-awesome-icon icon="key" />
                        </button>
                    </template>
                    <button type="button" class="hosts__icon" :title="$t('renameAgent')" :aria-label="`${$t('renameAgent')}: ${host.name}`" @click="openRenameDialog(host)">
                        <font-awesome-icon icon="pen" />
                    </button>
                    <button type="button" class="hosts__icon" :title="$t('removeAgent')" :aria-label="`${$t('removeAgent')}: ${host.name}`" @click="removeTarget = host">
                        <font-awesome-icon icon="trash" />
                    </button>
                </template>
                <span v-if="host.load" class="hosts__load">
                    <span v-for="meter in host.load" :key="meter.label" class="hosts__meter">
                        <span>{{ meter.label }}</span>
                        <span class="hosts__bar" aria-hidden="true">
                            <span class="hosts__fill" :class="{ 'hosts__fill--warning': meter.high }" :style="{ width: `${meter.percent}%` }" />
                        </span>
                        <span class="hosts__figure">{{ meter.text }}</span>
                    </span>
                </span>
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

    <!-- Update a headless agent, or give it a new key -->
    <DkModal :model-value="!!agentAction" :title="agentAction?.kind === 'update' ? $t('agentUpdate') : $t('agentRotateKey')" :ok-title="agentAction?.kind === 'update' ? $t('agentUpdate') : $t('agentRotateKey')" keep-open-on-ok :busy="agentBusy" @update:model-value="agentAction = $event ? agentAction : null" @ok="runAgentAction">
        <p id="agent-action-text" class="mb-0">{{ agentAction?.kind === "update" ? $t("agentUpdateMsg", [ agentAction.host.name ]) : $t("agentRotateKeyMsg", [ agentAction?.host.name ]) }}</p>
    </DkModal>

    <!-- Install a headless agent: name, then a join token and the compose file -->
    <DkModal v-model="showInstallDialog" :title="$t('installAgent')" :ok-title="$t('agentCreateToken')" keep-open-on-ok :busy="creatingToken" size="lg" @ok="createJoinToken">
        <template v-if="joinInfo" #footer>
            <DkButton variant="primary" @click="showInstallDialog = false">{{ $t("Close") }}</DkButton>
        </template>
        <form v-if="!joinInfo" id="install-agent-form" @submit.prevent="createJoinToken">
            <p class="hosts__help">{{ $t("installAgentIntro") }}</p>
            <label for="agent-install-name" class="form-label">{{ $t("agentInstallName") }}</label>
            <input id="agent-install-name" v-model="installName" type="text" class="form-control" required maxlength="64" autocomplete="off" :placeholder="$t('agentInstallNamePlaceholder')">
            <p v-if="installError" class="hosts__error" role="alert">{{ installError }}</p>
            <button type="submit" class="visually-hidden" tabindex="-1">{{ $t("agentCreateToken") }}</button>
        </form>
        <div v-else class="hosts__install-result">
            <p class="hosts__help">{{ $t("installAgentStep", [ joinInfo.endpoint ]) }}</p>
            <div class="hosts__snippet">
                <pre id="agent-compose">{{ composeSnippet }}</pre>
                <DkButton variant="outline-neutral" size="sm" icon="copy" class="hosts__copy" @click="copy(composeSnippet)">{{ $t("copy") }}</DkButton>
            </div>
            <p class="hosts__help">{{ $t("installAgentExpires", [ new Date(joinInfo.expiresAt).toLocaleString() ]) }}</p>
            <p class="hosts__help mb-0">{{ $t("installAgentOnce") }}</p>
        </div>
    </DkModal>

    <!-- Rename -->
    <DkModal :model-value="!!renameTarget" :title="$t('renameAgent')" :ok-title="$t('Save')" @update:model-value="renameTarget = $event ? renameTarget : null" @ok="renameAgent">
        <label for="agent-new-name" class="form-label">{{ $t("friendlyName") }}</label>
        <input id="agent-new-name" v-model="newName" type="text" class="form-control" @keydown.enter.prevent="renameAgent">
        <p class="form-text mb-0">{{ renameTarget?.address }}</p>
    </DkModal>

    <!-- Remove -->
    <DkDangerDialog :model-value="!!removeTarget" :title="$t('removeAgent')" :ok-title="$t('removeAgent')" :impact="removeTarget?.kind === 'agent' ? [ $t('removeAgentMsg'), $t('removeHeadlessAgentMsg') ] : [ $t('removeAgentMsg') ]" @update:model-value="removeTarget = $event ? removeTarget : null" @ok="removeAgent($event)">
        <p><strong>{{ removeTarget?.name }}</strong> · {{ removeTarget?.address }}</p>
    </DkDangerDialog>
</template>

<script setup lang="ts">
/**
 * This host and the agents it connects to, with how many stacks each has,
 * and adding, renaming and removing agents. The dashboard also shows each
 * host's CPU and memory (hostData.ts, which the dashboard keeps up to date).
 */
import { computed, getCurrentInstance, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import DashPanel from "./DashPanel.vue";
import DkModal from "../ui/DkModal.vue";
import DkDangerDialog from "../ui/DkDangerDialog.vue";
import { reasonArgs } from "../ui/dangerReason";
import SettingsCard from "../settings/SettingsCard.vue";
import DkButton from "../ui/DkButton.vue";
import { compareVersions } from "compare-versions";
import { gigabytes, hosts } from "../hostData";

interface Meter {
    label: string;
    /** 0–100 */
    percent: number;
    text: string;
    /** Close to the limit */
    high: boolean;
}

interface HostRow {
    endpoint: string;
    url: string;
    name: string;
    address: string;
    /** online, offline, connecting */
    status: string;
    meta: string;
    /** agent (headless, dials home) or instance (full Kontama at a URL) */
    kind: string;
    /** Host name and version of an agent */
    detail: string;
    lastSeenFull: string;
    /** Version of an agent */
    version: string;
    /** An agent older than this instance */
    outdated: boolean;
    /** CPU and memory; only on the dashboard, for an online host that has answered */
    load?: Meter[];
}

interface AgentInfo {
    url: string;
    name: string;
    kind?: string;
    lastSeen?: string;
    version?: string;
    hostname?: string;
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

const hostRows = computed<HostRow[]>(() => Object.entries(root.agentList as Record<string, AgentInfo>)
    .map(([ endpoint, agent ]) => {
        const status = root.agentStatusList[endpoint] ?? "connecting";
        const count = props.stackCounts
            ? props.stackCounts[endpoint] ?? 0
            : Object.keys((endpoint === "" ? root.stackList : root.allAgentStackList[endpoint]?.stackList) ?? {}).length;
        return {
            endpoint,
            url: agent.url,
            name: endpoint === "" ? t("thisHost") : agent.name || endpoint,
            address: endpoint === "" ? location.host : agent.kind === "agent" && agent.hostname ? `${endpoint} · ${agent.hostname}` : endpoint,
            status,
            meta: status === "online"
                ? t("stackCount", [ count ], count)
                : status === "offline" && agent.kind === "agent" && agent.lastSeen
                    ? t("agentOfflineSince", [ ago(agent.lastSeen) ])
                    : t(status === "offline" ? "agentOffline" : status),
            kind: agent.kind === "agent" ? "agent" : "instance",
            detail: [ agent.hostname, agent.version ? "v" + agent.version : "" ].filter(Boolean).join(" · "),
            lastSeenFull: agent.lastSeen ? new Date(agent.lastSeen).toLocaleString() : "",
            version: agent.version ?? "",
            outdated: agent.kind === "agent" && olderThanMain(agent.version),
            load: !props.settings && status === "online" ? hostLoad(endpoint) : undefined,
        };
    })
    .sort((a, b) => (a.endpoint === "" ? -1 : b.endpoint === "" ? 1 : a.name.localeCompare(b.name))));

/**
 * CPU and memory of a host, as the dashboard's figures count them
 * @param endpoint Endpoint, "" for this host
 * @returns Meters, undefined until the host has answered
 */
function hostLoad(endpoint: string): Meter[] | undefined {
    const overview = hosts[endpoint]?.overview;
    if (!overview) {
        return undefined;
    }
    const { usedBytes, totalBytes } = overview.memory;
    const memory = totalBytes > 0 ? usedBytes / totalBytes * 100 : 0;
    return [
        { label: t("CPU"),
            percent: overview.cpu.percent,
            text: `${Math.round(overview.cpu.percent)}%`,
            high: overview.cpu.percent >= 85 },
        { label: t("ram"),
            percent: memory,
            text: `${gigabytes(usedBytes)} / ${gigabytes(totalBytes)} GB`,
            high: memory >= 90 },
    ];
}

/**
 * Whether an agent's version is older than this instance's
 * @param version Agent version
 * @returns Older
 */
function olderThanMain(version?: string): boolean {
    const main = root.info?.version;
    if (!version || !main) {
        return false;
    }
    try {
        return compareVersions(main, version) > 0;
    } catch {
        // Not a version number (a dev build)
        return false;
    }
}

/**
 * How long ago, in words
 * @param time ISO time
 * @returns e.g. "5 minutes ago"
 */
function ago(time: string): string {
    const minutes = Math.max(0, Math.round((Date.now() - new Date(time).getTime()) / 60000));
    if (minutes < 1) {
        return t("justNow");
    }
    if (minutes < 60) {
        return t("timeAgo", [ t("unitMinutes", [ minutes ]) ]);
    }
    const hours = Math.round(minutes / 60);
    if (hours < 48) {
        return t("timeAgo", [ t("unitHours", [ hours ]) ]);
    }
    return t("timeAgo", [ t("unitDays", [ Math.round(hours / 24) ]) ]);
}

// Install a headless agent
const showInstallDialog = ref(false);
const creatingToken = ref(false);
const installName = ref("");
const installError = ref("");
const joinInfo = ref<{ token: string; endpoint: string; expiresAt: string } | null>(null);

/** Open the install dialog at its first step */
function openInstallDialog() {
    installName.value = "";
    installError.value = "";
    joinInfo.value = null;
    showInstallDialog.value = true;
}

/** Ask for a join token for the name in the form */
function createJoinToken() {
    const formEl = document.getElementById("install-agent-form") as HTMLFormElement | null;
    if (formEl && !formEl.reportValidity()) {
        return;
    }
    creatingToken.value = true;
    installError.value = "";
    root.getSocket().emit("agentJoinToken", { name: installName.value.trim() }, (res: { ok: boolean; msg?: string; msgi18n?: boolean; token?: string; endpoint?: string; expiresAt?: string }) => {
        creatingToken.value = false;
        if (res.ok && res.token && res.endpoint && res.expiresAt) {
            joinInfo.value = { token: res.token,
                endpoint: res.endpoint,
                expiresAt: res.expiresAt };
        } else {
            installError.value = res.msgi18n ? t(res.msg ?? "") : res.msg ?? "";
        }
    });
}

/** The compose file that starts the agent on the other host */
const composeSnippet = computed(() => {
    if (!joinInfo.value) {
        return "";
    }
    return [
        "services:",
        "  kontama-agent:",
        "    image: ghcr.io/thoemmy/kontama-agent:1",
        "    restart: unless-stopped",
        "    environment:",
        `      KONTAMA_CONTROL_URL: ${location.origin}`,
        `      KONTAMA_JOIN_TOKEN: ${joinInfo.value.token}`,
        "      KONTAMA_STACKS_DIR: /opt/stacks",
        "    volumes:",
        "      - /var/run/docker.sock:/var/run/docker.sock",
        "      - ./data:/app/data",
        "      # Same path inside and outside, so compose finds relative paths",
        "      - /opt/stacks:/opt/stacks",
        "",
    ].join("\n");
});

/**
 * Copy a text
 * @param text Text
 */
async function copy(text: string) {
    try {
        await navigator.clipboard.writeText(text);
        root.toastSuccess(t("copied"));
    } catch {
        root.toastError(t("copyFailed"));
    }
}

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

// Update an agent or give it a new key
const agentAction = ref<{ host: HostRow; kind: "update" | "rekey" } | null>(null);
const agentBusy = ref(false);

/**
 * Ask before updating an agent or giving it a new key
 * @param host Agent
 * @param kind What to do
 */
function askAgent(host: HostRow, kind: "update" | "rekey") {
    agentAction.value = { host,
        kind };
}

/** Do what was asked in the dialog */
function runAgentAction() {
    const action = agentAction.value;
    if (!action) {
        return;
    }
    agentBusy.value = true;
    root.getSocket().emit(action.kind === "update" ? "agentSelfUpdate" : "agentRotateKey", action.host.endpoint, (res: { ok: boolean }) => {
        agentBusy.value = false;
        agentAction.value = null;
        root.toastRes(res);
    });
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
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-2) var(--dk-space-3);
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

/* A line of its own under the name */
.hosts__load {
    display: grid;
    flex: 0 0 100%;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: var(--dk-space-1) var(--dk-space-4);
    padding-left: calc(8px + var(--dk-space-3));
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
}

.hosts__meter {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    min-width: 0;
    white-space: nowrap;
}

.hosts__bar {
    flex: 1;
    min-width: 24px;
    height: 4px;
    overflow: hidden;
    border-radius: 2px;
    background-color: var(--dk-color-border);
}

.hosts__fill {
    display: block;
    height: 100%;
    background-color: var(--dk-color-meter);

    &--warning {
        background-color: var(--dk-color-status-warning);
    }
}

.hosts__figure {
    color: var(--dk-color-text);
    font-variant-numeric: tabular-nums;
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

    &:disabled {
        opacity: 0.4;
        cursor: not-allowed;
    }

    &:hover:not(:disabled),
    &:focus-visible {
        background-color: var(--dk-color-hover);
        color: var(--dk-color-text-strong);
    }
}

.hosts__kind {
    margin-left: var(--dk-space-1);
    padding: 0 var(--dk-space-1);
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-xs);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    font-weight: 500;
}

.hosts__outdated {
    margin-left: var(--dk-space-1);
    padding: 0 var(--dk-space-1);
    border-radius: var(--dk-radius-xs);
    background: color-mix(in srgb, var(--dk-color-warning) 18%, transparent);
    color: var(--dk-color-text-strong);
    font-size: var(--dk-font-size-xs);
    font-weight: 500;
}

.hosts__help {
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);
}

.hosts__error {
    margin: var(--dk-space-2) 0 0;
    color: var(--dk-color-danger);
    font-size: var(--dk-font-size-sm);
}

.hosts__snippet {
    position: relative;
    margin-bottom: var(--dk-space-3);

    pre {
        margin: 0;
        padding: var(--dk-space-3);
        border: 1px solid var(--dk-color-border);
        border-radius: var(--dk-radius-sm);
        background: var(--dk-color-surface-sunken);
        font-family: var(--dk-font-mono);
        font-size: var(--dk-font-size-xs);
        white-space: pre;
    }
}

.hosts__copy {
    position: absolute;
    top: var(--dk-space-2);
    right: var(--dk-space-2);
}

.hosts__add,
.hosts__install {
    padding: 0;
    margin-left: var(--dk-space-3);
    border: 0;
    background: transparent;
    color: var(--dk-color-action-text);
    font-size: var(--dk-font-size-xs);

    &:hover {
        text-decoration: underline;
    }
}
</style>

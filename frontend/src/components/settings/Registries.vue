<template>
    <div class="registries-page">
        <HostPicker />

        <SettingsCard :title="$t('registryLogins')" :description="$t('registryLoginsDesc')" flush>
            <template #actions>
                <DkButton id="registry-add" size="sm" variant="primary" icon="plus" @click="dialog = { server: undefined }">{{ $t("registryAdd") }}</DkButton>
            </template>
            <DkSkeleton v-if="!loaded" :rows="3" />
            <DkErrorState v-else-if="error" :message="error" retry @retry="load" />
            <DkEmptyState v-else-if="registries.length === 0" compact class="registries__empty" :title="$t('registriesEmptyTitle')" :text="$t('registriesEmptyText')" />
            <ul v-else class="registries">
                <li v-for="item in registries" :key="item.server" class="registries__item registry-row" :data-registry="item.server">
                    <span class="registries__text">
                        <span class="registries__server">{{ item.server }}</span>
                        <span class="registries__user">
                            {{ item.username ? $t("registryAsUser", [ item.username ]) : $t("registryUserUnknown") }}
                            <span v-if="item.store === 'helper'" class="registries__tag">{{ $t("registryHelper", [ item.helper ]) }}</span>
                        </span>
                    </span>
                    <span v-if="tests[item.server]" class="registries__status registry-status" :class="`registries__status--${tests[item.server].state}`" role="status">
                        <font-awesome-icon :icon="statusIcon(tests[item.server].state)" :spin="tests[item.server].state === 'testing'" aria-hidden="true" />
                        {{ statusText(tests[item.server]) }}
                    </span>
                    <DkButton size="sm" variant="outline-neutral" class="registry-test" :disabled="tests[item.server]?.state === 'testing'" @click="test(item.server)">{{ $t("registryTest") }}</DkButton>
                    <DkButton size="sm" variant="outline-neutral" icon="sign-out-alt" class="registry-logout" :title="$t('registryLogOut')" :aria-label="$t('registryLogOutOf', [ item.server ])" @click="logoutTarget = item.server" />
                </li>
            </ul>
        </SettingsCard>

        <SettingsCard v-if="needsLogin.length > 0" :title="$t('registryWanted')" :description="$t('registryWantedDesc')" flush>
            <ul class="registries">
                <li v-for="item in needsLogin" :key="item.server" class="registries__item registry-wanted" :data-registry="item.server">
                    <span class="registries__text">
                        <span class="registries__server">{{ item.server }}</span>
                        <span class="registries__user">{{ item.images.join(", ") }}</span>
                    </span>
                    <DkButton size="sm" variant="outline-neutral" icon="key" @click="dialog = { server: item.server }">{{ $t("registryLogIn") }}</DkButton>
                </li>
            </ul>
        </SettingsCard>

        <SettingsCard :title="$t('registryStorage')">
            <SettingsRow :label="$t('registryConfigFile')" :hint="$t('registryConfigHint')" stacked>
                <code class="registries__path">{{ configDir ? `${configDir}/config.json` : "–" }}</code>
            </SettingsRow>
        </SettingsCard>

        <RegistryDialog v-if="dialog" :endpoint="endpoint" :server="dialog.server" @close="dialog = null" @saved="afterLogin(dialog?.server)" />

        <DkDangerDialog :model-value="logoutTarget !== null" :title="$t('registryLogOut')" :ok-title="$t('registryLogOut')" :impact="[ $t('registryLogOutConfirm', [ logoutTarget ?? '' ]) ]" @ok="logout($event)" @update:model-value="!$event && (logoutTarget = null)" />
    </div>
</template>

<script setup lang="ts">
/**
 * Settings → Registries: the registries a host is logged in to (docker
 * login), registries the image update check couldn't read without a login,
 * and where Docker keeps the logins. Per host, picked with ?host=.
 */
import DkSkeleton from "../ui/DkSkeleton.vue";
import DkEmptyState from "../ui/DkEmptyState.vue";
import DkErrorState from "../ui/DkErrorState.vue";
import { computed, getCurrentInstance, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useI18n } from "vue-i18n";
import HostPicker, { hostFromRoute } from "../HostPicker.vue";
import DkButton from "../ui/DkButton.vue";
import DkDangerDialog from "../ui/DkDangerDialog.vue";
import { reasonArgs } from "../ui/dangerReason";
import SettingsCard from "./SettingsCard.vue";
import SettingsRow from "./SettingsRow.vue";
import RegistryDialog from "./RegistryDialog.vue";

interface RegistryLogin {
    server: string;
    username?: string;
    store: "file" | "helper";
    helper?: string;
}

interface TestState {
    state: "testing" | "ok" | "failed";
    msg?: string;
}

interface ListAnswer {
    ok: boolean;
    msg?: string;
    registries?: RegistryLogin[];
    configDir?: string;
    needsLogin?: { server: string; images: string[] }[];
}

const { t } = useI18n();
const route = useRoute();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const endpoint = computed(() => hostFromRoute(route.query.host));
const registries = ref<RegistryLogin[]>([]);
const needsLogin = ref<{ server: string; images: string[] }[]>([]);
const configDir = ref("");
const loaded = ref(false);
const error = ref("");
const tests = ref<Record<string, TestState>>({});
const dialog = ref<{ server?: string } | null>(null);
const logoutTarget = ref<string | null>(null);

/** Load the logins of the picked host */
function load() {
    const key = endpoint.value;
    root.emitAgent(key, "registryList", (res: ListAnswer) => {
        if (key !== endpoint.value) {
            return;
        }
        loaded.value = true;
        if (res.ok) {
            registries.value = res.registries ?? [];
            needsLogin.value = res.needsLogin ?? [];
            configDir.value = res.configDir ?? "";
            error.value = "";
        } else {
            error.value = res.msg ? t(res.msg) : t("loadFailed");
        }
    });
}

watch(endpoint, () => {
    loaded.value = false;
    registries.value = [];
    needsLogin.value = [];
    tests.value = {};
    load();
}, { immediate: true });

/**
 * Check a stored login against the registry
 * @param server Registry
 */
function test(server: string) {
    tests.value[server] = { state: "testing" };
    root.emitAgent(endpoint.value, "registryTest", server, (res: { ok: boolean; msg?: string }) => {
        tests.value[server] = res.ok ? { state: "ok" } : {
            state: "failed",
            msg: res.msg,
        };
    });
}

/**
 * After a login: reload, and mark the registry as working (Docker checked it)
 * @param server Registry the dialog was opened for, if any
 */
function afterLogin(server?: string) {
    if (server) {
        tests.value[server] = { state: "ok" };
    }
    load();
}

/**
 * Log out of the registry asked about
 * @param reason Optional reason for the audit log
 */
function logout(reason?: string) {
    const server = logoutTarget.value;
    logoutTarget.value = null;
    if (!server) {
        return;
    }
    root.emitAgent(endpoint.value, "registryLogout", server, ...reasonArgs(reason), (res: { ok: boolean; msg?: string; msgi18n?: boolean }) => {
        root.toastRes(res);
        delete tests.value[server];
        load();
    });
}

/**
 * Icon for a test state
 * @param state State
 * @returns Icon name
 */
function statusIcon(state: TestState["state"]): string {
    return state === "testing" ? "spinner" : state === "ok" ? "check-circle" : "triangle-exclamation";
}

/**
 * Text for a test state
 * @param item State
 * @returns Text
 */
function statusText(item: TestState): string {
    if (item.state === "testing") {
        return t("registryTesting");
    }
    if (item.state === "ok") {
        return t("registryWorks");
    }
    return item.msg ? t(item.msg) : t("registryFailed");
}
</script>

<style scoped lang="scss">
.registries-page {
    display: flex;
    flex-direction: column;
    gap: var(--dk-space-4);
}

.registries {
    margin: 0;
    padding: 0;
    list-style: none;
}

.registries__empty {
    margin: 0;
    padding: var(--dk-space-4);
    color: var(--dk-color-text-muted);
}

.registries__item {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-2);
    padding: var(--dk-space-3) var(--dk-space-4);

    & + & {
        border-top: 1px solid var(--dk-color-border);
    }
}

.registries__text {
    display: flex;
    flex: 1 1 14rem;
    flex-direction: column;
    min-width: 0;
}

.registries__server {
    color: var(--dk-color-text-strong);
    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-sm);
    font-weight: 600;
}

.registries__user {
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    overflow-wrap: anywhere;
}

.registries__tag {
    margin-left: var(--dk-space-1);
    padding: 0 6px;
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-xs);
}

.registries__status {
    display: inline-flex;
    align-items: center;
    gap: var(--dk-space-1);
    max-width: 100%;
    font-size: var(--dk-font-size-xs);
    overflow-wrap: anywhere;

    &--testing {
        color: var(--dk-color-text-muted);
    }

    &--ok {
        color: var(--dk-color-status-active);
    }

    &--failed {
        color: var(--dk-color-status-exited);
    }
}

.registries__path {
    font-size: var(--dk-font-size-xs);
    overflow-wrap: anywhere;
}
</style>

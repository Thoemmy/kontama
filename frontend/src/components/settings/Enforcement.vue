<template>
    <div class="enf-page">
        <p v-if="!status && error" class="enf-page__error" role="alert">{{ error }}</p>

        <SettingsCard :title="$t('enforcement')" :description="$t('enforcementDesc')">
            <SettingsRow v-slot="{ labelId, hintId }" :label="$t('enforceEnable')" :hint="$t('enforceEnableHint')">
                <DkSwitch id="enf-enabled" :model-value="settings?.enabled === true" :labelledby="labelId" :describedby="hintId" :disabled="!status" @update:model-value="save('enabled', $event)" />
            </SettingsRow>
            <SettingsRow v-slot="{ labelId, hintId }" :label="$t('enforceSignatures')" :hint="$t('enforceSignaturesHint')">
                <DkSwitch id="enf-signatures" :model-value="settings?.signatures !== false" :labelledby="labelId" :describedby="hintId" :disabled="!settings?.enabled" @update:model-value="save('signatures', $event)" />
            </SettingsRow>
            <p v-if="settings?.enabled && settings.signatures && status && !status.signaturesOn" class="enf-page__warn enf-warn-signatures">
                <font-awesome-icon icon="triangle-exclamation" />
                <span>{{ $t("enforceNeedsSignatures") }} <router-link :to="settingsLink('signatures')">{{ $t("imageSignatures") }}</router-link></span>
            </p>
            <SettingsRow v-slot="{ labelId, hintId }" :label="$t('enforceKev')" :hint="$t('enforceKevHint')">
                <DkSwitch id="enf-kev" :model-value="settings?.kev !== false" :labelledby="labelId" :describedby="hintId" :disabled="!settings?.enabled" @update:model-value="save('kev', $event)" />
            </SettingsRow>
            <p v-if="settings?.enabled && settings.kev && status && !status.scansOn" class="enf-page__warn enf-warn-scans">
                <font-awesome-icon icon="triangle-exclamation" />
                <span>{{ $t("enforceNeedsScans") }} <router-link :to="settingsLink('scans')">{{ $t("vulnerabilityScans") }}</router-link></span>
            </p>
            <p v-else-if="settings?.enabled && settings.kev && status && !status.kevUpdated" class="enf-page__warn enf-warn-kev">
                <font-awesome-icon icon="triangle-exclamation" />
                <span>{{ $t("enforceNoKevList") }}</span>
            </p>
        </SettingsCard>

        <SettingsCard :title="$t('enforceHowTitle')">
            <ul class="enf-page__how">
                <li>{{ $t("enforceHowWhere") }}</li>
                <li>{{ $t("enforceHowCheckFirst") }}</li>
                <li>{{ $t("enforceHowPull") }}</li>
                <li>{{ $t("enforceHowOverride") }}</li>
                <li>{{ $t("enforceHowJobs") }}</li>
            </ul>
        </SettingsCard>
    </div>
</template>

<script setup lang="ts">
/**
 * Settings → Enforcement, per host: block deploys and pulls of images that
 * fail a trust rule or have critical vulnerabilities on the KEV list.
 */
import { computed, getCurrentInstance, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useI18n } from "vue-i18n";
import { hostFromRoute } from "../../hosts";
import DkSwitch from "../ui/DkSwitch.vue";
import SettingsCard from "./SettingsCard.vue";
import SettingsRow from "./SettingsRow.vue";

interface EnforcementStatus {
    settings: { enabled: boolean; signatures: boolean; kev: boolean };
    scansOn: boolean;
    signaturesOn: boolean;
    kevUpdated: string | null;
}

const { t } = useI18n();
const route = useRoute();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const endpoint = computed(() => hostFromRoute(route.query.host));
const status = ref<EnforcementStatus | null>(null);
const settings = computed(() => status.value?.settings);
const error = ref("");

/** Load the settings of the chosen host */
function load() {
    const key = endpoint.value;
    root.emitAgent(key, "enforcementStatus", (res: { ok: boolean; msg?: string; status?: EnforcementStatus }) => {
        if (key !== endpoint.value) {
            return;
        }
        if (res.ok && res.status) {
            status.value = res.status;
            error.value = "";
        } else {
            error.value = res.msg ? t(res.msg) : t("loadFailed");
        }
    });
}

watch(endpoint, () => {
    status.value = null;
    load();
}, { immediate: true });

/**
 * Save one setting at once, with a short toast
 * @param key enabled, signatures or kev
 * @param value New value
 */
function save(key: string, value: boolean) {
    root.emitAgent(endpoint.value, "setEnforcementSetting", key, value, (res: { ok: boolean; msg?: string; msgi18n?: boolean; status?: EnforcementStatus }) => {
        if (res.ok && res.status) {
            status.value = res.status;
            root.toastSuccess(t("Saved"));
        } else {
            root.toastRes(res);
        }
    });
}

/**
 * Another settings page, for the same host
 * @param page Page key
 * @returns Route
 */
function settingsLink(page: string) {
    return {
        path: `/settings/${page}`,
        query: route.query.host ? { host: route.query.host } : {},
    };
}
</script>

<style scoped lang="scss">
.enf-page {
    display: flex;
    flex-direction: column;
    gap: var(--dk-space-4);
}

.enf-page__error {
    margin: 0;
    color: var(--dk-color-status-exited);
}

.enf-page__warn {
    display: flex;
    gap: var(--dk-space-2);
    align-items: baseline;
    margin: 0;
    padding: var(--dk-space-2) 0;
    color: var(--dk-color-status-warning);
    font-size: var(--dk-font-size-sm);
}

.enf-page__how {
    margin: 0;
    padding: 0 0 0 var(--dk-space-5);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);

    li + li {
        margin-top: var(--dk-space-1);
    }
}
</style>

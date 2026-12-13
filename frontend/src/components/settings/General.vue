<template>
    <div>
        <SettingsCard :title="$t('settingsAddress')">
            <SettingsRow :label="$t('primaryHostname')" :hint="$t('primaryHostnameHint')" html-for="settings-hostname" stacked>
                <form class="settings-inline-form" autocomplete="off" @submit.prevent="saveHostname">
                    <input
                        id="settings-hostname"
                        v-model="hostname"
                        class="form-control"
                        :placeholder="$t('CurrentHostname')"
                        :disabled="!settingsLoaded"
                        spellcheck="false"
                    >
                    <DkButton variant="outline-neutral" :disabled="!settingsLoaded" @click="hostname = currentHost">{{ $t("useCurrentHostname") }}</DkButton>
                    <DkButton type="submit" variant="primary" :disabled="!hostnameChanged">{{ $t("Save") }}</DkButton>
                </form>
            </SettingsRow>
        </SettingsCard>

        <SettingsCard :title="$t('environmentLabel')">
            <SettingsRow :label="$t('environmentName')" :hint="$t('environmentNameHint')" html-for="settings-env-name" stacked>
                <form class="settings-inline-form" autocomplete="off" @submit.prevent="saveEnvName">
                    <input
                        id="settings-env-name"
                        v-model="envName"
                        class="form-control"
                        maxlength="24"
                        :placeholder="$t('environmentNamePlaceholder')"
                        :disabled="!settingsLoaded"
                        spellcheck="false"
                    >
                    <DkButton type="submit" variant="primary" :disabled="!envNameChanged">{{ $t("Save") }}</DkButton>
                </form>
            </SettingsRow>
            <SettingsRow v-slot="{ labelId }" :label="$t('environmentColor')">
                <div class="env-swatches" role="radiogroup" :aria-labelledby="labelId">
                    <button
                        v-for="color in ENVIRONMENT_COLORS"
                        :key="color"
                        type="button"
                        role="radio"
                        class="env-swatch"
                        :class="`env-swatch--${color}`"
                        :aria-checked="currentColor === color"
                        :aria-label="$t(`envColor_${color}`)"
                        :title="$t(`envColor_${color}`)"
                        :disabled="!settingsLoaded"
                        :data-color="color"
                        @click="saveSetting('environmentColor', color)"
                    />
                </div>
                <EnvChip v-if="settings.environmentName" :name="settings.environmentName" :color="currentColor" class="env-preview" />
            </SettingsRow>
        </SettingsCard>

        <SettingsCard :title="$t('settingsKontamaUpdates')">
            <SettingsRow v-slot="{ labelId, hintId }" :label="$t('Show update if available')" :hint="$t('showUpdateHint')">
                <DkSwitch :model-value="!!settings.checkUpdate" :labelledby="labelId" :describedby="hintId" :disabled="!settingsLoaded" @update:model-value="saveSetting('checkUpdate', $event)" />
            </SettingsRow>
            <SettingsRow v-slot="{ labelId, hintId }" :label="$t('Also check beta release')" :hint="$t('checkBetaHint')">
                <DkSwitch :model-value="!!settings.checkBeta" :labelledby="labelId" :describedby="hintId" :disabled="!settingsLoaded || !settings.checkUpdate" @update:model-value="saveSetting('checkBeta', $event)" />
            </SettingsRow>
        </SettingsCard>
    </div>
</template>

<script setup lang="ts">
/** Settings → General: the server's address and update notices (admins) */
import { computed, inject, ref, watch } from "vue";
import { SETTINGS_CONTEXT } from "./context";
import SettingsCard from "./SettingsCard.vue";
import SettingsRow from "./SettingsRow.vue";
import DkButton from "../ui/DkButton.vue";
import DkSwitch from "../ui/DkSwitch.vue";
import EnvChip from "../ui/EnvChip.vue";
import { ENVIRONMENT_COLORS } from "../../../../common/util-common";

const ctx = inject(SETTINGS_CONTEXT)!;
const settings = computed(() => ctx.settings);
const settingsLoaded = computed(() => ctx.settingsLoaded);
const saveSetting = (key: string, value: boolean | number | string) => ctx.saveSetting(key, value);

const currentHost = location.hostname;
const hostname = ref("");
watch(() => settings.value.primaryHostname, value => {
    hostname.value = value ?? "";
}, { immediate: true });
const hostnameChanged = computed(() => settingsLoaded.value && hostname.value.trim() !== (settings.value.primaryHostname ?? ""));

const envName = ref("");
watch(() => settings.value.environmentName, value => {
    envName.value = value ?? "";
}, { immediate: true });
const envNameChanged = computed(() => settingsLoaded.value && envName.value.trim() !== (settings.value.environmentName ?? ""));
const currentColor = computed(() => settings.value.environmentColor || "grey");

/** Save the instance label; an empty name hides the chip */
function saveEnvName() {
    if (envNameChanged.value) {
        saveSetting("environmentName", envName.value.trim());
    }
}

/** Save the primary hostname */
function saveHostname() {
    if (hostnameChanged.value) {
        saveSetting("primaryHostname", hostname.value.trim());
    }
}
</script>

<style scoped lang="scss">
.settings-inline-form {
    display: flex;
    flex-wrap: wrap;
    gap: var(--dk-space-2);
    width: 100%;

    .form-control {
        flex: 1;
        min-width: 200px;
    }
}

.env-swatches {
    display: flex;
    gap: var(--dk-space-2);
}

.env-swatch {
    width: 28px;
    height: 28px;
    padding: 0;
    border: 2px solid transparent;
    border-radius: 50%;
    background: var(--env-bg);
    box-shadow: inset 0 0 0 2px var(--dk-color-surface, #fff);
    cursor: pointer;

    &[aria-checked="true"] {
        border-color: var(--dk-color-text-strong);
    }

    &:disabled {
        cursor: default;
        opacity: 0.6;
    }

    &--red { --env-bg: #e5484d; }
    &--amber { --env-bg: #f5b70a; }
    &--green { --env-bg: #2f9e5b; }
    &--blue { --env-bg: #3b82f6; }
    &--grey { --env-bg: #8796ad; }
}

.env-preview {
    margin-left: var(--dk-space-3);
}

// Phones: the field on its own line, the buttons below it
@media (max-width: 767.98px) {
    .settings-inline-form .form-control {
        flex-basis: 100%;
    }
}
</style>

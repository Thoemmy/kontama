<template>
    <div>
        <SettingsCard :title="$t('settingsAccount')">
            <SettingsRow :label="$t('Current User')">
                <span class="account-user">
                    <font-awesome-icon icon="user" aria-hidden="true" />
                    <span id="account-username">{{ autoLogin ? $t("authDisabledTitle") : $root.username }}</span>
                    <DkBadge v-if="$root.userRole" id="account-role" :tone="$root.userRole === 'admin' ? 'primary' : 'secondary'">{{ $t(`role_${$root.userRole}`) }}</DkBadge>
                </span>
                <DkButton v-if="!autoLogin" id="logout-btn" variant="outline-neutral" icon="sign-out-alt" @click="$root.logout">{{ $t("Logout") }}</DkButton>
            </SettingsRow>
            <SettingsRow :label="$t('roleWhat')">
                <span class="account-hint">{{ $root.userRole ? $t(`roleDesc_${$root.userRole}`) : "" }}</span>
            </SettingsRow>
            <SettingsRow v-if="$root.userSource === 'oidc'" :label="$t('accountSignIn')">
                <span id="account-sso" class="account-hint">{{ $t("accountSignInSso") }}</span>
            </SettingsRow>
        </SettingsCard>

        <SettingsCard :title="$t('settingsInterface')" :description="$t('settingsInterfaceDesc')">
            <SettingsRow :label="$t('Language')" html-for="settings-language">
                <select id="settings-language" v-model="$root.language" class="form-select settings-select">
                    <option v-for="lang in $i18n.availableLocales" :key="lang" :value="lang">
                        {{ $i18n.messages[lang].languageName }}
                    </option>
                </select>
            </SettingsRow>
            <SettingsRow v-slot="{ labelId }" :label="$t('Theme')">
                <div class="segmented settings-theme" role="radiogroup" :aria-labelledby="labelId">
                    <button
                        v-for="option in themes"
                        :key="option.value"
                        type="button"
                        role="radio"
                        class="segmented__item"
                        :class="{ active: $root.userTheme === option.value }"
                        :aria-checked="$root.userTheme === option.value"
                        @click="$root.userTheme = option.value"
                    >
                        <font-awesome-icon :icon="option.icon" aria-hidden="true" /> {{ $t(option.label) }}
                    </button>
                </div>
            </SettingsRow>
            <SettingsRow v-slot="{ labelId }" :label="$t('tableDensity')" :hint="$t('densityHint')">
                <div class="segmented settings-density" role="radiogroup" :aria-labelledby="labelId">
                    <button
                        v-for="option in densities"
                        :key="option"
                        type="button"
                        role="radio"
                        class="segmented__item"
                        :class="{ active: density === option }"
                        :aria-checked="density === option"
                        :data-density="option"
                        @click="density = option"
                    >
                        {{ option === "compact" ? $t("densityCompact") : $t("densityComfortable") }}
                    </button>
                </div>
            </SettingsRow>
        </SettingsCard>

        <SettingsCard v-if="!autoLogin && $root.userSource !== 'oidc'" :title="$t('Change Password')" :description="$t('changePasswordDesc')">
            <form class="account-password" autocomplete="off" @submit.prevent="savePassword">
                <SettingsRow :label="$t('Current Password')" html-for="current-password">
                    <input id="current-password" v-model="password.currentPassword" type="password" class="form-control account-input" autocomplete="current-password" required>
                </SettingsRow>
                <SettingsRow :label="$t('New Password')" html-for="new-password">
                    <input id="new-password" v-model="password.newPassword" type="password" class="form-control account-input" autocomplete="new-password" required>
                </SettingsRow>
                <SettingsRow :label="$t('Repeat New Password')" html-for="repeat-new-password">
                    <div class="account-field">
                        <input
                            id="repeat-new-password"
                            v-model="password.repeatNewPassword"
                            type="password"
                            class="form-control account-input"
                            :class="{ 'is-invalid': invalidPassword }"
                            autocomplete="new-password"
                            :aria-invalid="invalidPassword"
                            aria-describedby="password-mismatch"
                            required
                        >
                        <div v-if="invalidPassword" id="password-mismatch" class="invalid-feedback d-block">{{ $t("passwordNotMatchMsg") }}</div>
                    </div>
                </SettingsRow>
                <div class="account-actions">
                    <DkButton type="submit" variant="primary">{{ $t("Update Password") }}</DkButton>
                </div>
            </form>
        </SettingsCard>
    </div>
</template>

<script setup lang="ts">
/**
 * The signed-in user's own account: name, role, sign out, password. Every
 * role may open it.
 */
import { computed, getCurrentInstance, reactive, ref, watch } from "vue";
import SettingsCard from "./SettingsCard.vue";
import SettingsRow from "./SettingsRow.vue";
import DkButton from "../ui/DkButton.vue";
import DkBadge from "../ui/DkBadge.vue";
import { density, type Density } from "../ui/dataTable";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const densities: Density[] = [ "comfortable", "compact" ];

/** Sign-in is turned off: everybody is the first admin, there is no password to change */
const themes = [
    { value: "light",
        label: "Light",
        icon: "sun" },
    { value: "dark",
        label: "Dark",
        icon: "moon" },
    { value: "auto",
        label: "Auto",
        icon: "circle-half-stroke" },
];

const autoLogin = computed(() => root.socketIO.token === "autoLogin");

const invalidPassword = ref(false);
const password = reactive({
    currentPassword: "",
    newPassword: "",
    repeatNewPassword: "",
});

watch(() => password.repeatNewPassword, () => {
    invalidPassword.value = false;
});

/** Check new passwords match before saving them */
function savePassword() {
    if (password.newPassword !== password.repeatNewPassword) {
        invalidPassword.value = true;
        return;
    }
    root.getSocket().emit("changePassword", { ...password }, (res: { ok: boolean, msg?: string, cookieTicket?: string, session?: { iat: number, exp: number } }) => {
        root.toastRes(res);
        if (res.ok) {
            // The old cookie's token carries the old password hash
            root.applySession(res);
        }
        if (res.ok) {
            password.currentPassword = "";
            password.newPassword = "";
            password.repeatNewPassword = "";
        }
    });
}
</script>

<style scoped lang="scss">
.settings-select {
    width: 220px;
    max-width: 100%;
}

.settings-theme {
    min-width: 260px;
}

.settings-theme .segmented__item {
    padding: 5px var(--dk-space-2);
    font-size: var(--dk-font-size-sm);
}

.account-user {
    display: inline-flex;
    align-items: center;
    gap: var(--dk-space-2);
    margin-right: var(--dk-space-2);
    color: var(--dk-color-text-strong);
    font-weight: 500;
}

.account-hint {
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);
}

.account-input,
.account-field {
    width: 260px;
    max-width: 100%;
}

.account-actions {
    display: flex;
    justify-content: flex-end;
    padding: 0 0 var(--dk-space-3);
}
</style>

<template>
    <SettingsCard :title="$t('ssoTitle')" :description="$t('ssoDesc')">
        <DkSkeleton v-if="!loaded" variant="lines" :rows="3" />
        <form v-else id="sso-form" class="sso" @submit.prevent="save">
            <SettingsRow v-slot="{ labelId, hintId }" :label="$t('ssoEnable')" :hint="$t('ssoEnableHint')">
                <DkSwitch id="sso-enabled" v-model="form.enabled" :labelledby="labelId" :describedby="hintId" />
            </SettingsRow>

            <SettingsRow :label="$t('ssoIssuer')" :hint="$t('ssoIssuerHint')" html-for="sso-issuer" stacked>
                <div class="sso__line">
                    <input id="sso-issuer" v-model="form.issuer" type="url" class="form-control" autocomplete="off" spellcheck="false" placeholder="https://login.example.com/realms/main">
                    <DkButton id="sso-test" variant="outline-neutral" :loading="testing" :disabled="!form.issuer.trim()" @click="test">{{ $t("ssoTest") }}</DkButton>
                </div>
                <p v-if="testResult" id="sso-test-result" class="sso__result" :class="testResult.ok ? 'sso__result--ok' : 'sso__result--error'" role="status">
                    <font-awesome-icon :icon="testResult.ok ? 'check' : 'triangle-exclamation'" aria-hidden="true" />
                    {{ testResult.text }}
                </p>
            </SettingsRow>

            <SettingsRow :label="$t('ssoRedirectUri')" :hint="$t('ssoRedirectUriHint')" html-for="sso-redirect" stacked>
                <div class="sso__line">
                    <input id="sso-redirect" v-model="form.redirectUri" type="url" class="form-control" autocomplete="off" spellcheck="false">
                    <DkButton variant="outline-neutral" icon="copy" :title="$t('copy')" :aria-label="$t('copy')" @click="copy(form.redirectUri)" />
                </div>
            </SettingsRow>

            <SettingsRow :label="$t('ssoClientId')" html-for="sso-client-id" stacked>
                <input id="sso-client-id" v-model="form.clientId" type="text" class="form-control" autocomplete="off" spellcheck="false">
            </SettingsRow>

            <SettingsRow :label="$t('ssoClientSecret')" :hint="hasSecret ? $t('ssoClientSecretStored') : $t('ssoClientSecretHint')" html-for="sso-client-secret" stacked>
                <div class="sso__line">
                    <input id="sso-client-secret" v-model="secret" type="password" class="form-control" autocomplete="new-password" :placeholder="hasSecret ? '••••••••' : ''">
                    <DkButton v-if="hasSecret" id="sso-remove-secret" variant="outline-neutral" icon="trash" :title="$t('ssoRemoveSecret')" :aria-label="$t('ssoRemoveSecret')" @click="removeSecret = true; secret = ''" />
                </div>
                <p v-if="removeSecret" class="sso__muted">{{ $t("ssoSecretRemovedOnSave") }}</p>
            </SettingsRow>

            <SettingsRow :label="$t('ssoScopes')" :hint="$t('ssoScopesHint')" html-for="sso-scopes" stacked>
                <input id="sso-scopes" v-model="form.scopes" type="text" class="form-control" autocomplete="off" spellcheck="false">
            </SettingsRow>

            <SettingsRow :label="$t('ssoUsernameClaim')" :hint="$t('ssoUsernameClaimHint')" html-for="sso-username-claim">
                <select id="sso-username-claim" v-model="form.usernameClaim" class="form-select sso__select">
                    <option v-for="claim in CLAIMS" :key="claim" :value="claim">{{ claim }}</option>
                </select>
            </SettingsRow>

            <SettingsRow :label="$t('ssoDefaultRole')" :hint="$t(`roleDesc_${form.defaultRole}`)" html-for="sso-default-role">
                <select id="sso-default-role" v-model="form.defaultRole" class="form-select sso__select">
                    <option v-for="role in ROLES" :key="role" :value="role">{{ $t(`role_${role}`) }}</option>
                </select>
            </SettingsRow>

            <SettingsRow :label="$t('ssoAllowedDomains')" :hint="$t('ssoAllowedDomainsHint')" html-for="sso-allowed-domains" stacked>
                <input id="sso-allowed-domains" v-model="form.allowedDomains" type="text" class="form-control" autocomplete="off" spellcheck="false" placeholder="example.com, example.org">
                <p v-if="!form.allowedDomains.trim()" id="sso-open-warning" class="sso__warn">{{ $t("ssoOpenWarning", [ $t(`role_${form.defaultRole}`) ]) }}</p>
            </SettingsRow>

            <SettingsRow v-if="form.allowedDomains.trim()" v-slot="{ labelId, hintId }" :label="$t('ssoTrustUnverified')" :hint="$t('ssoTrustUnverifiedHint')">
                <DkSwitch id="sso-trust-unverified" v-model="form.trustUnverified" :labelledby="labelId" :describedby="hintId" />
            </SettingsRow>

            <SettingsRow :label="$t('ssoLabel')" :hint="$t('ssoLabelHint')" html-for="sso-label">
                <input id="sso-label" v-model="form.label" type="text" class="form-control sso__select" maxlength="60" :placeholder="$t('ssoSignIn')">
            </SettingsRow>

            <div class="sso__actions">
                <p class="sso__muted">{{ $t("ssoLocalStays") }}</p>
                <DkButton id="sso-save" type="submit" variant="primary" :loading="saving">{{ $t("Save") }}</DkButton>
            </div>
        </form>
    </SettingsCard>
</template>

<script setup lang="ts">
/**
 * Settings → Security: single sign-on with OpenID Connect. The provider's
 * address, Kontama's client at the provider, the callback address to
 * register there, which claim becomes the username, and the role of accounts
 * made on first sign-in. The client secret is never sent back to the page.
 */
import DkSkeleton from "../ui/DkSkeleton.vue";
import { getCurrentInstance, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import SettingsCard from "./SettingsCard.vue";
import SettingsRow from "./SettingsRow.vue";
import DkButton from "../ui/DkButton.vue";
import DkSwitch from "../ui/DkSwitch.vue";

type Role = "viewer" | "editor" | "admin";

interface OidcSettings {
    enabled: boolean;
    issuer: string;
    clientId: string;
    hasSecret: boolean;
    scopes: string;
    label: string;
    defaultRole: Role;
    usernameClaim: string;
    redirectUri: string;
    allowedDomains: string[];
    trustUnverified: boolean;
}

const ROLES: Role[] = [ "viewer", "editor", "admin" ];
const CLAIMS = [ "preferred_username", "email", "name", "sub" ];
const CALLBACK_PATH = "/api/oidc/callback";

const { t } = useI18n();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const loaded = ref(false);
const saving = ref(false);
const testing = ref(false);
const hasSecret = ref(false);
const secret = ref("");
const removeSecret = ref(false);
const testResult = ref<{ ok: boolean; text: string } | null>(null);
const form = reactive({
    enabled: false,
    issuer: "",
    clientId: "",
    scopes: "openid profile email",
    label: "",
    defaultRole: "viewer" as Role,
    usernameClaim: "preferred_username",
    redirectUri: "",
    allowedDomains: "",
    trustUnverified: false,
});

/**
 * Take the settings from the server
 * @param s Settings
 */
function apply(s: OidcSettings) {
    Object.assign(form, {
        enabled: s.enabled,
        issuer: s.issuer,
        clientId: s.clientId,
        scopes: s.scopes,
        label: s.label,
        defaultRole: s.defaultRole,
        usernameClaim: s.usernameClaim,
        allowedDomains: s.allowedDomains.join(", "),
        trustUnverified: s.trustUnverified,
        // The address this page is open at, as a start: right behind a reverse proxy too
        redirectUri: s.redirectUri || `${window.location.origin}${CALLBACK_PATH}`,
    });
    hasSecret.value = s.hasSecret;
    secret.value = "";
    removeSecret.value = false;
}

onMounted(() => {
    root.getSocket().emit("getOidcSettings", (res: { ok: boolean; msg?: string; settings?: OidcSettings }) => {
        if (res.ok && res.settings) {
            apply(res.settings);
            loaded.value = true;
        } else {
            root.toastRes(res);
        }
    });
});

/** Save the whole card */
function save() {
    saving.value = true;
    const data: Record<string, unknown> = { ...form };
    if (secret.value.trim()) {
        data.clientSecret = secret.value;
    } else if (removeSecret.value) {
        data.clientSecret = "";
    }
    root.getSocket().emit("setOidcSettings", data, (res: { ok: boolean; msg?: string; msgi18n?: boolean; settings?: OidcSettings }) => {
        saving.value = false;
        if (res.ok && res.settings) {
            apply(res.settings);
        }
        root.toastRes(res);
    });
}

/** Ask the provider for its configuration */
function test() {
    testing.value = true;
    testResult.value = null;
    root.getSocket().emit("testOidcProvider", form.issuer, (res: { ok: boolean; msg?: string; msgi18n?: boolean; endpoints?: { authorization: string } }) => {
        testing.value = false;
        testResult.value = res.ok
            ? { ok: true,
                text: t("ssoTestOk", [ new URL(res.endpoints?.authorization ?? form.issuer).host ]) }
            : { ok: false,
                text: res.msgi18n ? t(res.msg ?? "") : res.msg ?? "" };
    });
}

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
</script>

<style lang="scss" scoped>
.sso__line {
    display: flex;
    gap: var(--dk-space-2);
    width: 100%;

    input {
        flex: 1;
        min-width: 0;
    }
}

.sso__warn {
    margin: var(--dk-space-2) 0 0;
    color: var(--dk-color-status-warning);
    font-size: 0.875rem;
}

.sso__select {
    width: auto;
    min-width: 14rem;
}

.sso__muted {
    margin: 0;
    color: var(--dk-color-text-muted);
    font-size: 0.875rem;
}

.sso__result {
    margin: var(--dk-space-2) 0 0;
    font-size: 0.875rem;
    overflow-wrap: anywhere;

    &--ok {
        color: var(--dk-color-status-active);
    }

    &--error {
        color: var(--dk-color-danger);
    }
}

.sso__actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--dk-space-3);
    padding-top: var(--dk-space-3);
}

@media (max-width: 600px) {
    .sso__select {
        width: 100%;
        min-width: 0;
    }

    .sso__actions {
        flex-direction: column;
        align-items: stretch;
    }
}
</style>

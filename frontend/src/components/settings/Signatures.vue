<template>
    <div class="sig-page">
        <HostPicker />

        <p v-if="!status && error" class="sig-page__error" role="alert">{{ error }}</p>

        <SettingsCard :title="$t('sigSettingsTitle')" :description="$t('sigSettingsDesc')">
            <SettingsRow v-slot="{ labelId, hintId }" :label="$t('sigEnable')" :hint="$t('sigEnableHint')">
                <DkSwitch id="sig-enabled" :model-value="settings?.enabled === true" :labelledby="labelId" :describedby="hintId" :disabled="!status" @update:model-value="save('enabled', $event)" />
            </SettingsRow>
            <SettingsRow v-slot="{ labelId, hintId }" :label="$t('sigAfterUpdate')" :hint="$t('sigAfterUpdateHint')">
                <DkSwitch id="sig-after-update" :model-value="settings?.afterUpdate !== false" :labelledby="labelId" :describedby="hintId" :disabled="!settings?.enabled" @update:model-value="save('afterUpdate', $event)" />
            </SettingsRow>
            <SettingsRow :label="$t('sigCosignImage')" :hint="$t('sigCosignImageHint')" html-for="sig-image" stacked>
                <form class="sig-page__image" @submit.prevent="save('image', image)">
                    <input id="sig-image" v-model="image" type="text" class="form-control" autocomplete="off" spellcheck="false" :disabled="!status">
                    <DkButton type="submit" variant="outline-neutral" :disabled="!status || image.trim() === settings?.image">{{ $t("Save") }}</DkButton>
                </form>
            </SettingsRow>
        </SettingsCard>

        <SettingsCard :title="$t('sigRules')" :description="$t('sigRulesDesc')" flush>
            <template #actions>
                <DkButton id="sig-rule-add" size="sm" variant="primary" icon="plus" :disabled="!status" @click="dialog = { rule: undefined }">{{ $t("sigRuleAdd") }}</DkButton>
            </template>
            <DkSkeleton v-if="!status" :rows="3" />
            <DkEmptyState v-else-if="status.rules.length === 0" compact class="sig-rules__empty" :title="$t('sigRulesEmptyTitle')" :text="$t('sigRulesEmptyText')" />
            <ul v-else class="sig-rules">
                <li v-for="rule in status.rules" :key="rule.id" class="sig-rules__item sig-rule" :data-rule="rule.pattern">
                    <span class="sig-rules__text">
                        <span class="sig-rules__pattern">{{ rule.pattern }}</span>
                        <span class="sig-rules__who">
                            <span class="sig-rules__tag">{{ $t(`sigRuleKind_${rule.kind}`) }}</span>
                            <template v-if="rule.kind === 'keyless'">{{ rule.identity }} · {{ issuerName(rule.issuer) }}</template>
                            <template v-else>{{ keyPreview(rule.publicKey) }}</template>
                            <template v-if="rule.kind === 'key' && rule.provIdentity"> · <span class="sig-rules__prov">{{ $t("sigRuleProvShort", [ rule.provIdentity ]) }}</span></template>
                            <template v-if="rule.requireSignature"> · <span class="sig-rules__require">{{ $t("sigRuleRequireShort") }}</span></template>
                            <template v-if="rule.note"> · {{ rule.note }}</template>
                        </span>
                    </span>
                    <DkButton size="sm" variant="outline-neutral" icon="pen" class="sig-rule-edit" :title="$t('sigRuleEdit')" :aria-label="`${$t('sigRuleEdit')}: ${rule.pattern}`" @click="dialog = { rule }" />
                    <DkButton size="sm" variant="outline-neutral" icon="trash" class="sig-rule-delete" :title="$t('sigRuleDelete')" :aria-label="`${$t('sigRuleDelete')}: ${rule.pattern}`" @click="deleteTarget = rule" />
                </li>
            </ul>
            <p class="sig-rules__note">{{ $t("sigRulesNetwork") }}</p>
        </SettingsCard>

        <SettingsCard :title="$t('sigStatusTitle')">
            <template #actions>
                <DkButton id="sig-check-all-now" size="sm" variant="outline-neutral" icon="certificate" :disabled="!settings?.enabled" :loading="starting" @click="checkAll">{{ $t("sigCheckAllNow") }}</DkButton>
            </template>
            <SettingsRow :label="$t('scanLastRun')">
                <span class="sig-page__value">{{ status?.lastRun ? $t("timeAgo", [ ago(status.lastRun) ]) : "–" }}</span>
            </SettingsRow>
            <SettingsRow :label="$t('scanQueue')">
                <span class="sig-page__value sig-queue">{{ queueText }}</span>
            </SettingsRow>
        </SettingsCard>

        <SignatureRuleDialog v-if="dialog" :endpoint="endpoint" :rule="dialog.rule" @close="dialog = null" @saved="apply" />

        <DkDangerDialog :model-value="deleteTarget !== null" :title="$t('sigRuleDelete')" :ok-title="$t('sigRuleDelete')" :impact="[ $t('sigRuleDeleteConfirm', [ deleteTarget?.pattern ?? '' ]) ]" @ok="remove($event)" @update:model-value="!$event && (deleteTarget = null)" />
    </div>
</template>

<script setup lang="ts">
/**
 * Settings → Signatures, per host: whether Kontama checks image signatures,
 * the trust rules (who must have signed which images), the cosign image,
 * and check all now.
 */
import DkSkeleton from "../ui/DkSkeleton.vue";
import DkEmptyState from "../ui/DkEmptyState.vue";
import { computed, getCurrentInstance, onBeforeUnmount, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useI18n } from "vue-i18n";
import HostPicker, { hostFromRoute } from "../HostPicker.vue";
import DkButton from "../ui/DkButton.vue";
import DkDangerDialog from "../ui/DkDangerDialog.vue";
import { reasonArgs } from "../ui/dangerReason";
import DkSwitch from "../ui/DkSwitch.vue";
import SettingsCard from "./SettingsCard.vue";
import SettingsRow from "./SettingsRow.vue";
import SignatureRuleDialog from "./SignatureRuleDialog.vue";
import { ago } from "../volumes/volumes";
import { GITHUB_ISSUER } from "../signatures/signatures";
import type { SignatureCheckStatus, SignatureRule } from "../signatures/signatures";

const { t } = useI18n();
const route = useRoute();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const endpoint = computed(() => hostFromRoute(route.query.host));
const status = ref<SignatureCheckStatus | null>(null);
const settings = computed(() => status.value?.settings);
const image = ref("");
const error = ref("");
const starting = ref(false);
const dialog = ref<{ rule?: SignatureRule } | null>(null);
const deleteTarget = ref<SignatureRule | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;

/**
 * Take a status from the server
 * @param next Status
 */
function apply(next: SignatureCheckStatus) {
    const imageChanged = status.value?.settings.image !== next.settings.image;
    status.value = next;
    if (imageChanged) {
        image.value = next.settings.image;
    }
}

/** Load the status, and again every few seconds while checks run */
function load() {
    clearTimeout(timer);
    const key = endpoint.value;
    root.emitAgent(key, "signatureStatus", (res: { ok: boolean; msg?: string; status?: SignatureCheckStatus }) => {
        if (key !== endpoint.value) {
            return;
        }
        if (res.ok && res.status) {
            apply(res.status);
            error.value = "";
            const busy = res.status.checking !== null || res.status.queued.length > 0;
            timer = setTimeout(load, busy ? 3000 : 30_000);
        } else {
            error.value = res.msg ? t(res.msg) : t("loadFailed");
        }
    });
}

watch(endpoint, () => {
    status.value = null;
    load();
}, { immediate: true });
onBeforeUnmount(() => clearTimeout(timer));

/**
 * Save one setting at once, with a short toast
 * @param key enabled, afterUpdate or image
 * @param value New value
 */
function save(key: string, value: boolean | string) {
    root.emitAgent(endpoint.value, "setSignatureSetting", key, typeof value === "string" ? value.trim() : value, (res: { ok: boolean; msg?: string; msgi18n?: boolean; status?: SignatureCheckStatus }) => {
        if (res.ok && res.status) {
            apply(res.status);
            if (key === "image") {
                image.value = res.status.settings.image;
            }
            root.toastSuccess(t("Saved"));
        } else {
            root.toastRes(res);
        }
    });
}

/**
 * Remove the rule asked about
 * @param reason Optional reason for the audit log
 */
function remove(reason?: string) {
    const rule = deleteTarget.value;
    deleteTarget.value = null;
    if (!rule) {
        return;
    }
    root.emitAgent(endpoint.value, "deleteSignatureRule", rule.id, ...reasonArgs(reason), (res: { ok: boolean; msg?: string; msgi18n?: boolean; status?: SignatureCheckStatus }) => {
        if (res.ok && res.status) {
            apply(res.status);
            root.toastSuccess(t("sigRuleDeleted"));
        } else {
            root.toastRes(res);
        }
    });
}

/** Queue all images of the host */
function checkAll() {
    starting.value = true;
    root.emitAgent(endpoint.value, "checkSignatures", "all", (res: { ok: boolean; msg?: string; msgi18n?: boolean; queued?: number; status?: SignatureCheckStatus }) => {
        starting.value = false;
        if (res.ok && res.status) {
            apply(res.status);
            root.toastSuccess(t("sigQueuedCount", [ res.queued ?? 0 ], res.queued ?? 0));
            load();
        } else {
            root.toastRes(res);
        }
    });
}

const queueText = computed(() => {
    if (!status.value) {
        return "–";
    }
    const waiting = status.value.queued.length + (status.value.checking ? 1 : 0);
    return waiting > 0 ? t("scanQueueCount", [ waiting ], waiting) : t("scanQueueEmpty");
});

/**
 * A short name for an issuer
 * @param issuer Issuer URL
 * @returns GitHub Actions, or the host
 */
function issuerName(issuer: string): string {
    if (issuer === GITHUB_ISSUER) {
        return "GitHub Actions";
    }
    try {
        return new URL(issuer).host;
    } catch (e) {
        return issuer;
    }
}

/**
 * The start of a key, to tell keys apart
 * @param key PEM
 * @returns Its first characters
 */
function keyPreview(key: string): string {
    const body = key.replace(/-----[A-Z ]+-----/g, "").replace(/\s/g, "");
    return body.length > 24 ? `${body.slice(0, 12)}…${body.slice(-12)}` : body;
}
</script>

<style scoped lang="scss">
.sig-page {
    display: flex;
    flex-direction: column;
    gap: var(--dk-space-4);
}

.sig-page__error {
    margin: 0;
    color: var(--dk-color-status-exited);
}

.sig-page__image {
    display: flex;
    gap: var(--dk-space-2);
    width: 100%;

    input {
        flex: 1;
        min-width: 0;
        font-family: var(--dk-font-mono);
        font-size: var(--dk-font-size-sm);
    }
}

.sig-page__value {
    color: var(--dk-color-text);
    font-size: var(--dk-font-size-sm);
}

.sig-rules {
    margin: 0;
    padding: 0;
    list-style: none;
}

.sig-rules__empty {
    margin: 0;
    padding: var(--dk-space-4);
    color: var(--dk-color-text-muted);
}

.sig-rules__item {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-2);
    padding: var(--dk-space-3) var(--dk-space-4);

    & + & {
        border-top: 1px solid var(--dk-color-border);
    }
}

.sig-rules__text {
    display: flex;
    flex: 1 1 14rem;
    flex-direction: column;
    min-width: 0;
}

.sig-rules__pattern {
    color: var(--dk-color-text-strong);
    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-sm);
    font-weight: 600;
}

.sig-rules__who {
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    overflow-wrap: anywhere;
}

.sig-rules__tag {
    margin-right: var(--dk-space-1);
    padding: 0 6px;
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-xs);
}

.sig-rules__note {
    margin: 0;
    padding: var(--dk-space-3) var(--dk-space-4);
    border-top: 1px solid var(--dk-color-border);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
}
</style>

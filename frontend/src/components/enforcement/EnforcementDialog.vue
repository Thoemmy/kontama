<template>
    <DkModal
        v-model="state.open"
        :title="$t('enforceBlockedTitle')"
        :ok-title="$t(`enforceAnyway_${state.action}`)"
        ok-variant="danger"
        :cancel-title="$t('cancel')"
        size="lg"
        scrollable
        dialog-class="enforcement-dialog"
        :ok-disabled="state.reason.trim() === ''"
        @ok="goAhead"
    >
        <p class="enf-dialog__intro">{{ $t("enforceBlockedIntro") }}</p>
        <ul class="enf-dialog__images">
            <li v-for="item in state.blocked" :key="item.image" class="enf-dialog__image" :data-image="item.image">
                <code class="enf-dialog__name">{{ item.image }}</code>
                <ul class="enf-dialog__reasons">
                    <li v-for="(reason, i) in item.reasons" :key="i" class="enf-dialog__reason" :data-kind="reason.kind">
                        <font-awesome-icon :icon="reason.kind === 'kev' ? 'shield-halved' : reason.kind === 'signature' ? 'certificate' : 'triangle-exclamation'" />
                        <span>{{ reasonText(reason) }}</span>
                    </li>
                </ul>
            </li>
        </ul>
        <p class="enf-dialog__note">{{ $t(state.action === "pull" ? "enforceBlockedNotePull" : "enforceBlockedNote") }}</p>
        <div v-if="$root.can('admin')" class="enf-dialog__why">
            <label :for="reasonId" class="form-label">{{ $t("overrideReason") }}</label>
            <textarea
                :id="reasonId"
                v-model="state.reason"
                class="form-control enf-dialog__reason-input"
                rows="2"
                maxlength="500"
                required
                aria-required="true"
                :aria-describedby="`${reasonId}-hint`"
            ></textarea>
            <p :id="`${reasonId}-hint`" class="enf-dialog__hint">{{ $t("overrideReasonHint") }}</p>
        </div>
        <p v-if="!$root.can('admin')" class="enf-dialog__note enf-dialog__admin-only">{{ $t("enforceAnywayAdminOnly") }}</p>
        <template v-if="!$root.can('admin')" #footer="{ cancel }">
            <DkButton variant="outline-neutral" @click="cancel">{{ $t("Close") }}</DkButton>
            <DkButton needs="admin" variant="danger" class="enf-dialog__anyway">{{ $t(`enforceAnyway_${state.action}`) }}</DkButton>
        </template>
    </DkModal>
</template>

<script setup lang="ts">
/** Why images were blocked by enforcement, with a way to go ahead anyway */
import { useId } from "vue";
import { useI18n } from "vue-i18n";
import DkModal from "../ui/DkModal.vue";
import DkButton from "../ui/DkButton.vue";
import { enforcementState as state } from "./enforcement";
import type { BlockReason } from "./enforcement";

const { t } = useI18n();
const reasonId = `enf-reason-${useId()}`;

/**
 * One reason as a sentence
 * @param reason Reason
 * @returns Text
 */
function reasonText(reason: BlockReason): string {
    if (reason.kind === "kev") {
        return t("enforceReasonKev", [ (reason.cves ?? []).join(", ") ], (reason.cves ?? []).length);
    }
    if (reason.kind === "signature") {
        const known = [ "invalid", "unsigned", "local", "error" ];
        const key = known.includes(reason.status ?? "") ? `enforceReasonSig_${reason.status}` : "enforceReasonSig_other";
        const text = t(key, [ reason.rule ?? "" ]);
        return reason.message && reason.status !== "unsigned" ? `${text} (${reason.message})` : text;
    }
    return t("enforceReasonUnchecked", [ reason.message ?? "" ]);
}

/** Repeat the action with force and the reason (sent by forceOptions) */
function goAhead() {
    if (state.reason.trim() === "") {
        return;
    }
    const retry = state.retry;
    state.retry = null;
    retry?.();
}
</script>

<style scoped lang="scss">
.enf-dialog__intro,
.enf-dialog__note {
    margin: 0;
    font-size: var(--dk-font-size-sm);
}

.enf-dialog__note {
    color: var(--dk-color-text-muted);
}

.enf-dialog__why {
    margin-top: var(--dk-space-4);
}

.enf-dialog__hint {
    margin: var(--dk-space-1) 0 0;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
}

.enf-dialog__images {
    display: flex;
    flex-direction: column;
    gap: var(--dk-space-3);
    margin: var(--dk-space-3) 0;
    padding: 0;
    list-style: none;
}

.enf-dialog__image {
    padding: var(--dk-space-3);
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-md);
}

.enf-dialog__name {
    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-sm);
    color: var(--dk-color-text);
    word-break: break-all;
}

.enf-dialog__reasons {
    margin: var(--dk-space-2) 0 0;
    padding: 0;
    list-style: none;
}

.enf-dialog__reason {
    display: flex;
    gap: var(--dk-space-2);
    align-items: baseline;
    color: var(--dk-color-status-exited);
    font-size: var(--dk-font-size-sm);
    overflow-wrap: anywhere;

    & + & {
        margin-top: var(--dk-space-1);
    }
}
</style>

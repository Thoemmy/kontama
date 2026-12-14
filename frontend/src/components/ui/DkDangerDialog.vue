<template>
    <DkModal
        :model-value="modelValue"
        :title="title"
        :ok-title="okTitle"
        ok-variant="danger"
        :cancel-title="$t('cancel')"
        :keep-open-on-ok="keepOpenOnOk"
        :busy="busy"
        :ok-disabled="!confirmed"
        :size="size"
        dialog-class="dk-danger"
        @update:model-value="emit('update:modelValue', $event)"
        @ok="confirm"
        @cancel="emit('cancel')"
    >
        <!-- What is about to happen, in the caller's words -->
        <slot />

        <!-- What it does, one line per consequence -->
        <ul v-if="impact.length > 0" class="dk-danger__impact" :aria-label="$t('dangerImpact')">
            <li v-for="(line, i) in impact" :key="i" class="dk-danger__impact-line">
                <font-awesome-icon icon="triangle-exclamation" class="dk-danger__impact-icon" aria-hidden="true" />
                <span>{{ line }}</span>
            </li>
        </ul>

        <!-- Deletes data: type the name to confirm -->
        <div v-if="confirmText" class="dk-danger__field">
            <i18n-t keypath="typeNameToConfirm" tag="label" :for="`${uid}-confirm`" class="form-label">
                <template #name><code class="dk-danger__code">{{ confirmText }}</code></template>
            </i18n-t>
            <input
                :id="`${uid}-confirm`"
                v-model="typed"
                class="form-control dk-danger__confirm"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                @keydown.enter.prevent="confirm"
            >
        </div>

        <!-- Why, optional: goes into the audit log -->
        <div class="dk-danger__field">
            <label :for="`${uid}-reason`" class="form-label">{{ $t("dangerReason") }}</label>
            <input
                :id="`${uid}-reason`"
                v-model="reason"
                class="form-control dk-danger__reason"
                maxlength="500"
                autocomplete="off"
                :aria-describedby="`${uid}-reason-hint`"
                @keydown.enter.prevent="confirm"
            >
            <p :id="`${uid}-reason-hint`" class="dk-danger__hint">{{ $t("dangerReasonHint") }}</p>
        </div>
    </DkModal>
</template>

<script setup lang="ts">
/**
 * One pattern for destructive actions (remove, delete, prune, unlink):
 * what it does as a list of consequences, the name to type for anything that
 * deletes data, and an optional reason that goes into the audit log.
 *
 * Usage:
 *   <DkDangerDialog v-model="show" :title="$t('deleteStack')" :ok-title="$t('delete')"
 *       :impact="[ '2 containers are stopped and removed', … ]" :confirm-text="stack.name"
 *       @ok="remove">
 *       <p>…</p>
 *   </DkDangerDialog>
 *
 * `ok` passes the reason; send it with the action through reasonArgs()
 * (dangerReason.ts), e.g. emitAgent(endpoint, "deleteStack", name, ...reasonArgs(reason), callback).
 */
import { computed, ref, useId, watch } from "vue";
import DkModal from "./DkModal.vue";

const props = withDefaults(defineProps<{
    modelValue: boolean;
    title: string;
    okTitle: string;
    /** Consequences, one per line */
    impact?: string[];
    /** Deletes data: this has to be typed to go ahead */
    confirmText?: string;
    keepOpenOnOk?: boolean;
    busy?: boolean;
    size?: "sm" | "md" | "lg";
}>(), {
    impact: () => [],
    confirmText: undefined,
    size: "md",
});

const emit = defineEmits<{
    (e: "update:modelValue", value: boolean): void;
    (e: "ok", reason: string): void;
    (e: "cancel"): void;
}>();

const uid = `dk-danger-${useId()}`;
const typed = ref("");
const reason = ref("");

/** Each time it opens: nothing typed */
watch(() => props.modelValue, (open) => {
    if (open) {
        typed.value = "";
        reason.value = "";
    }
});

const confirmed = computed(() => !props.confirmText || typed.value.trim() === props.confirmText);

/** Go ahead, with the reason */
function confirm() {
    if (!confirmed.value || props.busy) {
        return;
    }
    emit("ok", reason.value.trim());
    if (!props.keepOpenOnOk) {
        emit("update:modelValue", false);
    }
}
</script>

<style lang="scss">
.dk-danger {
    .dk-danger__impact {
        display: flex;
        flex-direction: column;
        gap: var(--dk-space-1);
        margin: var(--dk-space-3) 0;
        padding: var(--dk-space-3);
        border: 1px solid color-mix(in srgb, var(--dk-color-status-exited) 35%, transparent);
        border-radius: var(--dk-radius-md);
        background-color: color-mix(in srgb, var(--dk-color-status-exited) 8%, transparent);
        list-style: none;
    }

    .dk-danger__impact-line {
        display: flex;
        gap: var(--dk-space-2);
        align-items: baseline;
        color: var(--dk-color-text);
        font-size: var(--dk-font-size-sm);
        overflow-wrap: anywhere;
    }

    .dk-danger__impact-icon {
        flex: none;
        color: var(--dk-color-status-exited);
    }

    .dk-danger__field {
        margin-top: var(--dk-space-3);
    }

    .dk-danger__code,
    .dk-danger__confirm {
        font-family: var(--dk-font-mono);
    }

    .dk-danger__code {
        color: var(--dk-color-text-strong);
        overflow-wrap: anywhere;
    }

    .dk-danger__hint {
        margin: var(--dk-space-1) 0 0;
        color: var(--dk-color-text-muted);
        font-size: var(--dk-font-size-xs);
    }
}
</style>

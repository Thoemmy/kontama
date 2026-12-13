<template>
    <div class="dk-error" role="alert" data-testid="error-state">
        <font-awesome-icon icon="triangle-exclamation" class="dk-error__icon" aria-hidden="true" />
        <p class="dk-error__title">{{ title || $t("errorTitle") }}</p>
        <p class="dk-error__message">{{ message }}</p>
        <p class="dk-error__hint">{{ hint || $t("errorHint") }}</p>
        <div class="dk-error__actions">
            <DkButton v-if="retry" size="sm" variant="primary" icon="rotate" @click="emit('retry')">{{ $t("tryAgain") }}</DkButton>
            <!-- More ways out, e.g. "Use the default catalog" -->
            <slot />
            <DkButton size="sm" variant="outline-neutral" icon="copy" @click="copy">{{ copied ? $t("copied") : $t("copyDetails") }}</DkButton>
        </div>
        <details class="dk-error__details">
            <summary>{{ $t("errorDetails") }}</summary>
            <pre>{{ details }}</pre>
        </details>
    </div>
</template>

<script setup lang="ts">
/**
 * What a page shows when loading failed: what failed, the message, what
 * to do, "Try again", and the details (time, page, version) to copy into
 * a bug report.
 */
import { computed, getCurrentInstance, ref } from "vue";
import { useRoute } from "vue-router";
import DkButton from "./DkButton.vue";

const props = defineProps<{
    message: string;
    /** What failed, e.g. "Couldn't load the images"; a general title by default */
    title?: string;
    /** What to do; a general hint by default */
    hint?: string;
    /** Show "Try again" (emits `retry`) */
    retry?: boolean;
}>();

const emit = defineEmits<{
    (e: "retry"): void;
}>();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;
const route = useRoute();
const at = new Date();

const details = computed(() => [
    `${props.title || root?.$t("errorTitle")}: ${props.message}`,
    `Time: ${at.toISOString()}`,
    `Page: ${route.fullPath}`,
    `Version: ${root?.info?.version ?? root?.frontendVersion ?? "?"}`,
    `Browser: ${navigator.userAgent}`,
].join("\n"));

const copied = ref(false);

/** Copy the details for a bug report */
async function copy() {
    try {
        await navigator.clipboard.writeText(details.value);
        copied.value = true;
        setTimeout(() => {
            copied.value = false;
        }, 2000);
    } catch {
        // No clipboard (plain http): the details stay readable below
    }
}
</script>

<style scoped lang="scss">
.dk-error {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--dk-space-2);
    padding: var(--dk-space-6, 48px) var(--dk-space-4);
    text-align: center;
}

.dk-error__icon {
    margin-bottom: var(--dk-space-1);
    color: var(--dk-color-danger);
    font-size: 2rem;
}

.dk-error__title {
    margin: 0;
    color: var(--dk-color-text-strong);
    font-size: var(--dk-font-size-lg, 1.125rem);
    font-weight: 600;
}

.dk-error__message {
    max-width: 40rem;
    margin: 0;
    color: var(--dk-color-text);
    font-family: var(--dk-font-mono, monospace);
    font-size: var(--dk-font-size-sm);
    overflow-wrap: anywhere;
}

.dk-error__hint {
    max-width: 32rem;
    margin: 0;
    color: var(--dk-color-text-muted);
}

.dk-error__actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: var(--dk-space-2);
    margin-top: var(--dk-space-2);
}

.dk-error__details {
    width: 100%;
    max-width: 40rem;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    text-align: left;

    summary {
        text-align: center;
        cursor: pointer;
    }

    pre {
        margin: var(--dk-space-2) 0 0;
        padding: var(--dk-space-2) var(--dk-space-3);
        border-radius: var(--dk-radius-sm);
        background: var(--dk-color-surface-sunken);
        white-space: pre-wrap;
    }
}
</style>

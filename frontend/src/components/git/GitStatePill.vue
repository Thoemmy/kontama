<template>
    <span class="git-pill" :class="[ `git-pill--${state}`, { 'git-pill--compact': compact } ]" :title="compact ? label : undefined">
        <font-awesome-icon :icon="icon" aria-hidden="true" />
        <span :class="compact ? 'visually-hidden' : undefined">{{ label }}</span>
    </span>
</template>

<script setup lang="ts">
/**
 * A stack's state against Git as a small pill: icon and words (compact: icon only, words as tooltip)
 */
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { gitState } from "./git";
import type { GitSummary, StackGitStatus } from "./git";

const props = defineProps<{
    summary: GitSummary | StackGitStatus;
    compact?: boolean;
}>();

const { t } = useI18n();

const state = computed(() => gitState(props.summary));
const icon = computed(() => ({
    synced: "code-branch",
    behind: "cloud-arrow-down",
    drift: "pen",
    both: "cloud-arrow-down",
    error: "triangle-exclamation",
})[state.value]);
const label = computed(() => t(`gitState_${state.value}`));
</script>

<style scoped lang="scss">
.git-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.4em;
    padding: 1px 8px;
    border-radius: var(--dk-radius-pill);
    background: var(--dk-color-hover);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    font-weight: 500;
    line-height: 1.6;
    white-space: nowrap;
}

.git-pill--behind,
.git-pill--both {
    background: color-mix(in srgb, var(--dk-color-action) 18%, transparent);
    color: var(--dk-color-action-text);
}

.git-pill--drift {
    background: color-mix(in srgb, var(--dk-color-status-warning) 18%, transparent);
    color: var(--dk-color-status-warning);
}

.git-pill--error {
    background: color-mix(in srgb, var(--dk-color-status-exited) 15%, transparent);
    color: var(--dk-color-status-exited);
}
.git-pill--compact {
    padding: 0;
    background: none;
    line-height: 1;
}

.git-pill--compact.git-pill--synced {
    color: var(--dk-color-text-faint);
}
</style>

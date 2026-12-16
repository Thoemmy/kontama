<template>
    <span
        v-if="security"
        class="security-grade"
        :class="`security-grade--${security.grade}`"
        :title="title"
        :data-grade="security.grade"
    >
        <font-awesome-icon icon="shield-halved" aria-hidden="true" />
        <template v-if="compact">{{ security.grade }}</template>
        <template v-else>{{ $t("securityGrade", [ security.grade ]) }}</template>
        <span class="visually-hidden">: {{ title }}</span>
    </span>
</template>

<script setup lang="ts">
/**
 * A stack's security grade from its hardening checks (A best, F worst), with
 * the open findings per severity as its title. Hidden hints do not count.
 */
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { HintSeverity, SecurityGrade } from "../../../../common/compose-hints";

export interface StackSecurity {
    grade: SecurityGrade;
    counts: Record<Exclude<HintSeverity, "info">, number>;
}

const props = defineProps<{
    security?: StackSecurity | null;
    /** Only the letter */
    compact?: boolean;
}>();

const { t } = useI18n();

const title = computed(() => {
    const counts = props.security?.counts;
    if (!counts) {
        return "";
    }
    const parts = ([ "critical", "high", "medium", "low" ] as const)
        .filter(s => counts[s] > 0)
        .map(s => `${counts[s]} ${t(`severity_${s}`)}`);
    return parts.length > 0 ? t("securityGradeTitle", [ parts.join(", ") ]) : t("securityGradeClean");
});
</script>

<style scoped lang="scss">
.security-grade {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 7px;
    border-radius: var(--dk-radius-xs);
    font-size: var(--dk-font-size-xs);
    font-weight: 600;
    line-height: 1.7;
    white-space: nowrap;

    &--A {
        background: color-mix(in srgb, var(--dk-color-status-active) 18%, transparent);
        color: var(--dk-color-status-active);
    }

    &--B {
        background: color-mix(in srgb, var(--dk-color-text-muted) 15%, transparent);
        color: var(--dk-color-text);
    }

    &--C {
        background: color-mix(in srgb, var(--dk-color-warning) 18%, transparent);
        color: var(--dk-color-status-warning);
    }

    &--D {
        background: color-mix(in srgb, #f97316 20%, transparent);
        color: #e8590c;
    }

    &--F {
        background: color-mix(in srgb, var(--dk-color-status-exited) 22%, transparent);
        color: var(--dk-color-status-exited);
    }
}
</style>

<template>
    <span v-if="name" class="env-chip" :class="[`env-chip--${tone}`, { 'env-chip--dot': dot }]" :title="dot ? name : undefined" data-testid="env-chip">
        <span :class="{ 'visually-hidden': dot }">{{ name }}</span>
    </span>
</template>

<script setup lang="ts">
/** The instance label an admin sets in Settings → General, e.g. "Production" in red */
import { computed } from "vue";
import { ENVIRONMENT_COLORS } from "../../../../common/util-common";

const props = defineProps<{
    name?: string;
    color?: string;
    /** Only a coloured dot, for the folded sidebar */
    dot?: boolean;
}>();

const tone = computed(() => ENVIRONMENT_COLORS.includes(props.color ?? "") ? props.color : "grey");
</script>

<style scoped lang="scss">
.env-chip {
    display: inline-flex;
    align-items: center;
    max-width: 100%;
    overflow: hidden;
    padding: 1px var(--dk-space-2);
    border-radius: 999px;
    background: var(--env-bg);
    color: var(--env-fg);
    font-size: var(--dk-font-size-xs, 0.75rem);
    font-weight: 650;
    line-height: 1.5;
    white-space: nowrap;
    text-overflow: ellipsis;

    &--red { --env-bg: #e5484d; --env-fg: #fff; }
    &--amber { --env-bg: #f5b70a; --env-fg: #2d0a06; }
    &--green { --env-bg: #2f9e5b; --env-fg: #fff; }
    &--blue { --env-bg: #3b82f6; --env-fg: #fff; }
    &--grey { --env-bg: #8796ad; --env-fg: #0e1928; }

    &--dot {
        width: 10px;
        height: 10px;
        padding: 0;
        box-shadow: 0 0 0 2px var(--dk-color-rail-bg, #0e1928);
    }
}
</style>

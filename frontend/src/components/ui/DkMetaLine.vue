<template>
    <p v-if="shown.length > 0" class="dk-meta-line" data-testid="meta-line">
        <span v-for="item in shown" :key="item.key" class="dk-meta-line__item" :class="`dk-meta-line__item--${item.key}`" :title="item.title">
            <font-awesome-icon v-if="item.icon" :icon="item.icon" class="dk-meta-line__icon" aria-hidden="true" />
            <router-link v-if="item.to" :to="item.to">{{ item.text }}</router-link>
            <template v-else>{{ item.text }}</template>
        </span>
    </p>
</template>

<script setup lang="ts">
/**
 * One metadata line under the title of a detail page: host, Git source,
 * who changed it last and when. "This host · Git main@3f2a1c · Deployed by anna 2 h ago"
 */
import { computed } from "vue";
import type { RouteLocationRaw } from "vue-router";

export interface MetaItem {
    /** Stable key, also a class: dk-meta-line__item--<key> */
    key: string;
    text: string;
    icon?: string;
    /** Tooltip: the exact time, the full commit, ... */
    title?: string;
    to?: RouteLocationRaw;
}

const props = defineProps<{
    /** Items; empty ones are left out */
    items: (MetaItem | null | undefined | false)[];
}>();

const shown = computed(() => props.items.filter((item): item is MetaItem => !!item && !!item.text));
</script>

<style scoped lang="scss">
.dk-meta-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    margin: var(--dk-space-1) 0 0;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);
}

.dk-meta-line__item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;

    & + &::before {
        content: "·";
        margin: 0 8px;
        color: var(--dk-color-text-faint);
    }

    a {
        color: inherit;
        text-decoration: underline;
        text-decoration-color: var(--dk-color-border-strong);
        text-underline-offset: 2px;

        &:hover {
            color: var(--dk-color-text-strong);
        }
    }
}

.dk-meta-line__icon {
    font-size: 12px;
    color: var(--dk-color-text-faint);
}
</style>

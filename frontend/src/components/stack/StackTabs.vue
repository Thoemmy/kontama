<template>
    <div ref="listEl" class="stack-tabs" role="tablist" :aria-label="$t('stackSections')" @keydown="onKeydown">
        <button
            v-for="tab in ctx.tabs"
            :id="`stack-tab-${tab.value}`"
            :key="tab.value"
            type="button"
            role="tab"
            class="stack-tabs__tab"
            :class="{ active: ctx.currentTab === tab.value }"
            :aria-selected="ctx.currentTab === tab.value"
            :aria-controls="`stack-panel-${tab.value}`"
            :tabindex="ctx.currentTab === tab.value ? 0 : -1"
            @click="ctx.showTab(tab.value)"
        >
            {{ $root.isMobile && tab.short ? tab.short : tab.label }}
        </button>
    </div>
</template>

<script setup lang="ts">
/**
 * Tabs of the stack page: Overview, Logs, Compose, .env, Terminal. The open
 * tab is in the address (?tab=logs), see Compose.vue. Arrow keys, Home and
 * End move between tabs, as in the ARIA tabs pattern.
 */
import { nextTick, ref } from "vue";
import { useStackContext } from "./context";

const ctx = useStackContext();
const listEl = ref<HTMLElement | null>(null);

/**
 * Keyboard navigation between tabs
 * @param event Key event
 * @returns {void}
 */
function onKeydown(event: KeyboardEvent) {
    const values = ctx.tabs.map(tab => tab.value);
    const index = values.indexOf(ctx.currentTab);
    let next: number;
    switch (event.key) {
        case "ArrowRight":
            next = (index + 1) % values.length;
            break;
        case "ArrowLeft":
            next = (index - 1 + values.length) % values.length;
            break;
        case "Home":
            next = 0;
            break;
        case "End":
            next = values.length - 1;
            break;
        default:
            return;
    }
    event.preventDefault();
    ctx.showTab(values[next]);
    nextTick(() => {
        listEl.value?.querySelector<HTMLElement>(`#stack-tab-${values[next]}`)?.focus();
    });
}
</script>

<style scoped lang="scss">
.stack-tabs {
    display: flex;
    gap: var(--dk-space-1);
    margin-bottom: var(--dk-space-5);
    border-bottom: 1px solid var(--dk-color-border);
    overflow-x: auto;
    scrollbar-width: none;
}

.stack-tabs__tab {
    flex: none;
    margin-bottom: -1px;
    padding: var(--dk-space-2) var(--dk-space-3);
    border: 0;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-md);
    font-weight: 500;
    transition: color var(--dk-duration-fast), border-color var(--dk-duration-fast);

    &:hover {
        color: var(--dk-color-text-strong);
    }

    &.active {
        border-bottom-color: var(--dk-color-action);
        color: var(--dk-color-text-strong);
    }

    &:focus-visible {
        outline: 2px solid var(--dk-color-action);
        outline-offset: -2px;
        border-radius: var(--dk-radius-xs) var(--dk-radius-xs) 0 0;
    }
}

// Phones: tighter tabs and short labels, so all five usually fit; 44px tall to tap
@media (max-width: 767.98px) {
    .stack-tabs {
        gap: 0;
        margin-bottom: var(--dk-space-4);
    }

    .stack-tabs__tab {
        min-height: 44px;
        padding: var(--dk-space-2) 6px;
        font-size: var(--dk-font-size-sm);
    }
}
</style>

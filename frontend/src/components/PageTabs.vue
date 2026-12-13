<template>
    <div ref="listEl" class="page-tabs" role="tablist" :aria-label="ariaLabel" @keydown="onKeydown">
        <button
            v-for="tab in tabs"
            :id="`${idPrefix}-tab-${tab.value}`"
            :key="tab.value"
            type="button"
            role="tab"
            class="page-tabs__tab"
            :class="{ active: modelValue === tab.value }"
            :aria-selected="modelValue === tab.value"
            :aria-controls="`${idPrefix}-panel-${tab.value}`"
            :tabindex="modelValue === tab.value ? 0 : -1"
            @click="emit('update:modelValue', tab.value)"
        >
            {{ tab.label }}
        </button>
    </div>
</template>

<script setup lang="ts">
/**
 * Tabs of a page, looking like the stack page's: arrow keys, Home and End
 * move between them (ARIA tabs pattern). Panels use the ids
 * `${idPrefix}-panel-${value}` and are labelled by `${idPrefix}-tab-${value}`.
 */
import { nextTick, ref } from "vue";

const props = defineProps<{
    modelValue: string;
    tabs: { value: string; label: string }[];
    idPrefix: string;
    ariaLabel: string;
}>();

const emit = defineEmits<{
    (e: "update:modelValue", value: string): void;
}>();

const listEl = ref<HTMLElement | null>(null);

/**
 * Keyboard navigation between tabs
 * @param event Key event
 */
function onKeydown(event: KeyboardEvent) {
    const values = props.tabs.map(tab => tab.value);
    const index = values.indexOf(props.modelValue);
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
    emit("update:modelValue", values[next]);
    nextTick(() => {
        listEl.value?.querySelector<HTMLElement>(`#${props.idPrefix}-tab-${values[next]}`)?.focus();
    });
}
</script>

<style scoped lang="scss">
.page-tabs {
    display: flex;
    gap: var(--dk-space-1);
    margin-bottom: var(--dk-space-5);
    border-bottom: 1px solid var(--dk-color-border);
    overflow-x: auto;
    scrollbar-width: none;
}

.page-tabs__tab {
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

@media (max-width: 767.98px) {
    .page-tabs {
        gap: 0;
        margin-bottom: var(--dk-space-4);
    }

    .page-tabs__tab {
        min-height: 44px;
        padding: var(--dk-space-2) var(--dk-space-2);
        font-size: var(--dk-font-size-sm);
    }
}
</style>

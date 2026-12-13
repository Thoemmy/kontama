<template>
    <div class="tiles" role="group" :aria-label="ariaLabel">
        <button
            v-for="tile in tiles"
            :key="tile.key"
            type="button"
            class="tile"
            :class="[ { active: modelValue === tile.key }, tile.tone ? `tile--${tile.tone}` : '' ]"
            :aria-pressed="modelValue === tile.key"
            :title="tile.sub || undefined"
            @click="emit('update:modelValue', modelValue === tile.key && tile.key !== tiles[0].key ? tiles[0].key : tile.key)"
        >
            <span class="tile__label">{{ tile.label }}</span>
            <span class="tile__value">{{ tile.count }}</span>
            <span v-if="tile.sub" class="tile__sub visually-hidden">{{ tile.sub }}</span>
        </button>
        <span v-if="activeSub" class="tiles__summary" aria-hidden="true">{{ activeSub }}</span>
    </div>
</template>

<script setup lang="ts">
/**
 * One line of filters with their counts ("All 6 · Running 4 · Stopped 1"):
 * clicking one shows only its items, clicking it again (or the first, "all")
 * shows everything. The chosen filter's detail (size, CPU, ...) stands at
 * the end of the line; the others show theirs on hover. On phones the line
 * scrolls sideways.
 */
import { computed } from "vue";

export interface FilterTile {
    key: string;
    label: string;
    count: number | string;
    sub?: string;
    /** Colours the figure when it needs a look */
    tone?: "" | "warning" | "attention";
}

const props = defineProps<{
    tiles: FilterTile[];
    modelValue: string;
    ariaLabel: string;
}>();

const activeSub = computed(() => props.tiles.find(tile => tile.key === props.modelValue)?.sub ?? "");

const emit = defineEmits<{
    (e: "update:modelValue", value: string): void;
}>();
</script>

<style scoped lang="scss">
.tiles {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-1);
    min-width: 0;
    max-width: 100%;
    margin-bottom: var(--dk-space-4);

    // Phones: one line that scrolls sideways
    @media (max-width: 575.98px) {
        flex-wrap: nowrap;
        overflow-x: auto;
        scrollbar-width: none;
    }
}

.tile {
    // Keeps the hidden detail inside the line, which scrolls on phones
    position: relative;
    display: inline-flex;
    flex: none;
    align-items: baseline;
    gap: var(--dk-space-2);
    padding: 5px var(--dk-space-3);
    border: 1px solid transparent;
    border-radius: 999px;
    background: transparent;
    color: var(--dk-color-text);
    font-size: var(--dk-font-size-sm, 0.875rem);
    white-space: nowrap;

    &:hover {
        background: var(--dk-color-menu-active);
        color: var(--dk-color-text-strong);
    }

    &.active {
        border-color: var(--dk-color-border);
        background: var(--dk-color-surface);
        color: var(--dk-color-text-strong);
        font-weight: 500;
    }
}

.tile__label {
    // Status words are lowercase so they read well inside sentences
    &::first-letter {
        text-transform: uppercase;
    }
}

.tile__value {
    color: var(--dk-color-text-muted);
    font-variant-numeric: tabular-nums;
    font-weight: 600;

    .tile.active & {
        color: var(--dk-color-text-strong);
    }
}

.tile--warning .tile__value {
    color: var(--dk-color-status-warning);
}

.tile--attention .tile__value {
    color: var(--dk-color-danger);
}

.tiles__summary {
    flex: none;
    margin-left: var(--dk-space-2);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    white-space: nowrap;
}
</style>

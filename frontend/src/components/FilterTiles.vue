<template>
    <div class="tiles" role="group" :aria-label="ariaLabel">
        <button
            v-for="tile in tiles"
            :key="tile.key"
            type="button"
            class="tile"
            :class="[ { active: modelValue === tile.key }, tile.tone ? `tile--${tile.tone}` : '' ]"
            :aria-pressed="modelValue === tile.key"
            @click="emit('update:modelValue', modelValue === tile.key && tile.key !== tiles[0].key ? tiles[0].key : tile.key)"
        >
            <span class="tile__label">{{ tile.label }}</span>
            <span class="tile__value">{{ tile.count }}</span>
            <span class="tile__sub">{{ tile.sub }}</span>
        </button>
    </div>
</template>

<script setup lang="ts">
/**
 * A row of figures that are also filters: clicking one shows only its
 * items, clicking it again (or the first, "all") shows everything. On
 * phones the row scrolls sideways.
 */
export interface FilterTile {
    key: string;
    label: string;
    count: number | string;
    sub?: string;
    /** Colours the figure when it needs a look */
    tone?: "" | "warning" | "attention";
}

defineProps<{
    tiles: FilterTile[];
    modelValue: string;
    ariaLabel: string;
}>();

const emit = defineEmits<{
    (e: "update:modelValue", value: string): void;
}>();
</script>

<style scoped lang="scss">
.tiles {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: var(--dk-space-3);
    margin-bottom: var(--dk-space-4);

    @media (max-width: 991.98px) {
        grid-template-columns: repeat(3, minmax(0, 1fr));
    }

    // Phones: one row that scrolls sideways
    @media (max-width: 575.98px) {
        display: flex;
        overflow-x: auto;
        scrollbar-width: none;

        .tile {
            flex: 0 0 auto;
            min-width: 120px;
            padding: var(--dk-space-2) var(--dk-space-3);
        }

        .tile__value {
            font-size: 1.15rem;
        }
    }
}

.tile {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    padding: var(--dk-space-3) var(--dk-space-4);
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-md);
    background: var(--dk-color-surface);
    color: inherit;
    text-align: left;

    &:hover {
        border-color: var(--dk-color-text-muted);
    }

    &.active {
        border-color: var(--dk-color-action);
        box-shadow: inset 0 0 0 1px var(--dk-color-action);
    }
}

.tile__label,
.tile__sub {
    overflow: hidden;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    text-overflow: ellipsis;
    white-space: nowrap;
}

.tile__label {
    display: block;
    font-weight: 500;

    // Status words are lowercase so they read well inside sentences
    &::first-letter {
        text-transform: uppercase;
    }
}

.tile__value {
    color: var(--dk-color-text-strong);
    font-size: 1.5rem;
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    line-height: 1.2;
}

.tile--warning .tile__value {
    color: var(--dk-color-status-warning);
}

.tile--attention .tile__value {
    color: var(--dk-color-danger);
}

</style>

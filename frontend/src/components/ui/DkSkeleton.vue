<template>
    <div class="dk-skeleton" :class="`dk-skeleton--${variant}`" role="status" aria-live="polite" data-testid="skeleton">
        <span class="visually-hidden">{{ label || $t("loading") }}</span>
        <template v-if="variant === 'rows'">
            <div v-for="n in rows" :key="n" class="dk-skeleton__row" aria-hidden="true">
                <span class="dk-skeleton__bar dk-skeleton__bar--dot" />
                <span class="dk-skeleton__bar" :style="{ width: width(n, 0) }" />
                <span class="dk-skeleton__bar dk-skeleton__bar--short" :style="{ width: width(n, 1) }" />
                <span class="dk-skeleton__bar dk-skeleton__bar--short dk-skeleton__bar--end" />
            </div>
        </template>
        <template v-else>
            <span v-for="n in rows" :key="n" class="dk-skeleton__bar dk-skeleton__line" :style="{ width: lineWidth(n) }" aria-hidden="true" />
        </template>
    </div>
</template>

<script setup lang="ts">
/**
 * A grey outline of what is loading, in place of a plain "Loading…".
 * `rows` looks like list or table rows (for lists and tables), `lines`
 * like a few lines of text (for cards, dialogs and detail pages).
 * Screen readers still hear "Loading…".
 */
withDefaults(defineProps<{
    variant?: "rows" | "lines";
    rows?: number;
    label?: string;
}>(), {
    variant: "rows",
    rows: 5,
    label: "",
});

// Fixed, varied widths so the outline doesn't look like stripes
const ROW_WIDTHS = [[ "38%", "14%" ], [ "52%", "10%" ], [ "30%", "16%" ], [ "46%", "12%" ], [ "34%", "9%" ]];
const LINE_WIDTHS = [ "92%", "78%", "86%", "64%", "72%" ];

function width(n: number, col: number) {
    return ROW_WIDTHS[(n - 1) % ROW_WIDTHS.length][col];
}

function lineWidth(n: number) {
    return LINE_WIDTHS[(n - 1) % LINE_WIDTHS.length];
}
</script>

<style scoped lang="scss">
.dk-skeleton--lines {
    display: flex;
    flex-direction: column;
    gap: var(--dk-space-3);
    padding: var(--dk-space-4);
}

.dk-skeleton__row {
    display: flex;
    align-items: center;
    gap: var(--dk-space-4);
    padding: var(--dk-space-3) var(--dk-space-4);
    border-top: 1px solid var(--dk-color-border);
}

.dk-skeleton__bar {
    display: block;
    height: 12px;
    border-radius: 6px;
    background: var(--dk-color-skeleton);
    background-image: linear-gradient(90deg, transparent 0, var(--dk-color-skeleton-shine) 50%, transparent 100%);
    background-repeat: no-repeat;
    background-size: 200% 100%;
    animation: dk-skeleton-shimmer 1.4s ease-in-out infinite;

    &--dot {
        flex: none;
        width: 12px;
        border-radius: 50%;
    }

    &--short {
        flex: none;
    }

    &--end {
        width: 8%;
        margin-left: auto;
    }
}

.dk-skeleton__line {
    height: 10px;
}

@keyframes dk-skeleton-shimmer {
    from {
        background-position: 150% 0;
    }

    to {
        background-position: -50% 0;
    }
}

@media (prefers-reduced-motion: reduce) {
    .dk-skeleton__bar {
        animation: none;
        background-image: none;
    }
}
</style>

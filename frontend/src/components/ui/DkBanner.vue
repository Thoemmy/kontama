<template>
    <div class="dk-banner" :class="`dk-banner--${tone}`" :role="tone === 'danger' ? 'alert' : 'status'">
        <font-awesome-icon :icon="icon" fixed-width class="dk-banner__icon" aria-hidden="true" />
        <div class="dk-banner__text"><slot /></div>
        <div v-if="$slots.actions" class="dk-banner__actions"><slot name="actions" /></div>
    </div>
</template>

<script setup lang="ts">
/**
 * A full-width notice under the top bar, one style for all: lost
 * connection, read-only access and the like.
 *
 *   <DkBanner tone="danger" icon="plug">Connection lost. Retrying…</DkBanner>
 */
withDefaults(defineProps<{
    tone?: "danger" | "warning" | "info";
    icon?: string;
}>(), {
    tone: "info",
    icon: "circle-info",
});
</script>

<style scoped lang="scss">
.dk-banner {
    --dk-banner-color: var(--dk-color-action);

    display: flex;
    align-items: center;
    gap: var(--dk-space-3);
    padding: var(--dk-space-2) var(--dk-space-6);
    border-bottom: 1px solid color-mix(in srgb, var(--dk-banner-color) 35%, transparent);
    background-color: color-mix(in srgb, var(--dk-banner-color) 10%, var(--dk-color-bg));
    color: var(--dk-color-text);
    font-size: var(--dk-font-size-md);

    &--danger {
        --dk-banner-color: var(--dk-color-danger);
    }

    &--warning {
        --dk-banner-color: var(--dk-color-status-warning);
    }
}

.dk-banner__icon {
    flex: none;
    color: var(--dk-banner-color);
}

.dk-banner__text {
    flex: 1;
    min-width: 0;
}

.dk-banner__actions {
    display: flex;
    flex: none;
    gap: var(--dk-space-2);
}

// Phones: the actions under the text, which keeps the full width
@media (max-width: 575.98px) {
    .dk-banner {
        flex-wrap: wrap;
        padding-inline: var(--dk-space-3);
    }

    .dk-banner__text {
        flex-basis: 70%;
    }

    .dk-banner__actions {
        flex: 1 1 100%;
    }
}
</style>

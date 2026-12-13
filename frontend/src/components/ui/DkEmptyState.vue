<template>
    <div class="dk-empty" :class="{ 'dk-empty--compact': compact }" data-testid="empty-state">
        <font-awesome-icon v-if="icon && !compact" :icon="icon" class="dk-empty__icon" aria-hidden="true" />
        <p class="dk-empty__title">{{ title }}</p>
        <p v-if="text" class="dk-empty__text">{{ text }}</p>
        <div v-if="$slots.default" class="dk-empty__actions">
            <slot />
        </div>
    </div>
</template>

<script setup lang="ts">
/**
 * What a list shows when it has nothing: an icon, a title, one sentence
 * and the action that fills it ("New stack"). `compact` is for "nothing
 * matches these filters" inside a list: no icon, less room.
 */
defineProps<{
    title: string;
    text?: string;
    icon?: string;
    compact?: boolean;
}>();
</script>

<style scoped lang="scss">
.dk-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--dk-space-2);
    padding: var(--dk-space-6, 48px) var(--dk-space-4);
    text-align: center;

    &--compact {
        gap: var(--dk-space-1);
        padding: var(--dk-space-5, 32px) var(--dk-space-4);
    }
}

.dk-empty__icon {
    margin-bottom: var(--dk-space-1);
    color: var(--dk-color-text-muted);
    font-size: 2rem;
}

.dk-empty__title {
    margin: 0;
    color: var(--dk-color-text-strong);
    font-size: var(--dk-font-size-lg, 1.125rem);
    font-weight: 600;

    .dk-empty--compact & {
        font-size: var(--dk-font-size-md, 1rem);
    }
}

.dk-empty__text {
    max-width: 32rem;
    margin: 0;
    color: var(--dk-color-text-muted);

    .dk-empty--compact & {
        font-size: var(--dk-font-size-sm);
    }
}

.dk-empty__actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: var(--dk-space-2);
    margin-top: var(--dk-space-2);
}
</style>

<template>
    <header class="dk-page-header">
        <div class="dk-page-header__text">
            <div class="dk-page-header__title-row">
                <h1 class="dk-page-title">{{ title }}</h1>
                <!-- Next to the title: host picker, a status, ... -->
                <slot name="meta" />
            </div>
            <p v-if="lead" class="dk-page-header__lead">{{ lead }}</p>
            <!-- Under the title: a source line, links, ... -->
            <slot />
        </div>
        <div v-if="$slots.actions" class="dk-page-header__actions">
            <slot name="actions" />
        </div>
    </header>
</template>

<script setup lang="ts">
/**
 * The head of a page, the same everywhere: title (with a picker or status
 * next to it), an optional one-line description, and the page's actions on
 * the right (secondary ones first, the primary action last).
 */
defineProps<{
    title: string;
    /** One line under the title saying what the page is for */
    lead?: string;
}>();
</script>

<style scoped lang="scss">
.dk-page-header {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--dk-space-3) var(--dk-space-4);
    margin-bottom: var(--dk-space-4);
}

.dk-page-header__text {
    flex: 1 1 auto;
    min-width: 0;
}

.dk-page-header__title-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-2) var(--dk-space-4);
    min-height: 36px;
}

.dk-page-header__lead {
    margin: var(--dk-space-1) 0 0;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);
}

.dk-page-header__actions {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-2);
    min-height: 36px;
    margin-left: auto;
}
</style>

<template>
    <section :id="id" class="status-card" :class="tone ? `status-card--${tone}` : ''" :aria-labelledby="`${id}-title`">
        <header class="status-card__head">
            <h2 :id="`${id}-title`" class="status-card__title">{{ title }}</h2>
            <slot name="chip" />
            <span v-if="$slots.action" class="status-card__action"><slot name="action" /></span>
        </header>
        <div class="status-card__body">
            <slot />
        </div>
        <footer v-if="$slots.when || $slots.link" class="status-card__foot">
            <span class="status-card__when"><slot name="when" /></span>
            <span class="status-card__link"><slot name="link" /></span>
        </footer>
    </section>
</template>

<script setup lang="ts">
/**
 * One card of the image page, all built the same: a title with a status
 * chip and at most one action, the content, and a footer with when it was
 * last checked and a link to where the details are.
 */
defineProps<{
    /** Element id prefix */
    id: string;
    title: string;
    /** attn: something to do; bad: a problem (both shown by the chip only); off: the feature is off */
    tone?: "attn" | "bad" | "off" | "";
}>();
</script>

<style scoped lang="scss">
.status-card {
    display: flex;
    flex-direction: column;
    min-width: 0;
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-md);
    background: var(--dk-color-surface);

    &--off {
        border-style: dashed;
        background: transparent;
    }
}

.status-card__head {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: var(--dk-space-2);
    min-height: 52px;
    padding: var(--dk-space-2) var(--dk-space-4);
    border-bottom: 1px solid var(--dk-color-border);
}

.status-card__title {
    flex-shrink: 0;
    margin: 0;
    color: var(--dk-color-text-strong);
    font-size: var(--dk-font-size-md);
    font-weight: 600;
}

.status-card__head > :deep(:not(.status-card__title):not(.status-card__action)) {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
}

.status-card__action {
    flex-shrink: 0;
    margin-left: auto;
}

.status-card__body {
    display: grid;
    flex: 1;
    align-content: start;
    gap: var(--dk-space-2);
    padding: var(--dk-space-4);
    min-width: 0;
}

.status-card__foot {
    display: flex;
    justify-content: space-between;
    gap: var(--dk-space-2);
    padding: var(--dk-space-2) var(--dk-space-4);
    border-top: 1px solid var(--dk-color-border);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
}

.status-card__link :deep(a),
.status-card__link :deep(button) {
    padding: 0;
    border: 0;
    background: none;
    color: var(--dk-color-action-text);
    font: inherit;
    text-decoration: none;
    cursor: pointer;

    &:hover {
        text-decoration: underline;
    }
}
</style>

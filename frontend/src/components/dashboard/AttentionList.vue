<template>
    <ul v-if="items.length > 0" class="attention">
        <li v-for="item in items" :key="item.key" class="attention__item">
            <span class="attention__icon" :class="`attention__icon--${item.kind}`" aria-hidden="true">
                <font-awesome-icon :icon="ICONS[item.kind]" />
            </span>
            <span class="attention__text">
                <span class="attention__title">{{ item.title }}</span>
                <span class="attention__detail">{{ item.detail }}</span>
            </span>
            <template v-if="item.action">
                <DkButton v-if="item.action.to" :to="item.action.to" size="sm">{{ item.action.label }}</DkButton>
                <DkButton v-else size="sm" @click="emit('review')">{{ item.action.label }}</DkButton>
            </template>
        </li>
    </ul>
    <p v-else class="attention__empty">
        <font-awesome-icon icon="check-circle" aria-hidden="true" />
        {{ $t("nothingNeedsAttention") }}
    </p>
</template>

<script setup lang="ts">
/**
 * What on the hosts needs a look: stacks that exited, containers that are
 * unhealthy or stopped, image updates, agents that are offline. Each row has
 * its own shape of icon besides its colour.
 */
import DkButton from "../ui/DkButton.vue";
import type { AttentionItem } from "./attention";

defineProps<{
    items: AttentionItem[];
}>();

const emit = defineEmits<{
    (e: "review"): void;
}>();

const ICONS: Record<AttentionItem["kind"], string> = {
    exited: "exclamation",
    unhealthy: "heartbeat",
    degraded: "triangle-exclamation",
    updates: "arrow-up",
    offline: "plug",
};
</script>

<style scoped lang="scss">
.attention {
    margin: 0;
    padding: 0;
    list-style: none;
}

.attention__item {
    display: flex;
    align-items: center;
    gap: var(--dk-space-3);
    padding: var(--dk-space-3) var(--dk-space-4);

    & + & {
        border-top: 1px solid var(--dk-color-border);
    }
}

.attention__icon {
    display: flex;
    flex: 0 0 32px;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border-radius: var(--dk-radius-sm);
    font-size: var(--dk-font-size-sm);

    @mixin tone($color) {
        background-color: color-mix(in srgb, $color 16%, transparent);
        color: $color;
    }

    &--exited {
        @include tone(var(--dk-color-status-exited));
    }

    &--unhealthy,
    &--degraded {
        @include tone(var(--dk-color-status-warning));
    }

    &--updates {
        @include tone(var(--dk-color-action-text));
    }

    &--offline {
        @include tone(var(--dk-color-status-inactive));
    }
}

.attention__text {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
}

.attention__title {
    color: var(--dk-color-text-strong);
    font-size: var(--dk-font-size-sm);
    font-weight: 600;
}

.attention__detail {
    margin-top: 2px;
    overflow: hidden;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    text-overflow: ellipsis;
    white-space: nowrap;
}

// Phones: the detail wraps instead of being cut
@media (max-width: 575.98px) {
    .attention__detail {
        white-space: normal;
    }
}

.attention__empty {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    margin: 0;
    padding: var(--dk-space-5) var(--dk-space-4);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);

    svg {
        color: var(--dk-color-status-active);
    }
}
</style>

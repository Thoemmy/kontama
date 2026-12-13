<template>
    <span v-if="!info" class="upd-cell upd-cell--muted upd-cell--none">{{ $t("updNotChecked") }}</span>
    <span v-else class="upd-cell" :class="`upd-cell--${kind}`" :title="detail">
        <template v-if="kind === 'newer'">
            <font-awesome-icon icon="arrow-up" aria-hidden="true" />
            <span class="upd-cell__tag">{{ info.newerTag }}</span>
            <span v-if="info.status === 'update'" class="upd-cell__also">{{ $t("updAlsoNewImage") }}</span>
        </template>
        <template v-else-if="kind === 'update'">
            <font-awesome-icon icon="arrow-up" aria-hidden="true" /> {{ $t("updNewImage") }}
        </template>
        <template v-else-if="kind === 'current'">
            <font-awesome-icon icon="check" aria-hidden="true" /> {{ $t("updCurrent") }}
        </template>
        <template v-else-if="kind === 'error'">
            <font-awesome-icon :icon="info.needsLogin ? 'lock' : 'triangle-exclamation'" aria-hidden="true" /> {{ info.needsLogin ? $t("updNeedsLogin") : $t("updError") }}
        </template>
        <template v-else>{{ unknownLabel }}</template>
        <span v-if="info.newerMajor && !compact" class="upd-cell__major">{{ $t("updMajor", [ info.newerMajor ]) }}</span>
    </span>
</template>

<script setup lang="ts">
/**
 * An image's update state in a few words: a newer version tag, a new image
 * for its tag, up to date, or why it can't be told
 */
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { updateDetail } from "./images";
import type { ImageUpdateInfo } from "./images";

const props = defineProps<{
    info: ImageUpdateInfo | null;
    /** Phones: leave out the later major version */
    compact?: boolean;
}>();

const { t } = useI18n();

const kind = computed(() => {
    const info = props.info;
    if (!info) {
        return "none";
    }
    if (info.newerTag) {
        return "newer";
    }
    return info.status === "unknown" ? "unknown" : info.status;
});

const unknownLabel = computed(() => {
    const reason = props.info?.reason ?? "";
    if (reason.includes("pinned")) {
        return t("updPinned");
    }
    if (reason.includes("not pulled")) {
        return t("updLocal");
    }
    return "–";
});

/** The full story, for the tooltip */
const detail = computed(() => props.info ? updateDetail(props.info, t).join("\n") : "");
</script>

<style scoped lang="scss">
.upd-cell {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 5px;
    font-size: var(--dk-font-size-xs);

    &--newer,
    &--update {
        color: var(--dk-color-action-text);
        font-weight: 600;
    }

    &--current {
        color: var(--dk-color-status-active);
    }

    &--error {
        color: var(--dk-color-maintenance);
    }

    &--unknown,
    &--muted {
        color: var(--dk-color-text-muted);
    }
}

.upd-cell__tag {
    font-family: var(--dk-font-mono);
}

.upd-cell__also,
.upd-cell__major {
    color: var(--dk-color-text-muted);
    font-weight: 400;
}

.upd-cell__major {
    flex-basis: 100%;
}
</style>

<template>
    <div class="volume-name">
        <router-link v-if="to" :to="to" class="volume-name__name volume-name__name--link">{{ volume.anonymous ? volume.name.slice(0, 12) : volume.name }}</router-link>
        <span v-else class="volume-name__name">{{ volume.anonymous ? volume.name.slice(0, 12) : volume.name }}</span>
        <router-link v-if="volume.project && stackKnown" :to="stackLink(volume.project, endpoint)" class="volume-badge volume-badge--stack">
            <font-awesome-icon icon="layer-group" aria-hidden="true" /> {{ volume.project }}
        </router-link>
        <span v-else-if="volume.project" class="volume-badge">{{ volume.project }}</span>
        <span v-if="volume.anonymous" class="volume-badge" :title="volume.name">{{ $t("anonymous") }}</span>
    </div>
</template>

<script setup lang="ts">
/** A volume's name (a link to its page with `to`), with its stack (a link when Kontama knows it) or that it is anonymous */
import { computed, getCurrentInstance } from "vue";
import type { RouteLocationRaw } from "vue-router";
import { stackLink } from "./volumes";
import type { VolumeInfo } from "./volumes";

const props = defineProps<{
    volume: VolumeInfo;
    endpoint: string;
    to?: RouteLocationRaw;
}>();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const stackKnown = computed(() => Object.prototype.hasOwnProperty.call(root.completeStackList ?? {}, `${props.volume.project}_${props.endpoint}`));
</script>

<style scoped lang="scss">
.volume-name {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-1) var(--dk-space-2);
    min-width: 0;
}

.volume-name__name {
    color: var(--dk-color-text-strong);
    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-sm);
    font-weight: 600;
    word-break: break-all;
}

a.volume-name__name--link {
    text-decoration: none;

    &:hover {
        color: var(--dk-color-action-text);
        text-decoration: underline;
    }
}

.volume-badge {
    padding: 0 6px;
    border-radius: var(--dk-radius-pill);
    background: var(--dk-color-hover);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    font-weight: 500;
    text-decoration: none;
    white-space: nowrap;
}

a.volume-badge--stack:hover {
    color: var(--dk-color-action-text);
    text-decoration: underline;
}
</style>

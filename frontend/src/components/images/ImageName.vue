<template>
    <div class="image-name">
        <div class="image-name__line">
            <template v-if="image.dangling">
                <router-link v-if="endpoint !== undefined" :to="imageLink(image.id, endpoint)" class="image-name__repo image-name__repo--none image-name__link">{{ $t("untagged") }}</router-link>
                <span v-else class="image-name__repo image-name__repo--none">{{ $t("untagged") }}</span>
                <span class="image-badge">{{ $t("dangling") }}</span>
            </template>
            <template v-else>
                <router-link v-if="endpoint !== undefined" :to="imageLink(image.id, endpoint)" class="image-name__repo image-name__link">{{ repositories }}</router-link>
                <span v-else class="image-name__repo">{{ repositories }}</span>
                <span v-for="tag in tags" :key="tag" class="image-tag">{{ tag }}</span>
            </template>
        </div>
        <div class="image-name__id">{{ shortId(image.id) }}</div>
    </div>
</template>

<script setup lang="ts">
/** An image's repository and tags, with its dangling state and short ID */
import { computed } from "vue";
import { imageLink, shortId } from "./images";
import type { ImageInfo } from "./images";

const props = defineProps<{
    image: ImageInfo;
    /** Host: makes the name a link to the image's page */
    endpoint?: string;
}>();

const repositories = computed(() => [ ...new Set(props.image.tags.map(tag => tag.slice(0, tag.lastIndexOf(":")))) ].join(", "));
const tags = computed(() => props.image.tags.map(tag => tag.slice(tag.lastIndexOf(":") + 1)));
</script>

<style scoped lang="scss">
.image-name__link {
    color: inherit;
    text-decoration: none;

    &:hover {
        color: var(--dk-color-action-text);
        text-decoration: underline;
    }
}

.image-name__line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-1) var(--dk-space-2);
}

.image-name__repo {
    color: var(--dk-color-text-strong);
    font-weight: 600;
    word-break: break-all;
}

.image-name__repo--none {
    color: var(--dk-color-text-muted);
    font-style: italic;
    font-weight: 500;
}

.image-name__id {
    color: var(--dk-color-text-muted);
    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-xs);
}

.image-tag {
    padding: 0 6px;
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-xs);
    color: var(--dk-color-text);
    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-xs);
}

.image-badge {
    padding: 0 6px;
    border-radius: var(--dk-radius-pill);
    background: var(--dk-color-hover);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    font-weight: 500;
    white-space: nowrap;
}

.image-badge--update {
    background: color-mix(in srgb, var(--dk-color-action) 18%, transparent);
    color: var(--dk-color-action-text);
}
</style>

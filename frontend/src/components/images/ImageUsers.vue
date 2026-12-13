<template>
    <span v-if="groups.length === 0" class="image-users__none">{{ $t("unused") }}</span>
    <ul v-else class="image-users">
        <li v-for="group in groups" :key="group.key">
            <span
                class="image-users__dot"
                :class="{ 'image-users__dot--running': group.running }"
                role="img"
                :title="group.running ? $t('containerRunning') : $t('containerStopped')"
                :aria-label="group.running ? $t('containerRunning') : $t('containerStopped')"
            />
            <router-link v-if="group.link" :to="group.link">{{ group.label }}</router-link>
            <span v-else>{{ group.label }}</span>
            <span v-if="group.count > 1" class="image-users__count">×{{ group.count }}</span>
        </li>
    </ul>
</template>

<script setup lang="ts">
/**
 * Who uses an image: one entry per stack (a link when Kontama knows the
 * stack), other containers by name; filled dot when any of them runs
 */
import { computed, getCurrentInstance } from "vue";
import type { ImageInfo } from "./images";

const props = defineProps<{
    image: ImageInfo;
    /** Host of the image */
    endpoint: string;
}>();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

/**
 * Whether Kontama lists a stack of that name on the host
 * @param name Stack name
 * @returns Known stack
 */
function stackExists(name: string) {
    return Object.prototype.hasOwnProperty.call(root.completeStackList ?? {}, `${name}_${props.endpoint}`);
}

const groups = computed(() => {
    const map = new Map<string, { key: string; label: string; link: string; running: boolean; count: number }>();
    for (const user of props.image.users) {
        const key = user.project ? `p:${user.project}` : `c:${user.container}`;
        let group = map.get(key);
        if (!group) {
            group = {
                key,
                label: user.project || user.container,
                link: user.project && stackExists(user.project) ? `/compose/${user.project}${props.endpoint ? "/" + props.endpoint : ""}` : "",
                running: false,
                count: 0,
            };
            map.set(key, group);
        }
        group.running ||= user.running;
        group.count++;
    }
    return [ ...map.values() ];
});
</script>

<style scoped lang="scss">
.image-users {
    display: flex;
    flex-wrap: wrap;
    gap: var(--dk-space-1) var(--dk-space-3);
    margin: 0;
    padding: 0;
    list-style: none;

    li {
        display: inline-flex;
        align-items: center;
        gap: var(--dk-space-1);
    }
}

.image-users a {
    color: var(--dk-color-text-strong);
    text-decoration: none;

    &:hover {
        color: var(--dk-color-action-text);
        text-decoration: underline;
    }
}

.image-users__dot {
    width: 8px;
    height: 8px;
    border: 1.5px solid var(--dk-color-status-inactive);
    border-radius: 50%;
}

.image-users__dot--running {
    border-color: var(--dk-color-status-active);
    background: var(--dk-color-status-active);
}

.image-users__count {
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
}

.image-users__none {
    color: var(--dk-color-text-muted);
}
</style>

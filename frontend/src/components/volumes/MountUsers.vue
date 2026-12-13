<template>
    <span v-if="groups.length === 0" class="mount-users__none">{{ $t("notMounted") }}</span>
    <ul v-else class="mount-users">
        <li v-for="group in groups" :key="group.key">
            <span
                class="mount-users__dot"
                :class="{ 'mount-users__dot--running': group.running }"
                role="img"
                :title="group.running ? $t('containerRunning') : $t('containerStopped')"
                :aria-label="group.running ? $t('containerRunning') : $t('containerStopped')"
            />
            <router-link v-if="group.link" :to="group.link">{{ group.label }}</router-link>
            <span v-else>{{ group.label }}</span>
            <span class="mount-users__path">→ {{ group.paths.join(", ") }}</span>
            <span v-if="group.readOnly" class="mount-users__ro" :title="$t('readOnly')">ro</span>
        </li>
    </ul>
</template>

<script setup lang="ts">
/**
 * Who mounts a volume or folder, and where: one entry per stack service
 * (stack is a link when Kontama knows it), other containers by name
 */
import { computed, getCurrentInstance } from "vue";
import { stackLink } from "./volumes";
import type { MountUser } from "./volumes";

const props = defineProps<{
    users: MountUser[];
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
    const map = new Map<string, { key: string; label: string; link: string; running: boolean; readOnly: boolean; paths: string[] }>();
    for (const user of props.users) {
        const key = user.project ? `p:${user.project}/${user.service}` : `c:${user.container}`;
        let group = map.get(key);
        if (!group) {
            group = {
                key,
                label: user.project ? `${user.project} / ${user.service}` : user.container,
                link: user.project && stackExists(user.project) ? stackLink(user.project, props.endpoint) : "",
                running: false,
                readOnly: true,
                paths: [],
            };
            map.set(key, group);
        }
        group.running ||= user.running;
        group.readOnly &&= user.readOnly;
        if (!group.paths.includes(user.destination)) {
            group.paths.push(user.destination);
        }
    }
    return [ ...map.values() ];
});
</script>

<style scoped lang="scss">
.mount-users {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: var(--dk-font-size-sm);

    li {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0 var(--dk-space-1);
        min-width: 0;
    }

    a {
        color: var(--dk-color-text-strong);
        text-decoration: none;

        &:hover {
            color: var(--dk-color-action-text);
            text-decoration: underline;
        }
    }
}

.mount-users__dot {
    flex: none;
    width: 8px;
    height: 8px;
    border: 1.5px solid var(--dk-color-status-inactive);
    border-radius: 50%;
}

.mount-users__dot--running {
    border-color: var(--dk-color-status-active);
    background: var(--dk-color-status-active);
}

.mount-users__path {
    color: var(--dk-color-text-muted);
    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-xs);
    word-break: break-all;
}

.mount-users__ro {
    padding: 0 5px;
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-xs);
    color: var(--dk-color-text-muted);
    font-size: 0.6875rem;
}

.mount-users__none {
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);
}
</style>

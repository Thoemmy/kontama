<template>
    <span v-if="network.users.length === 0" class="network-users__none">{{ $t("noContainersAttached") }}</span>
    <ul v-else class="network-users">
        <li v-for="user in rows" :key="user.container">
            <span
                class="network-users__dot"
                :class="{ 'network-users__dot--running': user.running }"
                role="img"
                :title="user.running ? $t('containerRunning') : $t('containerStopped')"
                :aria-label="user.running ? $t('containerRunning') : $t('containerStopped')"
            />
            <router-link v-if="user.link" :to="user.link">{{ user.label }}</router-link>
            <span v-else>{{ user.label }}</span>
            <span v-if="user.ip" class="network-users__ip">{{ user.ip }}</span>
        </li>
    </ul>
</template>

<script setup lang="ts">
/** The containers attached to a network: stack / service, running state and IP */
import { computed, getCurrentInstance } from "vue";
import { stackLink } from "../volumes/volumes";
import { stackKnown } from "./networks";
import type { NetworkInfo } from "./networks";

const props = defineProps<{
    network: NetworkInfo;
    endpoint: string;
}>();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const rows = computed(() => props.network.users.map(user => ({
    ...user,
    label: user.project ? `${user.project} / ${user.service || user.container}` : user.container,
    link: user.project && stackKnown(root.completeStackList, user.project, props.endpoint) ? stackLink(user.project, props.endpoint) : "",
})));
</script>

<style scoped lang="scss">
.network-users {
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
        gap: 0 var(--dk-space-2);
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

.network-users__dot {
    flex: none;
    width: 8px;
    height: 8px;
    border: 1.5px solid var(--dk-color-status-inactive);
    border-radius: 50%;
}

.network-users__dot--running {
    border-color: var(--dk-color-status-active);
    background: var(--dk-color-status-active);
}

.network-users__ip {
    color: var(--dk-color-text-muted);
    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-xs);
}

.network-users__none {
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);
}
</style>

<template>
    <div class="network-name">
        <div class="network-name__line">
            <span class="network-name__name">{{ network.name }}</span>
            <span v-if="network.builtin" class="network-name__chip">{{ $t("networkBuiltin") }}</span>
            <span v-if="network.internal" class="network-name__chip" :title="$t('networkInternalHint')">{{ $t("networkInternalChip") }}</span>
        </div>
        <div v-if="network.project" class="network-name__stack">
            {{ $t("networkFromStack") }}
            <router-link v-if="link" :to="link">{{ network.project }}</router-link>
            <template v-else>{{ network.project }}</template>
        </div>
    </div>
</template>

<script setup lang="ts">
/** A network's name, with the stack it belongs to and its flags */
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

const link = computed(() => props.network.project && stackKnown(root.completeStackList, props.network.project, props.endpoint)
    ? stackLink(props.network.project, props.endpoint)
    : "");
</script>

<style scoped lang="scss">
.network-name__line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-1) var(--dk-space-2);
}

.network-name__name {
    color: var(--dk-color-text-strong);
    font-weight: 500;
    word-break: break-all;
}

.network-name__stack {
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);

    a {
        color: var(--dk-color-action-text);
    }
}

.network-name__chip {
    padding: 0 6px;
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-xs);
    color: var(--dk-color-text-muted);
    font-size: 0.6875rem;
    white-space: nowrap;
}
</style>

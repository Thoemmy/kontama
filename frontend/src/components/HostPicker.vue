<template>
    <div v-if="hosts.length > 1" class="host-picker" role="group" :aria-label="$t('host')">
        <button
            v-for="host in hosts"
            :key="host.endpoint"
            type="button"
            class="host-picker__chip"
            :class="{ active: host.endpoint === endpoint }"
            :aria-pressed="host.endpoint === endpoint"
            :disabled="!host.online"
            @click="select(host.endpoint)"
        >
            <span class="host-picker__dot" :class="{ online: host.online }" aria-hidden="true" />
            {{ host.name }}
        </button>
    </div>
</template>

<script setup lang="ts">
/**
 * Chips to pick this host or an agent, for pages that show one host at a
 * time; the choice is ?host= in the address (this host without). Hidden
 * with only one host.
 */
import { computed, getCurrentInstance } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const endpoint = computed(() => hostFromRoute(route.query.host));

const hosts = computed(() => Object.keys(root.agentList as Record<string, unknown>)
    .map(key => ({
        endpoint: key,
        name: key === "" ? t("thisHost") : root.endpointDisplayFunction(key),
        online: root.agentStatusList[key] === "online",
    }))
    .sort((a, b) => (a.endpoint === "" ? -1 : b.endpoint === "" ? 1 : a.name.localeCompare(b.name))));

/**
 * Show another host
 * @param key Endpoint
 */
function select(key: string) {
    router.replace({ query: { ...route.query,
        host: key || undefined } });
}
</script>

<script lang="ts">
/**
 * The host a page shows, from its ?host=
 * @param value route.query.host
 * @returns Endpoint, "" for this host
 */
export function hostFromRoute(value: unknown): string {
    return typeof value === "string" ? value : "";
}
</script>

<style scoped lang="scss">
.host-picker {
    display: flex;
    flex-wrap: wrap;
    gap: var(--dk-space-2);
}

.host-picker__chip {
    display: inline-flex;
    align-items: center;
    padding: 2px var(--dk-space-3);
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-pill);
    background: transparent;
    color: var(--dk-color-text);
    font-size: var(--dk-font-size-sm);

    &:hover:not(:disabled) {
        color: var(--dk-color-text-strong);
    }

    &.active {
        border-color: var(--dk-color-action);
        background: color-mix(in srgb, var(--dk-color-action) 14%, transparent);
        color: var(--dk-color-text-strong);
    }

    &:disabled {
        opacity: 0.5;
    }
}

.host-picker__dot {
    display: inline-block;
    width: 6px;
    height: 6px;
    margin-right: 4px;
    border-radius: 50%;
    background: var(--dk-color-status-inactive);

    &.online {
        background: var(--dk-color-status-active);
    }
}
</style>

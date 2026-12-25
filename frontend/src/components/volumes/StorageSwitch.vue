<template>
    <nav class="storage-switch" :aria-label="$t('storageSections')">
        <router-link :to="hostLink('/volumes')" active-class="" exact-active-class="" :class="{ active: !onNetworks && !onBackups }" :aria-current="!onNetworks && !onBackups ? 'page' : undefined">{{ $t("volumes") }}</router-link>
        <router-link :to="hostLink('/networks')" active-class="" exact-active-class="" :class="{ active: onNetworks }" :aria-current="onNetworks ? 'page' : undefined">{{ $t("networks") }}</router-link>
        <router-link to="/backups" active-class="" exact-active-class="" :class="{ active: onBackups }" :aria-current="onBackups ? 'page' : undefined">{{ $t("backups") }}</router-link>
    </nav>
</template>

<script setup lang="ts">
/** On phones the bottom bar has one entry for storage: switch between volumes, networks and backups here */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { hostLink } from "../../hosts";

const route = useRoute();
const onNetworks = computed(() => route.path.startsWith("/networks"));
const onBackups = computed(() => route.path.startsWith("/backups"));
</script>

<style scoped lang="scss">
.storage-switch {
    display: inline-flex;
    flex: 1 1 100%;
    padding: 2px;
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-sm);
    background: var(--dk-color-surface-sunken, var(--dk-color-hover));

    a {
        flex: 1 1 0;
        padding: 6px var(--dk-space-3);
        border-radius: calc(var(--dk-radius-sm) - 2px);
        color: var(--dk-color-text-muted);
        font-size: var(--dk-font-size-sm);
        font-weight: 500;
        text-align: center;
        text-decoration: none;

        &.active {
            background: var(--dk-color-surface, #fff);
            box-shadow: var(--dk-shadow-sm, 0 1px 2px rgb(0 0 0 / 0.08));
            color: var(--dk-color-text-strong);
        }
    }
}
</style>

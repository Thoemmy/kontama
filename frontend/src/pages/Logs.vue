<template>
    <div class="logs-page">
        <DkPageHeader :title="$t('logsTitle')" :lead="$t(`logsLead_${tab}`)" />

        <PageTabs :model-value="tab" :tabs="tabs" id-prefix="logs" :aria-label="$t('logsTitle')" @update:model-value="openTab" />

        <div :id="`logs-panel-${tab}`" role="tabpanel" :aria-labelledby="`logs-tab-${tab}`">
            <ActivityLog v-if="tab === 'activity'" />
            <AuditLog v-else-if="tab === 'audit'" />
            <ServerLog v-else />
        </div>
    </div>
</template>

<script setup lang="ts">
/**
 * Logs: the activity log (what happened to stacks), the audit log (who
 * changed what in Kontama, from where) and Kontama's own server log. Each
 * tab keeps its filters in the address; /logs/<tab>.
 */
import DkPageHeader from "../components/ui/DkPageHeader.vue";
import { computed, getCurrentInstance } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import PageTabs from "../components/PageTabs.vue";
import ActivityLog from "../components/logs/ActivityLog.vue";
import AuditLog from "../components/logs/AuditLog.vue";
import ServerLog from "../components/logs/ServerLog.vue";
import { hostLink } from "../hosts";

const TABS = [ "activity", "audit", "server" ] as const;
type Tab = typeof TABS[number];

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

// The audit and server logs are for admins
const allowed = computed<readonly Tab[]>(() => root.can("admin") ? TABS : [ "activity" ]);
const tab = computed<Tab>(() => allowed.value.includes(route.params.tab as Tab) ? route.params.tab as Tab : "activity");
const tabs = computed(() => allowed.value.map(value => ({ value,
    label: t(`logsTab_${value}`) })));

/**
 * Open a tab, without the other tab's filters; the server log on the chosen host
 * @param value Tab
 */
function openTab(value: string) {
    router.push(hostLink(`/logs/${value}`));
}
</script>

<style lang="scss">
@import "../components/logs/logs.scss";
</style>

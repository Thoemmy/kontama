<template>
    <div :class="{ 'stacks-page': !$root.isMobile }">
        <div class="stacks-head">
            <h1 class="dk-page-title stacks-head__title">{{ $t("stacks") }}</h1>
            <template v-if="$root.isMobile">
                <DkButton to="/settings/git" variant="outline-neutral" icon="code-branch" class="stacks-head__git" :aria-label="$t('gitRepositories')" :title="$t('gitRepositories')" />
                <DkButton to="/templates" variant="outline-neutral" icon="shapes" class="stacks-head__git stacks-head__templates" :aria-label="$t('appTemplates')" :title="$t('appTemplates')" />
                <DkMenu variant="outline-neutral" icon="ellipsis" align="end" :aria-label="$t('moreActions')" class="stacks-head__more">
                    <DkMenuItem icon="arrows-rotate" @click="scanFolder">{{ $t("scanFolder") }}</DkMenuItem>
                </DkMenu>
                <DkButton v-if="$root.can('editor')" to="/compose" variant="primary" icon="plus" class="stacks-head__new" :aria-label="$t('newStack')" :title="$t('newStack')" />
            </template>
            <div v-else class="stacks-head__actions">
                <DkButton to="/settings/git" size="sm" variant="outline-neutral" icon="code-branch">{{ $t("gitRepositories") }}</DkButton>
                <DkButton to="/templates" size="sm" variant="outline-neutral" icon="shapes">{{ $t("fromTemplate") }}</DkButton>
                <DkMenu size="sm" variant="outline-neutral" icon="ellipsis" align="end" :aria-label="$t('moreActions')" class="stacks-head__more">
                    <DkMenuItem icon="arrows-rotate" @click="scanFolder">{{ $t("scanFolder") }}</DkMenuItem>
                </DkMenu>
                <DkButton v-if="$root.can('editor')" to="/compose" size="sm" variant="primary" icon="plus">{{ $t("newStack") }}</DkButton>
            </div>
        </div>
        <StackList v-if="$root.isMobile" filters />
        <StacksTable v-else />
    </div>
</template>

<script setup lang="ts">
/**
 * All stacks: a table with status, resources, Git and updates on wider
 * screens, the stack list on phones.
 */
import DkButton from "../components/ui/DkButton.vue";
import StackList from "../components/StackList.vue";
import StacksTable from "../components/StacksTable.vue";
import DkMenu from "../components/ui/DkMenu.vue";
import DkMenuItem from "../components/ui/DkMenuItem.vue";
import { getCurrentInstance } from "vue";
import { ALL_ENDPOINTS } from "../../../common/util-common";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

/**
 * Rescan the stacks folder on this host and on every agent.
 * ALL_ENDPOINTS only reaches remote agents, so this host is asked
 * separately; its answer is the one shown.
 */
function scanFolder() {
    root.emitAgent("", "requestStackList", (res: unknown) => root.toastRes(res));
    if (root.agentCount > 1) {
        root.emitAgent(ALL_ENDPOINTS, "requestStackList", () => {});
    }
}
</script>

<style scoped lang="scss">
.stacks-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: var(--dk-space-4);
}

.stacks-head__actions {
    display: flex;
    gap: var(--dk-space-2);
    margin-left: auto;
}

.stacks-head__git {
    margin-right: var(--dk-space-2);
    margin-left: auto;
}

.stacks-head__templates {
    margin-left: 0;
}

.stacks-head__new,
.stacks-head__git {
    display: inline-flex;
    align-items: center;
    width: 44px;
    height: 44px;
    justify-content: center;
    padding: 0;
    border-radius: var(--dk-radius-md);
}
.stacks-head > .stacks-head__more {
    margin-right: var(--dk-space-2);

    :deep(.btn) {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 44px;
        height: 44px;
        padding: 0;
        border-radius: var(--dk-radius-md);
    }
}
</style>

<template>
    <div :class="{ 'stacks-page': !$root.isMobile }">
        <DkPageHeader :title="$t('stacks')" class="stacks-head">
            <template v-if="$root.isMobile" #actions>
                <DkButton :to="hostLink('/settings/git')" variant="outline-neutral" icon="code-branch" class="stacks-head__git" :aria-label="$t('gitRepositories')" :title="$t('gitRepositories')" />
                <DkButton :to="hostLink('/templates')" variant="outline-neutral" icon="shapes" class="stacks-head__git stacks-head__templates" :aria-label="$t('appTemplates')" :title="$t('appTemplates')" />
                <DkMenu variant="outline-neutral" icon="ellipsis" align="end" :aria-label="$t('moreActions')" class="stacks-head__more stacks-head__more--phone">
                    <DkMenuItem icon="arrows-rotate" @click="scanFolder">{{ $t("scanFolder") }}</DkMenuItem>
                </DkMenu>
                <DkButton needs="editor" to="/compose" variant="primary" icon="plus" class="stacks-head__new" :aria-label="$t('newStack')" :title="$t('newStack')" />
            </template>
            <template v-else #actions>
                <DkButton :to="hostLink('/settings/git')" size="sm" variant="outline-neutral" icon="code-branch">{{ $t("gitRepositories") }}</DkButton>
                <DkButton :to="hostLink('/templates')" size="sm" variant="outline-neutral" icon="shapes">{{ $t("fromTemplate") }}</DkButton>
                <DkMenu size="sm" variant="outline-neutral" icon="ellipsis" align="end" :aria-label="$t('moreActions')" class="stacks-head__more">
                    <DkMenuItem icon="arrows-rotate" @click="scanFolder">{{ $t("scanFolder") }}</DkMenuItem>
                </DkMenu>
                <DkButton needs="editor" to="/compose" size="sm" variant="primary" icon="plus">{{ $t("newStack") }}</DkButton>
            </template>
        </DkPageHeader>
        <StackList v-if="$root.isMobile" filters />
        <StacksTable v-else />
        <StandaloneContainers />
    </div>
</template>

<script setup lang="ts">
/**
 * All stacks: a table with status, resources, Git and updates on wider
 * screens, the stack list on phones. Below, the containers without a stack.
 */
import DkButton from "../components/ui/DkButton.vue";
import DkPageHeader from "../components/ui/DkPageHeader.vue";
import StackList from "../components/StackList.vue";
import StandaloneContainers from "../components/containers/StandaloneContainers.vue";
import StacksTable from "../components/StacksTable.vue";
import DkMenu from "../components/ui/DkMenu.vue";
import DkMenuItem from "../components/ui/DkMenuItem.vue";
import { getCurrentInstance } from "vue";
import { hostLink } from "../hosts";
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
// Phones: square 44 px buttons, easy to hit
.stacks-head__new,
.stacks-head__git,
.stacks-head__more--phone :deep(.btn) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border-radius: var(--dk-radius-md);
}
</style>

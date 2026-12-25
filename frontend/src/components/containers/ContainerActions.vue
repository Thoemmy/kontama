<template>
    <div class="container-actions" role="group" :aria-label="$t('containerActionsFor', [ container.name ])">
        <font-awesome-icon v-if="busy" icon="spinner" spin class="container-actions__busy" :title="$t('running')" />
        <template v-if="$root?.can('editor') && !container.own">
            <template v-if="isActive(container)">
                <DkButton size="sm" variant="outline-neutral" icon="rotate" :disabled="busy" :title="$t('restartStack')" :aria-label="$t('restartStackNamed', [ container.name ])" @click="emit('run', 'restartContainer')" />
                <!-- Stopping one started with --rm removes it: ask first -->
                <DkButton size="sm" variant="outline-neutral" icon="stop" :disabled="busy" :title="$t('stopStack')" :aria-label="$t('stopStackNamed', [ container.name ])" @click="container.autoRemove ? emit('remove') : emit('run', 'stopContainer')" />
            </template>
            <DkButton v-else size="sm" variant="outline-neutral" icon="play" :disabled="busy" :title="$t('startStack')" :aria-label="$t('startStackNamed', [ container.name ])" @click="emit('run', 'startContainer')" />
        </template>
        <DkMenu align="end" size="sm" variant="outline-neutral" icon="ellipsis" :aria-label="$t('moreActionsFor', [ container.name ])">
            <DkMenuItem icon="file-lines" @click="emit('logs')">{{ $t("logs") }}</DkMenuItem>
            <template v-if="!container.own">
                <DkMenuDivider />
                <DkMenuItem needs="editor" icon="trash" danger :disabled="busy" @click="emit('remove')">{{ $t("containerRemove") }}</DkMenuItem>
            </template>
        </DkMenu>
    </div>
</template>

<script setup lang="ts">
/**
 * Actions for a container without a stack, in the table and on phone cards:
 * Restart and Stop while it runs, Start otherwise; Logs and Remove in a menu.
 * Kontama's own container only has its logs.
 */
import DkButton from "../ui/DkButton.vue";
import DkMenu from "../ui/DkMenu.vue";
import DkMenuItem from "../ui/DkMenuItem.vue";
import DkMenuDivider from "../ui/DkMenuDivider.vue";
import { isActive, type ContainerAction, type StandaloneContainer } from "./containers";

defineProps<{
    container: StandaloneContainer;
    busy: boolean;
}>();

const emit = defineEmits<{
    (e: "run", action: ContainerAction): void;
    (e: "remove"): void;
    (e: "logs"): void;
}>();
</script>

<style scoped lang="scss">
.container-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--dk-space-1);
}

.container-actions__busy {
    margin-right: var(--dk-space-1);
    color: var(--dk-color-text-muted);
}
</style>

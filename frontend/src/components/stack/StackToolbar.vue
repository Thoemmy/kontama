<template>
    <!-- Viewers see the actions greyed, with the reason -->
    <div class="stack-toolbar" :class="`stack-toolbar--${layout}`" :role="layout === 'bar' ? 'toolbar' : undefined" :aria-label="layout === 'bar' ? $t('stackActions') : undefined">
        <!-- Editing -->
        <template v-if="ctx.isEditMode">
            <template v-if="layout !== 'menu'">
                <DkButton v-if="!ctx.isAdd" needs="editor" :size="size" :disabled="ctx.processing" @click="ctx.discardStack">
                    {{ $t("discardStack") }}
                </DkButton>
                <DkButton needs="editor" :size="size" :icon="layout === 'bar' ? undefined : 'save'" :disabled="ctx.processing" @click="ctx.saveStack">
                    {{ $t("saveDraft") }}
                </DkButton>
                <DkButton needs="editor" :size="size" variant="primary" :icon="layout === 'bar' ? undefined : 'rocket'" :disabled="ctx.processing" @click="ctx.deployStack">
                    {{ $t("saveAndDeploy") }}
                </DkButton>
            </template>
        </template>

        <!-- Phones: three buttons in the bar, Restart or Start as the primary one -->
        <template v-else-if="layout === 'bar'">
            <DkButton v-if="ctx.active" needs="editor" :disabled="ctx.processing" @click="ctx.stopStack">
                {{ $t("stopStack") }}
            </DkButton>
            <DkButton v-else needs="editor" :disabled="ctx.processing" @click="ctx.enableEditMode">
                {{ $t("editStack") }}
            </DkButton>
            <DkButton needs="editor" :disabled="ctx.processing" @click="ctx.updateStack">
                {{ $t("updateStack") }}
            </DkButton>
            <DkButton v-if="ctx.active" needs="editor" variant="primary" :disabled="ctx.processing" @click="ctx.restartStack">
                {{ $t("restartStack") }}
            </DkButton>
            <DkButton v-else needs="editor" variant="primary" :disabled="ctx.processing" @click="ctx.startStack">
                {{ $t("startStack") }}
            </DkButton>
        </template>

        <!-- Viewing: one primary action, Restart when running, Start otherwise -->
        <template v-else>
            <template v-if="layout === 'inline'">
                <DkButton needs="editor" :size="size" icon="pen" :disabled="ctx.processing" @click="ctx.enableEditMode">
                    {{ $t("editStack") }}
                </DkButton>
                <DkButton needs="editor" :size="size" icon="cloud-arrow-down" :disabled="ctx.processing" @click="ctx.updateStack">
                    {{ $t("updateStack") }}
                </DkButton>
                <DkButton v-if="ctx.active" needs="editor" :size="size" icon="stop" :disabled="ctx.processing" @click="ctx.stopStack">
                    {{ $t("stopStack") }}
                </DkButton>
                <DkButton v-if="ctx.active" needs="editor" :size="size" variant="primary" icon="rotate" :disabled="ctx.processing" @click="ctx.restartStack">
                    {{ $t("restartStack") }}
                </DkButton>
                <DkButton v-else needs="editor" :size="size" variant="primary" icon="play" :disabled="ctx.processing" @click="ctx.startStack">
                    {{ $t("startStack") }}
                </DkButton>
            </template>

            <DkMenu align="end" :size="size" icon="ellipsis" :aria-label="$t('More actions')">
                <!-- On phones Edit is only in the bar while the stack is stopped -->
                <DkMenuItem v-if="layout === 'menu' && ctx.active" needs="editor" icon="pen" :disabled="ctx.processing" @click="ctx.enableEditMode">
                    {{ $t("editStack") }}
                </DkMenuItem>
                <DkMenuItem needs="editor" icon="stop" @click="ctx.downStack">
                    {{ $t("downStack") }}
                </DkMenuItem>
                <DkMenuItem v-if="!ctx.gitStatus" needs="editor" icon="code-branch" @click="showLinkDialog = true">
                    {{ $t("linkToGit") }}
                </DkMenuItem>
                <DkMenuDivider />
                <DkMenuItem needs="editor" icon="trash" danger @click="showDeleteDialog = true">
                    {{ $t("deleteStack") }}
                </DkMenuItem>
            </DkMenu>
        </template>

        <LinkDialog v-if="showLinkDialog && layout !== 'bar'" :endpoint="ctx.endpoint" :stack-name="ctx.stack.name" @close="showLinkDialog = false" @linked="ctx.loadGitStatus()" />

        <!-- Delete Dialog -->
        <DkDangerDialog
            v-if="layout !== 'bar'"
            v-model="showDeleteDialog"
            :title="$t('deleteStackNamed', [ ctx.stack.name ])"
            :ok-title="$t('deleteStack')"
            :impact="stackDeleteImpact($t, !!ctx.gitStatus)"
            :confirm-text="ctx.stack.name"
            @ok="ctx.deleteStack"
        >
            <p class="mb-0">{{ $t("stackDeleteKept") }}</p>
        </DkDangerDialog>
    </div>
</template>

<script setup lang="ts">
/**
 * Stack actions. Viewing: Edit, Update, Stop, and Restart or Start as the
 * one primary button; Stop & down and Delete are in the "more" menu.
 * Editing: Discard, Save draft, Save & deploy.
 *
 * `layout`: inline (desktop header), bar (phones: the main actions, pinned
 * at the bottom) or menu (phones: the rest, in a ⋯ menu at the top).
 */
import { ref } from "vue";
import DkButton from "../ui/DkButton.vue";
import DkMenu from "../ui/DkMenu.vue";
import DkMenuItem from "../ui/DkMenuItem.vue";
import DkMenuDivider from "../ui/DkMenuDivider.vue";
import DkDangerDialog from "../ui/DkDangerDialog.vue";
import { stackDeleteImpact } from "./deleteImpact";
import { useStackContext } from "./context";
import LinkDialog from "../git/LinkDialog.vue";

withDefaults(defineProps<{
    layout?: "inline" | "bar" | "menu";
}>(), {
    layout: "inline",
});

const ctx = useStackContext();
const showDeleteDialog = ref(false);
const showLinkDialog = ref(false);

// Small like the buttons in the other pages' headers
const size = "sm";
</script>

<style scoped lang="scss">
.stack-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-2);

    // The "more" trigger is icon-only: no caret
    :deep(.dropdown-toggle::after) {
        display: none;
    }
}

// Phones: the buttons share the bar, the primary one a little wider
.stack-toolbar--bar {
    flex-wrap: nowrap;

    > :deep(.btn) {
        flex: 1 1 0;
        min-width: 0;
        min-height: 44px;
        justify-content: center;
        padding-right: var(--dk-space-2);
        padding-left: var(--dk-space-2);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    > :deep(.btn-primary) {
        flex-grow: 1.4;
    }

    // A greyed button's reason sits above it and must not be cut off
    > :deep(.btn.dk-btn--denied) {
        overflow: visible;
    }
}
</style>

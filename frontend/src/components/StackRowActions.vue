<template>
    <div class="row-actions" role="group" :aria-label="$t('stackActionsFor', [ stack.name ])">
        <font-awesome-icon v-if="busy" icon="spinner" spin class="row-actions__busy" :title="$t('running')" />
        <template v-if="active && canEdit">
            <DkButton size="sm" variant="outline-neutral" icon="rotate" :disabled="busy" :title="$t('restartStack')" :aria-label="$t('restartStackNamed', [ stack.name ])" @click="run('restartStack')" />
            <DkButton size="sm" variant="outline-neutral" icon="stop" :disabled="busy" :title="$t('stopStack')" :aria-label="$t('stopStackNamed', [ stack.name ])" @click="run('stopStack')" />
        </template>
        <DkButton v-else-if="canEdit" size="sm" variant="outline-neutral" icon="play" :disabled="busy" :title="$t('startStack')" :aria-label="$t('startStackNamed', [ stack.name ])" @click="run('startStack')" />

        <DkMenu align="end" size="sm" variant="outline-neutral" icon="ellipsis" :aria-label="$t('moreActionsFor', [ stack.name ])">
            <DkMenuItem needs="editor" icon="cloud-arrow-down" :disabled="busy" @click="update">
                {{ $t("updateStack") }}
            </DkMenuItem>
            <DkMenuItem icon="file-lines" :to="`${url}?tab=logs`">
                {{ $t("logs") }}
            </DkMenuItem>
            <DkMenuItem needs="editor" icon="pen" :to="`${url}?edit=1`">
                {{ $t("editStack") }}
            </DkMenuItem>
            <DkMenuItem v-if="active" needs="editor" icon="stop" :disabled="busy" @click="run('downStack')">
                {{ $t("downStack") }}
            </DkMenuItem>
            <DkMenuDivider />
            <DkMenuItem needs="editor" icon="trash" danger :disabled="busy" @click="showDelete = true">
                {{ $t("deleteStack") }}
            </DkMenuItem>
        </DkMenu>

        <UpdateDialog v-if="showUpdate" v-model="showUpdate" :stack-name="stack.name" :volumes="volumes" @confirm="runUpdate" />
        <DkDangerDialog
            v-if="showDelete"
            v-model="showDelete"
            :title="$t('deleteStackNamed', [ stack.name ])"
            :ok-title="$t('deleteStack')"
            :impact="stackDeleteImpact($t, !!stack.git)"
            :confirm-text="stack.name"
            @ok="run('deleteStack', ...reasonArgs($event))"
        >
            <p class="mb-0">{{ $t("stackDeleteKept") }}</p>
        </DkDangerDialog>
    </div>
</template>

<script setup lang="ts">
/**
 * Actions for one row of the Stacks table: Restart and Stop while running,
 * Start otherwise; Update, Logs, Edit, Stop & down and Delete in a menu.
 * Results come back as toasts; the list updates itself.
 */
import { computed, getCurrentInstance, ref } from "vue";
import DkButton from "./ui/DkButton.vue";
import DkMenu from "./ui/DkMenu.vue";
import DkMenuItem from "./ui/DkMenuItem.vue";
import DkMenuDivider from "./ui/DkMenuDivider.vue";
import DkDangerDialog from "./ui/DkDangerDialog.vue";
import { reasonArgs } from "./ui/dangerReason";
import { stackDeleteImpact } from "./stack/deleteImpact";
import UpdateDialog from "./stack/UpdateDialog.vue";
import type { VolumeInfo } from "./volumes/volumes";
import { RUNNING } from "../../../common/util-common";
import { forceOptions, handleBlocked } from "./enforcement/enforcement";
import type { BlockedAction } from "./enforcement/enforcement";

const props = defineProps<{
    stack: { name: string; endpoint?: string; status: number; git?: unknown };
    /** The stack page */
    url: string;
}>();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const active = computed(() => props.stack.status === RUNNING);
/** Viewers get no row buttons; the menu shows the actions greyed */
const canEdit = computed(() => root.can("editor"));
const endpoint = computed(() => props.stack.endpoint ?? "");
const busy = ref(false);
const showDelete = ref(false);
const showUpdate = ref(false);
const volumes = ref<VolumeInfo[]>([]);

type Action = "startStack" | "stopStack" | "restartStack" | "downStack" | "deleteStack";

/**
 * Run a stack action on its host
 * @param action Socket event
 * @param extra Extra arguments before the callback
 */
function run(action: Action | "updateStack", ...extra: unknown[]) {
    busy.value = true;
    root.emitAgent(endpoint.value, action, props.stack.name, ...extra, (res: { ok: boolean; msg?: string }) => {
        busy.value = false;
        // Enforcement blocked images: the dialog offers to go ahead anyway
        const gated = GATED[action];
        if (gated && handleBlocked(res, gated, () => run(action, { ...(extra[0] as object ?? {}),
            ...forceOptions(true) }))) {
            return;
        }
        root.toastRes(res);
    });
}

/** Actions enforcement may block, and what the dialog calls them */
const GATED: Partial<Record<Action | "updateStack", BlockedAction>> = {
    startStack: "start",
    restartStack: "restart",
    updateStack: "update",
};

/** Update: when the stack has volumes, ask whether to back them up first */
function update() {
    root.emitAgent(endpoint.value, "stackVolumes", props.stack.name, (res: { ok: boolean; volumes?: VolumeInfo[] }) => {
        if (res.ok && (res.volumes?.length ?? 0) > 0) {
            volumes.value = res.volumes ?? [];
            showUpdate.value = true;
        } else {
            runUpdate(false);
        }
    });
}

/**
 * Pull and recreate
 * @param backup Back up the stack's volumes first
 */
function runUpdate(backup: boolean) {
    run("updateStack", { backup });
}
</script>

<style scoped lang="scss">
.row-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--dk-space-1);
}

.row-actions__busy {
    margin-right: var(--dk-space-1);
    color: var(--dk-color-text-muted);
}
</style>

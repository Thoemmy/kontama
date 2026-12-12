<template>
    <form class="mount-form" @submit.prevent="submit">
        <div class="segmented mount-form__kind" role="radiogroup" :aria-label="$t('storageKind')">
            <button
                v-for="option in kinds"
                :key="option.value"
                type="button"
                role="radio"
                class="segmented__item"
                :class="{ active: model.kind === option.value }"
                :aria-checked="model.kind === option.value"
                @click="model.kind = option.value"
            >
                <font-awesome-icon :icon="option.icon" aria-hidden="true" /> {{ option.label }}
            </button>
        </div>

        <label :for="`${uid}-source`" class="form-label">{{ model.kind === "bind" ? $t("hostPath") : $t("volumeName") }}</label>
        <input
            :id="`${uid}-source`"
            ref="sourceEl"
            v-model="model.source"
            class="form-control form-control-sm mount-form__mono"
            :list="model.kind === 'volume' ? `${uid}-volumes` : `${uid}-folders`"
            :placeholder="model.kind === 'bind' ? './data' : 'data'"
            autocomplete="off"
            required
        >
        <datalist :id="`${uid}-volumes`">
            <option v-for="option in volumeOptions" :key="option.name" :value="option.name">{{ option.note }}</option>
        </datalist>
        <datalist :id="`${uid}-folders`">
            <option v-for="folder in folderOptions" :key="folder" :value="folder">{{ $t("existsInStackFolder") }}</option>
        </datalist>
        <p class="form-text">{{ model.kind === "bind" ? $t("hostFolderHint") : $t("namedVolumeHint") }}</p>
        <p v-if="model.kind === 'bind' && /^[/~]/.test(model.source.trim())" class="form-text mount-form__warn">
            <font-awesome-icon icon="circle-info" aria-hidden="true" />
            {{ $t("absoluteHostPathHint") }}
        </p>

        <label :for="`${uid}-target`" class="form-label">{{ $t("containerPath") }}</label>
        <input :id="`${uid}-target`" v-model="model.target" class="form-control form-control-sm mount-form__mono" placeholder="/data" autocomplete="off" required pattern="/.*">

        <div class="form-check mt-2">
            <input :id="`${uid}-ro`" v-model="model.readOnly" class="form-check-input" type="checkbox">
            <label class="form-check-label" :for="`${uid}-ro`">{{ $t("readOnly") }}</label>
        </div>

        <div class="mount-form__actions">
            <DkButton size="sm" variant="secondary" @click="emit('cancel')">{{ $t("cancel") }}</DkButton>
            <DkButton size="sm" variant="primary" type="submit">{{ $t("Save") }}</DkButton>
        </div>
    </form>
</template>

<script lang="ts">
export interface MountDraft {
    kind: "volume" | "bind";
    source: string;
    target: string;
    readOnly: boolean;
}

export interface VolumeOption {
    name: string;
    /** Stack it belongs to, shown beside the suggestion */
    note: string;
}
</script>

<script setup lang="ts">
/** Edit one mount: a named volume or host folder, the path in the container, read-only */
import { computed, onMounted, ref, useId, watch } from "vue";
import { useI18n } from "vue-i18n";
import DkButton from "../ui/DkButton.vue";

/** Edited in place */
// eslint-disable-next-line no-undef -- compiler macro, unknown to this eslint-plugin-vue
const model = defineModel<MountDraft>({ required: true });

defineProps<{
    volumeOptions: VolumeOption[];
    /** Folders in the stack's folder, as ./name */
    folderOptions: string[];
}>();

const emit = defineEmits<{
    (e: "save"): void;
    (e: "cancel"): void;
}>();

const { t } = useI18n();

// Typing a path (./data, /srv/data, ~/data) makes it a host folder
watch(() => model.value.source, (source) => {
    if (/^[/.~$]/.test(source.trim()) && model.value.kind === "volume" && !source.trim().startsWith("${")) {
        model.value.kind = "bind";
    }
});
// Unique per component instance, for aria and label links
const uid = `mount-${useId()}`;
const sourceEl = ref<HTMLInputElement | null>(null);

const kinds = computed(() => [
    {
        value: "volume" as const,
        label: t("namedVolume"),
        icon: "hard-drive",
    },
    {
        value: "bind" as const,
        label: t("hostFolder"),
        icon: "folder",
    },
]);

onMounted(() => sourceEl.value?.focus());

/** Save if the fields are filled in */
function submit() {
    if (model.value.source.trim() && model.value.target.trim().startsWith("/")) {
        emit("save");
    }
}
</script>

<style scoped lang="scss">
.mount-form {
    flex: 1;
    min-width: 0;
}

.mount-form .form-label {
    margin-bottom: var(--dk-space-1);
    color: var(--dk-color-text);
    font-size: var(--dk-font-size-xs);
    font-weight: 500;
}

.mount-form .form-text {
    margin-top: var(--dk-space-1);
    font-size: var(--dk-font-size-xs);
}

.mount-form .form-check-label {
    font-size: var(--dk-font-size-sm);
}

.mount-form__warn {
    color: var(--dk-color-text);
}

.mount-form__kind {
    margin-bottom: var(--dk-space-3);
}

.mount-form__mono {
    font-family: var(--dk-font-mono);
}

.mount-form__actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--dk-space-2);
    margin-top: var(--dk-space-3);
}
</style>

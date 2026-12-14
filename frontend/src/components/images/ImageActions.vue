<template>
    <div class="image-actions">
        <UpdateMenu v-if="$root.can('editor')" :image="image" :endpoint="endpoint" :name="name" :busy="pulling" @pull="emit('pull', $event)" />
        <DkMenu class="image-more" size="sm" variant="outline-neutral" icon="ellipsis" align="end" floating :aria-label="`${$t('actions')}: ${name}`">
            <DkMenuItem icon="arrow-up-right-from-square" class="image-more__open" :to="imageLink(image.id, endpoint)">{{ $t("imageOpenDetails") }}</DkMenuItem>
            <DkMenuItem v-if="scansOn" needs="editor" icon="shield-halved" class="image-more__scan" :disabled="scanQueued" @click="emit('scan')">{{ $t("scanImage") }}</DkMenuItem>
            <DkMenuItem v-if="sigOn" needs="editor" icon="certificate" class="image-more__sig" :disabled="sigQueued" @click="emit('sign')">{{ $t("sigCheckOne") }}</DkMenuItem>
            <DkMenuItem v-if="!image.dangling" needs="editor" icon="cloud-arrow-down" class="image-more__pull" :disabled="pulling" @click="emit('pull', image.tags[0])">{{ $t("imagePullAgain") }}</DkMenuItem>
            <template v-if="scansOn">
                <DkMenuDivider />
                <DkMenuItem v-for="f in SBOM_FORMATS" :key="f.key" icon="download" :class="`image-more__sbom image-more__sbom--${f.key}`" :disabled="!!making" @click="download(endpoint, image.id, f.key)">
                    {{ $t("imageSbomAs", [ f.label ]) }}
                </DkMenuItem>
            </template>
            <DkMenuDivider />
            <DkMenuItem v-if="!image.dangling" icon="copy" class="image-more__copy" @click="copy(image.tags[0])">{{ $t("imageCopyRef") }}</DkMenuItem>
            <DkMenuItem icon="copy" class="image-more__copy-id" @click="copy(image.id)">{{ $t("imageCopyId") }}</DkMenuItem>
            <template v-if="image.users.length === 0">
                <DkMenuDivider />
                <DkMenuItem needs="editor" icon="trash" danger class="image-more__remove" :disabled="busy" @click="emit('remove')">{{ $t("removeImage") }}</DkMenuItem>
            </template>
        </DkMenu>
    </div>
</template>

<script setup lang="ts">
/**
 * What can be done with one image, the same in each row: Update when there
 * is one, everything else in the ⋯ menu
 */
import { getCurrentInstance } from "vue";
import { useI18n } from "vue-i18n";
import DkMenu from "../ui/DkMenu.vue";
import DkMenuDivider from "../ui/DkMenuDivider.vue";
import DkMenuItem from "../ui/DkMenuItem.vue";
import UpdateMenu from "./UpdateMenu.vue";
import { imageLink } from "./images";
import type { ImageInfo } from "./images";
import { SBOM_FORMATS, useSbomDownload } from "../scans/sbom";

defineProps<{
    image: ImageInfo;
    endpoint: string;
    /** Display name, for the menus' labels */
    name: string;
    scansOn?: boolean;
    sigOn?: boolean;
    scanQueued?: boolean;
    sigQueued?: boolean;
    /** A pull is running */
    pulling?: boolean;
    /** A removal is running */
    busy?: boolean;
}>();

const emit = defineEmits<{
    (e: "pull", ref: string): void;
    (e: "scan"): void;
    (e: "sign"): void;
    (e: "remove"): void;
}>();

const { t } = useI18n();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;
const { making, download } = useSbomDownload();

/**
 * Copy text to the clipboard
 * @param text Text
 */
async function copy(text: string) {
    try {
        await navigator.clipboard.writeText(text);
        root.toastSuccess(t("copied"));
    } catch (e) {
        root.toastError(t("copyFailed"));
    }
}
</script>

<style scoped lang="scss">
.image-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--dk-space-1);
}
</style>

<template>
    <DkModal :model-value="true" :title="$t('scanFindingsTitle', [ name ])" size="lg" dialog-class="scan-dialog" @update:model-value="!$event && emit('close')">
        <template #footer>
            <router-link :to="imageLink(imageId, endpoint)" class="btn btn-outline-neutral scan-dialog__details" @click="emit('close')">{{ $t("imageOpenDetails") }}</router-link>
            <DkButton variant="secondary" @click="emit('close')">{{ $t("Close") }}</DkButton>
        </template>
        <DkSkeleton v-if="loading" :rows="5" />
        <DkErrorState v-else-if="error" :message="error" retry @retry="load" />
        <p v-else-if="!scan" class="scan-dialog__empty">{{ $t("scanNotScanned") }}</p>
        <template v-else>
            <div class="scan-dialog__summary">
                <VulnBadges :counts="scan.counts" />
                <span class="scan-dialog__meta">
                    {{ $t("scanScannedAgo", [ ago(scan.scannedAt) ]) }}
                    <template v-if="scan.trivyVersion"> · Trivy {{ scan.trivyVersion }}</template>
                    · {{ $t("scanFixableCount", [ scan.fixable ]) }}
                </span>
                <SbomMenu :endpoint="endpoint" :image-id="imageId" />
                <DkButton size="sm" variant="outline-neutral" icon="rotate" class="scan-dialog__rescan" :loading="rescanning" @click="emit('rescan')">{{ $t("scanAgain") }}</DkButton>
            </div>

            <PageTabs v-model="tab" :tabs="tabs" id-prefix="scan-dialog" :aria-label="$t('scanDialogSections')" class="scan-dialog__tabs" />

            <div v-if="tab === 'packages'" id="scan-dialog-panel-packages" role="tabpanel" aria-labelledby="scan-dialog-tab-packages">
                <ScanPackages :endpoint="endpoint" :image-id="imageId" :count="scan.packages" :scanned-at="scan.scannedAt" />
            </div>
            <div v-else id="scan-dialog-panel-vulns" role="tabpanel" aria-labelledby="scan-dialog-tab-vulns">
                <ScanFindings :scan="scan" />
            </div>
        </template>
    </DkModal>
</template>

<script setup lang="ts">
/**
 * An image's latest scan in a dialog: findings and packages, SBOM download,
 * scan again, and a link to the image's page.
 */
import DkSkeleton from "../ui/DkSkeleton.vue";
import DkErrorState from "../ui/DkErrorState.vue";
import { computed, getCurrentInstance, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import DkModal from "../ui/DkModal.vue";
import DkButton from "../ui/DkButton.vue";
import PageTabs from "../PageTabs.vue";
import VulnBadges from "./VulnBadges.vue";
import ScanFindings from "./ScanFindings.vue";
import ScanPackages from "./ScanPackages.vue";
import SbomMenu from "./SbomMenu.vue";
import type { ImageScan } from "./scans";
import { ago } from "../volumes/volumes";
import { imageLink } from "../images/images";

const props = defineProps<{
    endpoint: string;
    imageId: string;
    /** Name to show */
    name: string;
    /** A new scan is running; reload when it ends */
    rescanning?: boolean;
}>();

const emit = defineEmits<{
    (e: "close"): void;
    (e: "rescan"): void;
}>();

const { t } = useI18n();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const scan = ref<ImageScan | null>(null);
const loading = ref(true);
const error = ref("");

const tab = ref("vulns");
const tabs = computed(() => [
    {
        value: "vulns",
        label: `${t("vulnerabilities")} (${scan.value?.findings.length ?? 0})`,
    },
    {
        value: "packages",
        label: `${t("sbomPackages")} (${scan.value?.packages ?? 0})`,
    },
]);

/** Load the stored scan */
function load() {
    root.emitAgent(props.endpoint, "imageScan", props.imageId, (res: { ok: boolean; msg?: string; scan?: ImageScan | null }) => {
        loading.value = false;
        if (res.ok) {
            scan.value = res.scan ?? null;
            error.value = "";
        } else {
            error.value = res.msg ? t(res.msg) : t("loadFailed");
        }
    });
}
load();
watch(() => props.rescanning, (now, before) => {
    if (before && !now) {
        load();
    }
});
</script>

<style scoped lang="scss">
.scan-dialog__empty {
    margin: 0;
    padding: var(--dk-space-3) 0;
    color: var(--dk-color-text-muted);
}

.scan-dialog__summary {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-2) var(--dk-space-3);
    margin-bottom: var(--dk-space-3);
}

.scan-dialog__meta {
    flex: 1 1 auto;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
}

.scan-dialog__tabs {
    margin-bottom: var(--dk-space-3);
}

.scan-dialog__details {
    margin-right: auto;
}
</style>

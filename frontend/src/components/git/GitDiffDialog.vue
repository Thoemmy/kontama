<template>
    <DkModal :model-value="true" :title="$t('gitChangesTitle')" size="lg" hide-footer @update:model-value="!$event && emit('close')">
        <p class="git-diff__intro">{{ $t("gitChangesIntro") }}</p>
        <DkSkeleton v-if="loading" variant="lines" :rows="6" />
        <DkErrorState v-else-if="error" :message="error" />
        <p v-else-if="files.length === 0" class="git-diff__empty">{{ $t("gitNoChanges") }}</p>
        <template v-else>
            <ul v-if="binaries.length > 0" class="git-diff__binaries">
                <li v-for="file in binaries" :key="file.path"><code>{{ file.path }}</code> · {{ $t("binaryFileChanged") }}</li>
            </ul>
            <DiffFiles :files="texts" />
        </template>
    </DkModal>
</template>

<script setup lang="ts">
/**
 * What a sync would change: each file as on the host (before) against Git (after)
 */
import DkSkeleton from "../ui/DkSkeleton.vue";
import DkErrorState from "../ui/DkErrorState.vue";
import { computed, getCurrentInstance, ref } from "vue";
import { useI18n } from "vue-i18n";
import DkModal from "../ui/DkModal.vue";
import DiffFiles from "../stack/DiffFiles.vue";
import type { GitFileDiff } from "./git";

const props = defineProps<{
    endpoint: string;
    stackName: string;
}>();

const emit = defineEmits<{
    (e: "close"): void;
}>();

const { t } = useI18n();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const files = ref<GitFileDiff[]>([]);
const loading = ref(true);
const error = ref("");

root.emitAgent(props.endpoint, "gitStackDiff", props.stackName, (res: { ok: boolean; msg?: string; files?: GitFileDiff[] }) => {
    loading.value = false;
    if (res.ok) {
        files.value = res.files ?? [];
    } else {
        error.value = res.msg ?? t("loadFailed");
    }
});

const binaries = computed(() => files.value.filter(file => file.binary));
const texts = computed(() => files.value.filter(file => !file.binary).map(file => ({
    name: file.git === null ? `${file.path} (${t("deletedInGit")})` : file.local === null ? `${file.path} (${t("newInGit")})` : file.path,
    before: file.local ?? "",
    after: file.git ?? "",
})));
</script>

<style scoped lang="scss">
.git-diff__intro {
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);
}

.git-diff__empty {
    margin: var(--dk-space-4) 0;
    color: var(--dk-color-text-muted);
    text-align: center;
}

.git-diff__binaries {
    font-size: var(--dk-font-size-sm);
}
</style>

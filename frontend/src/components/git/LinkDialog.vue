<template>
    <DkModal :model-value="true" :title="$t('linkToGit')" :busy="busy" keep-open-on-ok :ok-title="$t('linkToGit')" :cancel-title="$t('cancel')" @ok="submit" @update:model-value="!$event && emit('close')">
        <p class="link__intro">{{ $t("linkToGitIntro") }}</p>

        <DkSkeleton v-if="loading" variant="lines" :rows="3" />
        <p v-else-if="repos.length === 0" class="link__muted">
            {{ $t("noRepositoriesYet") }}
            <router-link :to="gitPage" @click="emit('close')">{{ $t("gitRepositories") }}</router-link>
        </p>
        <form v-else class="link__form" @submit.prevent="submit">
            <div>
                <label for="link-repo" class="form-label">{{ $t("repository") }}</label>
                <select id="link-repo" v-model="repoId" class="form-select">
                    <option v-for="repo in repos" :key="repo.id" :value="repo.id">{{ repoName(repo.url) }} ({{ repo.branch }})</option>
                </select>
            </div>
            <div>
                <label for="link-folder" class="form-label">{{ $t("folder") }}</label>
                <select id="link-folder" v-model="folder" class="form-select" :disabled="folders.length === 0">
                    <option v-for="item in folders" :key="item.path" :value="item.path" :disabled="!!item.linkedAs && item.linkedAs !== stackName">
                        {{ item.path || "/" }}{{ item.linkedAs && item.linkedAs !== stackName ? ` — ${$t("alreadyLinkedAs", [ item.linkedAs ])}` : "" }}
                    </option>
                </select>
                <p v-if="scanError" class="link__error">{{ scanError }}</p>
                <p v-else-if="!scanning && folders.length === 0" class="link__muted">{{ $t("noComposeFolders") }}</p>
            </div>
            <p class="link__muted mb-0">{{ $t("linkToGitNote") }}</p>
            <p v-if="error" class="link__error" role="alert">{{ error }}</p>
        </form>
    </DkModal>
</template>

<script setup lang="ts">
/**
 * Link an existing stack to a folder of a repository. Nothing is written
 * until the first sync; the stack page then shows what differs.
 */
import DkSkeleton from "../ui/DkSkeleton.vue";
import { computed, getCurrentInstance, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import DkModal from "../ui/DkModal.vue";
import { repoName } from "./git";
import type { GitFolder, GitRepo } from "./git";

const props = defineProps<{
    endpoint: string;
    stackName: string;
}>();

const emit = defineEmits<{
    (e: "close"): void;
    (e: "linked"): void;
}>();

const { t } = useI18n();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const repos = ref<GitRepo[]>([]);
const loading = ref(true);
const repoId = ref<number | null>(null);
const folders = ref<GitFolder[]>([]);
const folder = ref<string | null>(null);
const scanning = ref(false);
const scanError = ref("");
const busy = ref(false);
const error = ref("");

const gitPage = computed(() => props.endpoint ? { path: "/settings/git",
    query: { host: props.endpoint } } : "/settings/git");

root.emitAgent(props.endpoint, "gitRepoList", (res: { ok: boolean; repos?: GitRepo[] }) => {
    loading.value = false;
    repos.value = (res.repos ?? []).filter(repo => repo.headCommit);
    repoId.value = repos.value[0]?.id ?? null;
});

// Folders of the chosen repository; a folder named like the stack first
watch(repoId, (id) => {
    folders.value = [];
    folder.value = null;
    scanError.value = "";
    if (id === null) {
        return;
    }
    scanning.value = true;
    root.emitAgent(props.endpoint, "gitScanRepo", id, (res: { ok: boolean; msg?: string; folders?: GitFolder[] }) => {
        scanning.value = false;
        if (!res.ok) {
            scanError.value = res.msg ?? t("loadFailed");
            return;
        }
        folders.value = res.folders ?? [];
        const usable = folders.value.filter(item => !item.linkedAs || item.linkedAs === props.stackName);
        folder.value = (usable.find(item => item.name === props.stackName) ?? usable[0])?.path ?? null;
    });
});

/** Link */
function submit() {
    if (busy.value || repoId.value === null || folder.value === null) {
        return;
    }
    busy.value = true;
    error.value = "";
    root.emitAgent(props.endpoint, "gitLinkStack", props.stackName, repoId.value, folder.value, (res: { ok: boolean; msg?: string; msgi18n?: boolean }) => {
        busy.value = false;
        if (res.ok) {
            root.toastRes(res);
            emit("linked");
            emit("close");
        } else {
            error.value = res.msg ? (res.msgi18n ? t(res.msg) : res.msg) : t("loadFailed");
        }
    });
}
</script>

<style scoped lang="scss">
.link__intro,
.link__muted {
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);
}

.link__form {
    display: flex;
    flex-direction: column;
    gap: var(--dk-space-3);
}

.link__error {
    margin: var(--dk-space-1) 0 0;
    color: var(--dk-color-status-exited);
    font-size: var(--dk-font-size-sm);
}
</style>

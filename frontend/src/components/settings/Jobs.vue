<template>
    <div class="jobs-page">
        <HostPicker />

        <SettingsCard :title="$t('scheduledJobs')" :description="$t('scheduledJobsDesc')" flush>
            <template #actions>
                <DkButton id="job-add" size="sm" variant="primary" icon="plus" @click="dialog = { job: undefined }">{{ $t("jobAdd") }}</DkButton>
            </template>
            <DkSkeleton v-if="!loaded" :rows="3" />
            <DkErrorState v-else-if="error" :message="error" retry @retry="load" />
            <DkEmptyState v-else-if="jobs.length === 0" compact class="jobs__empty" :title="$t('jobsEmptyTitle')" :text="$t('jobsEmptyText')" />
            <ul v-else class="jobs">
                <li v-for="job in jobs" :key="job.id" class="jobs__item job-row" :class="{ 'jobs__item--off': !job.enabled }" :data-job="job.id">
                    <font-awesome-icon :icon="KIND_ICONS[job.kind]" fixed-width class="jobs__icon" aria-hidden="true" />
                    <span class="jobs__text">
                        <span :id="`job-title-${job.id}`" class="jobs__title">{{ title(job) }}</span>
                        <span class="jobs__meta">
                            <span class="job-schedule">{{ schedule(job) }}</span>
                            <template v-if="job.enabled && job.nextRunAt"> · <span class="job-next">{{ $t("jobNext", [ when(job.nextRunAt) ]) }}</span></template>
                        </span>
                        <span v-if="job.running" class="jobs__last jobs__last--running job-last" role="status">
                            <font-awesome-icon icon="spinner" spin aria-hidden="true" /> {{ $t("jobRunning") }}
                        </span>
                        <span v-else-if="job.lastResult" class="jobs__last job-last" :class="`jobs__last--${job.lastResult}`">
                            <font-awesome-icon :icon="RESULT_ICONS[job.lastResult]" aria-hidden="true" />
                            {{ $t(`jobResult_${job.lastResult}`, [ when(job.lastRunAt) ]) }}<template v-if="summary(job)">: {{ summary(job) }}</template>
                        </span>
                    </span>
                    <DkSwitch class="job-enabled" :model-value="job.enabled" :labelledby="`job-title-${job.id}`" @update:model-value="setEnabled(job, $event)" />
                    <DkButton size="sm" variant="outline-neutral" icon="play" class="job-run" :disabled="job.running" :aria-label="$t('jobRunNowFor', [ title(job) ])" @click="runNow(job)">{{ $t("jobRunNow") }}</DkButton>
                    <DkMenu size="sm" variant="outline-neutral" icon="ellipsis" align="end" :aria-label="$t('jobActionsFor', [ title(job) ])" class="job-menu">
                        <DkMenuItem icon="pen" @click="dialog = { job }">{{ $t("Edit") }}</DkMenuItem>
                        <DkMenuItem icon="trash" danger @click="deleteTarget = job">{{ $t("jobDelete") }}</DkMenuItem>
                    </DkMenu>
                </li>
            </ul>
        </SettingsCard>

        <SettingsCard :title="$t('pinnedImages')" :description="$t('pinnedImagesDesc')" flush>
            <ul class="jobs">
                <li v-for="pin in pins" :key="pin.repo" class="jobs__item pin-row" :data-repo="pin.repo">
                    <font-awesome-icon icon="thumbtack" fixed-width class="jobs__icon" aria-hidden="true" />
                    <span class="jobs__text">
                        <span class="jobs__repo">{{ pin.repo }}</span>
                        <span v-if="pin.core" class="jobs__meta">{{ $t("pinCore") }}</span>
                    </span>
                    <DkButton v-if="!pin.core" size="sm" variant="outline-neutral" icon="times" class="pin-remove" :aria-label="$t('pinRemoveFor', [ pin.repo ])" @click="setPin(pin.repo, false)">{{ $t("pinRemove") }}</DkButton>
                </li>
            </ul>
            <form class="jobs__pin-form" @submit.prevent="addPin">
                <label for="pin-repo" class="visually-hidden">{{ $t("pinAddLabel") }}</label>
                <input id="pin-repo" v-model="newPin" type="text" class="form-control form-control-sm" list="pin-repos" :placeholder="$t('pinAddPlaceholder')" autocomplete="off" spellcheck="false">
                <datalist id="pin-repos">
                    <option v-for="repo in unpinnedRepos" :key="repo" :value="repo" />
                </datalist>
                <DkButton id="pin-add" type="submit" size="sm" variant="outline-neutral" icon="thumbtack" :disabled="!newPin.trim()">{{ $t("pinAdd") }}</DkButton>
            </form>
        </SettingsCard>

        <JobDialog v-if="dialog" :endpoint="endpoint" :job="dialog.job" :stacks="stacks" :git-stacks="gitStacks" :volumes="volumes" :time-zone="timeZone" @close="dialog = null" @saved="onSaved" />

        <DkDangerDialog :model-value="deleteTarget !== null" :title="$t('jobDelete')" :ok-title="$t('jobDelete')" :impact="[ $t('jobDeleteConfirm', [ deleteTarget ? title(deleteTarget) : '' ]) ]" @ok="remove($event)" @update:model-value="!$event && (deleteTarget = null)" />
    </div>
</template>

<script setup lang="ts">
/**
 * Settings → Scheduled jobs: backups of stacks and volumes, cleaning up
 * unused images and updating stacks, daily or weekly, per host (?host=).
 * Also the images the cleanup never removes.
 */
import DkSkeleton from "../ui/DkSkeleton.vue";
import DkEmptyState from "../ui/DkEmptyState.vue";
import DkErrorState from "../ui/DkErrorState.vue";
import { computed, getCurrentInstance, onBeforeUnmount, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useI18n } from "vue-i18n";
import HostPicker, { hostFromRoute } from "../HostPicker.vue";
import DkButton from "../ui/DkButton.vue";
import DkMenu from "../ui/DkMenu.vue";
import DkMenuItem from "../ui/DkMenuItem.vue";
import DkDangerDialog from "../ui/DkDangerDialog.vue";
import { reasonArgs } from "../ui/dangerReason";
import DkSwitch from "../ui/DkSwitch.vue";
import SettingsCard from "./SettingsCard.vue";
import JobDialog from "./JobDialog.vue";
import type { ImagePin, Job, JobKind } from "./jobs";
import { formatBytes } from "../stack/stackDetails";

const KIND_ICONS: Record<JobKind, string> = {
    backup: "box-archive",
    image_cleanup: "broom",
    stack_update: "cloud-arrow-down",
};
const RESULT_ICONS = {
    ok: "check",
    warning: "triangle-exclamation",
    skipped: "circle-info",
    failed: "triangle-exclamation",
    blocked: "lock",
};

const { t, locale } = useI18n();
const route = useRoute();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const endpoint = computed(() => hostFromRoute(route.query.host));
const jobs = ref<Job[]>([]);
const pins = ref<ImagePin[]>([]);
const timeZone = ref("");
const loaded = ref(false);
const error = ref("");
const dialog = ref<{ job?: Job } | null>(null);
const deleteTarget = ref<Job | null>(null);
const volumes = ref<string[]>([]);
const imageRepos = ref<string[]>([]);
const newPin = ref("");
let timer: ReturnType<typeof setTimeout> | undefined;

/** Stacks of the picked host that Kontama manages */
const hostStacks = computed(() => Object.values(root.completeStackList as Record<string, { name: string; endpoint?: string; isManagedByKontama?: boolean; git?: unknown }>)
    .filter(stack => (stack.endpoint ?? "") === endpoint.value && stack.isManagedByKontama));
const stacks = computed(() => hostStacks.value.map(stack => stack.name).sort());
const gitStacks = computed(() => hostStacks.value.filter(stack => stack.git).map(stack => stack.name));
const unpinnedRepos = computed(() => imageRepos.value.filter(repo => !pins.value.some(pin => pin.repo === repo)));

/** Load the jobs; again every few seconds while one runs */
function load() {
    clearTimeout(timer);
    const key = endpoint.value;
    root.emitAgent(key, "listJobs", (res: { ok: boolean; msg?: string; jobs?: Job[]; timeZone?: string }) => {
        if (key !== endpoint.value) {
            return;
        }
        loaded.value = true;
        if (res.ok) {
            jobs.value = res.jobs ?? [];
            timeZone.value = res.timeZone ?? "";
            error.value = "";
            if (jobs.value.some(job => job.running)) {
                timer = setTimeout(load, 2000);
            }
        } else {
            error.value = res.msg ? t(res.msg) : t("loadFailed");
        }
    });
}

/** Pins, volumes and image repositories for the dialog and the pin field */
function loadExtras() {
    const key = endpoint.value;
    root.emitAgent(key, "imagePins", (res: { ok: boolean; pins?: ImagePin[] }) => {
        if (key === endpoint.value && res.ok) {
            pins.value = res.pins ?? [];
        }
    });
    root.emitAgent(key, "volumeList", (res: { ok: boolean; volumes?: { name: string }[] }) => {
        if (key === endpoint.value && res.ok) {
            volumes.value = (res.volumes ?? []).map(volume => volume.name).sort();
        }
    });
    root.emitAgent(key, "imageList", (res: { ok: boolean; images?: { repository: string }[] }) => {
        if (key === endpoint.value && res.ok) {
            imageRepos.value = [ ...new Set((res.images ?? []).map(image => image.repository).filter(Boolean)) ].sort();
        }
    });
}

watch(endpoint, () => {
    loaded.value = false;
    jobs.value = [];
    pins.value = [];
    load();
    loadExtras();
}, { immediate: true });
onBeforeUnmount(() => clearTimeout(timer));

/**
 * A job in a few words
 * @param job Job
 * @returns e.g. "Back up stack nextcloud"
 */
function title(job: Job): string {
    if (job.kind === "image_cleanup") {
        return t("jobTitle_image_cleanup", [ job.olderThanDays ]);
    }
    if (job.kind === "stack_update") {
        return t("jobTitle_stack_update", [ job.target ]);
    }
    return t(job.targetType === "volume" ? "jobTitle_backup_volume" : "jobTitle_backup_stack", [ job.target ]);
}

/**
 * When it runs
 * @param job Job
 * @returns e.g. "Daily at 03:00" or "Every Sunday at 04:30, keeps 7"
 */
function schedule(job: Job): string {
    const text = job.frequency === "weekly"
        ? t("jobEveryWeekday", [ new Date(2026, 0, 4 + job.weekday).toLocaleDateString(locale.value, { weekday: "long" }), job.time ])
        : t("jobEveryDay", [ job.time ]);
    if (job.kind === "backup") {
        return `${text}, ${t("jobKeeps", [ job.keep ])}`;
    }
    if (job.kind === "stack_update" && job.backup) {
        return `${text}, ${t("jobWithBackup")}`;
    }
    return text;
}

/**
 * What the last run did, in words
 * @param job Job
 * @returns e.g. "2 volumes backed up, 1.2 GB, 1 old removed"
 */
function summary(job: Job): string {
    const sum = job.lastSummary;
    if (!sum) {
        return "";
    }
    const parts: string[] = [];
    if (sum.key === "backup" || sum.key === "cleanup") {
        parts.push(t(`jobSum_${sum.key}`, { n: sum.n ?? 0,
            size: formatBytes(sum.bytes ?? 0) }, sum.n ?? 0));
        if (sum.dropped) {
            parts.push(t("jobSumDropped", { dropped: sum.dropped }));
        }
        if (sum.keptOld?.length) {
            parts.push(t("jobSumKeptOld", { volumes: sum.keptOld.join(", ") }));
        }
    } else if (sum.key === "updated") {
        parts.push(t("jobSum_updated", { images: (sum.images ?? []).join(", ") }));
    } else if (sum.key === "blocked") {
        parts.push(t("jobSum_blocked", { n: sum.n ?? 0 }, sum.n ?? 0));
    } else if (sum.key) {
        parts.push(t(`jobSum_${sum.key}`));
    }
    if (sum.text) {
        parts.push(sum.text);
    }
    return parts.join(", ");
}

/**
 * A moment in the user's language
 * @param iso ISO time
 * @returns e.g. "Mon, 03:00"
 */
function when(iso: string | null): string {
    if (!iso) {
        return "";
    }
    return new Date(iso).toLocaleString(locale.value, { weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit" });
}

/**
 * Put a changed job in the list
 * @param job Job
 */
function replace(job: Job) {
    const index = jobs.value.findIndex(item => item.id === job.id);
    if (index >= 0) {
        jobs.value[index] = job;
    } else {
        jobs.value.push(job);
    }
}

/**
 * After the dialog saved
 * @param job Job
 */
function onSaved(job: Job) {
    dialog.value = null;
    replace(job);
    root.toastSuccess(t("jobSaved"));
}

/**
 * Turn a job on or off
 * @param job Job
 * @param enabled On or off
 */
function setEnabled(job: Job, enabled: boolean) {
    root.emitAgent(endpoint.value, "setJobEnabled", job.id, enabled, (res: { ok: boolean; job?: Job; msg?: string }) => {
        if (res.ok && res.job) {
            replace(res.job);
        } else {
            root.toastRes(res);
        }
    });
}

/**
 * Run a job now
 * @param job Job
 */
function runNow(job: Job) {
    root.emitAgent(endpoint.value, "runJob", job.id, (res: { ok: boolean; job?: Job; msg?: string }) => {
        if (res.ok && res.job) {
            replace(res.job);
            clearTimeout(timer);
            timer = setTimeout(load, 1000);
        } else {
            root.toastRes(res);
        }
    });
}

/**
 * Delete the job asked for
 * @param reason Optional reason for the audit log
 */
function remove(reason?: string) {
    const job = deleteTarget.value;
    deleteTarget.value = null;
    if (!job) {
        return;
    }
    root.emitAgent(endpoint.value, "deleteJob", job.id, ...reasonArgs(reason), (res: { ok: boolean; msg?: string }) => {
        if (res.ok) {
            jobs.value = jobs.value.filter(item => item.id !== job.id);
        } else {
            root.toastRes(res);
        }
    });
}

/**
 * Pin or unpin a repository
 * @param repo Repository or image reference
 * @param pinned Pin or unpin
 */
function setPin(repo: string, pinned: boolean) {
    root.emitAgent(endpoint.value, "setImagePin", repo, pinned, (res: { ok: boolean; pins?: ImagePin[]; msg?: string }) => {
        if (res.ok) {
            pins.value = res.pins ?? [];
            if (pinned) {
                newPin.value = "";
            }
        } else {
            root.toastRes(res);
        }
    });
}

/** Pin what the field says */
function addPin() {
    if (newPin.value.trim()) {
        setPin(newPin.value.trim(), true);
    }
}
</script>

<style scoped lang="scss">
.jobs-page {
    display: flex;
    flex-direction: column;
    gap: var(--dk-space-4);
}

.jobs {
    margin: 0;
    padding: 0;
    list-style: none;
}

.jobs__empty {
    margin: 0;
    padding: var(--dk-space-4);
    color: var(--dk-color-text-muted);
}

.jobs__item {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-2) var(--dk-space-3);
    padding: var(--dk-space-3) var(--dk-space-4);

    & + & {
        border-top: 1px solid var(--dk-color-border);
    }
}

.jobs__item--off .jobs__text {
    opacity: 0.6;
}

.jobs__icon {
    color: var(--dk-color-text-muted);
}

.jobs__text {
    display: flex;
    flex: 1 1 16rem;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.jobs__title {
    color: var(--dk-color-text-strong);
    font-weight: 600;
}

.jobs__repo {
    color: var(--dk-color-text-strong);
    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-sm);
    font-weight: 600;
}

.jobs__meta,
.jobs__last {
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    overflow-wrap: anywhere;
}

.jobs__last--ok {
    color: var(--dk-color-status-active);
}

.jobs__last--warning {
    color: var(--dk-color-status-warning);
}

.jobs__last--failed,
.jobs__last--blocked {
    color: var(--dk-color-status-exited);
}

.jobs__pin-form {
    display: flex;
    gap: var(--dk-space-2);
    padding: var(--dk-space-3) var(--dk-space-4);
    border-top: 1px solid var(--dk-color-border);

    input {
        flex: 1 1 auto;
        max-width: 24rem;
        font-family: var(--dk-font-mono);
    }
}
</style>

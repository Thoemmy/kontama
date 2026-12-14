<template>
    <section class="dk-panel volume-backups__panel" :aria-label="$t('backupsOf', [ volume.name ])">
        <div class="volume-backups__head">
            <p class="volume-backups__where">{{ $t("backupsStoredIn") }} <code>data/backups/volumes/{{ volume.name }}/</code></p>
            <div class="volume-backups__buttons">
                <input ref="fileInput" type="file" accept=".gz,.tgz,application/gzip" class="visually-hidden" tabindex="-1" aria-hidden="true" @change="upload">
                <DkButton needs="editor" size="sm" variant="outline-neutral" icon="upload" :disabled="!!working" @click="fileInput?.click()">{{ $t("uploadBackup") }}</DkButton>
                <DkButton needs="editor" size="sm" variant="primary" icon="box-archive" :loading="working === 'backup'" :disabled="!!working" @click="backup">{{ $t("backUpNow") }}</DkButton>
            </div>
        </div>

        <div v-if="uploading" class="volume-backups__upload" role="status">
            <div class="volume-backups__upload-text">
                <span>{{ $t("uploadingFile", [ uploading.name ]) }}</span>
                <span>{{ uploading.percent }}%</span>
            </div>
            <div class="volume-backups__bar"><span :style="{ width: uploading.percent + '%' }" /></div>
        </div>

        <p v-if="inUse" class="volume-backups__warn">
            <font-awesome-icon icon="circle-info" aria-hidden="true" />
            {{ $t("restoreNeedsStop", [ runningUsers ]) }}
        </p>

        <DkSkeleton v-if="loading" :rows="3" />
        <p v-else-if="backups.length === 0" class="volume-backups__empty">{{ $t("noBackupsYet") }}</p>
        <ul v-else class="volume-backups">
            <li v-for="item in backups" :key="item.id" class="volume-backup">
                <div class="volume-backup__main">
                    <span class="volume-backup__time" :title="item.createdAt">{{ localDateTime(item.createdAt) }}</span>
                    <span class="volume-backup__meta">
                        {{ $t("timeAgo", [ ago(item.createdAt) ]) }} · {{ formatBytes(item.sizeBytes) }}
                        <span class="volume-backup__reason" :class="`volume-backup__reason--${item.reason}`">{{ $t(`backupReason_${item.reason}`) }}</span>
                    </span>
                    <span v-if="item.fileName" class="volume-backup__file">{{ item.fileName }}</span>
                </div>
                <div class="volume-backup__actions">
                    <template v-if="confirming === item.id">
                        <span class="volume-backup__confirm">{{ $t("restoreConfirm") }}</span>
                        <DkButton size="sm" variant="danger" :loading="working === 'restore'" :disabled="!!working && working !== 'restore'" @click="restore(item)">{{ $t("restore") }}</DkButton>
                        <DkButton size="sm" variant="secondary" :disabled="!!working" @click="confirming = ''">{{ $t("cancel") }}</DkButton>
                    </template>
                    <template v-else>
                        <DkButton size="sm" variant="outline-neutral" icon="download" :loading="working === `download-${item.id}`" :disabled="!!working" :title="$t('downloadBackup')" :aria-label="$t('downloadBackup')" @click="download(item)" />
                        <DkButton v-if="$root.can('editor')" size="sm" variant="outline-neutral" icon="rotate-left" :disabled="!!working || inUse" :title="inUse ? $t('restoreNeedsStop', [ runningUsers ]) : undefined" @click="confirming = item.id">{{ $t("restore") }}</DkButton>
                        <DkButton v-if="$root.can('editor')" size="sm" variant="outline-neutral" icon="trash" :disabled="!!working" :title="$t('deleteBackup')" :aria-label="$t('deleteBackup')" @click="removeTarget = item" />
                    </template>
                </div>
            </li>
        </ul>

        <DkDangerDialog
            :model-value="!!removeTarget"
            :title="$t('deleteBackup')"
            :ok-title="$t('delete')"
            :impact="removeTarget ? backupDeleteImpact(removeTarget) : []"
            @update:model-value="removeTarget = $event ? removeTarget : null"
            @ok="removeTarget && remove(removeTarget, $event)"
        />
    </section>
</template>

<script setup lang="ts">
/**
 * One volume's backups: back up now, restore one (when no running
 * container mounts the volume; a safety backup is made first), delete one
 */
import DkSkeleton from "../ui/DkSkeleton.vue";
import { computed, getCurrentInstance, ref } from "vue";
import { useI18n } from "vue-i18n";
import DkButton from "../ui/DkButton.vue";
import DkDangerDialog from "../ui/DkDangerDialog.vue";
import { reasonArgs } from "../ui/dangerReason";
import { backupDeleteImpact } from "./backupImpact";
import { ago, backupTransferURL } from "./volumes";
import type { VolumeBackup, VolumeInfo } from "./volumes";
import { formatBytes, localDateTime } from "../stack/stackDetails";

const props = defineProps<{
    volume: VolumeInfo;
    endpoint: string;
}>();

const emit = defineEmits<{
    /** Backups or the volume's content changed */
    (e: "changed"): void;
}>();

const { t } = useI18n();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const backups = ref<VolumeBackup[]>([]);
const loading = ref(true);
const working = ref("");
/** The backup the delete dialog asks about */
const removeTarget = ref<VolumeBackup | null>(null);
const confirming = ref("");
const fileInput = ref<HTMLInputElement | null>(null);
const uploading = ref<{ name: string; percent: number } | null>(null);

/**
 * Download a backup: the agent gives a ticket, the browser fetches the file with it
 * @param item Backup
 */
function download(item: VolumeBackup) {
    working.value = `download-${item.id}`;
    root.emitAgent(props.endpoint, "volumeBackupDownload", props.volume.name, item.id, (res: { ok: boolean; msg?: string; ticket?: string }) => {
        working.value = "";
        if (!res.ok || !res.ticket) {
            root.toastRes(res);
            return;
        }
        const link = document.createElement("a");
        link.href = backupTransferURL("download", res.ticket, props.endpoint);
        link.download = `${props.volume.name}-${item.id}.tar.gz`;
        document.body.appendChild(link);
        link.click();
        link.remove();
    });
}

/** Upload the chosen .tar.gz as a backup of this volume */
function upload() {
    const file = fileInput.value?.files?.[0];
    if (fileInput.value) {
        fileInput.value.value = "";
    }
    if (!file) {
        return;
    }
    working.value = "upload";
    root.emitAgent(props.endpoint, "volumeBackupUpload", props.volume.name, (res: { ok: boolean; msg?: string; ticket?: string }) => {
        if (!res.ok || !res.ticket) {
            working.value = "";
            root.toastRes(res);
            return;
        }
        // XHR, not fetch: it reports upload progress
        const xhr = new XMLHttpRequest();
        uploading.value = { name: file.name,
            percent: 0 };
        xhr.upload.onprogress = (event) => {
            if (event.lengthComputable && uploading.value) {
                uploading.value.percent = Math.floor(event.loaded / event.total * 100);
            }
        };
        const done = (ok: boolean, msg: string) => {
            working.value = "";
            uploading.value = null;
            if (ok) {
                root.toastSuccess(msg);
                load();
                emit("changed");
            } else {
                root.toastError(msg);
            }
        };
        xhr.onload = () => {
            let body: { ok?: boolean; msg?: string } = {};
            try {
                body = JSON.parse(xhr.responseText);
            } catch (e) {
                // Not JSON: an error page
            }
            if (xhr.status === 200 && body.ok) {
                done(true, t("uploadedBackup", [ file.name, props.volume.name ]));
            } else {
                done(false, body.msg ?? t("uploadFailed"));
            }
        };
        xhr.onerror = () => done(false, t("uploadFailed"));
        xhr.open("PUT", backupTransferURL("upload", res.ticket, props.endpoint, file.name));
        xhr.setRequestHeader("Content-Type", "application/octet-stream");
        xhr.send(file);
    });
}

const running = computed(() => props.volume.users.filter(user => user.running));
const inUse = computed(() => running.value.length > 0);
const runningUsers = computed(() => [ ...new Set(running.value.map(user => user.project || user.container)) ].join(", "));

/** Load the list */
function load() {
    root.emitAgent(props.endpoint, "volumeBackups", props.volume.name, (res: { ok: boolean; msg?: string; backups?: VolumeBackup[] }) => {
        loading.value = false;
        if (res.ok) {
            backups.value = res.backups ?? [];
        } else {
            root.toastRes(res);
        }
    });
}
load();

/** Back up now */
function backup() {
    working.value = "backup";
    root.emitAgent(props.endpoint, "backupVolume", props.volume.name, (res: { ok: boolean; msg?: string; backup?: VolumeBackup }) => {
        working.value = "";
        if (res.ok) {
            root.toastSuccess(t("backedUpVolume", [ props.volume.name, formatBytes(res.backup?.sizeBytes ?? 0) ]));
            load();
            emit("changed");
        } else {
            root.toastRes(res);
        }
    });
}

/**
 * Restore a backup
 * @param item Backup
 */
function restore(item: VolumeBackup) {
    working.value = "restore";
    root.emitAgent(props.endpoint, "restoreVolume", props.volume.name, item.id, (res: { ok: boolean; msg?: string }) => {
        working.value = "";
        confirming.value = "";
        if (res.ok) {
            root.toastSuccess(t("restoredVolume", [ props.volume.name, localDateTime(item.createdAt) ]));
        } else {
            root.toastRes(res);
        }
        if (res.ok) {
            load();
            emit("changed");
        }
    });
}

/**
 * Delete a backup (after the dialog)
 * @param item Backup
 * @param reason Why, optional: into the audit log
 */
function remove(item: VolumeBackup, reason?: string) {
    removeTarget.value = null;
    working.value = "delete";
    root.emitAgent(props.endpoint, "deleteVolumeBackup", props.volume.name, item.id, ...reasonArgs(reason), (res: { ok: boolean; msg?: string }) => {
        working.value = "";
        if (res.ok) {
            backups.value = backups.value.filter(other => other.id !== item.id);
            emit("changed");
        } else {
            root.toastRes(res);
        }
    });
}
</script>

<style scoped lang="scss">
.volume-backups__panel {
    padding: var(--dk-space-4);
}

.volume-backups__head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--dk-space-2) var(--dk-space-3);
    margin-bottom: var(--dk-space-3);
}

.volume-backups__buttons {
    display: flex;
    gap: var(--dk-space-2);
}

.volume-backups__upload {
    margin-bottom: var(--dk-space-3);
    font-size: var(--dk-font-size-sm);
}

.volume-backups__upload-text {
    display: flex;
    justify-content: space-between;
    gap: var(--dk-space-2);
    margin-bottom: 4px;
    overflow-wrap: anywhere;
}

.volume-backups__bar {
    height: 4px;
    overflow: hidden;
    border-radius: 2px;
    background: var(--dk-color-hover);

    span {
        display: block;
        height: 100%;
        background: var(--dk-color-meter);
        transition: width 0.2s;
    }
}

.volume-backup__file {
    color: var(--dk-color-text-muted);
    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-xs);
    overflow-wrap: anywhere;
}

.volume-backups__where {
    margin: 0;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);

    code {
        word-break: break-all;
    }
}

.volume-backups__warn {
    padding: var(--dk-space-2) var(--dk-space-3);
    border-radius: var(--dk-radius-sm);
    background: var(--dk-color-hover);
    font-size: var(--dk-font-size-sm);
}

.volume-backups__empty {
    margin: var(--dk-space-4) 0;
    color: var(--dk-color-text-muted);
    text-align: center;
}

.volume-backups {
    margin: 0;
    padding: 0;
    list-style: none;
}

.volume-backup {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--dk-space-2) var(--dk-space-3);
    padding: var(--dk-space-3) 0;
    border-top: 1px solid var(--dk-color-border);
}

.volume-backup__main {
    display: flex;
    flex-direction: column;
    min-width: 0;
}

.volume-backup__time {
    color: var(--dk-color-text-strong);
    font-weight: 500;
}

.volume-backup__meta {
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
}

.volume-backup__reason {
    margin-left: var(--dk-space-1);
    padding: 0 6px;
    border-radius: var(--dk-radius-pill);
    background: var(--dk-color-hover);
    font-weight: 500;
}

.volume-backup__reason--uploaded {
    background: color-mix(in srgb, var(--dk-color-status-active) 16%, transparent);
}

.volume-backup__reason--before-update,
.volume-backup__reason--before-deploy {
    background: color-mix(in srgb, var(--dk-color-action) 18%, transparent);
    color: var(--dk-color-action-text);
}

.volume-backup__actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-1);
}

.volume-backup__confirm {
    margin-right: var(--dk-space-1);
    font-size: var(--dk-font-size-sm);
}
</style>

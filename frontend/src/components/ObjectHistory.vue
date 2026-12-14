<template>
    <section class="dk-panel logs-panel object-history" data-testid="object-history">
        <header class="dk-panel__head object-history__head">
            <h2 class="dk-panel__title">{{ $t("history") }}</h2>
            <span class="object-history__tools">
                <router-link v-if="full" :to="auditLink" class="object-history__audit" data-testid="history-audit-link">
                    <font-awesome-icon icon="arrow-up-right-from-square" aria-hidden="true" />
                    {{ $t("historyFullAudit") }}
                </router-link>
                <DkButton size="sm" variant="outline-neutral" icon="rotate" :title="$t('activityRefresh')" :aria-label="$t('activityRefresh')" :loading="loading" @click="reload" />
            </span>
        </header>

        <DkSkeleton v-if="loading && rows.length === 0" :rows="4" />
        <DkErrorState v-else-if="failed && rows.length === 0" :title="$t('historyLoadFailed')" :message="$t('historyLoadFailedText')" retry @retry="reload" />
        <DkEmptyState v-else-if="rows.length === 0" compact class="logs-empty" icon="clock-rotate-left" :title="$t('historyEmptyTitle')" :text="$t(`historyEmptyText_${kind}`)" />
        <div v-else class="logs-table" :class="{ 'logs-table--compact': density === 'compact' }" role="table" :aria-label="$t('history')">
            <div class="logs-table__head" role="row">
                <span role="columnheader">{{ $t("activityColTime") }} <span v-if="zone" class="logs-table__zone">{{ zone }}</span></span>
                <span role="columnheader">{{ $t("activityColEvent") }}</span>
                <span role="columnheader">{{ $t("activityColUser") }}</span>
                <span role="columnheader" class="logs-table__utc-head">UTC</span>
            </div>
            <div v-for="day in days" :key="day.key" class="logs-day" role="rowgroup" :data-day="day.key">
                <div class="logs-day__title" role="row">
                    <span role="cell">
                        <strong>{{ day.title }}</strong>
                        <span v-if="day.subtitle" class="logs-day__date">{{ day.subtitle }}</span>
                    </span>
                </div>
                <div
                    v-for="row in day.rows" :key="row.key" class="logs-row history-row" :class="`logs-row--${row.tone}`"
                    role="row" :data-source="row.source" :data-action="row.action"
                >
                    <time role="cell" class="logs-row__time" :datetime="row.time" :title="row.localFull">{{ row.localTime }}</time>
                    <span role="cell" class="logs-row__event">
                        <span class="logs-row__icon" :class="`logs-row__icon--${row.tone}`">
                            <font-awesome-icon :icon="row.icon" aria-hidden="true" />
                        </span>
                        <span class="logs-row__text">
                            {{ row.words }}
                            <code v-if="row.target" class="logs-row__detail" :title="row.target">{{ row.target }}</code>
                            <code v-if="row.detail" class="logs-row__detail history-row__detail" :title="row.detail">{{ row.detail }}</code>
                            <span v-if="row.failed" class="history-row__failed">{{ $t("auditFailed") }}</span>
                        </span>
                    </span>
                    <span role="cell" class="logs-row__user" :class="{ 'logs-row__user--system': !row.user }">
                        <span class="logs-row__avatar" aria-hidden="true">
                            <font-awesome-icon v-if="!row.user" icon="server" />
                            <template v-else>{{ row.user.charAt(0).toUpperCase() }}</template>
                        </span>
                        <span class="history-row__who">
                            <span class="logs-row__user-name">{{ row.user || $t("activitySystem") }}</span>
                            <span v-if="row.ip" class="history-row__ip" :title="row.userAgent">{{ row.ip }}</span>
                        </span>
                    </span>
                    <time role="cell" class="logs-row__utc" :datetime="row.time">{{ row.utc }}</time>
                </div>
            </div>
        </div>

        <div v-if="hasMore" class="logs-more">
            <DkButton size="sm" variant="outline-neutral" icon="chevron-down" :loading="loading" data-testid="history-more" @click="load(true)">{{ $t("activityLoadMore") }}</DkButton>
        </div>
    </section>
</template>

<script setup lang="ts">
/**
 * The History tab of a stack, image or volume: what was done to it, by
 * whom and when, newest first, grouped by day. Stacks merge their activity
 * (deploys, restarts, Git syncs, jobs) with the audit log (Git links,
 * shells); images and volumes have the audit log only. Everyone who may
 * see the page sees who did what when; admins also see the address, the
 * browser and the detail, and a link to the full audit log.
 */
import { computed, getCurrentInstance, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import DkButton from "./ui/DkButton.vue";
import DkSkeleton from "./ui/DkSkeleton.vue";
import DkEmptyState from "./ui/DkEmptyState.vue";
import DkErrorState from "./ui/DkErrorState.vue";
import { density } from "./ui/dataTable";
import { onTaskFinished } from "./ui/metaLine";
import { actionWords, iconOf, showsDetail, toneOf } from "./dashboard/activityText";
import { dayGroups, localZone, utcText } from "./logs/logTime";

const props = defineProps<{
    kind: "stack" | "image" | "volume";
    endpoint: string;
    /** Names the object is known by: the stack or volume name, an image's tags */
    targets: string[];
}>();

interface Entry {
    source: "audit" | "activity";
    id: number;
    time: string;
    action: string;
    result?: string;
    username?: string;
    ip?: string;
    userAgent?: string;
    target?: string;
    detail?: string;
    service?: string;
}

interface Source {
    entries: Entry[];
    before?: number;
    hasMore: boolean;
}

const PAGE = 30;

/** Audit actions and their icons */
const AUDIT_ICONS: Record<string, string> = {
    git_stack_linked: "link",
    git_stack_unlinked: "link-slash",
    git_auto_deploy: "code-branch",
    shell_opened: "terminal",
    stack_path_deleted: "trash",
    image_pulled: "cloud-arrow-down",
    image_removed: "trash",
    image_pinned: "thumbtack",
    volume_created: "plus",
    volume_removed: "trash",
    backup_created: "box-archive",
    volume_restored: "rotate-left",
    backup_tested: "vial",
    backup_deleted: "trash",
    backup_downloaded: "download",
};

const { t, te, locale } = useI18n();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;
const zone = localZone();

const sources = ref<Record<string, Source>>({});
const loading = ref(false);
const failed = ref(false);
/** Admins: address, browser, detail and the link to the audit log */
const full = ref(false);
let generation = 0;

const auditLink = computed(() => ({ path: "/logs/audit",
    query: { q: props.targets[0] ?? "" } }));

/**
 * Ask the server, at most 20 seconds
 * @param send Sends the request with the callback
 * @returns The answer, not ok without one
 */
function ask(send: (cb: (res: unknown) => void) => void): Promise<{ ok: boolean; [key: string]: unknown }> {
    return new Promise((resolve) => {
        const timeout = setTimeout(() => resolve({ ok: false }), 20_000);
        send((res) => {
            clearTimeout(timeout);
            resolve((res ?? { ok: false }) as { ok: boolean });
        });
    });
}

/**
 * A page of the audit log for the object
 * @param before Older than this entry
 * @returns Answer
 */
function auditPage(before?: number) {
    return ask(cb => root.getSocket().emit("objectHistory", {
        kind: props.kind,
        endpoint: props.endpoint,
        targets: props.targets,
        before,
        limit: PAGE,
    }, cb));
}

/**
 * A page of the stack's activity
 * @param before Older than this entry
 * @returns Answer
 */
function activityPage(before?: number) {
    return ask(cb => root.emitAgent(props.endpoint, "activityPage", {
        stack: props.targets[0],
        before,
        limit: PAGE,
    }, cb));
}

/**
 * Load the first page of each source, or the next one of those with more
 * @param more Older entries after the ones loaded; otherwise start over
 */
async function load(more: boolean) {
    if (props.targets.length === 0 || !root?.loggedIn) {
        return;
    }
    const run = ++generation;
    loading.value = true;
    const names = props.kind === "stack" ? [ "audit", "activity" ] : [ "audit" ];
    const wanted = names.filter(name => !more || sources.value[name]?.hasMore);
    const results = await Promise.all(wanted.map(async name => {
        const before = more ? sources.value[name]?.before : undefined;
        return { name,
            res: name === "audit" ? await auditPage(before) : await activityPage(before) };
    }));
    if (run !== generation) {
        return;
    }
    const next: Record<string, Source> = more ? { ...sources.value } : {};
    let anyFailed = false;
    for (const { name, res } of results) {
        if (!res.ok) {
            anyFailed = true;
            next[name] = { entries: next[name]?.entries ?? [],
                hasMore: false };
            continue;
        }
        if (name === "audit") {
            full.value = res.full === true;
        }
        const list = (res.entries as Omit<Entry, "source">[]).map(entry => ({ ...entry,
            source: name as Entry["source"] }));
        next[name] = {
            entries: [ ...(next[name]?.entries ?? []), ...list ],
            before: list.length > 0 ? list[list.length - 1].id : next[name]?.before,
            hasMore: res.hasMore === true,
        };
    }
    sources.value = next;
    failed.value = anyFailed;
    loading.value = false;
}

/** Start over */
function reload() {
    load(false);
}

/**
 * The entries in order. With two sources, only down to the oldest entry
 * loaded of a source that has more: older ones of the other could still
 * come before entries of it not loaded yet.
 */
const entries = computed(() => {
    const all = Object.values(sources.value).flatMap(source => source.entries);
    const cutoff = Object.values(sources.value)
        .filter(source => source.hasMore && source.entries.length > 0)
        .map(source => source.entries[source.entries.length - 1].time)
        .sort()
        .pop();
    return all.filter(entry => !cutoff || entry.time >= cutoff).sort((a, b) => b.time.localeCompare(a.time));
});

const hasMore = computed(() => Object.values(sources.value).some(source => source.hasMore));

/**
 * An entry as a row
 * @param entry Entry
 * @returns Row
 */
function rowOf(entry: Entry) {
    const date = new Date(entry.time);
    const audit = entry.source === "audit";
    let words: string;
    let tone: string;
    let icon: string;
    let detail = "";
    if (audit) {
        words = te(`audit_${entry.action}`) ? t(`audit_${entry.action}`) : entry.action;
        tone = entry.result === "failed" ? "danger" : /removed|deleted/.test(entry.action) ? "warning" : "neutral";
        icon = AUDIT_ICONS[entry.action] ?? "circle-info";
        detail = entry.detail ?? "";
    } else {
        words = actionWords(t, entry).replace(/^./, c => c.toUpperCase());
        tone = toneOf(entry.action);
        icon = iconOf(entry.action);
        detail = showsDetail(entry) ? entry.detail ?? "" : "";
    }
    // The target says which tag, service or file; the object's own name says nothing
    const target = audit && entry.target && !props.targets.includes(entry.target)
        ? entry.target.replace(new RegExp(`^${props.targets[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`), "")
        : "";
    return {
        key: `${entry.source}#${entry.id}`,
        source: entry.source,
        time: entry.time,
        action: entry.action,
        localTime: date.toLocaleTimeString(locale.value, { hour: "2-digit",
            minute: "2-digit" }),
        localFull: date.toLocaleString(locale.value, { dateStyle: "full",
            timeStyle: "medium" }),
        utc: utcText(date),
        words,
        tone,
        icon,
        target,
        detail,
        failed: audit && entry.result === "failed",
        user: entry.username ?? "",
        ip: entry.ip ?? "",
        userAgent: entry.userAgent ?? "",
    };
}

const days = computed(() => dayGroups(entries.value, rowOf, t, locale.value));
const rows = computed(() => entries.value);

watch(() => [ props.kind, props.endpoint, props.targets.join("\n") ], reload);
onMounted(reload);
// A deploy, pull or backup started here: show it once done
onTaskFinished(reload);
</script>

<style lang="scss">
@import "./logs/logs.scss";
</style>

<style scoped lang="scss">
.object-history__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--dk-space-3);
}

.object-history__tools {
    display: inline-flex;
    align-items: center;
    gap: var(--dk-space-3);
}

.object-history__audit {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--dk-font-size-sm);
}

.history-row__failed {
    margin-left: 6px;
    color: var(--dk-color-danger-text, var(--dk-color-danger));
    font-weight: 600;
}

.history-row__who {
    display: flex;
    flex-direction: column;
    min-width: 0;
    line-height: 1.25;
}

.history-row__ip {
    color: var(--dk-color-text-muted);
    font-family: var(--dk-font-mono, monospace);
    font-size: var(--dk-font-size-xs);
}
</style>

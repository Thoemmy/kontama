<template>
    <div ref="rootEl" class="dk-notify" @keydown.esc="close(true)" @focusout="onFocusOut">
        <button
            ref="buttonEl"
            type="button"
            class="dk-notify__btn"
            :class="{ 'dk-notify__btn--running': running > 0 }"
            data-testid="notify-button"
            :aria-expanded="open"
            :aria-controls="panelId"
            :aria-label="buttonLabel"
            :title="buttonLabel"
            @click="toggle"
        >
            <font-awesome-icon v-if="running > 0" icon="spinner" spin aria-hidden="true" />
            <font-awesome-icon v-else icon="bell" aria-hidden="true" />
            <span v-if="running > 0" class="dk-notify__running" data-testid="notify-running">{{ $t("taskRunning", running) }}</span>
            <span v-else-if="taskStore.unread > 0" class="dk-notify__dot" data-testid="notify-unread" aria-hidden="true" />
        </button>

        <div
            v-if="open"
            :id="panelId"
            class="dk-notify__panel"
            role="dialog"
            :aria-label="$t('notifications')"
            data-testid="notify-panel"
        >
            <div class="dk-notify__head">
                <h2 class="dk-notify__title">{{ $t("notifications") }}</h2>
                <button v-if="hasFinished" type="button" class="dk-notify__clear" @click="clearFinished">{{ $t("taskClearFinished") }}</button>
            </div>

            <div v-if="taskStore.tasks.length === 0" class="dk-notify__empty">
                <font-awesome-icon icon="bell" class="dk-notify__empty-icon" aria-hidden="true" />
                <p class="dk-notify__empty-title">{{ $t("taskNoneTitle") }}</p>
                <p class="dk-notify__empty-text">{{ $t("taskNoneText") }}</p>
            </div>

            <ul v-else class="dk-notify__list">
                <li v-for="task in taskStore.tasks" :key="task.id" class="dk-notify__item" :class="`dk-notify__item--${task.state}`" :data-state="task.state">
                    <component
                        :is="task.link ? 'router-link' : 'div'"
                        :to="task.link"
                        class="dk-notify__row"
                        @click="task.link && close()"
                    >
                        <span class="dk-notify__icon" aria-hidden="true">
                            <font-awesome-icon v-if="task.state === 'running'" icon="spinner" spin />
                            <font-awesome-icon v-else-if="task.state === 'done'" icon="check-circle" />
                            <font-awesome-icon v-else icon="times-circle" />
                        </span>
                        <span class="dk-notify__body">
                            <span class="dk-notify__name">{{ title(task) }}</span>
                            <span v-if="task.state === 'failed'" class="dk-notify__error">{{ detail(task) }}</span>
                            <span class="visually-hidden">{{ $t(`taskState_${task.state}`) }}: </span>
                            <span class="dk-notify__meta">
                                <span v-if="task.state !== 'failed'" class="dk-notify__detail" :title="detail(task)">{{ detail(task) }}</span>
                                <span class="dk-notify__when">{{ when(task) }}</span>
                                <span v-if="task.endpoint" class="dk-notify__host">{{ task.endpoint }}</span>
                            </span>
                        </span>
                    </component>
                </li>
            </ul>
        </div>
    </div>
</template>

<script setup lang="ts">
/**
 * The bell in the top bar: long tasks started in this browser, with their
 * progress, result and a link (tasks.ts). While tasks run, the bell says how many.
 */
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from "vue";
import { useI18n } from "vue-i18n";
import { taskStore, runningCount, clearFinished, setPanelOpen } from "../../tasks";
import type { Task } from "../../tasks";
import { shortDuration } from "../stack/stackDetails";

const { t } = useI18n();
const open = ref(false);
const rootEl = ref<HTMLElement | null>(null);
const buttonEl = ref<HTMLButtonElement | null>(null);
const panelId = `dk-notify-${useId()}`;
const running = runningCount;
const hasFinished = computed(() => taskStore.tasks.some(task => task.state !== "running"));

const buttonLabel = computed(() => {
    if (running.value > 0) {
        return `${t("notifications")}: ${t("taskRunning", running.value)}`;
    }
    return taskStore.unread > 0 ? `${t("notifications")}: ${t("taskUnread", taskStore.unread)}` : t("notifications");
});

// Ticks once a minute so "2 min ago" moves on while the panel is open
const now = ref(Date.now());
let clock: ReturnType<typeof setInterval> | undefined;

/** Open or close the panel */
function toggle() {
    if (open.value) {
        close();
    } else {
        open.value = true;
    }
}

/**
 * Close the panel
 * @param returnFocus Put focus back on the bell
 */
function close(returnFocus = false) {
    if (!open.value) {
        return;
    }
    open.value = false;
    if (returnFocus) {
        nextTick(() => buttonEl.value?.focus());
    }
}

watch(open, value => {
    setPanelOpen(value);
    if (value) {
        now.value = Date.now();
        clock = setInterval(() => now.value = Date.now(), 30 * 1000);
        document.addEventListener("pointerdown", onDocumentPointerDown, true);
    } else {
        clearInterval(clock);
        document.removeEventListener("pointerdown", onDocumentPointerDown, true);
    }
});

onBeforeUnmount(() => {
    clearInterval(clock);
    document.removeEventListener("pointerdown", onDocumentPointerDown, true);
    setPanelOpen(false);
});

/**
 * Close on a press outside
 * @param event Pointer event
 */
function onDocumentPointerDown(event: PointerEvent) {
    if (rootEl.value && !rootEl.value.contains(event.target as Node)) {
        close();
    }
}

/**
 * Close when focus leaves the bell and its panel
 * @param event Focus event
 */
function onFocusOut(event: FocusEvent) {
    const next = event.relatedTarget as Node | null;
    if (next && rootEl.value && !rootEl.value.contains(next)) {
        close();
    }
}

/**
 * "Deploy nginx", "Scan 3 images"
 * @param task Task
 * @returns Title
 */
function title(task: Task) {
    return task.count !== undefined ? t(`task_${task.kind}`, task.count) : t(`task_${task.kind}`, [ task.subject ]);
}

/**
 * Progress while running, else the result
 * @param task Task
 * @returns Text, "" for none
 */
function detail(task: Task) {
    if (task.state === "running") {
        return task.progress ?? t("taskState_running");
    }
    return task.result ?? (task.state === "done" ? t("taskState_done") : t("taskState_failed"));
}

/**
 * "3 min ago", or how long a running task has taken
 * @param task Task
 * @returns Text
 */
function when(task: Task) {
    if (task.state === "running") {
        return shortDuration(now.value - task.startedAt);
    }
    const since = now.value - (task.endedAt ?? task.startedAt);
    return since < 60 * 1000 ? t("taskJustNow") : t("taskAgo", [ shortDuration(since) ]);
}
</script>

<style scoped lang="scss">
.dk-notify {
    position: relative;
}

.dk-notify__btn {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--dk-space-2);
    min-width: 34px;
    height: 34px;
    padding: 0 8px;
    border: 1px solid transparent;
    border-radius: var(--dk-radius-pill);
    background: none;
    color: var(--dk-color-text-muted);
    font-size: 16px;

    &:hover,
    &[aria-expanded="true"] {
        background-color: var(--dk-color-surface);
        color: var(--dk-color-text-strong);
    }
}

.dk-notify__btn--running {
    padding: 0 12px;
    border-color: var(--dk-color-border);
    color: var(--dk-color-action);
    font-size: 13px;

    &:hover,
    &[aria-expanded="true"] {
        color: var(--dk-color-action);
    }
}

.dk-notify__running {
    font-size: var(--dk-font-size-sm);
    font-weight: 600;
    white-space: nowrap;
}

.dk-notify__dot {
    position: absolute;
    top: 6px;
    right: 7px;
    width: 8px;
    height: 8px;
    border: 2px solid var(--dk-color-bg);
    border-radius: 50%;
    background-color: var(--dk-color-action);
    box-sizing: content-box;
}

.dk-notify__panel {
    position: absolute;
    z-index: var(--dk-z-nav);
    top: calc(100% + 6px);
    right: 0;
    width: 380px;
    max-width: calc(100vw - 24px);
    border: 1px solid var(--dk-color-modal-border);
    border-radius: var(--dk-radius-lg);
    background-color: var(--dk-color-surface);
    box-shadow: var(--dk-shadow-overlay);
    overflow: hidden;

    // Phones: across the screen, just below the bell
    @media (max-width: 575.98px) {
        position: fixed;
        top: auto;
        right: 12px;
        left: 12px;
        width: auto;
        max-width: none;
        margin-top: 6px;
    }
}

.dk-notify__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--dk-space-2);
    min-height: 44px;
    padding: 0 var(--dk-space-4);
    border-bottom: 1px solid var(--dk-color-border);
}

.dk-notify__title {
    margin: 0;
    font-size: var(--dk-font-size-md);
    font-weight: 600;
    color: var(--dk-color-text-strong);
}

.dk-notify__clear {
    border: 0;
    background: none;
    padding: 0;
    color: var(--dk-color-action);
    font-size: var(--dk-font-size-sm);

    &:hover {
        text-decoration: underline;
    }
}

.dk-notify__empty {
    padding: var(--dk-space-6) var(--dk-space-4);
    text-align: center;
}

.dk-notify__empty-icon {
    font-size: 22px;
    color: var(--dk-color-text-faint);
}

.dk-notify__empty-title {
    margin: var(--dk-space-2) 0 var(--dk-space-1);
    font-weight: 600;
    color: var(--dk-color-text-strong);
}

.dk-notify__empty-text {
    margin: 0;
    font-size: var(--dk-font-size-sm);
    color: var(--dk-color-text-muted);
}

.dk-notify__list {
    max-height: min(480px, 70vh);
    margin: 0;
    padding: var(--dk-space-1) 0;
    overflow-y: auto;
    list-style: none;
}

.dk-notify__row {
    display: flex;
    align-items: flex-start;
    gap: var(--dk-space-3);
    padding: var(--dk-space-2) var(--dk-space-4);
    color: var(--dk-color-text);
    text-decoration: none;
}

a.dk-notify__row:hover {
    background-color: var(--dk-color-hover);
}

.dk-notify__icon {
    flex: none;
    width: 16px;
    padding-top: 1px;
    text-align: center;
}

.dk-notify__item--running .dk-notify__icon {
    color: var(--dk-color-action);
}

.dk-notify__item--done .dk-notify__icon {
    color: var(--dk-color-success);
}

.dk-notify__item--failed .dk-notify__icon {
    color: var(--dk-color-danger);
}

.dk-notify__body {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
}

.dk-notify__name {
    font-weight: 500;
    color: var(--dk-color-text-strong);
    overflow-wrap: anywhere;
}

.dk-notify__meta {
    display: flex;
    min-width: 0;
    font-size: var(--dk-font-size-sm);
    color: var(--dk-color-text-muted);

    > span + span::before {
        content: "·";
        margin: 0 6px;
        color: var(--dk-color-text-faint);
    }
}

.dk-notify__detail {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.dk-notify__when,
.dk-notify__host {
    flex: none;
    color: var(--dk-color-text-faint);
}

.dk-notify__error {
    font-size: var(--dk-font-size-sm);
    color: var(--dk-color-danger);
    overflow-wrap: anywhere;
}
</style>

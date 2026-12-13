<template>
    <span class="dk-status" :class="[ `dk-status--${kind}`, { 'dk-status--pill': pill } ]" :title="hideLabel ? label : undefined" :aria-hidden="decorative ? 'true' : undefined">
        <span class="dk-status__shape" aria-hidden="true" />
        <span v-if="!decorative" :class="hideLabel ? 'visually-hidden' : 'dk-status__label'">{{ label }}</span>
    </span>
</template>

<script setup lang="ts">
/**
 * Stack or container status, never shown by colour alone: each status has its own shape
 * as well as a colour and a text label.
 *
 *   running   filled dot      (green)
 *   warning   filled diamond  (amber): unhealthy, restarting, a stack only partly up
 *   exited    filled square   (red)
 *   inactive  hollow ring     (grey): not started, or only a compose file
 *   unknown   dashed ring     (grey)
 *
 * Give `status` for a stack (the numeric status from util-common), or
 * `state` for a container, as `docker compose ps` reports it (running,
 * healthy, unhealthy, exited, ...). `label` replaces the text. The words
 * are the same for stacks and containers (running, degraded, stopped, not
 * deployed); the label starts with a capital, the words stay lower case
 * where they run in a sentence.
 *
 *   <DkStatus :status="stack.status" />             shape + label
 *   <DkStatus :status="stack.status" hide-label />  shape only, label for screen readers and as a tooltip
 *   <DkStatus :status="stack.status" pill />        tinted pill, for headers and lists
 *   <DkStatus :status="RUNNING" decorative />       shape only, next to text that already says the status
 *   <DkStatus state="unhealthy" pill />             a container
 */
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { CREATED_FILE, CREATED_STACK, EXITED, RUNNING, statusNameShort } from "../../../../common/util-common";

const props = defineProps<{
    status?: number;
    state?: string;
    label?: string;
    pill?: boolean;
    hideLabel?: boolean;
    decorative?: boolean;
}>();

const { t, te } = useI18n();

/** Container states from `docker compose ps` (State, or Health when there is a healthcheck) */
const STATE_KINDS: Record<string, string> = {
    running: "running",
    healthy: "running",
    unhealthy: "warning",
    starting: "warning",
    restarting: "warning",
    degraded: "warning",
    exited: "exited",
    dead: "exited",
    removing: "exited",
    created: "inactive",
    paused: "inactive",
};

const kind = computed(() => {
    if (props.state !== undefined) {
        return STATE_KINDS[props.state] ?? "inactive";
    }
    switch (props.status) {
        case RUNNING:
            return "running";
        case EXITED:
            return "exited";
        case CREATED_FILE:
        case CREATED_STACK:
            return "inactive";
        default:
            return "unknown";
    }
});

const label = computed(() => {
    if (props.label) {
        return props.label;
    }
    if (props.state !== undefined) {
        const key = `containerState_${props.state}`;
        return te(key) ? t(key) : props.state;
    }
    const key = statusNameShort(props.status ?? -1);
    return key === "?" ? t("unknown") : t(key);
});
</script>

<style lang="scss" scoped>
.dk-status {
    --dk-status-color: var(--dk-color-status-inactive);

    display: inline-flex;
    align-items: center;
    gap: 0.45em;
    color: var(--dk-color-text);
    font-size: var(--dk-font-size-sm);
    line-height: 1.4;
    white-space: nowrap;
}

// One vocabulary, sentence case: "Running", "Not deployed"
.dk-status__label {
    display: inline-block;

    &::first-letter {
        text-transform: uppercase;
    }
}

.dk-status--running {
    --dk-status-color: var(--dk-color-status-active);
}

.dk-status--warning {
    --dk-status-color: var(--dk-color-status-warning);
}

.dk-status--exited {
    --dk-status-color: var(--dk-color-status-exited);
}

.dk-status__shape {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background-color: var(--dk-status-color);

    .dk-status--exited & {
        border-radius: 1px;
    }

    .dk-status--warning & {
        border-radius: 1px;
        transform: rotate(45deg) scale(0.9);
    }

    .dk-status--inactive & {
        background-color: transparent;
        border: 1.5px solid var(--dk-status-color);
    }

    .dk-status--unknown & {
        background-color: transparent;
        border: 1.5px dashed var(--dk-status-color);
    }
}

.dk-status--pill {
    padding: 0.15em 0.65em;
    border-radius: var(--dk-radius-pill);
    background-color: color-mix(in srgb, var(--dk-status-color) 14%, transparent);
    color: var(--dk-status-color);
    font-weight: 600;
}
</style>

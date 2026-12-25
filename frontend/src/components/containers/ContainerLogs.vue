<template>
    <DkModal :model-value="true" :title="$t('containerLogsTitle', [ container.name ])" size="lg" @update:model-value="emit('close')">
        <div ref="scroller" class="container-logs" role="log" aria-live="off" tabindex="0" :aria-label="$t('containerLogsTitle', [ container.name ])" @scroll="onScroll">
            <p v-if="lines.length === 0" class="container-logs__empty">{{ $t("noLogsYet") }}</p>
            <div v-for="line in lines" :key="line.id" class="container-logs__line" :class="`container-logs__line--${line.level}`">
                <time v-if="line.time" class="container-logs__time" :datetime="line.time" :title="line.time">{{ shortTime(line.time, locale) }}</time>
                <span class="container-logs__text">{{ line.text }}</span>
            </div>
        </div>
        <template #footer>
            <DkButton variant="outline-neutral" @click="emit('close')">{{ $t("Close") }}</DkButton>
        </template>
    </DkModal>
</template>

<script setup lang="ts">
/**
 * The log of a container without a stack: its last 500 lines, then new ones
 * as they come. The output comes through a terminal on the host, like a
 * stack's log (stack/StackLogs.vue); the list follows it while it is
 * scrolled to the end.
 */
import { getCurrentInstance, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { useI18n } from "vue-i18n";
import DkButton from "../ui/DkButton.vue";
import DkModal from "../ui/DkModal.vue";
import { LogParser, shortTime, type LogLine } from "../stack/logs";
import type { ContainerRow } from "./containers";

const props = defineProps<{ container: ContainerRow }>();
const emit = defineEmits<{ (e: "close"): void }>();

/** Lines kept; older ones drop off */
const MAX_LINES = 1500;

const { locale } = useI18n();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const { name, endpoint } = props.container;
const parser = new LogParser(name);
const lines = shallowRef<LogLine[]>([]);
const scroller = ref<HTMLElement | null>(null);
let atEnd = true;
let terminal = "";
let closed = false;

const sink = {
    write(data: string) {
        lines.value = lines.value.concat(parser.feed(data)).slice(-MAX_LINES);
        if (atEnd) {
            nextTick(() => scroller.value?.scrollTo({ top: scroller.value.scrollHeight }));
        }
    },
};

/** Follow new lines only while the end is in view */
function onScroll() {
    const el = scroller.value;
    if (el) {
        atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
    }
}

onMounted(() => {
    root.emitAgent(endpoint, "containerLogs", name, (res: { ok: boolean; terminal?: string }) => {
        if (!res.ok) {
            root.toastRes(res);
            emit("close");
        } else if (closed) {
            // Closed before the host had joined it: leave now
            root.emitAgent(endpoint, "leaveContainerLogs", name, () => {});
        } else {
            terminal = res.terminal ?? "";
            root.bindTerminal(endpoint, terminal, sink);
        }
    });
});

onBeforeUnmount(() => {
    closed = true;
    root.unbindTerminal(terminal);
    root.emitAgent(endpoint, "leaveContainerLogs", name, () => {});
});
</script>

<style scoped lang="scss">
.container-logs {
    height: min(60vh, 520px);
    padding: var(--dk-space-2) var(--dk-space-3);
    overflow: auto;
    border-radius: var(--dk-radius-sm);
    background-color: var(--dk-term-bg);
    color: var(--dk-term-fg);
    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-xs);
    line-height: 1.7;

    &:focus-visible {
        outline: 2px solid var(--dk-color-action);
        outline-offset: -2px;
    }
}

.container-logs__line {
    display: flex;
    gap: var(--dk-space-3);
}

.container-logs__time {
    flex: 0 0 auto;
    color: var(--dk-term-white);
    user-select: none;
}

.container-logs__text {
    flex: 1;
    min-width: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
}

.container-logs__line--error .container-logs__text {
    color: var(--dk-term-red);
}

.container-logs__line--warn .container-logs__text {
    color: var(--dk-term-yellow);
}

.container-logs__empty {
    margin: var(--dk-space-4) 0;
    color: var(--dk-term-white);
}
</style>

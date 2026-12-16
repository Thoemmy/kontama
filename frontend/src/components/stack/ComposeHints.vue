<template>
    <section v-if="state && state.hints.value.length > 0" class="compose-hints" :class="{ 'compose-hints--open': state.open.value }" :aria-label="$t('composeHints')">
        <div class="compose-hints__head">
            <div class="compose-hints__tabs" role="tablist" :aria-label="$t('composeHints')">
                <button
                    id="compose-hints-tab-open"
                    type="button"
                    role="tab"
                    class="compose-hints__tab"
                    :class="{ active: state.tab.value === 'open' }"
                    :aria-selected="state.tab.value === 'open' ? 'true' : 'false'"
                    aria-controls="compose-hints-list"
                    @click="state.showTab('open')"
                >
                    {{ $t("composeHintsTab") }}
                    <span class="compose-hints__count" :class="{ 'compose-hints__count--warn': state.shown.value.length > 0 }">{{ state.shown.value.length }}</span>
                </button>
                <button
                    v-if="state.hiddenHints.value.length > 0"
                    id="compose-hints-tab-hidden"
                    type="button"
                    role="tab"
                    class="compose-hints__tab"
                    :class="{ active: state.tab.value === 'hidden' }"
                    :aria-selected="state.tab.value === 'hidden' ? 'true' : 'false'"
                    aria-controls="compose-hints-list"
                    @click="state.showTab('hidden')"
                >
                    {{ $t("composeHintsHiddenTab") }}
                    <span class="compose-hints__count">{{ state.hiddenHints.value.length }}</span>
                </button>
            </div>
            <SecurityGrade id="compose-hints-grade" :security="state.security.value" />
            <span class="compose-hints__sub">{{ $t("composeHintsSub") }}</span>
            <button
                id="compose-hints-toggle"
                type="button"
                class="compose-hints__toggle"
                :aria-expanded="state.open.value ? 'true' : 'false'"
                aria-controls="compose-hints-list"
                :title="state.open.value ? $t('composeHintsCollapse') : $t('composeHintsExpand')"
                :aria-label="state.open.value ? $t('composeHintsCollapse') : $t('composeHintsExpand')"
                @click="state.setOpen(!state.open.value)"
            >
                <font-awesome-icon :icon="state.open.value ? 'chevron-down' : 'chevron-up'" aria-hidden="true" />
            </button>
        </div>

        <div v-show="state.open.value" id="compose-hints-list" class="compose-hints__body" role="tabpanel" :aria-labelledby="state.tab.value === 'hidden' ? 'compose-hints-tab-hidden' : 'compose-hints-tab-open'">
            <template v-if="state.tab.value === 'open'">
                <template v-if="state.shown.value.length > 0">
                    <template v-for="group in groups" :key="group.id">
                        <h3 class="compose-hints__group" :data-group="group.id">{{ $t(`composeHintsGroup_${group.id}`) }}</h3>
                        <ul class="compose-hints__list" :data-group="group.id">
                            <li v-for="hint in group.hints" :key="hint.id" class="compose-hint" :class="`compose-hint--${hint.severity}`" :data-hint="hint.id" :data-rule="hint.rule" :data-severity="hint.severity">
                                <font-awesome-icon :icon="ICONS[hint.rule]" class="compose-hint__icon" aria-hidden="true" />
                                <div class="compose-hint__text">
                                    <span class="compose-hint__line">
                                        <span v-if="hint.group === 'security'" class="compose-hint__sev">{{ $t(`severity_${hint.severity}`) }}</span>
                                        <button type="button" class="compose-hint__service" :title="$t('composeHintGoTo')" @click="state.select(hint.service)">{{ hint.service }}</button>
                                        {{ $t(hintKey(hint), [ hint.value ]) }}
                                    </span>
                                    <span class="compose-hint__fix">{{ $t(`composeHintFix_${hint.rule}`) }}</span>
                                    <code v-if="EXAMPLES[hint.rule]" class="compose-hint__example">{{ EXAMPLES[hint.rule] }}</code>
                                </div>
                                <button type="button" class="compose-hint__hide" :disabled="!state.canHide.value || state.busy.value" :title="state.canHide.value ? $t('composeHintHideTitle') : $t('composeHintNeedsName')" @click="state.setHidden(hint, true)">
                                    <font-awesome-icon icon="eye-slash" aria-hidden="true" />
                                    {{ $t("composeHintHide") }}
                                </button>
                            </li>
                        </ul>
                    </template>
                </template>
                <p v-else class="compose-hints__empty">{{ $t("composeHintsAllHidden") }}</p>
            </template>
            <ul v-else class="compose-hints__list compose-hints__list--hidden">
                <li v-for="hint in state.hiddenHints.value" :key="hint.id" class="compose-hint compose-hint--hidden" :data-hint="hint.id" :data-rule="hint.rule">
                    <font-awesome-icon :icon="ICONS[hint.rule]" class="compose-hint__icon" aria-hidden="true" />
                    <div class="compose-hint__text">
                        <span class="compose-hint__line"><strong>{{ hint.service }}</strong> {{ $t(hintKey(hint), [ hint.value ]) }}</span>
                    </div>
                    <button type="button" class="compose-hint__unhide" :disabled="state.busy.value" @click="state.setHidden(hint, false)">
                        <font-awesome-icon icon="eye" aria-hidden="true" />
                        {{ $t("composeHintShow") }}
                    </button>
                </li>
            </ul>
        </div>
    </section>
</template>

<script setup lang="ts">
/**
 * The hints panel at the bottom of the compose file, in two groups:
 * security (hardening checks with a severity, which make up the stack's
 * grade) and reliability (no fixed version, restart policy, healthcheck or
 * memory limit). Only hints; a deploy is never blocked. A hint can be hidden
 * for this stack; the host remembers that, compose.yaml stays as it is.
 */
import { computed } from "vue";
import { useHintState } from "./composeHintsState";
import SecurityGrade from "./SecurityGrade.vue";
import type { ComposeHint, HintRule } from "../../../../common/compose-hints";

const ICONS: Record<HintRule, string> = {
    latest: "tag",
    ports: "network-wired",
    privileged: "shield-halved",
    docker_socket: "plug",
    restart: "rotate",
    healthcheck: "heart-pulse",
    memory: "memory",
    cap_add: "key",
    network_host: "server",
    pid_host: "layer-group",
    ipc_host: "link",
    root: "user",
    no_new_privileges: "lock",
    read_only: "hard-drive",
};

/** The text key of a hint; root without a known image user has its own text. */
function hintKey(hint: ComposeHint): string {
    return hint.rule === "root" && hint.value === "?" ? "composeHint_root_unknown" : `composeHint_${hint.rule}`;
}

/** What the fix looks like in compose.yaml, where the fix text does not show it */
const EXAMPLES: Partial<Record<HintRule, string>> = {
    ports: "ports: [\"127.0.0.1:8080:80\"]",
    privileged: "cap_add: [NET_ADMIN]\ndevices: [/dev/net/tun]",
    pid_host: "pid: \"service:app\"  # only another service's processes",
    ipc_host: "ipc: shareable",
    docker_socket: "- /var/run/docker.sock:/var/run/docker.sock:ro",
    cap_add: "cap_drop: [ALL]\ncap_add: [NET_BIND_SERVICE]",
    network_host: "ports: [\"127.0.0.1:8080:80\"]",
    root: "user: \"1000:1000\"",
    no_new_privileges: "security_opt: [\"no-new-privileges:true\"]",
    read_only: "read_only: true\ntmpfs: [/tmp]",
};

const state = useHintState();

const groups = computed(() => (state ? [ "security", "reliability" ] as const : [])
    .map(id => ({
        id,
        hints: state?.shown.value.filter(hint => hint.group === id) ?? [],
    }))
    .filter(group => group.hints.length > 0));
</script>

<style scoped lang="scss">
.compose-hints {
    border-top: 1px solid var(--dk-color-border);
    background: var(--dk-color-surface-sunken);
}

.compose-hints__head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-1) var(--dk-space-3);
    padding: 0 var(--dk-space-2) 0 var(--dk-space-3);
    font-size: var(--dk-font-size-xs);
}

.compose-hints--open .compose-hints__head {
    border-bottom: 1px solid var(--dk-color-border);
}

.compose-hints__tabs {
    display: flex;
    gap: var(--dk-space-3);
}

.compose-hints__tab {
    display: inline-flex;
    align-items: center;
    gap: var(--dk-space-1);
    margin-bottom: -1px;
    padding: var(--dk-space-2) 0;
    border: 0;
    border-bottom: 2px solid transparent;
    background: none;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;

    &:hover {
        color: var(--dk-color-text-strong);
    }

    &.active {
        color: var(--dk-color-text-strong);
    }
}

.compose-hints--open .compose-hints__tab.active {
    border-bottom-color: var(--dk-color-action);
}

.compose-hints__count {
    min-width: 1.4em;
    padding: 0 0.4em;
    border-radius: 999px;
    background: var(--dk-color-border);
    color: var(--dk-color-text);
    font-size: 10px;
    line-height: 1.6;
    text-align: center;
}

.compose-hints__count--warn {
    background: color-mix(in srgb, var(--dk-color-status-warning) 20%, transparent);
    color: var(--dk-color-status-warning);
}

.compose-hints__sub {
    flex: 1 1 12rem;
    min-width: 0;
    color: var(--dk-color-text-muted);
}

.compose-hints__toggle {
    margin-left: auto;
    padding: var(--dk-space-1) var(--dk-space-2);
    border: 0;
    border-radius: var(--dk-radius-sm);
    background: none;
    color: var(--dk-color-text-muted);

    &:hover {
        background: var(--dk-color-surface);
        color: var(--dk-color-text-strong);
    }
}

// Scrolls inside, so a long list does not push the status bar away
.compose-hints__body {
    max-height: 14rem;
    overflow: auto;
}

.compose-hints__list {
    margin: 0;
    padding: 0;
    list-style: none;
}

.compose-hint {
    display: flex;
    align-items: flex-start;
    gap: var(--dk-space-2);
    padding: var(--dk-space-2) var(--dk-space-3);
    font-size: var(--dk-font-size-sm);

    & + & {
        border-top: 1px solid var(--dk-color-border);
    }

    &:hover {
        background: var(--dk-color-surface);
    }
}

.compose-hint__icon {
    flex: 0 0 auto;
    width: 1rem;
    margin-top: 3px;
    color: var(--dk-color-status-warning);
}

.compose-hint--hidden .compose-hint__icon {
    color: var(--dk-color-text-muted);
}

.compose-hint__text {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.compose-hint__line {
    color: var(--dk-color-text);
    word-break: break-word;
}

.compose-hint__service {
    padding: 0;
    border: 0;
    background: none;
    color: var(--dk-color-text-strong);
    font-family: var(--dk-font-mono);
    font-weight: 600;
    text-decoration: underline;
    text-decoration-color: var(--dk-color-border-strong);
    text-underline-offset: 2px;
}

.compose-hints__group {
    margin: 0;
    padding: var(--dk-space-2) var(--dk-space-3) var(--dk-space-1);
    color: var(--dk-color-text-muted);
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;

    & + .compose-hints__list .compose-hint:first-child {
        padding-top: var(--dk-space-1);
    }
}

.compose-hints__list + .compose-hints__group {
    border-top: 1px solid var(--dk-color-border);
}

.compose-hint__sev {
    display: inline-block;
    margin-right: var(--dk-space-1);
    padding: 0 5px;
    border-radius: var(--dk-radius-xs);
    background: color-mix(in srgb, var(--dk-color-text-muted) 15%, transparent);
    color: var(--dk-color-text-muted);
    font-size: 10px;
    font-weight: 600;
    line-height: 1.6;
    text-transform: uppercase;
    vertical-align: 1px;
}

.compose-hint--critical {
    .compose-hint__icon { color: var(--dk-color-status-exited); }
    .compose-hint__sev { background: color-mix(in srgb, var(--dk-color-status-exited) 22%, transparent); color: var(--dk-color-status-exited); }
}

.compose-hint--high {
    .compose-hint__icon { color: #e8590c; }
    .compose-hint__sev { background: color-mix(in srgb, #f97316 20%, transparent); color: #e8590c; }
}

.compose-hint--medium .compose-hint__sev {
    background: color-mix(in srgb, var(--dk-color-warning) 18%, transparent);
    color: var(--dk-color-status-warning);
}

.compose-hint--low .compose-hint__icon,
.compose-hint--info .compose-hint__icon {
    color: var(--dk-color-text-muted);
}

.compose-hint__example {
    align-self: flex-start;
    max-width: 100%;
    margin-top: 2px;
    padding: 2px var(--dk-space-2);
    border-radius: var(--dk-radius-xs);
    background: var(--dk-color-surface);
    color: var(--dk-color-text);
    font-size: var(--dk-font-size-xs);
    white-space: pre-wrap;
    word-break: break-word;
}

.compose-hint__fix {
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
}

.compose-hint__hide,
.compose-hint__unhide {
    display: inline-flex;
    flex: 0 0 auto;
    align-items: center;
    gap: var(--dk-space-1);
    padding: 2px var(--dk-space-2);
    border: 1px solid transparent;
    border-radius: var(--dk-radius-sm);
    background: none;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);

    &:hover:not(:disabled) {
        border-color: var(--dk-color-border);
        color: var(--dk-color-text-strong);
    }

    &:disabled {
        opacity: 0.5;
    }
}

.compose-hint--hidden .compose-hint__line {
    color: var(--dk-color-text-muted);
}

.compose-hints__empty {
    margin: 0;
    padding: var(--dk-space-2) var(--dk-space-3);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);
}
</style>

<template>
    <div v-if="scope && hosts.length > 1" ref="rootEl" class="host-switcher" :class="{ 'host-switcher--block': block }" @keydown="onKeydown" @focusout="onFocusOut">
        <button
            ref="triggerEl"
            type="button"
            class="host-switcher__btn"
            aria-haspopup="listbox"
            :aria-expanded="isOpen"
            :aria-controls="isOpen ? listId : undefined"
            :aria-label="`${$t('host')}: ${currentText}`"
            :title="$t('hostSwitch')"
            @click="isOpen ? close() : open()"
        >
            <font-awesome-icon icon="server" class="host-switcher__icon" aria-hidden="true" />
            <span v-if="current.state" class="host-switcher__dot" :class="`host-switcher__dot--${current.state}`" aria-hidden="true" />
            <span class="host-switcher__name">{{ currentText }}</span>
            <font-awesome-icon icon="chevron-down" class="host-switcher__chevron" aria-hidden="true" />
        </button>

        <div v-if="isOpen" class="host-switcher__panel">
            <input
                v-if="searchable"
                ref="searchEl"
                v-model="query"
                type="text"
                class="form-control form-control-sm host-switcher__search"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded="true"
                :aria-controls="listId"
                :aria-activedescendant="activeId"
                :aria-label="$t('hostSearch')"
                :placeholder="$t('hostSearch')"
                autocomplete="off"
                spellcheck="false"
            >
            <div :id="listId" ref="listEl" class="host-switcher__list" role="listbox" :tabindex="searchable ? undefined : -1" :aria-label="$t('host')" :aria-activedescendant="searchable ? undefined : activeId">
                <div
                    v-for="(item, index) in shown"
                    :id="`${listId}-${index}`"
                    :key="item.host"
                    class="host-switcher__item"
                    :class="{ active: index === active, disabled: !selectable(item) }"
                    :data-host="item.host || 'local'"
                    role="option"
                    :aria-selected="item.host === scope.host"
                    :aria-disabled="selectable(item) ? undefined : true"
                    @mousemove="active = index"
                    @click="select(item)"
                >
                    <span v-if="item.state" class="host-switcher__dot" :class="`host-switcher__dot--${item.state}`" aria-hidden="true" />
                    <font-awesome-icon v-else icon="server" class="host-switcher__icon" aria-hidden="true" />
                    <span class="host-switcher__name">{{ item.name }}</span>
                    <span v-if="item.state && item.state !== 'online'" class="host-switcher__state">{{ $t(item.state) }}</span>
                    <font-awesome-icon v-if="item.host === scope.host" icon="check" class="host-switcher__check" aria-hidden="true" />
                </div>
            </div>
            <p v-if="shown.length === 0" class="host-switcher__empty" role="status">{{ $t("noResults") }}</p>
        </div>
    </div>
</template>

<script setup lang="ts">
/**
 * The host switcher in the top bar (on phones under the header): shows which
 * host the page is about and changes it. Only there on pages that belong to a
 * host, and only with more than one host; frontend/src/hosts.ts says which
 * pages those are and keeps the choice for the next ones.
 */
import { computed, getCurrentInstance, nextTick, onBeforeUnmount, ref, useId, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { ALL_HOSTS, forgetRemovedHost, hostScope, rememberHost, switchedTo } from "../hosts";

/** From this many hosts on, the list has a search field */
const SEARCH_FROM = 7;

type State = "online" | "offline" | "connecting";

interface Item {
    host: string;
    name: string;
    /** Not for "All hosts" */
    state?: State;
}

defineProps<{
    /** As wide as the page, for phones */
    block?: boolean;
}>();

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const listId = useId();
const rootEl = ref<HTMLElement | null>(null);
const triggerEl = ref<HTMLElement | null>(null);
const searchEl = ref<HTMLElement | null>(null);
const listEl = ref<HTMLElement | null>(null);
const isOpen = ref(false);
const query = ref("");
const active = ref(0);

const scope = computed(() => hostScope(route, root.can("admin")));

/** All hosts, this one first */
const hosts = computed<Item[]>(() => Object.keys(root.agentList as Record<string, unknown>)
    .map(host => ({
        host,
        name: host === "" ? t("thisHost") : String(root.endpointDisplayFunction(host)),
        state: stateOf(host),
    }))
    .sort((a, b) => a.host === "" ? -1 : b.host === "" ? 1 : a.name.localeCompare(b.name)));

const items = computed<Item[]>(() => scope.value?.all ? [{ host: ALL_HOSTS,
    name: t("activityAllHosts") }, ...hosts.value ] : hosts.value);

const searchable = computed(() => hosts.value.length >= SEARCH_FROM);

const shown = computed(() => {
    const words = query.value.trim().toLowerCase();
    return words ? items.value.filter(item => `${item.name} ${item.host}`.toLowerCase().includes(words)) : items.value;
});

// A host from an old address that isn't connected here any more keeps its endpoint as the name
const current = computed<Item>(() => items.value.find(item => item.host === scope.value?.host) ?? { host: scope.value?.host ?? "",
    name: scope.value?.host ?? "",
    state: "offline" });

const currentText = computed(() => current.value.state && current.value.state !== "online" ? `${current.value.name} (${t(current.value.state)})` : current.value.name);

const activeId = computed(() => shown.value[active.value] ? `${listId}-${active.value}` : undefined);

/**
 * A host's connection
 * @param host Endpoint
 * @returns State
 */
function stateOf(host: string): State {
    const state = root.agentStatusList[host];
    return state === "online" || state === "offline" ? state : "connecting";
}

/**
 * Hosts that can answer; the others are listed but can't be picked
 * @param item Host
 * @returns Selectable
 */
function selectable(item: Item): boolean {
    return !item.state || item.state === "online";
}

/** Open the list on the current host */
async function open() {
    query.value = "";
    active.value = Math.max(0, items.value.findIndex(item => item.host === scope.value?.host));
    isOpen.value = true;
    document.addEventListener("pointerdown", onPointerDown, true);
    await nextTick();
    (searchEl.value ?? listEl.value)?.focus();
    showActive();
}

/**
 * Close the list
 * @param returnFocus Move the focus back to the button
 */
function close(returnFocus = false) {
    isOpen.value = false;
    document.removeEventListener("pointerdown", onPointerDown, true);
    if (returnFocus) {
        triggerEl.value?.focus();
    }
}

/**
 * Show the page for another host
 * @param item Host
 */
function select(item: Item | undefined) {
    if (!item || !scope.value || !selectable(item)) {
        return;
    }
    if (item.host !== scope.value.host) {
        router.push(switchedTo(route, item.host, scope.value.all));
    }
    close(true);
}

/**
 * Move to the next host that can be picked
 * @param from Index to start at, itself included
 * @param step 1 down, -1 up
 */
function move(from: number, step: 1 | -1) {
    const count = shown.value.length;
    for (let i = 0; i < count; i++) {
        const index = (from + i * step + count * 2) % count;
        if (selectable(shown.value[index])) {
            active.value = index;
            showActive();
            return;
        }
    }
}

/** Scroll the marked host into view */
function showActive() {
    nextTick(() => listEl.value?.querySelector(".active")?.scrollIntoView({ block: "nearest" }));
}

/**
 * Keyboard: arrows, Home, End, Enter, Escape and Tab
 * @param event Keyboard event
 */
function onKeydown(event: KeyboardEvent) {
    if (!isOpen.value) {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            open();
        }
        return;
    }
    const inSearch = event.target === searchEl.value;
    if (event.key === "Escape") {
        event.stopPropagation();
        close(true);
    } else if (event.key === "Tab") {
        close();
    } else if (event.key === "ArrowDown") {
        event.preventDefault();
        move(active.value + 1, 1);
    } else if (event.key === "ArrowUp") {
        event.preventDefault();
        move(active.value - 1, -1);
    } else if (event.key === "Home" && !inSearch) {
        event.preventDefault();
        move(0, 1);
    } else if (event.key === "End" && !inSearch) {
        event.preventDefault();
        move(shown.value.length - 1, -1);
    } else if (event.key === "Enter" || (event.key === " " && !inSearch)) {
        event.preventDefault();
        select(shown.value[active.value]);
    }
}

/**
 * The focus left the switcher
 * @param event Focus event
 */
function onFocusOut(event: FocusEvent) {
    if (event.relatedTarget instanceof Node && !rootEl.value?.contains(event.relatedTarget)) {
        close();
    }
}

/**
 * A press outside closes the list
 * @param event Pointer event
 */
function onPointerDown(event: PointerEvent) {
    if (event.target instanceof Node && !rootEl.value?.contains(event.target)) {
        close();
    }
}

watch(query, () => {
    active.value = 0;
    if (shown.value.length > 0) {
        move(0, 1);
    }
});

// Another page: the list belonged to the last one
watch(() => route.path, () => close());

// The next pages stay on the host this one shows
watch([ () => scope.value?.host, () => Object.keys(root.agentList) ], ([ host, known ]) => {
    if (host !== undefined && host !== ALL_HOSTS && known.includes(host)) {
        rememberHost(host);
    }
    forgetRemovedHost(known);
}, { immediate: true });

onBeforeUnmount(() => document.removeEventListener("pointerdown", onPointerDown, true));
</script>

<style scoped lang="scss">
.host-switcher {
    position: relative;
    flex: none;
}

.host-switcher__btn {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    max-width: 240px;
    height: 34px;
    padding: 0 var(--dk-space-3);
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-md);
    background-color: var(--dk-color-surface);
    color: var(--dk-color-text-strong);
    font-size: var(--dk-font-size-md);

    &:hover,
    &[aria-expanded="true"] {
        border-color: var(--dk-color-border-strong);
    }

    @media (max-width: 1199.98px) {
        max-width: 180px;
    }

    .host-switcher--block & {
        width: 100%;
        max-width: none;
        height: 40px;
    }
}

.host-switcher__icon,
.host-switcher__chevron {
    flex: none;
    color: var(--dk-color-text-muted);
}

.host-switcher__chevron {
    font-size: var(--dk-font-size-xs);
}

.host-switcher__name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-align: left;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.host-switcher__dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--dk-color-status-inactive);

    &--online {
        background: var(--dk-color-status-active);
    }
}

.host-switcher__panel {
    z-index: var(--dk-z-nav);
    position: absolute;
    top: calc(100% + var(--dk-space-1));
    right: 0;
    width: 280px;
    padding: var(--dk-space-2);
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-md);
    background-color: var(--dk-color-surface);
    box-shadow: var(--dk-shadow-overlay);

    .host-switcher--block & {
        left: 0;
        width: auto;
    }
}

.host-switcher__search {
    margin-bottom: var(--dk-space-2);
}

.host-switcher__list {
    max-height: 320px;
    overflow-y: auto;
    outline: none;
}

.host-switcher__item {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    min-height: 34px;
    padding: 0 var(--dk-space-2);
    border-radius: var(--dk-radius-sm);
    color: var(--dk-color-text);
    font-size: var(--dk-font-size-md);
    cursor: pointer;

    &.active {
        background-color: var(--dk-color-surface-sunken);
        color: var(--dk-color-text-strong);
    }

    &.disabled {
        color: var(--dk-color-text-muted);
        cursor: default;
    }

    .host-switcher--block & {
        min-height: 44px;
    }
}

.host-switcher__state {
    flex: none;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);
}

.host-switcher__check {
    flex: none;
    color: var(--dk-color-action);
}

.host-switcher__empty {
    margin: 0;
    padding: var(--dk-space-2);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-md);
}
</style>

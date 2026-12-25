<template>
    <DkModal
        v-model="isOpen"
        :aria-label="$t('commandPalette')"
        dialog-class="dk-palette"
        hide-header
        hide-footer
        @hidden="query = ''"
    >
        <div class="dk-palette__search">
            <font-awesome-icon icon="search" class="dk-palette__search-icon" aria-hidden="true" />
            <input
                v-model="query"
                class="dk-palette__input"
                type="text"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded="true"
                :aria-controls="listId"
                :aria-activedescendant="activeItem ? optionId(activeItem) : undefined"
                :aria-label="$t('commandPalette')"
                :placeholder="$t('commandPalettePlaceholder')"
                autocomplete="off"
                spellcheck="false"
                @keydown="onKeydown"
            />
            <kbd class="dk-palette__kbd">esc</kbd>
        </div>

        <div :id="listId" ref="listEl" class="dk-palette__list" role="listbox" :aria-label="$t('commandPalette')">
            <div v-for="group in groups" :key="group.section" role="group" :aria-labelledby="`${listId}-${group.section}`">
                <div :id="`${listId}-${group.section}`" class="dk-palette__section">{{ group.title }}</div>
                <div
                    v-for="entry in group.entries"
                    :id="optionId(entry)"
                    :key="entry.command.id"
                    class="dk-palette__item"
                    :class="{ active: entry.index === activeIndex }"
                    role="option"
                    :aria-selected="entry.index === activeIndex"
                    @mousemove="activeIndex = entry.index"
                    @click="run(entry.command)"
                >
                    <font-awesome-icon v-if="entry.command.icon" :icon="entry.command.icon" fixed-width class="dk-palette__icon" aria-hidden="true" />
                    <span class="dk-palette__label">{{ entry.command.label }}</span>
                    <span v-if="entry.command.hint" class="dk-palette__hint">{{ entry.command.hint }}</span>
                    <Uptime v-if="entry.command.stack" :stack="entry.command.stack" class="dk-palette__status" />
                </div>
            </div>

            <div v-if="flat.length === 0" class="dk-palette__empty">
                {{ $t("noResults") }}
            </div>
        </div>

        <div class="dk-palette__footer" aria-hidden="true">
            <span><kbd class="dk-palette__kbd">↑</kbd><kbd class="dk-palette__kbd">↓</kbd> {{ $t("paletteNavigate") }}</span>
            <span><kbd class="dk-palette__kbd">↵</kbd> {{ $t("paletteRun") }}</span>
            <span class="ms-auto">{{ $t("paletteCommandsOnly") }}</span>
        </div>
    </DkModal>
</template>

<script setup lang="ts">
/**
 * Command palette: search stacks, run actions for the current page and jump
 * to pages. Opens with Ctrl+K / ⌘K or `open()`. Pages add actions with
 * `registerCommands()` from ./commands.
 *
 * Starting the query with ">" leaves out stacks.
 */
import { computed, getCurrentInstance, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import DkModal from "../ui/DkModal.vue";
import Uptime from "../Uptime.vue";
import { hostLink } from "../../hosts";
import { contributedCommands, matchScore, onOpenPalette } from "./commands";
import type { CommandSection, PaletteCommand } from "./commands";

interface Entry {
    command: PaletteCommand;
    index: number;
}

interface StackItem {
    name: string;
    endpoint?: string;
    status?: number;
    isManagedByKontama?: boolean;
}

const { t } = useI18n();
const router = useRouter();
// The stack list and agent names live on the root component (mixins/socket.ts)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const isOpen = ref(false);
const query = ref("");
const activeIndex = ref(0);
const listEl = ref<HTMLElement | null>(null);
// Unique per component instance, for aria and label links
const listId = `dk-palette-${useId()}`;

/** How many stacks to list before the user types */
const STACK_LIMIT = 8;

const SECTION_ORDER: CommandSection[] = [ "actions", "stacks", "goto" ];

const sectionTitles = computed<Record<CommandSection, string>>(() => ({
    actions: t("paletteActions"),
    stacks: t("paletteStacks"),
    goto: t("paletteGoTo"),
}));

/**
 * One command per stack, across all agents
 * @returns Stack commands
 */
function stackCommands(): PaletteCommand[] {
    const stacks = Object.values(root.completeStackList as Record<string, StackItem>)
        .sort((a, b) => a.name.localeCompare(b.name));
    const multipleAgents = root.agentCount > 1;

    return stacks.map(stack => {
        const endpoint = stack.endpoint ?? "";
        return {
            id: `stack:${stack.name}:${endpoint}`,
            section: "stacks" as const,
            label: stack.name,
            hint: multipleAgents ? root.endpointDisplayFunction(endpoint) : undefined,
            icon: "layer-group",
            stack,
            run: () => {
                router.push(endpoint ? `/compose/${stack.name}/${endpoint}` : `/compose/${stack.name}`);
            },
        };
    });
}

/**
 * Pages to jump to
 * @returns Navigation commands
 */
function gotoCommands(): PaletteCommand[] {
    const page = (id: string, label: string, path: string, icon: string, keywords = "", role: "viewer" | "editor" | "admin" = "viewer"): PaletteCommand | null => root.can(role) ? ({
        id: `goto:${id}`,
        section: "goto",
        label,
        icon,
        keywords,
        run: () => {
            router.push(hostLink(path));
        },
    }) : null;

    return ([
        page("compose", t("paletteNewStack"), "/compose", "plus", "compose create add", "editor"),
        page("templates", t("appTemplates"), "/templates", "shapes", "template app catalog install portainer new stack"),
        page("home", t("home"), "/", "home", "dashboard"),
        page("stacks", t("stacks"), "/stacks", "layer-group", "stacks list table all overview"),
        page("images", t("images"), "/images", "cubes", "docker image prune clean disk space"),
        page("volumes", t("volumes"), "/volumes", "hard-drive", "storage volume backup restore disk mount bind folder"),
        page("networks", t("networks"), "/networks", "network-wired", "network subnet bridge ip prune"),
        page("backups", t("backups"), "/backups", "box-archive", "backup restore test retention volume space sicherung"),
        page("securityPage", t("Security"), "/security", "shield-halved", "vulnerability cve kev epss exploit trivy scan overview"),
        page("logs", t("logsTitle"), "/logs", "list", "logs activity history protokoll aktivität"),
        page("audit-log", t("auditLog"), "/logs/audit", "list", "audit log sign in login security who changed", "admin"),
        page("server-log", t("serverLog"), "/logs/server", "list", "server log backend kontama errors debug", "admin"),
        page("console", t("console"), "/console", "terminal", "shell", "admin"),
        page("account", `${t("Settings")} › ${t("myProfile")}`, "/settings/account", "user", "account password profile logout sign out konto language theme dark light appearance sprache"),
        page("users", `${t("Settings")} › ${t("users")}`, "/settings/users", "users", "users accounts roles admin editor viewer benutzer", "admin"),
        page("general", `${t("Settings")} › ${t("general")}`, "/settings/general", "cog", "hostname address update version", "admin"),
        page("security", `${t("Settings")} › ${t("signInSso")}`, "/settings/security", "key", "password auth sso oidc single sign-on", "admin"),
        page("hosts", `${t("Settings")} › ${t("hostsAndAgents")}`, "/settings/hosts", "server", "agent host remote server add", "admin"),
        page("git", `${t("Settings")} › ${t("gitRepositories")}`, "/settings/git", "code-branch", "git github repository gitops import sync argo", "admin"),
        page("templateCatalogs", `${t("Settings")} › ${t("templateCatalogs")}`, "/settings/templates", "shapes", "template catalog portainer arcane", "admin"),
        page("registries", `${t("Settings")} › ${t("registries")}`, "/settings/registries", "warehouse", "registry login docker hub ghcr private credentials password token", "admin"),
        page("scans", `${t("Settings")} › ${t("vulnerabilityScans")}`, "/settings/scans", "shield-halved", "vulnerability scan trivy cve security sbom", "admin"),
        page("signatures", `${t("Settings")} › ${t("imageSignatures")}`, "/settings/signatures", "certificate", "signature signed cosign sigstore trust verify", "admin"),
        page("imageUpdates", `${t("Settings")} › ${t("imageUpdateChecks")}`, "/settings/imageUpdates", "cloud-arrow-down", "image update registry check schedule", "admin"),
        page("globalEnv", `${t("Settings")} › ${t("GlobalEnv")}`, "/settings/globalEnv", "cog", "env variables", "admin"),
        page("about", `${t("Settings")} › ${t("About")}`, "/settings/about", "cog", "version"),
    ] as (PaletteCommand | null)[]).filter((item): item is PaletteCommand => item !== null);
}

/** Filtered and sorted commands, in section order */
const flat = computed<PaletteCommand[]>(() => {
    if (!isOpen.value) {
        return [];
    }

    let text = query.value.trim();
    const commandsOnly = text.startsWith(">");
    if (commandsOnly) {
        text = text.slice(1).trim();
    }

    const all = [
        ...contributedCommands(),
        ...(commandsOnly ? [] : stackCommands()),
        ...gotoCommands(),
    ];

    const result: PaletteCommand[] = [];
    for (const section of SECTION_ORDER) {
        let items = all.filter(command => command.section === section);

        if (text) {
            items = items
                .map(command => ({
                    command,
                    score: matchScore(text, `${command.label} ${command.hint ?? ""} ${command.keywords ?? ""}`),
                }))
                .filter((item): item is { command: PaletteCommand; score: number } => item.score !== null)
                .sort((a, b) => b.score - a.score)
                .map(item => item.command);
        } else if (section === "stacks") {
            items = items.slice(0, STACK_LIMIT);
        }
        result.push(...items);
    }
    return result;
});

/** `flat`, grouped by section for rendering */
const groups = computed(() => {
    const list: { section: CommandSection; title: string; entries: Entry[] }[] = [];
    flat.value.forEach((command, index) => {
        let group = list.find(g => g.section === command.section);
        if (!group) {
            group = {
                section: command.section,
                title: sectionTitles.value[command.section],
                entries: [],
            };
            list.push(group);
        }
        group.entries.push({
            command,
            index,
        });
    });
    return list;
});

const activeItem = computed(() => flat.value[activeIndex.value]);

watch(query, () => {
    activeIndex.value = 0;
});

/**
 * DOM id of an option
 * @param item Entry or command
 * @returns The id
 */
function optionId(item: Entry | PaletteCommand): string {
    const id = "command" in item ? item.command.id : item.id;
    return `${listId}-${id.replace(/[^\w-]/g, "_")}`;
}

/**
 * Keep the active option in view
 * @returns {Promise<void>}
 */
async function scrollActiveIntoView() {
    await nextTick();
    const item = activeItem.value;
    if (item) {
        document.getElementById(optionId(item))?.scrollIntoView({ block: "nearest" });
    }
}

/**
 * Run a command and close
 * @param command The command
 * @returns {void}
 */
function run(command: PaletteCommand) {
    isOpen.value = false;
    command.run();
}

/**
 * Arrow keys move, Enter runs. Escape is handled by DkModal.
 * @param event Keyboard event
 * @returns {void}
 */
function onKeydown(event: KeyboardEvent) {
    const count = flat.value.length;
    if (event.key === "ArrowDown" && count > 0) {
        event.preventDefault();
        activeIndex.value = (activeIndex.value + 1) % count;
        scrollActiveIntoView();
    } else if (event.key === "ArrowUp" && count > 0) {
        event.preventDefault();
        activeIndex.value = (activeIndex.value - 1 + count) % count;
        scrollActiveIntoView();
    } else if (event.key === "Enter" && activeItem.value) {
        event.preventDefault();
        run(activeItem.value);
    }
}

/**
 * Open the palette
 * @returns {void}
 */
function open() {
    activeIndex.value = 0;
    isOpen.value = true;
}

/**
 * Global shortcut: Ctrl+K / ⌘K toggles. Listens in the capture phase, as
 * terminals and editors stop key events; a terminal that takes input keeps
 * Ctrl+K (it clears the line in a shell).
 * @param event Keyboard event
 * @returns {void}
 */
function onGlobalKeydown(event: KeyboardEvent) {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        const target = event.target as HTMLElement | null;
        if (!isOpen.value && target?.closest?.("[data-terminal-input]")) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (isOpen.value) {
            isOpen.value = false;
        } else {
            open();
        }
    }
}

let stopListening: (() => void) | undefined;

onMounted(() => {
    document.addEventListener("keydown", onGlobalKeydown, true);
    stopListening = onOpenPalette(open);
});

onBeforeUnmount(() => {
    document.removeEventListener("keydown", onGlobalKeydown, true);
    stopListening?.();
});

defineExpose({
    open,
});
</script>

<style lang="scss">
// Unscoped: rendered inside DkModal, which is teleported to <body>.
.modal-dialog.dk-palette {
    max-width: 640px;
    margin-top: 12vh;

    .modal-content {
        overflow: hidden;
        border-radius: var(--dk-radius-lg);
        background-color: var(--dk-color-surface);
        border: 1px solid var(--dk-color-border);
        box-shadow: var(--dk-shadow-overlay);
    }

    .modal-body {
        padding: 0;
    }
}

.dk-palette__search {
    display: flex;
    align-items: center;
    gap: var(--dk-space-3);
    padding: var(--dk-space-3) var(--dk-space-4);
    border-bottom: 1px solid var(--dk-color-border);
}

.dk-palette__search-icon {
    color: var(--dk-color-placeholder);
}

.dk-palette__input {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--dk-color-text-strong);
    font-size: var(--dk-font-size-lg);

    &::placeholder {
        color: var(--dk-color-text-subtle);
    }
}

.dk-palette__kbd {
    display: inline-block;
    min-width: 1.5em;
    padding: 0 0.4em;
    margin-right: 0.2em;
    border: 1px solid var(--dk-color-border-strong);
    border-radius: var(--dk-radius-xs);
    background: var(--dk-color-surface-sunken);
    color: var(--dk-color-text-muted);
    font-family: var(--dk-font-sans);
    font-size: var(--dk-font-size-xs);
    line-height: 1.6;
    text-align: center;
}

.dk-palette__list {
    max-height: min(420px, 55vh);
    overflow-y: auto;
    padding: var(--dk-space-2);
}

.dk-palette__section {
    padding: var(--dk-space-2) var(--dk-space-3) var(--dk-space-1);
    color: var(--dk-color-text-subtle);
    font-size: var(--dk-font-size-xs);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
}

.dk-palette__item {
    display: flex;
    align-items: center;
    gap: var(--dk-space-3);
    padding: var(--dk-space-2) var(--dk-space-3);
    border-radius: var(--dk-radius-sm);
    color: var(--dk-color-text);
    cursor: pointer;

    &.active {
        background-color: var(--dk-color-selected);
        color: var(--dk-color-text-strong);
    }
}

.dk-palette__icon {
    color: var(--dk-color-text-muted);
}

.dk-palette__label {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.dk-palette__hint {
    color: var(--dk-color-text-subtle);
    font-size: var(--dk-font-size-sm);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.dk-palette__status {
    margin-left: auto;
}

.dk-palette__empty {
    padding: var(--dk-space-6) var(--dk-space-3);
    color: var(--dk-color-text-muted);
    text-align: center;
}

.dk-palette__footer {
    display: flex;
    gap: var(--dk-space-4);
    padding: var(--dk-space-2) var(--dk-space-4);
    border-top: 1px solid var(--dk-color-border);
    color: var(--dk-color-text-subtle);
    font-size: var(--dk-font-size-xs);

    @media (max-width: 575.98px) {
        display: none;
    }
}
</style>

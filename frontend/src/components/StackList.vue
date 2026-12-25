<template>
    <div class="stack-panel" :class="{ 'page-mode': filters }">
        <div class="stack-panel__head">
            <div class="search">
                <font-awesome-icon icon="search" class="search__icon" aria-hidden="true" />
                <input
                    v-model="searchText"
                    class="search__input"
                    type="search"
                    autocomplete="off"
                    :placeholder="$t('searchStacks')"
                    :aria-label="$t('searchStacks')"
                />
                <button v-if="searchText !== ''" type="button" class="search__clear" :aria-label="$t('Clear')" @click="clearSearchText">
                    <font-awesome-icon icon="times" />
                </button>
                <button v-else-if="!filters" type="button" class="search__kbd" :title="$t('commandPalette')" :aria-label="$t('commandPalette')" @click="openPalette">
                    {{ shortcutLabel }}
                </button>
            </div>

            <div class="status-filters" role="group" :aria-label="$t('Status')">
                <button
                    v-for="item in statusFilters"
                    :key="item.value"
                    type="button"
                    class="status-chip"
                    :class="{ active: statusFilter === item.value }"
                    :aria-pressed="statusFilter === item.value"
                    @click="statusFilter = item.value"
                >
                    <DkStatus v-if="item.status !== undefined" :status="item.status" decorative />
                    <span class="status-chip__label">{{ item.label }}</span> <span class="status-chip__count">{{ item.count }}</span>
                </button>
            </div>
        </div>

        <div class="stack-list">
            <div v-if="agentStackList[0] && agentStackList[0].stacks.length === 0" class="text-center mt-3">
                <router-link to="/compose">{{ $t("addFirstStackMsg") }}</router-link>
            </div>

            <section v-for="agent in agentStackList" :key="agent.endpoint" class="host-group">
                <component
                    :is="collapsible ? 'button' : 'div'"
                    :type="collapsible ? 'button' : undefined"
                    class="host-group__head"
                    :aria-expanded="collapsible ? !isClosed(agent.endpoint) : undefined"
                    @click="collapsible && toggleAgent(agent.endpoint)"
                >
                    <font-awesome-icon v-if="collapsible" :icon="isClosed(agent.endpoint) ? 'chevron-right' : 'chevron-down'" class="host-group__chevron" aria-hidden="true" />
                    <span class="host-group__name">{{ hostName(agent.endpoint) }}</span>
                    <span class="host-group__state" :class="`host-group__state--${hostStatus(agent.endpoint)}`">
                        {{ $t(hostStatus(agent.endpoint)) }}
                    </span>
                </component>

                <template v-if="!isClosed(agent.endpoint)">
                    <StackListItem
                        v-for="item in agent.stacks"
                        :key="item.name"
                        :stack="item"
                        :detailed="filters"
                    />
                </template>
            </section>
        </div>
    </div>
</template>

<script>
import StackListItem from "../components/StackListItem.vue";
import DkStatus from "./ui/DkStatus.vue";
import { openPalette } from "./palette/commands";
import { CREATED_FILE, CREATED_STACK, EXITED, RUNNING, UNKNOWN } from "../../../common/util-common";
import { releaseHosts, useHosts } from "./hostData";

/** Sort order of statuses: running first */
const STATUS_ORDER = [ RUNNING, EXITED, CREATED_STACK, CREATED_FILE, UNKNOWN ];

export default {
    components: {
        StackListItem,
        DkStatus,
    },
    props: {
        /** Full-page list (mobile stacks page) with two-line rows, instead of the sidebar */
        filters: {
            type: Boolean,
        },
    },
    data() {
        return {
            searchText: "",
            /** "all", or a group from statusGroup() */
            statusFilter: "all",
            /** Endpoints whose group is collapsed */
            closedAgents: {},
        };
    },
    computed: {
        /**
         * Stacks after search and status filter, sorted and grouped by
         * endpoint, with this host first and the rest alphabetically
         * @returns {{endpoint: string, stacks: object[]}[]} Groups
         */
        agentStackList() {
            const query = this.searchText.toLowerCase();
            const stacks = Object.values(this.$root.completeStackList).filter(stack => {
                // finds stack name, tag name or tag value
                const searchMatch = query === ""
                    || stack.name.toLowerCase().includes(query)
                    || stack.tags?.some(tag => tag.name.toLowerCase().includes(query) || tag.value?.toLowerCase().includes(query));
                const statusMatch = this.statusFilter === "all" || this.statusGroup(stack) === this.statusFilter;
                return searchMatch && statusMatch;
            });

            stacks.sort((a, b) => {
                // stacks managed by Kontama first
                if (a.isManagedByKontama !== b.isManagedByKontama) {
                    return a.isManagedByKontama ? -1 : 1;
                }
                const order = (stack) => {
                    const index = STATUS_ORDER.indexOf(stack.status);
                    return index === -1 ? STATUS_ORDER.length : index;
                };
                return order(a) - order(b) || a.name.localeCompare(b.name);
            });

            const groups = new Map();
            for (const stack of stacks) {
                const endpoint = stack.endpoint || "current";
                if (!groups.has(endpoint)) {
                    groups.set(endpoint, []);
                }
                groups.get(endpoint).push(stack);
            }

            return [ ...groups.entries() ]
                .map(([ endpoint, list ]) => ({
                    endpoint,
                    stacks: list,
                }))
                .sort((a, b) => {
                    if (a.endpoint === "current") {
                        return -1;
                    } else if (b.endpoint === "current") {
                        return 1;
                    }
                    return a.endpoint.localeCompare(b.endpoint);
                });
        },

        /**
         * Chips for the status filter, with the number of stacks in each
         * @returns {object[]} Value, label, count and a status for the shape
         */
        statusFilters() {
            const stacks = Object.values(this.$root.completeStackList);
            const count = (group) => stacks.filter(stack => this.statusGroup(stack) === group).length;
            return [
                {
                    value: "all",
                    label: this.$t("all"),
                    count: stacks.length,
                },
                {
                    value: "active",
                    status: RUNNING,
                },
                {
                    value: "exited",
                    status: EXITED,
                },
                {
                    value: "inactive",
                    status: CREATED_STACK,
                },
            ].map(item => item.label ? item : {
                ...item,
                label: this.$t(item.value),
                count: count(item.value),
            });
        },

        /** Host groups can be folded once there is more than one */
        collapsible() {
            return this.$root.agentCount > 1;
        },

        /** Shortcut shown in the search field */
        shortcutLabel() {
            return /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : `${this.$t("ctrlKey")} K`;
        },
    },
    created() {
        // Containers up and CPU for the rows
        useHosts(this.$root);
    },
    unmounted() {
        releaseHosts();
    },
    methods: {

        /**
         * Which status chip a stack falls under, matching its status shape
         * @param {object} stack Stack
         * @returns {string} "active", "exited" or "inactive"
         */
        statusGroup(stack) {
            if (stack.status === RUNNING) {
                return "active";
            } else if (stack.status === EXITED) {
                return "exited";
            }
            return "inactive";
        },

        /**
         * Group heading for an endpoint
         * @param {string} endpoint Endpoint, "current" for this host
         * @returns {string} Name
         */
        hostName(endpoint) {
            if (endpoint === "current") {
                return this.$t("thisHost");
            }
            return this.$root.endpointDisplayFunction(endpoint);
        },

        /**
         * Connection state of an endpoint
         * @param {string} endpoint Endpoint, "current" for this host
         * @returns {string} "online", "offline" or "connecting"
         */
        hostStatus(endpoint) {
            const status = this.$root.agentStatusList[endpoint === "current" ? "" : endpoint];
            return [ "online", "offline" ].includes(status) ? status : "connecting";
        },

        isClosed(endpoint) {
            return this.collapsible && !!this.closedAgents[endpoint];
        },

        toggleAgent(endpoint) {
            this.closedAgents[endpoint] = !this.closedAgents[endpoint];
        },

        clearSearchText() {
            this.searchText = "";
        },

        openPalette() {
            openPalette();
        },
    },
};
</script>

<style lang="scss" scoped>
.stack-panel {
    display: flex;
    flex-direction: column;
    min-height: 0;
    height: 100%;

    &.page-mode {
        height: auto;
    }
}

.stack-panel__head {
    display: flex;
    flex-direction: column;
    gap: var(--dk-space-3);
    padding-bottom: var(--dk-space-3);
}

.search {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    height: 36px;
    padding: 0 var(--dk-space-2) 0 var(--dk-space-3);
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-sm);
    background-color: var(--dk-color-surface-sunken);
    transition: border-color var(--dk-duration-fast);

    &:focus-within {
        border-color: var(--dk-color-action);
    }

    .page-mode & {
        height: 44px;
    }
}

.search__icon {
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);
}

.search__input {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--dk-color-text);
    font-size: var(--dk-font-size-md);

    &::-webkit-search-cancel-button {
        display: none;
    }
}

.search__clear,
.search__kbd {
    flex: none;
    border: 0;
    background: transparent;
    color: var(--dk-color-text-muted);
}

.search__kbd {
    padding: 0 0.45em;
    border: 1px solid var(--dk-color-border-strong);
    border-radius: var(--dk-radius-xs);
    font-size: var(--dk-font-size-xs);
    line-height: 1.6;

    &:hover {
        color: var(--dk-color-text-strong);
    }
}

.status-filters {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;

    .page-mode & {
        flex-wrap: nowrap;
        overflow-x: auto;
    }
}

.status-chip {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 0.35em;
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-pill);
    background: transparent;
    color: var(--dk-color-text);
    padding: 1px var(--dk-space-2);
    font-size: var(--dk-font-size-xs);

    .page-mode & {
        padding: var(--dk-space-1) var(--dk-space-3);
        font-size: var(--dk-font-size-sm);
    }

    &:hover {
        border-color: var(--dk-color-border-strong);
    }

    &.active {
        background: var(--dk-color-selected);
        border-color: var(--dk-color-action);
        color: var(--dk-color-text-strong);
    }
}

// Status words are lowercase so they read well inside sentences
.status-chip__label {
    display: inline-block;

    &::first-letter {
        text-transform: uppercase;
    }
}

.status-chip__count {
    color: var(--dk-color-text-muted);
}

.stack-list {
    // Its own containing block: absolutely placed children (the visually hidden
    // status texts) then stay inside the scrolling list instead of making the page taller
    position: relative;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    margin: 0 calc(-1 * var(--dk-space-2));
    padding: 0 var(--dk-space-2);

    .page-mode & {
        overflow: visible;
        margin: 0;
        padding: 0;
    }
}

.host-group + .host-group {
    margin-top: var(--dk-space-4);
}

.host-group__head {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    width: 100%;
    padding: var(--dk-space-2) var(--dk-space-3);
    border: 0;
    background: transparent;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    font-weight: 600;
    text-align: left;
}

.host-group__chevron {
    width: 10px;
}

.host-group__name {
    margin-right: auto;
}

.host-group__state {
    display: inline-flex;
    align-items: center;
    gap: 0.4em;
    font-weight: 400;
    letter-spacing: 0;
    text-transform: none;

    // Dot for online, square for offline, ring while connecting
    &::before {
        content: "";
        width: 6px;
        height: 6px;
        border-radius: 50%;
        border: 1px solid currentColor;
    }

    &--online::before {
        background-color: var(--dk-color-status-active);
        border-color: var(--dk-color-status-active);
    }

    &--offline::before {
        border-radius: 1px;
        background-color: var(--dk-color-status-exited);
        border-color: var(--dk-color-status-exited);
    }
}
</style>

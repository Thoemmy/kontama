<template>
    <div class="dashboard" :class="{ 'dashboard--mobile': $root.isMobile }">
        <!-- Desktop: stack sidebar, while on a stack, to switch between stacks -->
        <!-- Desktop: stack sidebar, while on a stack, to switch between stacks; it folds to a slim strip (remembered) -->
        <aside v-if="!$root.isMobile && inStackArea && stackListFolded" class="sidebar sidebar--folded" :aria-label="$t('stacks')">
            <button type="button" class="sidebar__fold" :title="$t('stackListExpand')" :aria-label="$t('stackListExpand')" aria-expanded="false" aria-controls="stack-sidebar" @click="toggleStackList">
                <font-awesome-icon icon="angles-right" fixed-width aria-hidden="true" />
            </button>
        </aside>
        <aside v-else-if="!$root.isMobile && inStackArea" id="stack-sidebar" class="sidebar" :aria-label="$t('stacks')">
            <div class="sidebar__head">
                <h2 class="sidebar__title">{{ $t("stacks") }}</h2>
                <DkButton needs="editor" to="/compose" variant="primary" size="sm" icon="plus">{{ $t("newStack") }}</DkButton>
                <button type="button" class="sidebar__fold" :title="$t('stackListCollapse')" :aria-label="$t('stackListCollapse')" aria-expanded="true" aria-controls="stack-sidebar" @click="toggleStackList">
                    <font-awesome-icon icon="angles-left" fixed-width aria-hidden="true" />
                </button>
            </div>
            <StackList />
        </aside>

        <div class="page">
            <!-- Desktop: top bar -->
            <header v-if="!$root.isMobile" class="topbar">
                <nav class="topbar__crumbs" :aria-label="$t('breadcrumb')">
                    <ol>
                        <li v-for="(crumb, index) in breadcrumbs" :key="index" :aria-current="index === breadcrumbs.length - 1 ? 'page' : undefined">
                            <router-link v-if="crumb.to && index < breadcrumbs.length - 1" :to="crumb.to">{{ crumb.label }}</router-link>
                            <template v-else>{{ crumb.label }}</template>
                        </li>
                    </ol>
                </nav>

                <DkButton v-if="hasNewVersion" href="https://github.com/Thoemmy/kontama/releases" target="_blank" variant="warning" size="sm" icon="arrow-alt-circle-up">
                    {{ $t("newUpdate") }}
                </DkButton>

                <HostSwitcher />

                <button type="button" class="topbar__search" :aria-label="$t('commandPalette')" @click="openPalette">
                    <font-awesome-icon icon="search" aria-hidden="true" />
                    <span class="topbar__search-text">{{ $t("searchOrJump") }}</span>
                    <kbd class="topbar__kbd">{{ shortcut }}</kbd>
                </button>

                <DkNotificationCenter />

                <DkMenu class="topbar__help" align="end" :aria-label="$t('help')">
                    <template #trigger="{ attrs, toggle }">
                        <button type="button" class="topbar__icon-btn" v-bind="attrs" :title="$t('help')" :aria-label="$t('help')" @click="toggle">
                            <font-awesome-icon icon="circle-question" aria-hidden="true" />
                        </button>
                    </template>
                    <DkMenuItem icon="book" href="https://github.com/Thoemmy/kontama/blob/master/docs/README.md" target="_blank">{{ $t("documentation") }}</DkMenuItem>
                    <DkMenuItem icon="circle-exclamation" href="https://github.com/Thoemmy/kontama/issues" target="_blank">{{ $t("reportIssue") }}</DkMenuItem>
                    <DkMenuItem icon="keyboard" @click="openPalette">{{ $t("commandPalette") }} · {{ shortcut }}</DkMenuItem>
                    <DkMenuDivider />
                    <DkMenuItem icon="info-circle" to="/settings/about">{{ $t("aboutKontama") }}</DkMenuItem>
                </DkMenu>

                <DkMenu class="topbar__user" menu-class="topbar__user-menu" align="end" :aria-label="$t('account')">
                    <template #trigger="{ attrs, toggle }">
                        <button type="button" class="topbar__user-btn" v-bind="attrs" @click="toggle">
                            <span class="topbar__avatar" aria-hidden="true">{{ $root.usernameFirstChar }}</span>
                            <span class="topbar__username">{{ $root.username ?? $t("account") }}</span>
                            <font-awesome-icon icon="chevron-down" class="topbar__chevron" aria-hidden="true" />
                        </button>
                    </template>

                    <li role="none" class="topbar__who">
                        <span class="topbar__who-name">{{ $root.username ?? $t("signedInDispDisabled") }}</span>
                        <span v-if="$root.userRole" class="topbar__role">{{ $t(`role_${$root.userRole}`) }}</span>
                    </li>
                    <DkMenuDivider />
                    <DkMenuItem to="/settings/account" icon="user">{{ $t("myProfile") }}</DkMenuItem>
                    <DkMenuItem to="/settings" icon="cog">{{ $t("Settings") }}</DkMenuItem>
                    <DkMenuDivider />
                    <DkMenuItem icon="sign-out-alt" @click="$root.logout">{{ $t("Logout") }}</DkMenuItem>
                </DkMenu>
            </header>

            <!-- System banners: one style for all -->
            <div v-if="connectionLost || hostGone || readOnly" class="banners">
                <DkBanner v-if="connectionLost" tone="danger" icon="plug" class="lost-connection">
                    {{ $root.socketIO.connectionErrorMsg }}
                    <div v-if="$root.socketIO.showReverseProxyGuide">
                        {{ $t("reverseProxyMsg1") }} <a href="https://github.com/louislam/uptime-kuma/wiki/Reverse-Proxy" target="_blank">{{ $t("reverseProxyMsg2") }}</a>
                    </div>
                </DkBanner>
                <!-- Not while the connection to Kontama itself is lost: then every host is -->
                <DkBanner v-else-if="hostGone" tone="warning" icon="plug" class="host-gone">
                    {{ $t(hostGone.unknown ? "hostUnknownBanner" : "hostOfflineBanner", [ hostGone.name ]) }}
                    <template #actions>
                        <DkButton size="sm" variant="outline-neutral" @click="showThisHost">{{ $t("hostShowThis") }}</DkButton>
                    </template>
                </DkBanner>
                <DkBanner v-if="readOnly" tone="info" icon="eye" class="readonly-banner">
                    {{ $t("readOnlyBanner") }}
                </DkBanner>
            </div>

            <div ref="container" class="page__body">
                <!-- Keyed on the path so a new page gets a fresh component; query changes (stack tabs) keep it -->
                <router-view :key="$route.path" :calculatedHeight="height" />
            </div>
        </div>
    </div>
</template>

<script>
import { compareVersions } from "compare-versions";
import StackList from "../components/StackList.vue";
import DkButton from "../components/ui/DkButton.vue";
import DkBanner from "../components/ui/DkBanner.vue";
import DkMenu from "../components/ui/DkMenu.vue";
import DkMenuItem from "../components/ui/DkMenuItem.vue";
import DkMenuDivider from "../components/ui/DkMenuDivider.vue";
import DkNotificationCenter from "../components/ui/DkNotificationCenter.vue";
import HostSwitcher from "../components/HostSwitcher.vue";
import { ALL_HOSTS, hostLink, hostScope, switchedTo } from "../hosts";
import { openPalette } from "../components/palette/commands";
import { SETTINGS_PAGES } from "../components/settings/context";

/** localStorage key: the stack list beside a stack is folded */
const STACK_LIST_KEY = "stackListFolded";

export default {
    components: {
        StackList,
        DkButton,
        DkBanner,
        DkMenu,
        DkMenuItem,
        DkMenuDivider,
        DkNotificationCenter,
        HostSwitcher,
    },
    data() {
        return {
            height: 0,
            stackListFolded: localStorage.getItem(STACK_LIST_KEY) === "1",
        };
    },
    computed: {
        /**
         * The connection to the server is gone (not while connecting for the first time)
         * @returns {boolean} Lost
         */
        connectionLost() {
            return !this.$root.socketIO.connected && !this.$root.socketIO.firstConnect;
        },

        /**
         * What the page shows about a host (frontend/src/hosts.ts)
         * @returns {{host: string, all: boolean} | null} Scope
         */
        hostScope() {
            return hostScope(this.$route, this.$root.can("admin"));
        },

        /**
         * The host the page is about can't answer: offline, or not connected here any more
         * @returns {{name: string, unknown: boolean} | null} The host
         */
        hostGone() {
            const host = this.hostScope?.host;
            if (!host || host === ALL_HOSTS || this.$root.agentCount === 0) {
                return null;
            }
            if (!(host in this.$root.agentList)) {
                return {
                    name: host,
                    unknown: true,
                };
            }
            return this.$root.agentStatusList[host] === "offline" ? {
                name: this.$root.endpointDisplayFunction(host),
                unknown: false,
            } : null;
        },

        /**
         * Viewers can look but not change anything
         * @returns {boolean} Read-only
         */
        readOnly() {
            return this.$root.userRole === "viewer";
        },

        /**
         * The palette's shortcut as this system writes it
         * @returns {string} Ctrl K or ⌘K
         */
        shortcut() {
            return /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";
        },

        /**
         * On a stack (or making one): the stack list shows as a sidebar
         * @returns {boolean} In the stack area
         */
        inStackArea() {
            return this.$route.path.startsWith("/compose") || this.$route.path.startsWith("/terminal");
        },

        /**
         * Where the page sits, for the top bar
         * @returns {{label: string, to?: string}[]} Crumbs, the last is the current page
         */
        breadcrumbs() {
            const route = this.$route;
            const path = route.path;
            const params = route.params;
            const host = (endpoint) => endpoint ? this.$root.endpointDisplayFunction(endpoint) : this.$t("thisHost");

            // Stacks live under the Stacks page; the host shows only when
            // there is more than one
            const home = {
                label: this.$t("stacks"),
                to: "/stacks",
            };
            const hostCrumb = (endpoint) => this.$root.agentCount > 1 ? [{ label: host(endpoint) }] : [];

            if (path.startsWith("/compose")) {
                if (!params.stackName) {
                    return [ home, { label: this.$t("newStack") }];
                }
                return [
                    home,
                    ...hostCrumb(params.endpoint),
                    { label: params.stackName },
                ];
            }
            if (path.startsWith("/terminal")) {
                const stackUrl = `/compose/${params.stackName}` + (params.endpoint ? `/${params.endpoint}` : "");
                return [
                    home,
                    ...hostCrumb(params.endpoint),
                    {
                        label: params.stackName,
                        to: stackUrl,
                    },
                    { label: params.serviceName },
                ];
            }
            if (path.startsWith("/console")) {
                return [{ label: this.$t("console") }];
            }
            // An image's page: under Images; the host switcher beside the crumbs says which host
            if (path.startsWith("/images/") && params.id) {
                const id = String(params.id);
                return [
                    { label: this.$t("images"),
                        to: this.hostLink("/images") },
                    { label: this.$root.pageCrumb || (id.startsWith("sha256:") ? id.slice(7, 19) : id) },
                ];
            }
            // A volume's page: under Volumes
            if (path.startsWith("/volumes/") && params.name) {
                return [
                    { label: this.$t("volumes"),
                        to: this.hostLink("/volumes") },
                    { label: params.name },
                ];
            }
            if (path.startsWith("/logs")) {
                const tab = [ "audit", "server" ].includes(String(params.tab)) ? String(params.tab) : "activity";
                return [
                    { label: this.$t("logsTitle"),
                        to: "/logs" },
                    { label: this.$t(`logsTab_${tab}`) },
                ];
            }
            const titles = {
                "/images": "images",
                "/volumes": "volumes",
                "/networks": "networks",
                "/backups": "backups",
                "/security": "Security",
            };
            const page = Object.keys(titles).find(prefix => path.startsWith(prefix));
            if (page) {
                return [{ label: this.$t(titles[page]) }];
            }
            if (path === "/stacks") {
                return [{ label: this.$t("stacks") }];
            }
            if (path.startsWith("/templates")) {
                return [
                    { label: this.$t("stacks"),
                        to: "/stacks" },
                    { label: this.$t("appTemplates") },
                ];
            }
            if (path.startsWith("/settings")) {
                const key = path.split("/")[2];
                const settingsPage = SETTINGS_PAGES.flatMap(group => group.pages).find(item => item.key === key);
                return [
                    { label: this.$t("Settings"),
                        to: settingsPage ? "/settings" : undefined },
                    ...(settingsPage ? [{ label: this.$t(settingsPage.title) }] : []),
                ];
            }
            return [{ label: this.$t("overview") }];
        },

        hasNewVersion() {
            if (this.$root.info.latestVersion && this.$root.info.version) {
                return compareVersions(this.$root.info.latestVersion, this.$root.info.version) >= 1;
            }
            return false;
        },
    },
    mounted() {
        this.height = this.$refs.container.offsetHeight;
    },
    methods: {
        openPalette,
        hostLink,

        /**
         * From a host that can't answer to this one
         * @returns {void}
         */
        showThisHost() {
            this.$router.push(switchedTo(this.$route, "", this.hostScope.all));
        },

        /**
         * Fold or unfold the stack list beside a stack; remembered in this browser
         * @returns {void}
         */
        toggleStackList() {
            this.stackListFolded = !this.stackListFolded;
            localStorage.setItem(STACK_LIST_KEY, this.stackListFolded ? "1" : "0");
        },
    },
};
</script>

<style lang="scss" scoped>
$sidebar-width: 280px;

.dashboard {
    display: flex;
    min-height: 100vh;

    &--mobile {
        display: block;
        min-height: 0;
    }
}

.sidebar {
    position: sticky;
    top: 0;
    display: flex;
    flex: none;
    flex-direction: column;
    width: $sidebar-width;
    height: 100vh;
    padding: var(--dk-space-4) var(--dk-space-3) 0;
    border-right: 1px solid var(--dk-color-border);
    background-color: var(--dk-color-surface);

    @media (max-width: 1199.98px) {
        width: 240px;
    }
}

.sidebar__head {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    margin-bottom: var(--dk-space-4);

    .sidebar__title {
        flex: 1;
    }
}

// Folded: a slim strip with the button to bring the list back
.sidebar--folded {
    width: 48px;
    align-items: center;
    padding-right: 0;
    padding-left: 0;

    @media (max-width: 1199.98px) {
        width: 48px;
    }
}

.sidebar__fold {
    display: inline-flex;
    flex: none;
    width: 32px;
    height: 32px;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: 0;
    border-radius: var(--dk-radius-sm);
    background: transparent;
    color: var(--dk-color-text-muted);

    &:hover {
        background-color: var(--dk-color-surface-sunken);
        color: var(--dk-color-text-strong);
    }

    &:focus-visible {
        outline: 2px solid var(--dk-color-action, var(--dk-color-accent));
        outline-offset: 2px;
    }
}

.sidebar__title {
    margin: 0;
    color: var(--dk-color-text-strong);
    font-size: var(--dk-font-size-base);
    font-weight: 600;
}

.page {
    flex: 1;
    min-width: 0;
}

.topbar {
    // Above the system banners below it, so the user menu opens over them
    z-index: calc(var(--dk-z-sticky) + 1);
    position: sticky;
    top: 0;
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    min-height: 56px;
    padding: var(--dk-space-2) var(--dk-space-6);
    border-bottom: 1px solid var(--dk-color-border);
    background-color: var(--dk-color-bg);
}

.topbar__crumbs {
    flex: 1;
    min-width: 0;
    margin-right: auto;

    ol {
        display: flex;
        margin: 0;
        padding: 0;
        list-style: none;
        font-size: var(--dk-font-size-md);
        white-space: nowrap;
    }

    li {
        overflow: hidden;
        text-overflow: ellipsis;
        color: var(--dk-color-text-muted);

        & + li::before {
            content: "/";
            padding: 0 var(--dk-space-2);
            color: var(--dk-color-text-faint);
        }

        &[aria-current="page"] {
            color: var(--dk-color-text-strong);
        }
    }

    a {
        color: inherit;
        text-decoration: none;

        &:hover {
            color: var(--dk-color-text-strong);
        }
    }
}

.topbar__search {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    width: 280px;
    height: 34px;
    padding: 0 var(--dk-space-2) 0 var(--dk-space-3);
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-md);
    background-color: var(--dk-color-surface);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-md);
    text-align: left;

    &:hover {
        border-color: var(--dk-color-border-strong);
        color: var(--dk-color-text);
    }

    @media (max-width: 1199.98px) {
        width: 200px;
    }
}

.topbar__search-text {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.topbar__kbd {
    padding: 1px 6px;
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-xs);
    background: var(--dk-color-surface-sunken);
    color: var(--dk-color-text-muted);
    font-family: inherit;
    font-size: var(--dk-font-size-xs);
}

.topbar__icon-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 34px;
    height: 34px;
    border: 0;
    border-radius: var(--dk-radius-md);
    background: none;
    color: var(--dk-color-text-muted);
    font-size: 17px;

    &:hover,
    &[aria-expanded="true"] {
        background-color: var(--dk-color-surface);
        color: var(--dk-color-text-strong);
    }
}

.topbar__user-btn {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    height: 34px;
    padding: 0 var(--dk-space-2) 0 3px;
    border: 1px solid transparent;
    border-radius: 999px;
    background: none;
    color: var(--dk-color-text);
    font-size: var(--dk-font-size-md);

    &:hover,
    &[aria-expanded="true"] {
        border-color: var(--dk-color-border);
        background-color: var(--dk-color-surface);
    }
}

.topbar__avatar {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background-color: var(--dk-color-action);
    color: var(--dk-color-text-on-action);
    font-size: var(--dk-font-size-sm);
    font-weight: 600;
}

.topbar__username {
    max-width: 160px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.topbar__chevron {
    color: var(--dk-color-text-muted);
    font-size: 11px;
}

.topbar__who {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    padding: var(--dk-space-2) var(--dk-space-3);
}

.topbar__who-name {
    color: var(--dk-color-text-strong);
    font-weight: 600;
}

.topbar__role {
    padding: 0 6px;
    border: 1px solid var(--dk-color-border);
    border-radius: 999px;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    line-height: 18px;
}

.banners {
    z-index: var(--dk-z-sticky);
    position: sticky;
    top: 56px;

    .dashboard--mobile & {
        top: 0;
    }
}

.page__body {
    padding: var(--dk-space-6);

    .dashboard--mobile & {
        padding: 0 var(--dk-space-3);
    }
}
</style>

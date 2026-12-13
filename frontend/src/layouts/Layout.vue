<template>
    <div :class="classes">
        <div v-if="! $root.socketIO.connected && ! $root.socketIO.firstConnect" class="lost-connection">
            <div class="container-fluid">
                {{ $root.socketIO.connectionErrorMsg }}
                <div v-if="$root.socketIO.showReverseProxyGuide">
                    {{ $t("reverseProxyMsg1") }} <a href="https://github.com/louislam/uptime-kuma/wiki/Reverse-Proxy" target="_blank">{{ $t("reverseProxyMsg2") }}</a>
                </div>
            </div>
        </div>

        <!-- Desktop: labelled sidebar, grouped; folds to an icon rail -->
        <nav v-if="! $root.isMobile && $root.loggedIn" class="rail" :class="{ 'rail--collapsed': navCollapsed }" :aria-label="$t('Navigation')">
            <router-link to="/" class="rail__logo" :title="'Kontama'">
                <img width="28" height="28" src="/icon.svg" alt="" aria-hidden="true">
                <span class="rail__brand" :class="{ 'visually-hidden': navCollapsed }">Kontama</span>
            </router-link>

            <div class="rail__scroll">
                <div v-for="group in navGroups" :key="group.key" class="rail__group">
                    <p v-if="! navCollapsed" class="rail__group-title">{{ group.label }}</p>
                    <router-link v-for="item in group.items" :key="item.to" :to="item.to" class="rail__item" active-class="" exact-active-class="" :class="{ active: item.active }" :title="navCollapsed ? item.label : undefined" :aria-label="item.label" :aria-current="item.active ? 'page' : undefined">
                        <font-awesome-icon :icon="item.icon" fixed-width aria-hidden="true" class="rail__icon" />
                        <span v-if="! navCollapsed" class="rail__label">{{ item.label }}</span>
                        <span v-if="item.count" class="rail__count" :title="item.countTitle" aria-hidden="true">{{ item.count }}</span>
                    </router-link>
                </div>
            </div>

            <DkMenu class="rail__account" menu-class="rail__menu" :aria-label="$t('account')">
                <template #trigger="{ attrs, toggle }">
                    <button type="button" class="rail__avatar" v-bind="attrs" :title="$root.username ?? $t('account')" :aria-label="$root.username ?? $t('account')" @click="toggle">
                        {{ $root.usernameFirstChar }}
                    </button>
                </template>

                <li role="none">
                    <i18n-t v-if="$root.username != null" tag="span" keypath="signedInDisp" class="dropdown-item-text">
                        <strong>{{ $root.username }}</strong>
                    </i18n-t>
                    <span v-if="$root.username == null" class="dropdown-item-text">{{ $t("signedInDispDisabled") }}</span>
                </li>

                <DkMenuDivider />

                <DkMenuItem to="/settings/general" icon="cog">
                    {{ $t("Settings") }}
                </DkMenuItem>

                <DkMenuItem icon="sign-out-alt" @click="$root.logout">
                    {{ $t("Logout") }}
                </DkMenuItem>
            </DkMenu>

            <button type="button" class="rail__collapse" :aria-label="navCollapsed ? $t('navExpand') : $t('navCollapse')" :title="navCollapsed ? $t('navExpand') : undefined" :aria-expanded="! navCollapsed" @click="toggleNav">
                <font-awesome-icon :icon="navCollapsed ? 'angles-right' : 'angles-left'" fixed-width aria-hidden="true" class="rail__icon" />
                <span v-if="! navCollapsed" class="rail__label">{{ $t("navCollapse") }}</span>
            </button>
        </nav>

        <!-- Mobile header -->
        <header v-if="$root.isMobile" class="mobile-header">
            <router-link to="/" class="mobile-header__brand text-decoration-none">
                <img width="28" height="28" src="/icon.svg" alt="" aria-hidden="true">
                <span class="title">Kontama</span>
            </router-link>
            <button v-if="$root.loggedIn" type="button" class="mobile-header__search" :aria-label="$t('commandPalette')" @click="openPalette">
                <font-awesome-icon icon="search" />
            </button>
        </header>

        <main :class="{ 'with-rail': ! $root.isMobile && $root.loggedIn, 'with-rail--collapsed': navCollapsed }">
            <div v-if="$root.socketIO.connecting" class="container mt-5">
                <h4>{{ $t("connecting...") }}</h4>
            </div>

            <router-view v-if="$root.loggedIn" />
            <Login v-if="! $root.loggedIn && $root.allowLoginDialog" />
        </main>

        <!-- Mobile tab bar -->
        <nav v-if="$root.isMobile && $root.loggedIn && !isStackPage" class="bottom-nav" :aria-label="$t('Navigation')">
            <router-link to="/stacks" :class="{ active: isStacksRoute }">
                <div><font-awesome-icon icon="layer-group" /></div>
                {{ $t("stacks") }}
            </router-link>
            <router-link to="/" active-class="dk-parent-active">
                <div><font-awesome-icon icon="home" /></div>
                {{ $t("home") }}
            </router-link>
            <router-link to="/images">
                <div><font-awesome-icon icon="cubes" /></div>
                {{ $t("images") }}
            </router-link>
            <router-link to="/volumes" :class="{ active: $route.path.startsWith('/networks') || $route.path.startsWith('/volumes/') || $route.path.startsWith('/backups') }">
                <div><font-awesome-icon icon="hard-drive" /></div>
                {{ $t("volumes") }}
            </router-link>
            <router-link v-if="$root.can('admin')" to="/console">
                <div><font-awesome-icon icon="terminal" /></div>
                {{ $t("console") }}
            </router-link>
            <router-link to="/settings">
                <div><font-awesome-icon icon="cog" /></div>
                {{ $t("Settings") }}
            </router-link>
        </nav>

        <CommandPalette v-if="$root.loggedIn" ref="palette" />
        <EnforcementDialog v-if="$root.loggedIn" />
    </div>
</template>

<script>
import Login from "../components/Login.vue";
import CommandPalette from "../components/palette/CommandPalette.vue";
import DkMenu from "../components/ui/DkMenu.vue";
import DkMenuItem from "../components/ui/DkMenuItem.vue";
import DkMenuDivider from "../components/ui/DkMenuDivider.vue";
import { stackSummary } from "../components/hostData";
import { EXITED, RUNNING } from "../../../common/util-common";

const NAV_KEY = "navCollapsed";

export default {

    components: {
        Login,
        CommandPalette,
        DkMenu,
        DkMenuItem,
        DkMenuDivider,
    },

    data() {
        return {
            navCollapsed: localStorage.getItem(NAV_KEY) === "1",
        };
    },

    computed: {

        // Theme or Mobile
        classes() {
            const classes = {};
            classes[this.$root.theme] = true;
            classes["mobile"] = this.$root.isMobile;
            return classes;
        },

        /** The stack list and stack pages, for the mobile "Stacks" tab */
        isStacksRoute() {
            return this.$route.path === "/stacks" || this.$route.path.startsWith("/compose") || this.$route.path.startsWith("/templates");
        },

        /** A stack's page: on phones its action bar takes the tab bar's place, and "Stacks" leads back */
        isStackPage() {
            return this.$route.path.startsWith("/compose");
        },

        /**
         * Stacks that are stopped or only partly up, for the counter on "Stacks"
         * @returns {number} Count
         */
        stackProblems() {
            return Object.values(this.$root.completeStackList ?? {}).filter((stack) => {
                if (stack.status === EXITED) {
                    return true;
                }
                const summary = stackSummary(stack);
                return stack.status === RUNNING && !!summary && summary.up < summary.containers;
            }).length;
        },

        /**
         * The desktop sidebar: pages in groups
         * @returns {{key: string, label: string, items: object[]}[]} Groups
         */
        navGroups() {
            const path = this.$route.path;
            const item = (to, icon, label, active, extra = {}) => ({
                to,
                icon,
                label,
                active,
                ...extra,
            });
            return [
                {
                    key: "operate",
                    label: this.$t("navOperate"),
                    items: [
                        item("/", "home", this.$t("overview"), path === "/"),
                        item("/stacks", "layer-group", this.$t("stacks"), path === "/stacks" || path.startsWith("/compose") || path.startsWith("/terminal") || path.startsWith("/templates"), {
                            count: this.stackProblems,
                            countTitle: this.$t("navStackProblems", [ this.stackProblems ]),
                        }),
                        // The host's own shell: admins only
                        ...(this.$root.can("admin") ? [ item("/console", "terminal", this.$t("console"), path.startsWith("/console")) ] : []),
                    ],
                },
                {
                    key: "resources",
                    label: this.$t("navResources"),
                    items: [
                        item("/images", "cubes", this.$t("images"), path.startsWith("/images")),
                        item("/volumes", "hard-drive", this.$t("volumes"), path.startsWith("/volumes")),
                        item("/networks", "network-wired", this.$t("networks"), path.startsWith("/networks")),
                        item("/backups", "box-archive", this.$t("backups"), path.startsWith("/backups")),
                    ],
                },
                {
                    key: "governance",
                    label: this.$t("navGovernance"),
                    items: [
                        item("/security", "shield-halved", this.$t("Security"), path.startsWith("/security")),
                        item("/logs", "list", this.$t("logsTitle"), path.startsWith("/logs")),
                    ],
                },
                {
                    key: "administration",
                    label: this.$t("navAdministration"),
                    items: [
                        item("/settings/general", "cog", this.$t("Settings"), path.startsWith("/settings")),
                    ],
                },
            ];
        },

    },

    watch: {

    },

    mounted() {

    },

    beforeUnmount() {

    },

    methods: {
        /** Fold the sidebar to icons or open it again; remembered in this browser */
        toggleNav() {
            this.navCollapsed = !this.navCollapsed;
            localStorage.setItem(NAV_KEY, this.navCollapsed ? "1" : "0");
        },

        openPalette() {
            this.$refs.palette?.open();
        },
    },

};
</script>

<style lang="scss" scoped>
// Desktop: a fixed sidebar on the left, the page beside it. It folds to an icon rail.
$nav-width: 232px;
$rail-width: 64px;

.rail {
    z-index: var(--dk-z-nav);
    position: fixed;
    inset: 0 auto 0 0;
    display: flex;
    flex-direction: column;
    width: $nav-width;
    padding: var(--dk-space-3) var(--dk-space-3) var(--dk-space-2);
    border-right: 1px solid var(--dk-color-rail-border);
    background-color: var(--dk-color-rail-bg);
    color: var(--dk-color-rail-icon);

    &--collapsed {
        align-items: center;
        width: $rail-width;
        padding-inline: 0;
    }
}

.rail__logo {
    display: flex;
    align-items: center;
    gap: var(--dk-space-3);
    height: 40px;
    margin-bottom: var(--dk-space-3);
    padding: 0 var(--dk-space-2);
    color: var(--dk-color-rail-icon-strong);
    font-size: var(--dk-font-size-lg);
    font-weight: 650;
    text-decoration: none;

    img {
        flex: none;
        pointer-events: none;
    }

    .rail--collapsed & {
        padding: 0;
    }
}

.rail__scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    scrollbar-width: thin;

    .rail--collapsed & {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: var(--dk-space-2);
    }
}

.rail__group {
    display: flex;
    flex-direction: column;
    gap: 2px;

    & + & {
        margin-top: var(--dk-space-4);
    }

    .rail--collapsed & {
        align-items: center;
        gap: var(--dk-space-2);

        & + .rail__group {
            margin-top: 0;
            padding-top: var(--dk-space-2);
            border-top: 1px solid var(--dk-color-rail-hover);
        }
    }
}

.rail__group-title {
    margin: 0 0 var(--dk-space-1);
    padding: 0 var(--dk-space-2);
    color: var(--dk-color-rail-icon);
    font-size: var(--dk-font-size-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
    opacity: 0.8;
}

.rail__item,
.rail__collapse {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--dk-space-3);
    height: 36px;
    padding: 0 var(--dk-space-2);
    border: 0;
    border-radius: var(--dk-radius-sm);
    background: none;
    color: var(--dk-color-rail-icon);
    font-size: var(--dk-font-size-md);
    text-align: left;
    text-decoration: none;
    transition: background-color var(--dk-duration-fast), color var(--dk-duration-fast);

    &:hover {
        background-color: var(--dk-color-rail-hover);
        color: var(--dk-color-rail-icon-strong);
    }

    .rail--collapsed & {
        justify-content: center;
        width: 40px;
        height: 40px;
        padding: 0;
    }
}

.rail__item.active {
    background-color: var(--dk-color-rail-active);
    color: var(--dk-color-rail-icon-strong);
    font-weight: 500;

    .rail__icon {
        color: var(--dk-color-rail-icon-active);
    }
}

.rail__icon {
    flex: none;
    font-size: 16px;

    .rail--collapsed & {
        font-size: 18px;
    }
}

.rail__label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.rail__count {
    min-width: 20px;
    padding: 0 6px;
    border-radius: 999px;
    background-color: var(--dk-color-danger);
    color: #fff;
    font-size: var(--dk-font-size-xs);
    font-weight: 600;
    line-height: 18px;
    text-align: center;
    font-variant-numeric: tabular-nums;

    // On the rail: a small badge on the icon's corner
    .rail--collapsed & {
        position: absolute;
        top: 1px;
        right: 1px;
        min-width: 16px;
        padding: 0 4px;
        font-size: 10px;
        line-height: 16px;
    }
}

.rail__collapse {
    width: 100%;
    margin-top: var(--dk-space-2);
    font-size: var(--dk-font-size-sm);
}

.rail__account {
    margin-top: var(--dk-space-2);
    padding: 0 var(--dk-space-1);
}

.rail__avatar {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border: 1px solid #2a3d58;
    border-radius: 50%;
    background-color: var(--dk-color-rail-hover);
    color: var(--dk-color-rail-icon-strong);
    font-size: var(--dk-font-size-sm);
    font-weight: 600;

    &:hover,
    &[aria-expanded="true"] {
        border-color: var(--dk-color-action);
    }
}

// The account menu opens to the right of the avatar, bottom-aligned
.rail__account :deep(.rail__menu[data-bs-popper]) {
    top: auto;
    bottom: 0;
    left: calc(100% + var(--dk-space-3));
    margin: 0;
    border-radius: var(--dk-radius-md);
    overflow: hidden;
    padding: 0;

    .dropdown-divider {
        margin: 0;
    }

    .dropdown-item-text {
        display: block;
        padding: 0.7rem 1rem;
        font-size: var(--dk-font-size-md);
        white-space: nowrap;
    }

    .dropdown-item {
        padding: 0.6rem 1rem;
    }
}

main {
    min-height: 100vh;

    &.with-rail {
        margin-left: $nav-width;
    }

    &.with-rail.with-rail--collapsed {
        margin-left: $rail-width;
    }

    // Room for the tab bar
    .mobile & {
        min-height: calc(100vh - 160px);
        padding-bottom: calc(76px + env(safe-area-inset-bottom));
    }
}

.bottom-nav {
    z-index: var(--dk-z-nav);
    position: fixed;
    bottom: 0;
    height: calc(60px + env(safe-area-inset-bottom));
    width: 100%;
    left: 0;
    background-color: var(--dk-color-surface);
    box-shadow: var(--dk-shadow-nav);
    display: flex;
    text-align: center;
    white-space: nowrap;
    padding: 0 6px env(safe-area-inset-bottom);

    a {
        flex: 1 1 0;
        min-width: 0;
        text-align: center;
        display: block;
        height: 100%;
        padding: 8px 4px 0;
        font-size: var(--dk-font-size-sm);
        color: var(--dk-color-text-muted);
        overflow: hidden;
        text-decoration: none;

        &.router-link-exact-active, &.active {
            color: var(--dk-color-action);
            font-weight: bold;
        }

        div {
            font-size: var(--dk-font-size-lg);
        }
    }
}

.mobile-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: var(--dk-space-3) var(--dk-space-4);
    margin-bottom: var(--dk-space-3);
    background-color: var(--dk-color-surface-header);
}

.mobile-header__brand {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    font-size: var(--dk-font-size-lg);

    img {
        pointer-events: none;
    }

    .title {
        color: var(--dk-color-text-strong);
        font-weight: bold;
    }
}

.mobile-header__search {
    width: 40px;
    height: 40px;
    border: 0;
    border-radius: var(--dk-radius-sm);
    background-color: var(--dk-color-surface-sunken);
    color: var(--dk-color-text);
}

.lost-connection {
    padding: 5px;
    background-color: var(--dk-color-connection-lost);
    color: white;
    position: fixed;
    width: 100%;
    z-index: var(--dk-z-banner);
}
</style>

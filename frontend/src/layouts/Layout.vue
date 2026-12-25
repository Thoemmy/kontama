<template>
    <div :class="classes">
        <!-- Before sign-in; once signed in the banner sits under the top bar (pages/Dashboard.vue) -->
        <DkBanner v-if="! $root.socketIO.connected && ! $root.socketIO.firstConnect && ! $root.loggedIn" tone="danger" icon="plug" class="lost-connection lost-connection--fixed">
            {{ $root.socketIO.connectionErrorMsg }}
            <div v-if="$root.socketIO.showReverseProxyGuide">
                {{ $t("reverseProxyMsg1") }} <a href="https://github.com/louislam/uptime-kuma/wiki/Reverse-Proxy" target="_blank">{{ $t("reverseProxyMsg2") }}</a>
            </div>
        </DkBanner>

        <!-- Desktop: labelled sidebar, grouped; folds to an icon rail -->
        <nav v-if="! $root.isMobile && $root.loggedIn" class="rail" :class="{ 'rail--collapsed': navCollapsed }" :aria-label="$t('Navigation')">
            <router-link to="/" class="rail__logo" :title="'Kontama'">
                <KontamaLogo :size="28" />
                <span class="rail__brand" :class="{ 'visually-hidden': navCollapsed }">
                    Kontama
                    <EnvChip v-if="! navCollapsed" :name="$root.info.environmentName" :color="$root.info.environmentColor" class="rail__env" />
                </span>
                <EnvChip v-if="navCollapsed" :name="$root.info.environmentName" :color="$root.info.environmentColor" dot class="rail__env" />
            </router-link>

            <div class="rail__scroll">
                <div v-for="group in navGroups" :key="group.key" class="rail__group">
                    <p v-if="! navCollapsed" class="rail__group-title">{{ group.label }}</p>
                    <router-link v-for="item in group.items" :key="item.to" :to="hostLink(item.to)" class="rail__item" active-class="" exact-active-class="" :class="{ active: item.active }" :title="navCollapsed ? item.label : undefined" :aria-label="item.label" :aria-current="item.active ? 'page' : undefined">
                        <font-awesome-icon :icon="item.icon" fixed-width aria-hidden="true" class="rail__icon" />
                        <span v-if="! navCollapsed" class="rail__label">{{ item.label }}</span>
                        <span v-if="item.count" class="rail__count" :title="item.countTitle" aria-hidden="true">{{ item.count }}</span>
                    </router-link>
                </div>
            </div>

            <button type="button" class="rail__collapse" :aria-label="navCollapsed ? $t('navExpand') : $t('navCollapse')" :title="navCollapsed ? $t('navExpand') : undefined" :aria-expanded="! navCollapsed" @click="toggleNav">
                <font-awesome-icon :icon="navCollapsed ? 'angles-right' : 'angles-left'" fixed-width aria-hidden="true" class="rail__icon" />
                <span v-if="! navCollapsed" class="rail__label">{{ $t("navCollapse") }}</span>
            </button>
        </nav>

        <!-- Mobile header -->
        <header v-if="$root.isMobile" class="mobile-header">
            <router-link to="/" class="mobile-header__brand text-decoration-none">
                <KontamaLogo :size="28" />
                <span class="title">Kontama</span>
                <EnvChip :name="$root.info.environmentName" :color="$root.info.environmentColor" />
            </router-link>
            <div v-if="$root.loggedIn" class="mobile-header__tools">
                <DkNotificationCenter />
                <button type="button" class="mobile-header__search" :aria-label="$t('commandPalette')" @click="openPalette">
                    <font-awesome-icon icon="search" />
                </button>
            </div>
        </header>
        <HostSwitcher v-if="$root.isMobile && $root.loggedIn" block class="mobile-host" />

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
            <router-link :to="hostLink('/images')">
                <div><font-awesome-icon icon="cubes" /></div>
                {{ $t("images") }}
            </router-link>
            <router-link :to="hostLink('/volumes')" :class="{ active: $route.path.startsWith('/networks') || $route.path.startsWith('/volumes/') || $route.path.startsWith('/backups') }">
                <div><font-awesome-icon icon="hard-drive" /></div>
                {{ $t("volumes") }}
            </router-link>
            <router-link v-if="$root.can('admin')" :to="hostLink('/console')">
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
import KontamaLogo from "../components/ui/KontamaLogo.vue";
import Login from "../components/Login.vue";
import CommandPalette from "../components/palette/CommandPalette.vue";
import EnforcementDialog from "../components/enforcement/EnforcementDialog.vue";
import DkBanner from "../components/ui/DkBanner.vue";
import EnvChip from "../components/ui/EnvChip.vue";
import DkNotificationCenter from "../components/ui/DkNotificationCenter.vue";
import HostSwitcher from "../components/HostSwitcher.vue";
import { hostLink } from "../hosts";
import { stackSummary } from "../components/hostData";
import { EXITED, RUNNING } from "../../../common/util-common";

const NAV_KEY = "navCollapsed";

export default {

    components: {
        DkNotificationCenter,
        KontamaLogo,
        Login,
        CommandPalette,
        EnforcementDialog,
        DkBanner,
        EnvChip,
        HostSwitcher,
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
                        item("/settings", "cog", this.$t("Settings"), path.startsWith("/settings")),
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
        hostLink,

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
    min-height: 40px;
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
        position: relative;
        padding: 0;
    }
}

.rail__brand {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    min-width: 0;
    line-height: 1.2;
}

.rail__env {
    .rail--collapsed & {
        position: absolute;
        top: 6px;
        right: -4px;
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
    margin-top: auto;
    font-size: var(--dk-font-size-sm);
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

.mobile-host {
    margin: 0 var(--dk-space-3) var(--dk-space-3);
}

.mobile-header__brand {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    font-size: var(--dk-font-size-lg);

    .kontama-logo {
        color: var(--dk-color-text-strong);
        pointer-events: none;
    }

    .title {
        color: var(--dk-color-text-strong);
        font-weight: bold;
    }
}

.mobile-header__tools {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);

    :deep(.dk-notify__btn) {
        min-width: 40px;
        height: 40px;
        border-radius: var(--dk-radius-sm);
        background-color: var(--dk-color-surface-sunken);
        color: var(--dk-color-text);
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

.lost-connection--fixed {
    position: fixed;
    z-index: var(--dk-z-banner);
    width: 100%;
}
</style>

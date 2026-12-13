<template>
    <div class="dashboard" :class="{ 'dashboard--mobile': $root.isMobile }">
        <!-- Desktop: stack sidebar, while on a stack, to switch between stacks -->
        <aside v-if="!$root.isMobile && inStackArea" class="sidebar" :aria-label="$t('stacks')">
            <div class="sidebar__head">
                <h2 class="sidebar__title">{{ $t("stacks") }}</h2>
                <DkButton v-if="$root.can('editor')" to="/compose" variant="primary" size="sm" icon="plus">{{ $t("newStack") }}</DkButton>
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
            </header>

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
import { SETTINGS_PAGES } from "../components/settings/context";

export default {
    components: {
        StackList,
        DkButton,
    },
    data() {
        return {
            height: 0
        };
    },
    computed: {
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
                return [
                    { label: this.$t("console"),
                        to: "/console" },
                    ...(params.endpoint ? [{ label: host(params.endpoint) }] : []),
                ];
            }
            // An image's page: under Images, on its host
            if (path.startsWith("/images/") && params.id) {
                const hostQuery = typeof route.query.host === "string" ? route.query.host : "";
                const id = String(params.id);
                return [
                    { label: this.$t("images"),
                        to: hostQuery ? `/images?host=${encodeURIComponent(hostQuery)}` : "/images" },
                    ...(this.$root.agentCount > 1 ? [{ label: host(hostQuery) }] : []),
                    { label: this.$root.pageCrumb || (id.startsWith("sha256:") ? id.slice(7, 19) : id) },
                ];
            }
            // A volume's page: under Volumes, on its host
            if (path.startsWith("/volumes/") && params.name) {
                const hostQuery = typeof route.query.host === "string" ? route.query.host : "";
                return [
                    { label: this.$t("volumes"),
                        to: hostQuery ? `/volumes?host=${encodeURIComponent(hostQuery)}` : "/volumes" },
                    ...(this.$root.agentCount > 1 ? [{ label: host(hostQuery) }] : []),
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
                return [
                    { label: this.$t(titles[page]) },
                    ...(this.$root.agentCount > 1 ? [{ label: host(typeof route.query.host === "string" ? route.query.host : "") }] : []),
                ];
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
    justify-content: space-between;
    margin-bottom: var(--dk-space-4);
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
    z-index: var(--dk-z-sticky);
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

.page__body {
    padding: var(--dk-space-6);

    .dashboard--mobile & {
        padding: 0 var(--dk-space-3);
    }
}
</style>

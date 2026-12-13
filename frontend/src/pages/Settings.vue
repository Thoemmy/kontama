<template>
    <div class="settings">
        <!-- Phones: the title over the list, or a back link on a page -->
        <template v-if="$root.isMobile">
            <header v-if="!page" class="dk-page-head">
                <h1 class="dk-page-title">{{ $t("Settings") }}</h1>
            </header>
            <router-link v-else to="/settings" class="settings__back">
                <font-awesome-icon icon="chevron-left" aria-hidden="true" /> {{ $t("Settings") }}
            </router-link>
        </template>

        <div class="settings__layout">
            <!-- Computers: title and menu stay in view together while the page scrolls -->
            <div v-if="!$root.isMobile || !page" class="settings__side">
                <h1 v-if="!$root.isMobile" class="dk-page-title settings__title">{{ $t("Settings") }}</h1>
                <nav class="settings__nav" :aria-label="$t('Settings')">
                    <div v-for="group in visibleGroups" :key="group.group" class="settings__group">
                        <h2 v-if="group.group" class="settings__group-title">{{ $t(group.group) }}</h2>
                        <router-link v-for="item in group.pages" :key="item.key" :to="`/settings/${item.key}`" class="settings__link">
                            <font-awesome-icon :icon="item.icon" fixed-width aria-hidden="true" class="settings__icon" />
                            <span>{{ $t(item.title) }}</span>
                            <font-awesome-icon v-if="$root.isMobile" icon="chevron-right" aria-hidden="true" class="settings__chevron" />
                        </router-link>
                    </div>
                    <button v-if="$root.isMobile && $root.loggedIn && $root.socketIO.token !== 'autoLogin'" type="button" class="settings__link settings__logout" @click="$root.logout">
                        <font-awesome-icon icon="sign-out-alt" fixed-width aria-hidden="true" class="settings__icon" />
                        <span>{{ $t("Logout") }}</span>
                    </button>
                </nav>
            </div>

            <main v-if="page && $root.can(pageRole(page))" class="settings__content">
                <header class="settings__page-head">
                    <h2 class="settings__page-title">{{ $t(page.title) }}</h2>
                    <p v-if="page.desc" class="settings__page-desc">{{ $t(page.desc) }}</p>
                </header>
                <router-view />
            </main>
        </div>
    </div>
</template>

<script>
import { computed, reactive } from "vue";
import { pageRole, SETTINGS_CONTEXT, SETTINGS_PAGES } from "../components/settings/context";

export default {

    provide() {
        // For the sub-pages, see components/settings/context.ts
        return {
            [SETTINGS_CONTEXT]: reactive({
                settings: computed(() => this.settings),
                settingsLoaded: computed(() => this.settingsLoaded),
                saveSettings: (callback, currentPassword) => this.saveSettings(callback, currentPassword),
                saveSetting: (key, value) => this.saveSetting(key, value),
            }),
        };
    },
    data() {
        return {
            SETTINGS_PAGES,
            settings: {},
            settingsLoaded: false,
        };
    },

    computed: {
        /** The page shown, from the route */
        page() {
            const key = this.$route.path.split("/")[2];
            return SETTINGS_PAGES.flatMap(group => group.pages).find(item => item.key === key) ?? null;
        },

        /** The pages in the menu: those this user's role may open; My profile only on phones */
        visibleGroups() {
            return SETTINGS_PAGES.map(group => ({
                ...group,
                pages: group.pages.filter(item => this.$root.can(pageRole(item)) && (this.$root.isMobile || !("phoneOnly" in item))),
            })).filter(group => group.pages.length > 0);
        },
    },

    watch: {
        "$root.isMobile"() {
            this.openFirstPage();
        },
        "$route.path"() {
            this.openFirstPage();
        },
        // Signed in later, or the role changed: admins get the server settings
        "$root.userRole"() {
            this.loadSettings();
        },
    },

    mounted() {
        this.loadSettings();
        this.openFirstPage();
    },

    methods: {
        pageRole,

        /** On a computer /settings opens the first page; on a phone it shows the list */
        openFirstPage() {
            if (!this.page && !this.$root.isMobile && this.$route.path.replace(/\/$/, "") === "/settings") {
                // Admins start at the server settings, everyone else at their profile
                this.$router.replace(this.$root.can("admin") ? "/settings/general" : "/settings/account");
            }
        },

        /** Load settings from server */
        loadSettings() {
            // Server settings are for admins; the others see their own account and preferences
            if (!this.$root.can("admin")) {
                this.settings = {};
                this.settingsLoaded = this.$root.userRole !== null;
                return;
            }
            this.$root.getSocket().emit("getSettings", (res) => {
                this.settings = res.data;
                if (this.settings.checkUpdate === undefined) {
                    this.settings.checkUpdate = true;
                }
                if (this.settings.imageUpdateCheck === undefined) {
                    this.settings.imageUpdateCheck = true;
                }
                if (!this.settings.imageUpdateHours) {
                    this.settings.imageUpdateHours = 6;
                }
                this.settingsLoaded = true;
            });
        },

        /**
         * Save all settings
         * @param {Function} [callback] After saving
         * @param {string} [currentPassword] Only needed to disable auth
         */
        saveSettings(callback, currentPassword) {
            this.$root.getSocket().emit("setSettings", this.settings, currentPassword, (res) => {
                this.$root.toastRes(res);
                this.loadSettings();
                if (callback) {
                    callback();
                }
            });
        },

        /**
         * Save one setting at once
         * @param {string} key Setting
         * @param {boolean|number|string} value New value
         * @returns {Promise<boolean>} Whether it was saved
         */
        saveSetting(key, value) {
            const old = this.settings[key];
            this.settings[key] = value;
            return new Promise((resolve) => {
                this.$root.getSocket().emit("setSetting", key, value, (res) => {
                    if (res.ok) {
                        this.$root.toastSuccess("Saved");
                    } else {
                        this.settings[key] = old;
                        this.$root.toastRes(res);
                    }
                    resolve(res.ok);
                });
            });
        },
    }
};
</script>

<style lang="scss" scoped>
.settings__back {
    display: inline-flex;
    align-items: center;
    gap: var(--dk-space-1);
    margin-bottom: var(--dk-space-3);
    text-decoration: none;
}

.settings__layout {
    display: grid;
    grid-template-columns: 220px minmax(0, 1fr);
    gap: var(--dk-space-6, 32px);
    align-items: start;
}

// Title and menu stay in view under the top bar; the menu scrolls on its own when taller than the window
.settings__side {
    position: sticky;
    top: calc(56px + var(--dk-space-4));
    display: flex;
    flex-direction: column;
    max-height: calc(100vh - 56px - 2 * var(--dk-space-4));
}

.settings__title {
    flex: none;
    margin-bottom: var(--dk-space-4);
    padding: 0 var(--dk-space-3);
}

.settings__nav {
    min-height: 0;
    overflow-y: auto;
    scrollbar-width: thin;
}

.settings__group + .settings__group {
    margin-top: var(--dk-space-4);
}

.settings__group-title {
    margin: 0 0 var(--dk-space-1);
    padding: 0 var(--dk-space-3);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    font-weight: 600;
}

.settings__link {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    width: 100%;
    padding: 7px var(--dk-space-3);
    border: 0;
    border-radius: var(--dk-radius-sm);
    background: transparent;
    color: var(--dk-color-text);
    text-align: left;
    text-decoration: none;

    &:hover {
        background: var(--dk-color-menu-active);
        color: var(--dk-color-text-strong);
    }

    &.active {
        background: var(--dk-color-menu-active);
        color: var(--dk-color-text-strong);
        font-weight: 500;

        .settings__icon {
            color: var(--dk-color-action);
        }
    }
}

.settings__icon {
    color: var(--dk-color-text-muted);
}

.settings__chevron {
    margin-left: auto;
    color: var(--dk-color-text-muted);
}

.settings__logout {
    margin-top: var(--dk-space-4);
    color: var(--dk-color-danger);

    .settings__icon {
        color: inherit;
    }
}

.settings__content {
    min-width: 0;
}

.settings__page-head {
    margin-bottom: var(--dk-space-4);
}

.settings__page-title {
    margin: 0;
    color: var(--dk-color-text-strong);
    font-size: var(--dk-font-size-lg, 18px);
    font-weight: 600;
}

.settings__page-desc {
    margin: var(--dk-space-1) 0 0;
    color: var(--dk-color-text-muted);
}

// Phones: the list, then a page on its own
.mobile .settings__layout {
    display: block;
}

.mobile .settings__side {
    position: static;
    max-height: none;
}

.mobile .settings__nav {
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-md);
    background: var(--dk-color-surface);
    padding: var(--dk-space-2);
}

.mobile .settings__link {
    padding: 11px var(--dk-space-3);
}
</style>

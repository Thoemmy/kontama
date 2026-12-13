/**
 * Shared state of the settings page (pages/Settings.vue): the settings
 * object and how to save it. The sub-pages (General, Sign-in & SSO, ...) are
 * rendered through <router-view> and read it with
 * `inject: { settingsContext: { from: SETTINGS_CONTEXT } }`.
 */
import type { InjectionKey } from "vue";

export interface SettingsContext {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    readonly settings: Record<string, any>;
    readonly settingsLoaded: boolean;
    /** Save all settings; `currentPassword` is only needed to disable auth */
    saveSettings(callback?: () => void, currentPassword?: string): void;
    /**
     * Save one setting at once (switches, choices), with a short "Saved"
     * toast; on failure the old value comes back
     * @returns Whether it was saved
     */
    saveSetting(key: string, value: boolean | number | string): Promise<boolean>;
}

export const SETTINGS_CONTEXT: InjectionKey<SettingsContext> = Symbol("dk-settings-context");

/**
 * The settings pages, in menu order, by group. `role`: who sees the page;
 * pages without one are for admins (their settings are admin-only on the
 * server too). `phoneOnly`: listed in the menu on phones only.
 */
export const SETTINGS_PAGES = [
    { group: "settingsGroupProfile",
        pages: [
            { key: "account",
                title: "myProfile",
                icon: "user",
                desc: "settingsAccountDesc",
                role: "viewer",
                // On computers through the user menu in the top bar; phones have no top bar
                phoneOnly: true },
        ] },
    { group: "settingsGroupInfrastructure",
        pages: [
            { key: "hosts",
                title: "hostsAndAgents",
                icon: "server",
                desc: "settingsHostsDesc" },
            { key: "registries",
                title: "registries",
                icon: "warehouse",
                desc: "settingsRegistriesDesc" },
            { key: "git",
                title: "gitRepositories",
                icon: "code-branch",
                desc: "gitIntro" },
            { key: "templates",
                title: "templateCatalogs",
                icon: "shapes",
                desc: "settingsTemplatesDesc" },
            { key: "globalEnv",
                title: "GlobalEnv",
                icon: "file-lines",
                desc: "settingsGlobalEnvDesc" },
        ] },
    { group: "settingsGroupCompliance",
        pages: [
            { key: "scans",
                title: "vulnerabilityScans",
                icon: "shield-halved",
                desc: "settingsScansDesc" },
            { key: "signatures",
                title: "imageSignatures",
                icon: "certificate",
                desc: "settingsSignaturesDesc" },
            { key: "enforcement",
                title: "enforcement",
                icon: "lock",
                desc: "settingsEnforcementDesc" },
        ] },
    { group: "settingsGroupAutomation",
        pages: [
            { key: "jobs",
                title: "scheduledJobs",
                icon: "clock-rotate-left",
                desc: "settingsJobsDesc" },
            { key: "imageUpdates",
                title: "imageUpdateChecks",
                icon: "cloud-arrow-down",
                desc: "settingsImageUpdatesDesc" },
        ] },
    { group: "settingsGroupSystem",
        pages: [
            { key: "general",
                title: "general",
                icon: "sliders",
                desc: "settingsGeneralDesc" },
            { key: "users",
                title: "users",
                icon: "users",
                desc: "settingsUsersDesc" },
            { key: "security",
                title: "signInSso",
                icon: "key",
                desc: "settingsSecurityDesc" },
            { key: "about",
                title: "About",
                icon: "circle-info",
                desc: "",
                role: "viewer" },
        ] },
] as const;

export type SettingsPage = typeof SETTINGS_PAGES[number]["pages"][number];

/**
 * The role a settings page needs
 * @param page Page
 * @returns Role
 */
export function pageRole(page: SettingsPage): "viewer" | "admin" {
    return "role" in page ? page.role : "admin";
}

import { createRouter, createWebHistory } from "vue-router";

import Layout from "./layouts/Layout.vue";
import Setup from "./pages/Setup.vue";
import Dashboard from "./pages/Dashboard.vue";
import DashboardHome from "./pages/DashboardHome.vue";
import Stacks from "./pages/Stacks.vue";

// The stack page, the console and the container terminal bring the editor (CodeMirror, yaml)
// and xterm: loaded when first opened, so the dashboard does not wait for them
const Compose = () => import("./pages/Compose.vue");
const Console = () => import("./pages/Console.vue");
const ContainerTerminal = () => import("./pages/ContainerTerminal.vue");
const Settings = () => import("./pages/Settings.vue");
const Images = () => import("./pages/Images.vue");
const ImageDetail = () => import("./pages/ImageDetail.vue");
const SecurityPage = () => import("./pages/Security.vue");
const LogsPage = () => import("./pages/Logs.vue");
const Volumes = () => import("./pages/Volumes.vue");
const VolumeDetail = () => import("./pages/VolumeDetail.vue");
const Networks = () => import("./pages/Networks.vue");
const Backups = () => import("./pages/Backups.vue");
const Git = () => import("./pages/Git.vue");
const Templates = () => import("./pages/Templates.vue");

// Settings - Sub Pages
import General from "./components/settings/General.vue";
const Security = () => import("./components/settings/Security.vue");
const Account = () => import("./components/settings/Account.vue");
const Users = () => import("./components/settings/Users.vue");
const GlobalEnv = () => import("./components/settings/GlobalEnv.vue");
const Hosts = () => import("./components/settings/Hosts.vue");
const TemplateCatalogs = () => import("./components/settings/Templates.vue");
const Registries = () => import("./components/settings/Registries.vue");
const Jobs = () => import("./components/settings/Jobs.vue");
const Scans = () => import("./components/settings/Scans.vue");
const Signatures = () => import("./components/settings/Signatures.vue");
const Enforcement = () => import("./components/settings/Enforcement.vue");
const ImageUpdates = () => import("./components/settings/ImageUpdates.vue");
import About from "./components/settings/About.vue";

const routes = [
    {
        path: "/empty",
        component: Layout,
        children: [
            {
                path: "",
                component: Dashboard,
                children: [
                    {
                        name: "DashboardHome",
                        path: "/",
                        component: DashboardHome,
                        children: [
                            {
                                path: "/compose",
                                component: Compose,
                            },
                            {
                                path: "/compose/:stackName/:endpoint",
                                component: Compose,
                            },
                            {
                                path: "/compose/:stackName",
                                component: Compose,
                            },
                            {
                                path: "/terminal/:stackName/:serviceName/:type",
                                component: ContainerTerminal,
                                name: "containerTerminal",
                            },
                            {
                                path: "/terminal/:stackName/:serviceName/:type/:endpoint",
                                component: ContainerTerminal,
                                name: "containerTerminalEndpoint",
                            },
                        ]
                    },
                    {
                        // Stack list as a page; on desktop it is the sidebar instead
                        path: "/stacks",
                        component: Stacks,
                    },
                    {
                        path: "/images",
                        component: Images,
                    },
                    {
                        path: "/images/:id",
                        component: ImageDetail,
                    },
                    {
                        path: "/volumes",
                        component: Volumes,
                    },
                    {
                        path: "/volumes/:name",
                        component: VolumeDetail,
                    },
                    {
                        path: "/backups",
                        component: Backups,
                    },
                    {
                        path: "/security",
                        component: SecurityPage,
                    },
                    {
                        path: "/logs/:tab(activity|audit|server)?",
                        component: LogsPage,
                    },
                    {
                        // The activity log's address before the logs page had tabs
                        path: "/activity",
                        redirect: to => ({ path: "/logs/activity",
                            query: to.query }),
                    },
                    {
                        path: "/networks",
                        component: Networks,
                    },
                    {
                        path: "/templates",
                        component: Templates,
                    },
                    {
                        // Moved into the settings
                        path: "/git",
                        redirect: (to: { query: Record<string, unknown> }) => ({ path: "/settings/git",
                            query: to.query }),
                    },
                    {
                        path: "/console",
                        component: Console,
                    },
                    {
                        path: "/console/:endpoint",
                        component: Console,
                    },
                    {
                        path: "/settings",
                        component: Settings,
                        children: [
                            {
                                path: "general",
                                component: General,
                            },
                            {
                                // Language and theme are on the profile page now
                                path: "appearance",
                                redirect: "/settings/account",
                            },
                            {
                                path: "account",
                                component: Account,
                            },
                            {
                                path: "security",
                                component: Security,
                            },
                            {
                                path: "users",
                                component: Users,
                            },
                            {
                                path: "hosts",
                                component: Hosts,
                            },
                            {
                                path: "git",
                                component: Git,
                            },
                            {
                                path: "templates",
                                component: TemplateCatalogs,
                            },
                            {
                                path: "jobs",
                                component: Jobs,
                            },
                            {
                                path: "registries",
                                component: Registries,
                            },
                            {
                                path: "imageUpdates",
                                component: ImageUpdates,
                            },
                            {
                                path: "scans",
                                component: Scans,
                            },
                            {
                                path: "signatures",
                                component: Signatures,
                            },
                            {
                                path: "enforcement",
                                component: Enforcement,
                            },
                            {
                                path: "globalEnv",
                                component: GlobalEnv,
                            },
                            {
                                path: "about",
                                component: About,
                            },
                        ]
                    },
                ]
            },
        ]
    },
    {
        path: "/setup",
        component: Setup,
    },
];

export const router = createRouter({
    linkActiveClass: "active",
    history: createWebHistory(),
    routes,
});

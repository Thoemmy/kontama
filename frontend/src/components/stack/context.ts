/**
 * Shared state of the stack page (pages/Compose.vue).
 *
 * Compose.vue owns the state and provides it with `provide()`; the section
 * components below it (toolbar, container list, editors, networks, ...) read
 * it with `useStackContext()`, and options-API components with
 * `inject: { stackContext: { from: STACK_CONTEXT } }`.
 *
 * This replaces reaching up with `this.$parent.$parent`, which broke as soon
 * as a wrapper component was added between a child and the page.
 */
import { inject } from "vue";
import type { StackGitStatus } from "../git/git";
import type { InjectionKey } from "vue";

/** A compose.yaml as parsed into JS. Loosely typed: it is user-written YAML. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ComposeConfig = Record<string, any>;

/** A compose service (one entry of `services`) */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ServiceConfig = Record<string, any>;

/** The stack as the server sends it */
export interface StackData {
    name: string;
    endpoint?: string;
    composeYAML: string;
    composeENV: string;
    composeFileName?: string;
    isManagedByKontama?: boolean;
    status?: number;
}

/** A tab of the stack page */
export interface StackTab {
    value: StackTabName;
    label: string;
    /** Label on phones, where space is short */
    short?: string;
}

export type StackTabName = "overview" | "logs" | "storage" | "compose" | "terminal";

export interface StackContext {
    // State
    readonly stack: StackData;
    /** compose.yaml as JS, edited by the form */
    readonly jsonConfig: ComposeConfig;
    /** Same, with .env variables substituted; for display only */
    readonly envsubstJSONConfig: ComposeConfig;
    readonly endpoint: string;
    readonly endpointDisplay: string;
    /** The stack in the global stack list, which has the live status */
    readonly globalStack: object | undefined;
    readonly isAdd: boolean;
    readonly isEditMode: boolean;
    readonly processing: boolean;
    readonly active: boolean;
    readonly yamlError: string;
    readonly serviceStatusList: Record<string, unknown>;
    readonly dockerStats: Record<string, unknown>;
    /** Whether a code editor has focus; decides which side (YAML or form) is the source of truth */
    editorFocus: boolean;
    /** Tabs shown outside edit mode, and the open one (from ?tab=) */
    readonly tabs: StackTab[];
    readonly currentTab: StackTabName;
    /** Service to open a shell in on the Terminal tab (from ?service=) */
    readonly shellService: string;
    /** compose.yaml and .env as they were when editing started; the base for the change count and the Diff view */
    readonly original: { yaml: string; env: string };
    /** Changed lines in both files since editing started */
    readonly changeCount: number;
    /** Where the stack stands against Git; null when it isn't loaded from a repository */
    readonly gitStatus: StackGitStatus | null;

    // Navigation
    /** Open a tab; extra query values are added to the address (e.g. service) */
    showTab(tab: StackTabName, query?: Record<string, string>): void;

    // Stack actions
    deployStack(): void;
    saveStack(): void;
    enableEditMode(): void;
    discardStack(): void;
    startStack(): void;
    stopStack(): void;
    restartStack(): void;
    updateStack(): void;
    downStack(): void;
    deleteStack(reason?: string): void;

    // Git
    loadGitStatus(): void;
    /** Fetch the repository now */
    refreshGit(done?: () => void): void;
    /** Write Git's files into the stack folder, and deploy */
    syncFromGit(deploy: boolean): void;

    // Editing
    yamlCodeChange(): void;
    stackNameToLowercase(): void;

    // Service actions
    startService(serviceName: string): void;
    stopService(serviceName: string): void;
    restartService(serviceName: string): void;
}

export const STACK_CONTEXT: InjectionKey<StackContext> = Symbol("dk-stack-context");

/**
 * Build the context from the page component. Reads go through getters, so
 * they stay reactive; only `editorFocus` is writable.
 * @param vm The Compose page instance
 * @returns The context to provide
 */
export function createStackContext(vm: StackContext): StackContext {
    return {
        get stack() {
            return vm.stack;
        },
        get jsonConfig() {
            return vm.jsonConfig;
        },
        get envsubstJSONConfig() {
            return vm.envsubstJSONConfig;
        },
        get endpoint() {
            return vm.endpoint;
        },
        get endpointDisplay() {
            return vm.endpointDisplay;
        },
        get globalStack() {
            return vm.globalStack;
        },
        get isAdd() {
            return vm.isAdd;
        },
        get isEditMode() {
            return vm.isEditMode;
        },
        get processing() {
            return vm.processing;
        },
        get active() {
            return vm.active;
        },
        get yamlError() {
            return vm.yamlError;
        },
        get serviceStatusList() {
            return vm.serviceStatusList;
        },
        get dockerStats() {
            return vm.dockerStats;
        },
        get editorFocus() {
            return vm.editorFocus;
        },
        set editorFocus(value: boolean) {
            vm.editorFocus = value;
        },
        get tabs() {
            return vm.tabs;
        },
        get currentTab() {
            return vm.currentTab;
        },
        get shellService() {
            return vm.shellService;
        },
        get original() {
            return vm.original;
        },
        get changeCount() {
            return vm.changeCount;
        },
        get gitStatus() {
            return vm.gitStatus;
        },

        showTab: (tab, query) => vm.showTab(tab, query),
        deployStack: () => vm.deployStack(),
        saveStack: () => vm.saveStack(),
        enableEditMode: () => vm.enableEditMode(),
        discardStack: () => vm.discardStack(),
        startStack: () => vm.startStack(),
        stopStack: () => vm.stopStack(),
        restartStack: () => vm.restartStack(),
        updateStack: () => vm.updateStack(),
        downStack: () => vm.downStack(),
        deleteStack: (reason?: string) => vm.deleteStack(reason),
        loadGitStatus: () => vm.loadGitStatus(),
        refreshGit: (done) => vm.refreshGit(done),
        syncFromGit: (deploy) => vm.syncFromGit(deploy),
        yamlCodeChange: () => vm.yamlCodeChange(),
        stackNameToLowercase: () => vm.stackNameToLowercase(),
        startService: (serviceName) => vm.startService(serviceName),
        stopService: (serviceName) => vm.stopService(serviceName),
        restartService: (serviceName) => vm.restartService(serviceName),
    };
}

/**
 * The stack page's shared state, for components inside pages/Compose.vue
 * @returns The context
 */
export function useStackContext(): StackContext {
    const context = inject(STACK_CONTEXT, null);
    if (!context) {
        throw new Error("useStackContext() must be used inside the stack page");
    }
    return context;
}

/** The service the inspector edits; read by ArrayInput and ArraySelect */
export interface ServiceContext {
    readonly service: ServiceConfig;
}

export const SERVICE_CONTEXT: InjectionKey<ServiceContext> = Symbol("dk-service-context");

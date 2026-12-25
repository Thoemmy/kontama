/**
 * State of the compose hints on the editor, shared by the hints panel at the
 * bottom of the file, the chip in the file's status bar and the counts in the
 * service list. StackEditor creates it and provides it.
 */
import { computed, inject, ref, watch } from "vue";
import type { ComputedRef, InjectionKey, Ref } from "vue";
import { composeHints, composeImages, securityGrade, severityCounts, SEVERITIES } from "../../../../common/compose-hints";
import { isStackName } from "../../../../common/stack-name";
import type { ComposeHint } from "../../../../common/compose-hints";
import type { StackSecurity } from "./SecurityGrade.vue";
import type { useStackContext } from "./context";

const OPEN_KEY = "kontama.composeHintsOpen";

export interface HintState {
    hints: ComputedRef<ComposeHint[]>;
    /** Hints not hidden for this stack, security first, the worst first */
    shown: ComputedRef<ComposeHint[]>;
    /** Grade of the hints not hidden */
    security: ComputedRef<StackSecurity>;
    hiddenHints: ComputedRef<ComposeHint[]>;
    /** Open hints per service */
    perService: ComputedRef<Record<string, number>>;
    open: Ref<boolean>;
    tab: Ref<"open" | "hidden">;
    busy: Ref<boolean>;
    canHide: ComputedRef<boolean>;
    setOpen(value: boolean): void;
    showTab(value: "open" | "hidden"): void;
    setHidden(hint: ComposeHint, value: boolean): void;
    select(service: string): void;
}

export const HINT_STATE: InjectionKey<HintState> = Symbol("composeHints");

/**
 * Create the hint state for the stack being edited
 * @param ctx Stack context
 * @param root App root, for emitAgent and toasts
 * @param select Show a service in the editor
 * @returns State
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function createHintState(ctx: ReturnType<typeof useStackContext>, root: any, select: (service: string) => void): HintState {
    const open = ref(localStorage.getItem(OPEN_KEY) !== "0");
    const tab = ref<"open" | "hidden">("open");
    const hidden = ref<string[]>([]);
    const busy = ref(false);

    const stackName = computed(() => String(ctx.stack?.name ?? ""));
    const canHide = computed(() => isStackName(stackName.value));

    // The user each image runs as, from the host, for the root check
    const imageUsers = ref<Record<string, string>>({});
    const images = computed(() => composeImages(ctx.envsubstJSONConfig).join("\n"));
    let usersTimer: ReturnType<typeof setTimeout> | undefined;
    watch(() => `${ctx.endpoint}\n${images.value}`, () => {
        clearTimeout(usersTimer);
        usersTimer = setTimeout(loadUsers, 400);
    }, { immediate: true });

    /** Ask the host which user each image runs as */
    function loadUsers() {
        const refs = images.value.split("\n").filter(Boolean);
        if (refs.length === 0) {
            imageUsers.value = {};
            return;
        }
        const wanted = images.value;
        root.emitAgent(ctx.endpoint, "imageUsers", refs, (res: { ok: boolean; users?: Record<string, string> }) => {
            if (res.ok && wanted === images.value) {
                imageUsers.value = res.users ?? {};
            }
        });
    }

    // The file with .env values, so ${IMAGE_TAG} counts as what it will be.
    // Security first, the worst first; the order of the file within that.
    const hints = computed<ComposeHint[]>(() => composeHints(ctx.envsubstJSONConfig, { imageUsers: imageUsers.value })
        .map((hint, index) => ({ hint,
            index }))
        .sort((a, b) => (a.hint.group === b.hint.group ? 0 : a.hint.group === "security" ? -1 : 1)
            || SEVERITIES.indexOf(a.hint.severity) - SEVERITIES.indexOf(b.hint.severity)
            || a.index - b.index)
        .map(({ hint }) => hint));
    const shown = computed(() => hints.value.filter(hint => !hidden.value.includes(hint.id)));
    const security = computed<StackSecurity>(() => ({
        grade: securityGrade(shown.value),
        counts: severityCounts(shown.value),
    }));
    const hiddenHints = computed(() => hints.value.filter(hint => hidden.value.includes(hint.id)));
    const perService = computed(() => {
        const counts: Record<string, number> = {};
        for (const hint of shown.value) {
            counts[hint.service] = (counts[hint.service] ?? 0) + 1;
        }
        return counts;
    });

    // Nothing left hidden: back to the open hints
    watch(() => hiddenHints.value.length, (count) => {
        if (count === 0) {
            tab.value = "open";
        }
    });

    /**
     * Open or close the panel, and remember it
     * @param value Open
     */
    function setOpen(value: boolean) {
        open.value = value;
        localStorage.setItem(OPEN_KEY, value ? "1" : "0");
    }

    /**
     * Show the open or the hidden hints, opening the panel
     * @param value Tab
     */
    function showTab(value: "open" | "hidden") {
        tab.value = value;
        setOpen(true);
    }

    /** The hints hidden for this stack, from its host */
    function load() {
        hidden.value = [];
        if (!canHide.value || ctx.isAdd) {
            return;
        }
        const name = stackName.value;
        root.emitAgent(ctx.endpoint, "composeHintsHidden", name, (res: { ok: boolean; hidden?: string[] }) => {
            if (res.ok && name === stackName.value) {
                hidden.value = res.hidden ?? [];
            }
        });
    }

    /**
     * Hide a hint for this stack, or show it again
     * @param hint Hint
     * @param value Hide
     */
    function setHidden(hint: ComposeHint, value: boolean) {
        busy.value = true;
        root.emitAgent(ctx.endpoint, "setComposeHintHidden", stackName.value, hint.id, value, (res: { ok: boolean; msg?: string; hidden?: string[] }) => {
            busy.value = false;
            if (!res.ok) {
                root.toastRes(res);
                return;
            }
            hidden.value = res.hidden ?? [];
        });
    }

    watch(() => `${ctx.endpoint}/${stackName.value}/${ctx.isAdd}`, load, { immediate: true });

    return {
        hints,
        shown,
        security,
        hiddenHints,
        perService,
        open,
        tab,
        busy,
        canHide,
        setOpen,
        showTab,
        setHidden,
        select,
    };
}

/**
 * The hint state StackEditor provides, if any
 * @returns State, or undefined outside the editor
 */
export function useHintState(): HintState | undefined {
    return inject(HINT_STATE, undefined);
}

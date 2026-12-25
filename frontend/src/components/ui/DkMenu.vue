<template>
    <div ref="rootEl" class="dropdown dk-menu" @keydown="onKeydown" @focusout="onFocusOut">
        <slot name="trigger" :open="isOpen" :toggle="toggle" :attrs="triggerAttrs">
            <DkButton
                v-bind="triggerAttrs"
                :variant="variant"
                :size="size"
                :icon="icon"
                class="dropdown-toggle"
                :class="{ 'dk-menu__toggle--icon': !label }"
                @click="toggle"
            >
                <template v-if="label">{{ label }}</template>
            </DkButton>
        </slot>
        <ul
            :id="menuId"
            ref="menuEl"
            class="dropdown-menu"
            :class="[{ show: isOpen, 'dropdown-menu-end': align === 'end' }, menuClass]"
            popover="manual"
            data-bs-popper="static"
            :style="floatStyle"
            role="menu"
            :aria-label="ariaLabel ?? label"
        >
            <slot :close="close" />
        </ul>
    </div>
</template>

<script setup lang="ts">
/**
 * Dropdown menu. Replaces Bootstrap's dropdown JS and bootstrap-vue-next's BDropdown.
 *
 *   <DkMenu aria-label="More actions" align="end">
 *       <DkMenuItem icon="stop" @click="down">Stop & set inactive</DkMenuItem>
 *       <DkMenuDivider />
 *       <DkMenuItem to="/settings">Settings</DkMenuItem>
 *   </DkMenu>
 *
 * A custom trigger goes in the `trigger` slot; bind `attrs` to it and call
 * `toggle` on click. Keyboard: Enter/Space/ArrowDown open, arrows/Home/End
 * move between items, Escape closes and returns focus to the trigger, Tab closes.
 *
 * The open menu is a popover: the browser draws it above the whole page, so
 * no table, panel or bar cuts it off or covers it. It is placed against the
 * window, next to its trigger.
 */
import { computed, nextTick, onBeforeUnmount, provide, ref, useId, watch } from "vue";
import DkButton from "./DkButton.vue";
import type { ButtonVariant } from "./DkButton.vue";
import { DK_MENU_KEY } from "./menu";

const props = withDefaults(defineProps<{
    /** Text of the default trigger button */
    label?: string;
    /** Accessible name of the menu and of an icon-only trigger */
    ariaLabel?: string;
    variant?: ButtonVariant;
    size?: "sm" | "md";
    icon?: string;
    /** Which edge of the trigger the menu lines up with */
    align?: "start" | "end";
    menuClass?: string | object;
}>(), {
    label: undefined,
    ariaLabel: undefined,
    variant: "neutral",
    size: "md",
    icon: undefined,
    align: "start",
    menuClass: undefined,
});

const emit = defineEmits<{
    (e: "open"): void;
    (e: "close"): void;
}>();

const rootEl = ref<HTMLElement | null>(null);
const menuEl = ref<HTMLElement | null>(null);
const isOpen = ref(false);
// Unique per component instance, for aria and label links
const menuId = `dk-menu-${useId()}`;

const triggerAttrs = computed(() => ({
    "data-dk-menu-trigger": "",
    "aria-haspopup": "menu",
    "aria-expanded": isOpen.value ? "true" : "false",
    "aria-controls": menuId,
    "aria-label": props.label ? undefined : props.ariaLabel,
}));

/**
 * Menu items that can receive focus
 * @returns Item elements
 */
function items(): HTMLElement[] {
    if (!menuEl.value) {
        return [];
    }
    return Array.from(menuEl.value.querySelectorAll<HTMLElement>(":is([role='menuitem'], [role='menuitemcheckbox'], [role='menuitemradio']):not([aria-disabled='true'])"));
}

/**
 * Focus a menu item by index (wraps around)
 * @param index Index, may be negative
 * @returns {void}
 */
function focusItem(index: number) {
    const list = items();
    if (list.length === 0) {
        return;
    }
    list[(index + list.length) % list.length].focus();
}

/**
 * Open the menu
 * @param focus Which item to focus once open
 * @returns {Promise<void>}
 */
async function open(focus: "first" | "last" | "none" = "none") {
    if (!isOpen.value) {
        isOpen.value = true;
        emit("open");
    }
    if (focus !== "none") {
        await nextTick();
        focusItem(focus === "first" ? 0 : -1);
    }
}

/**
 * Close the menu
 * @param returnFocus Move focus back to the trigger
 * @returns {void}
 */
function close(returnFocus = false) {
    if (!isOpen.value) {
        return;
    }
    isOpen.value = false;
    emit("close");
    if (returnFocus) {
        rootEl.value?.querySelector<HTMLElement>("[data-dk-menu-trigger]")?.focus();
    }
}

/**
 * Toggle from a pointer click
 * @returns {void}
 */
function toggle() {
    if (isOpen.value) {
        close();
    } else {
        open();
    }
}

/**
 * Keyboard handling for trigger and items
 * @param event Keyboard event
 * @returns {void}
 */
function onKeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    const onTrigger = target.closest("[data-dk-menu-trigger]") !== null;
    const list = items();
    const index = list.indexOf(target);

    switch (event.key) {
        case "Escape":
            if (isOpen.value) {
                event.stopPropagation();
                close(true);
            }
            break;
        case "ArrowDown":
            event.preventDefault();
            if (onTrigger || !isOpen.value) {
                open("first");
            } else {
                focusItem(index + 1);
            }
            break;
        case "ArrowUp":
            event.preventDefault();
            if (onTrigger || !isOpen.value) {
                open("last");
            } else {
                focusItem(index - 1);
            }
            break;
        case "Home":
            if (isOpen.value && !onTrigger) {
                event.preventDefault();
                focusItem(0);
            }
            break;
        case "End":
            if (isOpen.value && !onTrigger) {
                event.preventDefault();
                focusItem(-1);
            }
            break;
        case "Tab":
            close();
            break;
    }
}

/**
 * Close when focus leaves the menu entirely
 * @param event Focus event
 * @returns {void}
 */
function onFocusOut(event: FocusEvent) {
    const next = event.relatedTarget as Node | null;
    if (next && rootEl.value && !rootEl.value.contains(next)) {
        close();
    }
}

/**
 * Close on a pointer press outside the menu
 * @param event Pointer event
 * @returns {void}
 */
function onDocumentPointerDown(event: PointerEvent) {
    if (rootEl.value && !rootEl.value.contains(event.target as Node)) {
        close();
    }
}

const floatStyle = ref<Record<string, string> | undefined>(undefined);

/**
 * Put the menu next to its trigger: below it (above when there's no room),
 * lined up with its start or end edge, kept inside the window
 * @returns {void}
 */
function follow() {
    const trigger = rootEl.value?.querySelector<HTMLElement>("[data-dk-menu-trigger]");
    const menu = menuEl.value;
    if (!trigger || !menu) {
        return;
    }
    const at = trigger.getBoundingClientRect();
    if (at.bottom < 0 || at.top > window.innerHeight) {
        close();
        return;
    }
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    let left = props.align === "end" ? at.right - width : at.left;
    left = Math.max(4, Math.min(left, window.innerWidth - width - 4));
    let top = at.bottom + 2;
    if (top + height > window.innerHeight - 4) {
        // No room above either: as low as the window allows
        top = at.top - height - 2 > 4 ? at.top - height - 2 : Math.max(4, window.innerHeight - height - 4);
    }
    floatStyle.value = {
        position: "fixed",
        top: `${Math.round(top)}px`,
        left: `${Math.round(left)}px`,
        right: "auto",
        margin: "0",
    };
}

/**
 * The page scrolled: the menu moves along with its trigger
 * @param event Scroll event
 * @returns {void}
 */
function onScroll(event: Event) {
    if (menuEl.value && event.target instanceof Node && menuEl.value.contains(event.target)) {
        return;
    }
    follow();
}

// After the render, so the menu has its size when it is placed
watch(isOpen, (value) => {
    if (value) {
        document.addEventListener("pointerdown", onDocumentPointerDown, true);
        menuEl.value?.showPopover();
        follow();
        window.addEventListener("scroll", onScroll, true);
        window.addEventListener("resize", onScroll);
    } else {
        document.removeEventListener("pointerdown", onDocumentPointerDown, true);
        window.removeEventListener("scroll", onScroll, true);
        window.removeEventListener("resize", onScroll);
        menuEl.value?.hidePopover();
        floatStyle.value = undefined;
    }
}, { flush: "post" });

onBeforeUnmount(() => {
    document.removeEventListener("pointerdown", onDocumentPointerDown, true);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", onScroll);
});

provide(DK_MENU_KEY, {
    close,
});

defineExpose({
    open,
    close,
});
</script>

<style scoped lang="scss">
// Longer than the window: the menu scrolls
.dropdown-menu {
    max-height: calc(100vh - 8px);
    overflow-y: auto;
}

// An icon-only trigger (⋯) needs no caret
.dk-menu__toggle--icon::after {
    display: none;
}
</style>

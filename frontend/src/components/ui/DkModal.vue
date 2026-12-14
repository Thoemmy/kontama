<template>
    <Teleport to="body">
        <Transition name="dk-modal" :duration="300" @after-enter="emit('shown')" @after-leave="emit('hidden')">
            <div v-if="modelValue" class="dk-modal">
                <div class="dk-modal__backdrop" :style="{ zIndex }"></div>
                <div
                    ref="dialogEl"
                    class="modal d-block dk-modal__frame"
                    :style="{ zIndex: zIndex + 5 }"
                    tabindex="-1"
                    role="dialog"
                    aria-modal="true"
                    :aria-labelledby="hasTitle ? titleId : undefined"
                    :aria-label="hasTitle ? undefined : ariaLabel"
                    @mousedown.self="backdropPressed = true"
                    @click.self="onBackdropClick"
                    @keydown="onKeydown"
                >
                    <div class="modal-dialog" :class="[dialogClasses, dialogClass]">
                        <div class="modal-content">
                            <div v-if="!hideHeader" class="modal-header">
                                <h5 v-if="hasTitle" :id="titleId" class="modal-title">
                                    <slot name="title">{{ title }}</slot>
                                </h5>
                                <button
                                    v-if="!hideClose"
                                    type="button"
                                    class="btn-close"
                                    :class="{ 'ms-auto': !hasTitle }"
                                    :disabled="busy"
                                    :aria-label="closeLabel"
                                    @click="cancel"
                                />
                            </div>
                            <div class="modal-body">
                                <slot />
                            </div>
                            <div v-if="!hideFooter" class="modal-footer">
                                <slot name="footer" :ok="ok" :cancel="cancel">
                                    <DkButton variant="secondary" :disabled="busy" @click="cancel">
                                        {{ cancelTitle ?? $t("cancel") }}
                                    </DkButton>
                                    <DkButton :variant="okVariant" :loading="busy" :disabled="okDisabled" @click="ok">
                                        {{ okTitle ?? "OK" }}
                                    </DkButton>
                                </slot>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </Transition>
    </Teleport>
</template>

<script setup lang="ts">
/**
 * Dialog component. Replaces Bootstrap's modal JS and bootstrap-vue-next's BModal.
 *
 * Usage:
 *   <DkModal v-model="showDialog" :title="$t('Confirm')" ok-title="Delete" ok-variant="danger" @ok="remove">
 *       Are you sure?
 *   </DkModal>
 *
 * Closing: the close button, Cancel, Escape (top-most modal only) and a
 * backdrop click (unless `static`) all emit `cancel` and close the dialog.
 * OK emits `ok` and closes, unless `keepOpenOnOk` is set.
 */
import { computed, nextTick, onBeforeUnmount, ref, useId, useSlots, watch } from "vue";
import DkButton from "./DkButton.vue";
import type { ButtonVariant } from "./DkButton.vue";
import { isTopModal, pushModal, removeModal } from "./modalStack";

const props = withDefaults(defineProps<{
    modelValue: boolean;
    title?: string;
    /** Accessible name when there is no visible title */
    ariaLabel?: string;
    okTitle?: string;
    okVariant?: ButtonVariant;
    cancelTitle?: string;
    /** Don't close on backdrop click (Escape still closes, like Bootstrap's static backdrop) */
    static?: boolean;
    /** Don't close on Escape */
    noCloseOnEsc?: boolean;
    /** Keep the dialog open after OK, e.g. to wait for a server response */
    keepOpenOnOk?: boolean;
    /** Disable closing and show a spinner on OK */
    busy?: boolean;
    /** OK can't be pressed yet (e.g. a required field is empty) */
    okDisabled?: boolean;
    hideHeader?: boolean;
    hideFooter?: boolean;
    hideClose?: boolean;
    size?: "sm" | "md" | "lg";
    centered?: boolean;
    /** Fit the viewport's height; the body scrolls */
    scrollable?: boolean;
    closeLabel?: string;
    /** Extra classes for .modal-dialog, for dialogs with their own look */
    dialogClass?: string;
}>(), {
    closeLabel: "Close",
    title: undefined,
    ariaLabel: undefined,
    okTitle: undefined,
    okVariant: "primary",
    cancelTitle: undefined,
    size: "md",
    dialogClass: undefined,
});

const emit = defineEmits<{
    (e: "update:modelValue", value: boolean): void;
    (e: "ok"): void;
    (e: "cancel"): void;
    (e: "shown"): void;
    (e: "hidden"): void;
}>();

const slots = useSlots();
const id = Symbol("dk-modal");
// Unique per component instance, for aria and label links
const titleId = `dk-modal-title-${useId()}`;
const dialogEl = ref<HTMLElement | null>(null);
const zIndex = ref(1050);
const backdropPressed = ref(false);
let returnFocusTo: HTMLElement | null = null;
let isOpen = false;

const hasTitle = computed(() => !!props.title || !!slots.title);
const dialogClasses = computed(() => ({
    "modal-sm": props.size === "sm",
    "modal-lg": props.size === "lg",
    "modal-dialog-centered": props.centered,
    "modal-dialog-scrollable": props.scrollable,
}));

const FOCUSABLE = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

/**
 * Focusable elements inside the dialog
 * @returns The elements in tab order
 */
function focusables(): HTMLElement[] {
    if (!dialogEl.value) {
        return [];
    }
    return Array.from(dialogEl.value.querySelectorAll<HTMLElement>(FOCUSABLE))
        .filter(el => el.offsetParent !== null);
}

/**
 * Open: register in the stack and move focus into the dialog
 * @returns {Promise<void>}
 */
async function onOpen() {
    isOpen = true;
    returnFocusTo = document.activeElement as HTMLElement | null;
    zIndex.value = pushModal(id);
    document.addEventListener("keydown", onStrayKeydown);
    await nextTick();
    // Prefer the first form field, then the dialog itself (not the close button)
    const field = dialogEl.value?.querySelector<HTMLElement>(".modal-body input:not([disabled]), .modal-body select, .modal-body textarea");
    (field ?? dialogEl.value)?.focus();
}

/**
 * Close: unregister and give focus back to where it was
 * @returns {void}
 */
function onClose() {
    if (!isOpen) {
        return;
    }
    isOpen = false;
    removeModal(id);
    document.removeEventListener("keydown", onStrayKeydown);
    returnFocusTo?.focus?.();
    returnFocusTo = null;
}

watch(() => props.modelValue, (open) => {
    if (open) {
        onOpen();
    } else {
        onClose();
    }
}, { immediate: true });

onBeforeUnmount(() => {
    if (isOpen) {
        isOpen = false;
        removeModal(id);
        document.removeEventListener("keydown", onStrayKeydown);
    }
});

/**
 * Close the dialog
 * @returns {void}
 */
function close() {
    emit("update:modelValue", false);
}

/**
 * Cancel: close button, Cancel button, Escape, backdrop
 * @returns {void}
 */
function cancel() {
    if (props.busy) {
        return;
    }
    emit("cancel");
    close();
}

/**
 * Confirm
 * @returns {void}
 */
function ok() {
    if (props.okDisabled) {
        return;
    }
    emit("ok");
    if (!props.keepOpenOnOk) {
        close();
    }
}

/**
 * Close on backdrop click, but not when a text selection drag ends outside
 * @returns {void}
 */
function onBackdropClick() {
    const pressed = backdropPressed.value;
    backdropPressed.value = false;
    if (pressed && !props.static) {
        cancel();
    }
}

/**
 * Escape and focus trap
 * @param event Keyboard event
 * @returns {void}
 */
function onKeydown(event: KeyboardEvent) {
    if (!isTopModal(id)) {
        return;
    }
    if (event.key === "Escape" && !props.noCloseOnEsc) {
        event.stopPropagation();
        cancel();
        return;
    }
    if (event.key === "Tab") {
        const items = focusables();
        if (items.length === 0) {
            event.preventDefault();
            return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement;
        if (event.shiftKey && (active === first || active === dialogEl.value)) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && active === last) {
            event.preventDefault();
            first.focus();
        }
    }
}

/**
 * Keys pressed while focus is on nothing, e.g. after the focused button
 * was removed: handle them as if inside the dialog, and take focus back
 * @param event Keyboard event
 * @returns {void}
 */
function onStrayKeydown(event: KeyboardEvent) {
    const active = document.activeElement;
    if (active && active !== document.body) {
        return;
    }
    onKeydown(event);
    if (isOpen && event.key !== "Escape") {
        dialogEl.value?.focus();
    }
}

defineExpose({ close });
</script>

<style lang="scss">
// Unscoped: the modal is teleported to <body>. Classes are prefixed `dk-`.
// Layout comes from Bootstrap's .modal / .modal-dialog / .modal-content.
.dk-modal__backdrop {
    position: fixed;
    inset: 0;
    background-color: #000;
    opacity: 0.4;
}

// Long words without spaces (volume hashes, paths, URLs) wrap instead of running out of the dialog
.dk-modal .modal-title,
.dk-modal .modal-body {
    min-width: 0;
    overflow-wrap: anywhere;
}

// Same motion as Bootstrap's modal: backdrop fades, dialog slides down
.dk-modal-enter-active,
.dk-modal-leave-active {
    .dk-modal__backdrop {
        transition: opacity 0.15s linear;
    }

    .dk-modal__frame {
        transition: opacity 0.15s linear;
    }

    .modal-dialog {
        transition: transform 0.3s ease-out;
    }
}

.dk-modal-enter-from,
.dk-modal-leave-to {
    .dk-modal__backdrop,
    .dk-modal__frame {
        opacity: 0;
    }

    .modal-dialog {
        transform: translate(0, -50px);
    }
}

@media (prefers-reduced-motion: reduce) {
    .dk-modal-enter-active,
    .dk-modal-leave-active {
        .dk-modal__backdrop,
        .dk-modal__frame,
        .modal-dialog {
            transition: none;
        }
    }
}
</style>

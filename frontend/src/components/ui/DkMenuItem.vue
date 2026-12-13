<template>
    <li role="none">
        <component
            :is="tag"
            v-bind="tagAttrs"
            class="dropdown-item"
            :class="{ active, disabled, 'text-danger': danger }"
            role="menuitem"
            tabindex="-1"
            @click="onClick"
        >
            <font-awesome-icon v-if="icon" :icon="icon" class="me-1" aria-hidden="true" />
            <slot />
        </component>
    </li>
</template>

<script setup lang="ts">
/**
 * One entry of a DkMenu: a button, a link (`href`) or a router link (`to`).
 * Selecting it emits `click` and closes the menu.
 */
import { computed, inject } from "vue";
import { RouterLink } from "vue-router";
import { DK_MENU_KEY } from "./menu";

const props = withDefaults(defineProps<{
    to?: string | object;
    href?: string;
    target?: string;
    icon?: string;
    active?: boolean;
    disabled?: boolean;
    danger?: boolean;
}>(), {
    to: undefined,
    href: undefined,
    target: undefined,
    icon: undefined,
});

const emit = defineEmits<{
    (e: "click", event: MouseEvent): void;
}>();

const menu = inject(DK_MENU_KEY, null);

const tag = computed(() => {
    if (props.to !== undefined) {
        return RouterLink;
    }
    return props.href !== undefined ? "a" : "button";
});

const tagAttrs = computed(() => {
    if (props.to !== undefined) {
        return {
            to: props.to,
            // A menu runs actions; it doesn't mark the current page (the router's
            // "active" class would highlight /settings and /settings/account together)
            activeClass: "",
            exactActiveClass: "",
            "aria-disabled": props.disabled ? "true" : undefined,
        };
    }
    if (props.href !== undefined) {
        return {
            href: props.href,
            target: props.target,
            rel: props.target === "_blank" ? "noopener" : undefined,
            "aria-disabled": props.disabled ? "true" : undefined,
        };
    }
    return {
        type: "button",
        "aria-disabled": props.disabled ? "true" : undefined,
    };
});

/**
 * Emit the selection and close the menu
 * @param event Click event
 * @returns {void}
 */
function onClick(event: MouseEvent) {
    if (props.disabled) {
        event.preventDefault();
        return;
    }
    emit("click", event);
    menu?.close(true);
}
</script>

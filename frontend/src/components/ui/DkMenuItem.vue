<template>
    <li role="none">
        <component
            :is="tag"
            v-bind="tagAttrs"
            class="dropdown-item"
            :class="{ active, disabled: disabled || denied, 'text-danger': danger && !denied, 'dk-menu-item--denied': denied }"
            role="menuitem"
            tabindex="-1"
            :aria-describedby="denied ? reasonId : undefined"
            @click="onClick"
        >
            <font-awesome-icon v-if="icon" :icon="icon" class="me-1" aria-hidden="true" />
            <slot />
            <!-- Not allowed for this role: the reason under the label -->
            <span v-if="denied" :id="reasonId" class="dk-menu-item__reason">{{ needs === "admin" ? $t("needAdmin") : $t("needEditor") }}</span>
        </component>
    </li>
</template>

<script setup lang="ts">
/**
 * One entry of a DkMenu: a button, a link (`href`) or a router link (`to`).
 * Selecting it emits `click` and closes the menu.
 */
import { computed, getCurrentInstance, inject, useId } from "vue";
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
    /** The role the action needs; lower roles see it greyed, with the reason */
    needs?: "editor" | "admin";
}>(), {
    to: undefined,
    href: undefined,
    target: undefined,
    icon: undefined,
    needs: undefined,
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;
const reasonId = useId();
/** The user's role is too low for this action */
const denied = computed(() => !!props.needs && !!root?.can && !root.can(props.needs));

const emit = defineEmits<{
    (e: "click", event: MouseEvent): void;
}>();

const menu = inject(DK_MENU_KEY, null);

const tag = computed(() => {
    if (denied.value) {
        return "button";
    }
    if (props.to !== undefined) {
        return RouterLink;
    }
    return props.href !== undefined ? "a" : "button";
});

const tagAttrs = computed(() => {
    if (denied.value) {
        return { type: "button",
            "aria-disabled": "true" };
    }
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
    if (props.disabled || denied.value) {
        event.preventDefault();
        return;
    }
    emit("click", event);
    menu?.close(true);
}
</script>

<style lang="scss">
.dropdown-item.disabled.dk-menu-item--denied {
    color: var(--dk-color-text-subtle);
    cursor: not-allowed;
}

.dk-menu-item__reason {
    display: block;
    margin-top: 2px;
    padding-left: calc(1em + 0.25rem);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs, 12px);
    white-space: normal;
}
</style>

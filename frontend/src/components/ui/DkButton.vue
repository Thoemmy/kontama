<template>
    <!-- Not allowed for this role: shown greyed, with the reason on hover, focus and for screen readers -->
    <button
        v-if="denied"
        v-bind="deniedAttrs"
        type="button"
        class="btn dk-btn--denied"
        :class="classes"
        aria-disabled="true"
        :data-reason="reason"
        :data-tip="tipSide"
        :aria-describedby="reasonId"
        @click.prevent.stop
        @mouseenter="placeTip"
        @focus="placeTip"
    >
        <font-awesome-icon v-if="icon" :icon="icon" :class="{ 'me-1': hasLabel() }" aria-hidden="true" />
        <template v-if="icon && hasLabel()">{{ " " }}</template>
        <slot />
        <span :id="reasonId" class="visually-hidden">{{ reason }}</span>
    </button>
    <component
        :is="tag"
        v-else
        v-bind="{ ...$attrs, ...tagAttrs }"
        class="btn"
        :class="classes"
    >
        <span v-if="loading" class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>
        <font-awesome-icon v-else-if="icon" :icon="icon" :class="{ 'me-1': hasLabel() }" aria-hidden="true" />
        <template v-if="(loading || icon) && hasLabel()">{{ " " }}</template>
        <slot />
    </component>
</template>

<script lang="ts">
export type ButtonVariant =
    | "primary"
    | "neutral"
    | "secondary"
    | "danger"
    | "warning"
    | "info"
    | "outline-primary"
    | "outline-neutral"
    | "outline-danger";
</script>

<script setup lang="ts">
/**
 * Button, link-button or router-link button.
 *
 *   <DkButton variant="primary" icon="rocket" @click="deploy">Deploy</DkButton>
 *   <DkButton to="/compose" icon="plus">Compose</DkButton>
 *   <DkButton icon="trash" aria-label="Delete" />   (icon-only: give it an aria-label)
 *   <DkButton needs="editor" @click="deploy">Deploy</DkButton>
 *       (greyed for viewers, with "Editors and admins can do this" on hover and focus)
 *
 * It renders Bootstrap's .btn classes for now, so the look stays the same;
 * when the visual refresh lands only this file needs to change.
 */
import { Comment, Fragment, Text, computed, getCurrentInstance, ref, useAttrs, useId, useSlots } from "vue";
import { useI18n } from "vue-i18n";
import type { VNode } from "vue";
import { RouterLink } from "vue-router";

const props = withDefaults(defineProps<{
    variant?: ButtonVariant;
    size?: "sm" | "md";
    /** Router location: renders a <router-link> */
    to?: string | object;
    /** URL: renders an <a> */
    href?: string;
    target?: string;
    type?: "button" | "submit" | "reset";
    disabled?: boolean;
    /** Shows a spinner and disables the button */
    loading?: boolean;
    /** Font Awesome icon name */
    icon?: string;
    /** Pressed / selected state */
    active?: boolean;
    /**
     * The role the action needs. Lower roles see the button greyed, with
     * the reason; the server checks the role anyway.
     */
    needs?: "editor" | "admin";
}>(), {
    variant: "neutral",
    size: "md",
    to: undefined,
    href: undefined,
    target: undefined,
    type: "button",
    icon: undefined,
    needs: undefined,
});

defineOptions({ inheritAttrs: false });

const slots = useSlots();
const attrs = useAttrs();
const { t } = useI18n();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;
const reasonId = useId();

/** The user's role is too low for this action */
const denied = computed(() => !!props.needs && !!root?.can && !root.can(props.needs));
const reason = computed(() => props.needs === "admin" ? t("needAdmin") : t("needEditor"));
/** Which edge the reason lines up with: the one away from the nearer side of the window */
const tipSide = ref<"start" | "end">("end");
/**
 * Line the reason up so it stays inside the window
 * @param event Hover or focus
 */
function placeTip(event: Event) {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    tipSide.value = rect.left + rect.width / 2 < window.innerWidth / 2 ? "start" : "end";
}
/** Attributes of a denied button: no click handler and no title (the reason shows instead) */
const deniedAttrs = computed(() => {
    const rest: Record<string, unknown> = {};
    for (const [ key, value ] of Object.entries(attrs)) {
        if (key !== "title" && !/^on[A-Z]/.test(key)) {
            rest[key] = value;
        }
    }
    return rest;
});
/**
 * Whether the slot renders anything: a slot whose content is all v-if'd away
 * (DkMenu's icon-only trigger) is no label
 * @param nodes Rendered slot content
 * @returns Has content
 */
function hasContent(nodes: VNode[]): boolean {
    return nodes.some((node) => {
        if (node.type === Comment) {
            return false;
        }
        if (node.type === Text) {
            return String(node.children ?? "").trim() !== "";
        }
        if (node.type === Fragment) {
            return Array.isArray(node.children) && hasContent(node.children as VNode[]);
        }
        return true;
    });
}
const hasLabel = () => !!slots.default && hasContent(slots.default());

const VARIANT_CLASS: Record<ButtonVariant, string> = {
    "primary": "btn-primary",
    "neutral": "btn-normal",
    "secondary": "btn-secondary",
    "danger": "btn-danger",
    "warning": "btn-warning",
    "info": "btn-info",
    "outline-primary": "btn-outline-primary",
    "outline-neutral": "btn-outline-normal",
    "outline-danger": "btn-outline-danger",
};

const isDisabled = computed(() => props.disabled || props.loading);

const tag = computed(() => {
    if (props.to !== undefined) {
        return RouterLink;
    }
    if (props.href !== undefined) {
        return "a";
    }
    return "button";
});

const tagAttrs = computed(() => {
    if (props.to !== undefined) {
        return {
            to: props.to,
            "aria-disabled": isDisabled.value ? "true" : undefined,
            tabindex: isDisabled.value ? -1 : undefined,
        };
    }
    if (props.href !== undefined) {
        return {
            href: isDisabled.value ? undefined : props.href,
            target: props.target,
            rel: props.target === "_blank" ? "noopener" : undefined,
            "aria-disabled": isDisabled.value ? "true" : undefined,
        };
    }
    return {
        type: props.type,
        disabled: isDisabled.value,
    };
});

const classes = computed(() => [
    VARIANT_CLASS[props.variant],
    {
        "btn-sm": props.size === "sm",
        "active": props.active,
        "disabled": isDisabled.value && tag.value !== "button",
    },
]);
</script>

<style lang="scss">
// A button the role does not allow: greyed (not with opacity, which would
// fade the reason too), but it can be focused, so the reason shows on hover,
// on focus and on a tap
.btn.dk-btn--denied,
.btn.dk-btn--denied:hover,
.btn.dk-btn--denied:active {
    position: relative;
    overflow: visible;
    border-color: transparent;
    background-color: var(--dk-color-surface-sunken);
    box-shadow: none;
    color: var(--dk-color-text-subtle);
    cursor: not-allowed;
}

.btn.dk-btn--denied:hover::after,
.btn.dk-btn--denied:focus::after {
    content: attr(data-reason);
    position: absolute;
    right: 0;
    bottom: calc(100% + 6px);
    z-index: 1090;
    width: max-content;
    max-width: 16rem;
    padding: 4px 8px;
    border-radius: var(--dk-radius-sm, 6px);
    background: var(--dk-color-text, #1f2937);
    box-shadow: 0 4px 12px rgb(0 0 0 / 18%);
    color: var(--dk-color-surface, #fff);
    font-size: var(--dk-font-size-xs, 12px);
    font-weight: 500;
    line-height: 1.4;
    text-align: left;
    white-space: normal;
    pointer-events: none;
}

.btn.dk-btn--denied[data-tip="start"]:hover::after,
.btn.dk-btn--denied[data-tip="start"]:focus::after {
    right: auto;
    left: 0;
}
</style>

<template>
    <button
        :id="id"
        type="button"
        role="switch"
        class="dk-switch"
        :aria-checked="modelValue"
        :aria-labelledby="labelledby"
        :aria-describedby="describedby"
        :disabled="disabled"
        @click="emit('update:modelValue', !modelValue)"
    >
        <span class="dk-switch__thumb" aria-hidden="true" />
    </button>
</template>

<script setup lang="ts">
/** An on/off switch (role=switch); name it with `labelledby` */
defineProps<{
    modelValue: boolean;
    id?: string;
    labelledby?: string;
    describedby?: string;
    disabled?: boolean;
}>();
const emit = defineEmits<{ "update:modelValue": [ value: boolean ] }>();
</script>

<style scoped lang="scss">
.dk-switch {
    position: relative;
    flex: none;
    width: 40px;
    height: 22px;
    padding: 0;
    border: 1px solid var(--dk-color-input-border);
    border-radius: 999px;
    background: var(--dk-color-surface-sunken, var(--dk-color-btn-neutral));
    transition: background-color 0.15s, border-color 0.15s;

    &[aria-checked="true"] {
        border-color: var(--dk-color-action);
        background: var(--dk-color-action);
    }

    &:disabled {
        opacity: 0.5;
    }

    &:focus-visible {
        outline: 2px solid var(--dk-color-action);
        outline-offset: 2px;
    }
}

.dk-switch__thumb {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--dk-color-text-muted);
    transition: transform 0.15s, background-color 0.15s;

    [aria-checked="true"] > & {
        transform: translateX(18px);
        background: var(--dk-color-text-on-action);
    }
}
</style>

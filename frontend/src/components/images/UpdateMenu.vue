<template>
    <DkMenu
        v-if="actions.length > 0"
        class="image-update-menu"
        size="sm"
        :variant="variant ?? 'outline-primary'"
        icon="arrow-up"
        align="end"
        :aria-label="`${$t('updUpdate')}: ${name}`"
        :label="$t('updUpdate')"
    >
        <DkMenuItem
            v-for="action in actions"
            :key="action.key"
            :icon="action.icon"
            :to="action.to"
            :disabled="busy"
            :class="`image-update-action image-update-action--${action.kind}`"
            @click="action.pull && emit('pull', action.pull)"
        >
            {{ action.label }}
        </DkMenuItem>
    </DkMenu>
</template>

<script setup lang="ts">
/**
 * What can be done about an image's update. Images of stacks are updated
 * through their stack: a new image for the tag with the stack's update (pull
 * and recreate, with the backup question), a newer version by changing the
 * tag in the stack's editor. Other images are only pulled.
 */
import { computed, getCurrentInstance } from "vue";
import { useI18n } from "vue-i18n";
import DkMenu from "../ui/DkMenu.vue";
import type { ButtonVariant } from "../ui/DkButton.vue";
import DkMenuItem from "../ui/DkMenuItem.vue";
import { tagOf, withTag } from "./images";
import type { ImageInfo } from "./images";

const props = defineProps<{
    image: ImageInfo;
    endpoint: string;
    /** Display name, for the menu's label */
    name: string;
    busy?: boolean;
    /** Button look; outline-primary by default */
    variant?: ButtonVariant;
}>();

const emit = defineEmits<{
    (e: "pull", ref: string): void;
}>();

const { t } = useI18n();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

interface Action {
    key: string;
    kind: "stack" | "retag" | "pull";
    icon: string;
    label: string;
    to?: { path: string; query: Record<string, string> };
    pull?: string;
}

/** Stacks Kontama manages that run this image */
const stacks = computed(() => [ ...new Set(props.image.users.map(user => user.project).filter(project =>
    project && Object.prototype.hasOwnProperty.call(root.completeStackList ?? {}, `${project}_${props.endpoint}`))) ]);

const actions = computed<Action[]>(() => {
    const info = props.image.updateInfo;
    if (!info) {
        return [];
    }
    const versions = [
        ...(info.newerTag ? [{ tag: info.newerTag,
            major: false }] : []),
        ...(info.newerMajor ? [{ tag: info.newerMajor,
            major: true }] : []),
    ];
    const list: Action[] = [];
    const path = (stack: string) => `/compose/${stack}${props.endpoint ? "/" + props.endpoint : ""}`;
    if (stacks.value.length > 0) {
        for (const stack of stacks.value) {
            if (info.status === "update") {
                list.push({
                    key: `stack:${stack}`,
                    kind: "stack",
                    icon: "cloud-arrow-down",
                    label: t("updUpdateStack", [ stack ]),
                    to: {
                        path: path(stack),
                        query: { update: "1" },
                    },
                });
            }
            for (const v of versions) {
                list.push({
                    key: `retag:${stack}:${v.tag}`,
                    kind: "retag",
                    icon: "pen",
                    label: t(v.major ? "updSwitchStackMajor" : "updSwitchStack", [ stack, v.tag ]),
                    to: {
                        path: path(stack),
                        query: {
                            edit: "1",
                            retag: info.ref,
                            tag: v.tag,
                        },
                    },
                });
            }
        }
        return list;
    }
    if (info.status === "update") {
        list.push({
            key: "pull",
            kind: "pull",
            icon: "cloud-arrow-down",
            label: t("updPullNew", [ tagOf(info.ref) ]),
            pull: info.ref,
        });
    }
    for (const v of versions) {
        list.push({
            key: `pull:${v.tag}`,
            kind: "pull",
            icon: "cloud-arrow-down",
            label: t(v.major ? "updPullMajor" : "updPullTag", [ v.tag ]),
            pull: withTag(info.ref, v.tag),
        });
    }
    return list;
});
</script>

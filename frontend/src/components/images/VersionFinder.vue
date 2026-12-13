<template>
    <div class="ver-find">
        <div v-if="!result && !searching">
            <DkButton id="image-find-version" size="sm" variant="outline-neutral" icon="thumbtack" @click="search">{{ $t("pinFind") }}</DkButton>
        </div>
        <p v-else-if="searching" class="ver-find__line ver-find__muted">
            <font-awesome-icon icon="spinner" spin aria-hidden="true" /> {{ $t("pinSearching") }}
        </p>
        <template v-else-if="result">
            <template v-if="result.tags.length > 0">
                <p class="ver-find__line">
                    <i18n-t keypath="pinSameAs" tag="span">
                        <template #tag><code class="ver-find__tag">{{ result.tags[0] }}</code></template>
                    </i18n-t>
                    <span v-if="result.tags.length > 1" class="ver-find__muted"> {{ $t("pinAlso", [ result.tags.slice(1).join(", ") ]) }}</span>
                </p>
                <ul v-if="result.stacks.length > 0" class="ver-find__actions">
                    <li v-for="stack in result.stacks" :key="stack">
                        <router-link :to="pinLink(stack)" class="ver-find__pin">
                            <font-awesome-icon icon="thumbtack" aria-hidden="true" /> {{ $t("pinInStack", [ result.tags[0], stack ]) }} ›
                        </router-link>
                    </li>
                </ul>
                <p v-else class="ver-find__line ver-find__muted">{{ $t("pinNoStack", [ withTag(imageRef, result.tags[0]) ]) }}</p>
            </template>
            <p v-else class="ver-find__line ver-find__muted">{{ $t("pinNone", [ result.checked, result.candidates ]) }}</p>
        </template>
        <p v-if="error" class="ver-find__line ver-find__error">{{ error }}</p>
    </div>
</template>

<script setup lang="ts">
/**
 * Pin a floating tag (latest, stable, alpine): look for the version tags
 * of the registry that are the same image as this one, and link to the
 * stack editor with the tag changed, for each managed stack that uses it.
 */
import { getCurrentInstance, ref, watch } from "vue";
import DkButton from "../ui/DkButton.vue";
import { withTag } from "./images";

const props = defineProps<{
    endpoint: string;
    imageId: string;
    /** The floating tag as docker names it, e.g. foxcpp/maddy:latest */
    imageRef: string;
}>();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

interface Result {
    tags: string[];
    checked: number;
    candidates: number;
    stacks: string[];
}

const result = ref<Result | null>(null);
const searching = ref(false);
const error = ref("");

/** Ask the registry */
function search() {
    searching.value = true;
    error.value = "";
    const key = `${props.endpoint} ${props.imageId}`;
    root.emitAgent(props.endpoint, "findVersionTags", props.imageId, props.imageRef, (res: { ok: boolean; msg?: string } & Partial<Result>) => {
        if (key !== `${props.endpoint} ${props.imageId}`) {
            return;
        }
        searching.value = false;
        if (res.ok) {
            result.value = {
                tags: res.tags ?? [],
                checked: res.checked ?? 0,
                candidates: res.candidates ?? 0,
                stacks: res.stacks ?? [],
            };
        } else {
            error.value = res.msg ?? "";
        }
    });
}

/**
 * The stack editor with this image's tag changed to the version
 * @param stack Stack name
 * @returns Route
 */
function pinLink(stack: string) {
    return {
        path: `/compose/${stack}${props.endpoint ? "/" + props.endpoint : ""}`,
        query: {
            edit: "1",
            retag: props.imageRef,
            tag: result.value?.tags[0] ?? "",
        },
    };
}

watch(() => [ props.endpoint, props.imageId, props.imageRef ], () => {
    result.value = null;
    error.value = "";
});
</script>

<style scoped lang="scss">
.ver-find {
    display: grid;
    gap: var(--dk-space-1);
}

.ver-find__line {
    margin: 0;
    color: var(--dk-color-text);
    font-size: var(--dk-font-size-sm);
}

.ver-find__muted {
    color: var(--dk-color-text-muted);
}

.ver-find__error {
    color: var(--dk-color-status-exited);
}

.ver-find__tag {
    color: var(--dk-color-text-strong);
    font-family: var(--dk-font-mono);
    font-weight: 600;
}

.ver-find__actions {
    display: grid;
    gap: 2px;
    margin: 0;
    padding: 0;
    list-style: none;
}

.ver-find__pin {
    color: var(--dk-color-action-text);
    font-size: var(--dk-font-size-sm);
    text-decoration: none;

    &:hover {
        text-decoration: underline;
    }
}
</style>

<template>
    <DashPanel :title="$t('convertDockerRun')" padded>
        <template v-if="!$root?.isMobile" #actions>{{ $t("opensNewStack") }}</template>
        <form class="run" @submit.prevent="convert">
            <label for="docker-run" class="visually-hidden">{{ $t("dockerRunCommand") }}</label>
            <textarea id="docker-run" v-model="command" class="run__input" rows="3" placeholder="docker run -d -p 8080:80 -v ./data:/data nginx" spellcheck="false" autocomplete="off" @keydown.enter.ctrl.prevent="convert" @keydown.enter.meta.prevent="convert" />
            <div class="run__buttons">
                <DkButton type="submit" variant="primary" size="sm" :disabled="!canConvert" :loading="converting">{{ $t("convert") }}</DkButton>
                <DkButton v-if="canPaste" size="sm" icon="clipboard" @click="paste">{{ $t("pasteFromClipboard") }}</DkButton>
            </div>
        </form>
    </DashPanel>
</template>

<script setup lang="ts">
/**
 * Turn a `docker run` command into a compose file and open it as a new
 * stack draft. The backend converts it (composerize doesn't work in the
 * production build).
 */
import { computed, getCurrentInstance, ref } from "vue";
import { useRouter } from "vue-router";
import DashPanel from "./DashPanel.vue";
import DkButton from "../ui/DkButton.vue";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;
const router = useRouter();

const command = ref("");
const converting = ref(false);

const canConvert = computed(() => /^\s*docker\s+(container\s+)?run\s+\S/.test(command.value));
/** Reading the clipboard needs a secure context (https or localhost) */
const canPaste = typeof navigator !== "undefined" && !!navigator.clipboard?.readText;

/** Paste the clipboard into the field */
async function paste() {
    try {
        command.value = (await navigator.clipboard.readText()).trim();
    } catch (e) {
        // Refused by the browser
    }
}

/** Convert and open the new stack */
function convert() {
    if (!canConvert.value || converting.value) {
        return;
    }
    converting.value = true;
    root.getSocket().emit("composerize", command.value, (res: { ok: boolean; composeTemplate?: string }) => {
        converting.value = false;
        if (res.ok) {
            root.composeTemplate = res.composeTemplate;
            router.push("/compose");
        } else {
            root.toastRes(res);
        }
    });
}
</script>

<style scoped lang="scss">
.run {
    display: flex;
    flex-direction: column;
    gap: var(--dk-space-3);
}

.run__input {
    width: 100%;
    padding: 10px 12px;
    border: 1px solid var(--dk-color-border-strong);
    border-radius: var(--dk-radius-sm);
    background-color: var(--dk-color-surface-sunken);
    color: var(--dk-color-text);
    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-xs);
    line-height: 1.6;
    resize: vertical;

    &:focus {
        border-color: var(--dk-color-action);
        outline: 2px solid color-mix(in srgb, var(--dk-color-action) 35%, transparent);
    }
}

.run__buttons {
    display: flex;
    flex-wrap: wrap;
    gap: var(--dk-space-2);
}
</style>

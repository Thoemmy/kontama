<template>
    <DkModal
        :model-value="true"
        size="lg"
        :title="summary.title"
        :ok-title="$t('openInEditor')"
        :cancel-title="$t('cancel')"
        keep-open-on-ok
        :busy="building"
        @ok="openInEditor"
        @update:model-value="!$event && emit('close')"
    >
        <div class="template-head">
            <TemplateLogo :src="summary.logo" :title="summary.title" size="48" />
            <div class="template-head__text">
                <p class="template-head__description">{{ detail?.description || summary.description }}</p>
                <p class="template-head__meta">
                    <span class="template-chip">{{ $t(summary.kind === "compose" ? "templateKindCompose" : "templateKindContainer") }}</span>
                    <span v-if="detail?.image" class="template-mono">{{ detail.image }}</span>
                    <a v-if="detail?.source" :href="detail.source" target="_blank" rel="noopener noreferrer">{{ $t("templateSource") }} <font-awesome-icon icon="arrow-up-right-from-square" aria-hidden="true" /></a>
                </p>
            </div>
        </div>

        <p v-if="loading" class="template-loading">{{ $t("loading") }}</p>
        <p v-else-if="error" class="template-error" role="alert">{{ error }}</p>
        <form v-else-if="detail" class="template-form" @submit.prevent="openInEditor">
            <ul v-if="detail.warnings.length > 0" class="template-warnings" role="note">
                <li v-for="warning in detail.warnings" :key="warning">
                    <font-awesome-icon icon="triangle-exclamation" aria-hidden="true" /> {{ $t(`templateWarning_${warning}`) }}
                </li>
            </ul>

            <div class="template-form__row">
                <div>
                    <label for="template-stack" class="form-label">{{ $t("stackName") }}</label>
                    <input id="template-stack" v-model="stackName" class="form-control template-mono" required autocomplete="off" spellcheck="false" aria-describedby="template-stack-hint">
                    <p id="template-stack-hint" class="template-hint" :class="{ 'template-hint--error': nameProblem }">{{ nameProblem || $t("stackNameHint") }}</p>
                </div>
                <div v-if="hosts.length > 1">
                    <label for="template-host" class="form-label">{{ $t("kontamaAgent") }}</label>
                    <select id="template-host" v-model="endpoint" class="form-select">
                        <option v-for="host in hosts" :key="host.endpoint" :value="host.endpoint" :disabled="!host.online">{{ host.name }}</option>
                    </select>
                </div>
            </div>

            <fieldset v-if="detail.ports.length > 0" class="template-fieldset">
                <legend>{{ $t("templatePorts") }}</legend>
                <p class="template-hint">{{ $t("templatePortsHint") }}</p>
                <div class="template-ports">
                    <label v-for="port in detail.ports" :key="port" class="template-port">
                        <span class="template-port__target template-mono">→ {{ containerPart(port) }}</span>
                        <input v-model="ports[port]" class="form-control form-control-sm template-mono" inputmode="numeric" :placeholder="$t('randomPort')" :aria-label="$t('hostPortFor', [ containerPart(port) ])">
                    </label>
                </div>
            </fieldset>

            <fieldset v-if="fields.length > 0" class="template-fieldset">
                <legend>{{ $t("templateSettings") }}</legend>
                <div v-for="field in fields" :key="field.name" class="template-field">
                    <label :for="`template-env-${field.name}`" class="form-label">
                        {{ field.label }}
                        <span v-if="field.label !== field.name" class="template-field__name template-mono">{{ field.name }}</span>
                    </label>
                    <select v-if="field.select" :id="`template-env-${field.name}`" v-model="env[field.name]" class="form-select">
                        <option v-for="option in field.select" :key="option.value" :value="option.value">{{ option.text }}</option>
                    </select>
                    <div v-else class="template-field__input">
                        <input :id="`template-env-${field.name}`" v-model="env[field.name]" class="form-control template-mono" autocomplete="off" spellcheck="false">
                        <DkButton v-if="isSecret(field.name)" size="sm" variant="outline-neutral" icon="rotate" :title="$t('generateValue')" :aria-label="`${$t('generateValue')}: ${field.label}`" @click="env[field.name] = randomSecret()" />
                    </div>
                    <p v-if="field.description" class="template-hint">{{ field.description }}</p>
                    <p v-if="generated.has(field.name)" class="template-hint">{{ $t("generatedSecret") }}</p>
                </div>
            </fieldset>

            <details v-if="detail.note" class="template-note">
                <summary>{{ $t("templateNotes") }}</summary>
                <p>{{ detail.note }}</p>
            </details>

            <p class="template-hint">{{ $t("templateReviewHint") }}</p>
            <button type="submit" hidden />
        </form>
    </DkModal>
</template>

<script setup lang="ts">
/**
 * The short form for one template: stack name, host, host ports, the
 * template's variables (secrets generated), then the editor to review
 * and deploy.
 */
import { computed, getCurrentInstance, reactive, ref } from "vue";
import { useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import DkModal from "../ui/DkModal.vue";
import DkButton from "../ui/DkButton.vue";
import TemplateLogo from "./TemplateLogo.vue";
import { isSecret, randomSecret, slug } from "./templates";
import type { TemplateDetail, TemplateSummary } from "./templates";

const props = defineProps<{
    summary: TemplateSummary;
    /** Host picked on the page */
    endpoint: string;
}>();

const emit = defineEmits<{
    (e: "close"): void;
}>();

const { t } = useI18n();
const router = useRouter();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const detail = ref<TemplateDetail | null>(null);
const loading = ref(true);
const error = ref("");
const building = ref(false);
const stackName = ref(slug(props.summary.name || props.summary.title));
const endpoint = ref(props.endpoint);
const env = reactive<Record<string, string>>({});
const ports = reactive<Record<string, string>>({});
/** Variables that got a generated secret */
const generated = reactive(new Set<string>());

const fields = computed(() => (detail.value?.fields ?? []).filter(field => !field.preset));

const hosts = computed(() => Object.keys(root.agentList as Record<string, unknown>).map(key => ({
    endpoint: key,
    name: key === "" ? t("thisHost") : root.endpointDisplayFunction(key),
    online: root.agentStatusList[key] === "online",
})));

const nameProblem = computed(() => {
    const name = stackName.value.trim();
    if (!/^[a-z0-9_-]+$/.test(name)) {
        return t("stackNameRule");
    }
    if (Object.prototype.hasOwnProperty.call(root.completeStackList ?? {}, `${name}_${endpoint.value}`)) {
        return t("stackNameTaken", [ name ]);
    }
    return "";
});

/**
 * The container side of a port spec
 * @param spec host:container/protocol
 * @returns container/protocol
 */
function containerPart(spec: string) {
    const parts = spec.split(":");
    return parts[parts.length - 1];
}

root.getSocket().emit("templateDetail", props.summary.id, (res: { ok: boolean; msg?: string; template?: TemplateDetail }) => {
    loading.value = false;
    if (!res.ok || !res.template) {
        error.value = res.msg ?? t("loadFailed");
        return;
    }
    detail.value = res.template;
    for (const field of res.template.fields) {
        if (field.preset) {
            continue;
        }
        if (field.default === "" && isSecret(field.name)) {
            env[field.name] = randomSecret();
            generated.add(field.name);
        } else {
            env[field.name] = field.default;
        }
    }
    for (const spec of res.template.ports) {
        const parts = spec.split(":");
        ports[spec] = parts.length > 1 ? parts.slice(0, -1).join(":") : "";
    }
});

/** Build the files and open them in the editor for a new stack */
function openInEditor() {
    if (!detail.value || building.value) {
        return;
    }
    if (nameProblem.value) {
        document.getElementById("template-stack")?.focus();
        return;
    }
    building.value = true;
    root.getSocket().emit("templateBuild", { id: props.summary.id,
        env: { ...env },
        ports: { ...ports } }, (res: { ok: boolean; msg?: string; composeYAML?: string; composeENV?: string }) => {
        building.value = false;
        if (!res.ok) {
            error.value = res.msg ?? t("loadFailed");
            return;
        }
        root.composeTemplate = res.composeYAML ?? "";
        root.envTemplate = res.composeENV ?? "";
        root.stackNameTemplate = stackName.value.trim();
        root.endpointTemplate = endpoint.value;
        emit("close");
        router.push("/compose");
    });
}
</script>

<style scoped lang="scss">
.template-head {
    display: flex;
    gap: var(--dk-space-3);
    margin-bottom: var(--dk-space-4);
}

.template-head__text {
    min-width: 0;
}

.template-head__description {
    margin: 0 0 var(--dk-space-2);
    white-space: pre-line;
}

.template-head__meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-2) var(--dk-space-3);
    margin: 0;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);

    a {
        color: var(--dk-color-action-text);
    }
}

.template-chip {
    padding: 0 6px;
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-xs);
    white-space: nowrap;
}

.template-mono {
    font-family: var(--dk-font-mono);
}

.template-loading,
.template-error {
    margin: 0;
    color: var(--dk-color-text-muted);
}

.template-error {
    color: var(--dk-color-danger, #dc3545);
}

.template-form {
    display: flex;
    flex-direction: column;
    gap: var(--dk-space-4);
}

.template-form__row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: var(--dk-space-3);
}

.template-warnings {
    margin: 0;
    padding: var(--dk-space-2) var(--dk-space-3);
    border-radius: var(--dk-radius-sm);
    background: color-mix(in srgb, var(--dk-color-status-warning) 14%, transparent);
    font-size: var(--dk-font-size-sm);
    list-style: none;

    li + li {
        margin-top: var(--dk-space-1);
    }
}

.template-fieldset {
    margin: 0;
    padding: 0;
    border: 0;

    legend {
        margin-bottom: var(--dk-space-2);
        font-size: var(--dk-font-size-md);
        font-weight: 600;
    }
}

.template-ports {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
    gap: var(--dk-space-2);
    margin-top: var(--dk-space-2);
}

.template-port {
    display: flex;
    flex-direction: row-reverse;
    align-items: center;
    gap: var(--dk-space-2);

    input {
        width: 90px;
    }
}

.template-port__target {
    flex: 1;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);
}

.template-field + .template-field {
    margin-top: var(--dk-space-3);
}

.template-field__name {
    margin-left: var(--dk-space-1);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    font-weight: 400;
}

.template-field__input {
    display: flex;
    gap: var(--dk-space-2);
}

.template-hint {
    margin: var(--dk-space-1) 0 0;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
}

.template-hint--error {
    color: var(--dk-color-danger, #dc3545);
}

.template-note {
    font-size: var(--dk-font-size-sm);

    summary {
        cursor: pointer;
        font-weight: 600;
    }

    p {
        margin: var(--dk-space-2) 0 0;
        color: var(--dk-color-text);
        white-space: pre-line;
    }
}
</style>

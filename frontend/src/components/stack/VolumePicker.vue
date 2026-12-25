<template>
    <div class="volume-picker">
        <ul v-if="mounts.length > 0" class="volume-picker__list">
            <li v-for="(mount, index) in mounts" :key="index" class="volume-picker__item">
                <template v-if="editing !== index">
                    <font-awesome-icon :icon="mount.kind === 'bind' ? 'folder' : 'hard-drive'" class="volume-picker__icon" :title="$t(mount.kind === 'bind' ? 'hostFolder' : 'namedVolume')" />
                    <div class="volume-picker__text">
                        <template v-if="mount.long">
                            <span class="volume-picker__source">{{ mount.source || $t("anonymous") }}</span>
                            <span class="volume-picker__target">→ {{ mount.target }}</span>
                            <span class="volume-picker__tag">{{ $t("longSyntax") }}</span>
                        </template>
                        <template v-else>
                            <span class="volume-picker__source">{{ mount.source || $t("anonymous") }}</span>
                            <span class="volume-picker__target">→ {{ mount.target }}</span>
                            <span v-if="mount.readOnly" class="volume-picker__tag">ro</span>
                        </template>
                    </div>
                    <DkButton v-if="!mount.long" size="sm" variant="outline-neutral" icon="pen" :aria-label="$t('editMount', [ mount.target ])" :title="$t('edit')" @click="startEdit(index)" />
                    <DkButton size="sm" variant="outline-neutral" icon="times" :aria-label="$t('removeMount', [ mount.target ])" :title="$t('remove')" @click="remove(index)" />
                </template>
                <MountForm v-else :model-value="draft" :volume-options="volumeOptions" :folder-options="folderOptions" @save="save" @cancel="editing = null" />
            </li>
        </ul>
        <MountForm v-if="editing === -1" :model-value="draft" :volume-options="volumeOptions" :folder-options="folderOptions" class="volume-picker__new" @save="save" @cancel="editing = null" />
        <DkButton v-else size="sm" variant="outline-neutral" icon="plus" class="mt-2" @click="startAdd">{{ $t("addStorage") }}</DkButton>
    </div>
</template>

<script setup lang="ts">
/**
 * The storage of one service in the editor: named volumes and host folders,
 * each mounted at a path in the container. Writes the short syntax
 * (source:target[:ro]) to the service's `volumes`, and declares a named
 * volume at the top level of the compose file: one from another stack or
 * made by hand as `external`.
 */
import { computed, getCurrentInstance, onMounted, reactive, ref } from "vue";
import { composeProjectName } from "../../../../common/stack-name";
import DkButton from "../ui/DkButton.vue";
import MountForm from "./MountForm.vue";
import type { MountDraft, VolumeOption } from "./MountForm.vue";
import { useStackContext } from "./context";
import type { ServiceConfig } from "./context";
import type { VolumeInfo } from "../volumes/volumes";

const props = defineProps<{
    service: ServiceConfig;
}>();

interface Mount {
    kind: "volume" | "bind";
    source: string;
    target: string;
    readOnly: boolean;
    /** Long syntax (an object): shown, not edited here */
    long: boolean;
}

const ctx = useStackContext();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

/**
 * Whether a short-syntax source is a host path
 * @param source Source
 * @returns Host folder
 */
function isPath(source: string) {
    return /^[/.~$]/.test(source) || /^[a-zA-Z]:[\\/]/.test(source);
}

/**
 * Read one entry of `volumes`
 * @param entry String or object
 * @returns Mount
 */
function parse(entry: unknown): Mount {
    if (entry && typeof entry === "object") {
        const obj = entry as Record<string, unknown>;
        return {
            kind: obj.type === "bind" ? "bind" : "volume",
            source: String(obj.source ?? ""),
            target: String(obj.target ?? ""),
            readOnly: obj.read_only === true,
            long: true,
        };
    }
    const parts = String(entry ?? "").split(":");
    // Windows drive letter: C:\data:/data
    if (parts.length > 1 && /^[a-zA-Z]$/.test(parts[0]) && /^[\\/]/.test(parts[1])) {
        parts.splice(0, 2, parts[0] + ":" + parts[1]);
    }
    const options = parts.length > 2 ? parts.slice(2).join(":").split(",") : [];
    const [ source, target ] = parts.length === 1 ? [ "", parts[0] ] : parts;
    return {
        kind: isPath(source) ? "bind" : "volume",
        source,
        target: target ?? "",
        readOnly: options.includes("ro"),
        long: false,
    };
}

const mounts = computed<Mount[]>(() => (Array.isArray(props.service.volumes) ? props.service.volumes : []).map(parse));

// Volumes of the host, for suggestions
const hostVolumes = ref<VolumeInfo[]>([]);
onMounted(() => {
    root.emitAgent(ctx.endpoint, "volumeList", (res: { ok: boolean; volumes?: VolumeInfo[] }) => {
        if (res.ok) {
            hostVolumes.value = res.volumes ?? [];
        }
    });
});

const stackName = computed(() => ctx.stack.name ?? "");

// Folders in the stack's folder, for host folder suggestions (none for a new stack)
const folderOptions = ref<string[]>([]);
onMounted(() => {
    if (ctx.isAdd || !ctx.stack.name) {
        return;
    }
    root.emitAgent(ctx.endpoint, "stackFiles", ctx.stack.name, (res: { ok: boolean; entries?: { name: string; type: string }[] }) => {
        if (res.ok) {
            folderOptions.value = (res.entries ?? []).filter(entry => entry.type === "dir").map(entry => `./${entry.name}`);
        }
    });
});

/** Named volumes to suggest: this stack's (by their compose name), then the host's others */
const volumeOptions = computed<VolumeOption[]>(() => {
    const options = new Map<string, VolumeOption>();
    for (const name of Object.keys(ctx.jsonConfig.volumes ?? {})) {
        options.set(name, {
            name,
            note: stackName.value,
        });
    }
    const prefix = composeProjectName(stackName.value) + "_";
    for (const volume of hostVolumes.value) {
        if (volume.anonymous) {
            continue;
        }
        const own = volume.project === stackName.value && volume.name.startsWith(prefix);
        const name = own ? volume.name.slice(prefix.length) : volume.name;
        if (!options.has(name)) {
            options.set(name, {
                name,
                note: own ? stackName.value : (volume.project || ""),
            });
        }
    }
    return [ ...options.values() ];
});

// Editing: null none, -1 a new one, else the index
const editing = ref<number | null>(null);
const draft = reactive<MountDraft>({
    kind: "volume",
    source: "",
    target: "",
    readOnly: false,
});

/** Start adding a mount */
function startAdd() {
    Object.assign(draft, {
        kind: "volume",
        source: "",
        target: "",
        readOnly: false,
    });
    editing.value = -1;
}

/**
 * Start editing a mount
 * @param index Index in `volumes`
 */
function startEdit(index: number) {
    const mount = mounts.value[index];
    Object.assign(draft, {
        kind: mount.kind,
        source: mount.source,
        target: mount.target,
        readOnly: mount.readOnly,
    });
    editing.value = index;
}

/**
 * Declare a named volume at the top level if it isn't yet
 * @param name Name as used in the service
 */
function declareVolume(name: string) {
    const config = ctx.jsonConfig as Record<string, unknown>;
    if (!config.volumes || typeof config.volumes !== "object") {
        config.volumes = {};
    }
    const volumes = config.volumes as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(volumes, name)) {
        return;
    }
    // A volume on the host that compose didn't make for this stack: use it as it is
    const existing = hostVolumes.value.find(volume => volume.name === name);
    const ownName = `${composeProjectName(stackName.value)}_${name}`;
    const own = hostVolumes.value.some(volume => volume.name === ownName);
    volumes[name] = existing && !own ? { external: true } : {};
}

/** Write the draft into `volumes` */
function save() {
    const source = draft.source.trim();
    const target = draft.target.trim();
    if (!target) {
        return;
    }
    const entry = (source ? `${source}:${target}` : target) + (draft.readOnly && source ? ":ro" : "");
    if (!Array.isArray(props.service.volumes)) {
        // eslint-disable-next-line vue/no-mutating-props
        props.service.volumes = [];
    }
    const list = props.service.volumes as unknown[];
    const replaced = editing.value === -1 || editing.value === null ? null : mounts.value[editing.value];
    if (replaced === null) {
        list.push(entry);
    } else {
        list.splice(editing.value as number, 1, entry);
    }
    // What was typed decides: ./data or /srv/data is a host folder, whichever tab is selected
    if (source && !isPath(source)) {
        declareVolume(source);
    }
    if (replaced && replaced.source !== source) {
        undeclareUnused(replaced.source);
    }
    removeInvalidDeclarations();
    editing.value = null;
}

/**
 * Take a named volume out of the top level when no service uses it any
 * more and it declares nothing but that it exists. Its data stays in Docker.
 * @param name Name as used in the services
 */
function undeclareUnused(name: string) {
    const volumes = (ctx.jsonConfig as Record<string, unknown>).volumes as Record<string, unknown> | undefined;
    if (!name || !volumes || typeof volumes !== "object" || !Object.prototype.hasOwnProperty.call(volumes, name)) {
        return;
    }
    const services = Object.values(ctx.jsonConfig.services ?? {}) as ServiceConfig[];
    const used = services.some(service => (Array.isArray(service?.volumes) ? service.volumes : []).some((entry: unknown) => parse(entry).source === name));
    const value = volumes[name];
    const plain = value === null || value === undefined
        || (typeof value === "object" && Object.keys(value as object).every(key => key === "external"));
    if (!used && plain) {
        delete volumes[name];
    }
    tidyVolumes();
}

/** Host paths in the top-level volumes are invalid there (compose refuses the file): take them out */
function removeInvalidDeclarations() {
    const volumes = (ctx.jsonConfig as Record<string, unknown>).volumes as Record<string, unknown> | undefined;
    if (!volumes || typeof volumes !== "object") {
        return;
    }
    for (const name of Object.keys(volumes)) {
        if (isPath(name) || name.includes("/")) {
            delete volumes[name];
        }
    }
    tidyVolumes();
}

/** No empty `volumes:` left at the top level */
function tidyVolumes() {
    const config = ctx.jsonConfig as Record<string, unknown>;
    if (config.volumes && typeof config.volumes === "object" && Object.keys(config.volumes).length === 0) {
        delete config.volumes;
    }
}

/**
 * Remove a mount, and its named volume's top-level declaration when no
 * other service uses it. A host folder's files stay on the host.
 * @param index Index in `volumes`
 */
function remove(index: number) {
    const removed = mounts.value[index];
    (props.service.volumes as unknown[]).splice(index, 1);
    if (removed.kind === "volume") {
        undeclareUnused(removed.source);
    }
    removeInvalidDeclarations();
    if (editing.value !== null && editing.value >= index) {
        editing.value = null;
    }
}
</script>

<style scoped lang="scss">
.volume-picker__list {
    margin: 0;
    padding: 0;
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-sm);
    list-style: none;
}

.volume-picker__item {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    padding: var(--dk-space-2) var(--dk-space-3);

    & + & {
        border-top: 1px solid var(--dk-color-border);
    }
}

.volume-picker__icon {
    flex: none;
    color: var(--dk-color-text-muted);
}

.volume-picker__text {
    display: flex;
    flex: 1;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0 var(--dk-space-2);
    min-width: 0;
    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-sm);
}

.volume-picker__source {
    color: var(--dk-color-text-strong);
    word-break: break-all;
}

.volume-picker__target {
    color: var(--dk-color-text-muted);
    word-break: break-all;
}

.volume-picker__tag {
    padding: 0 5px;
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-xs);
    color: var(--dk-color-text-muted);
    font-family: var(--dk-font-sans, inherit);
    font-size: 0.6875rem;
}

.volume-picker__new {
    margin-top: var(--dk-space-2);
    padding: var(--dk-space-3);
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-sm);
}
</style>

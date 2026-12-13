<template>
    <section class="dk-panel mb-4" aria-labelledby="stack-details-title">
        <header class="dk-panel__head">
            <h2 id="stack-details-title" class="dk-panel__title">{{ $t("details") }}</h2>
        </header>
        <dl class="details dk-panel__body">
            <div v-for="item in items" :key="item.label" class="details__item">
                <dt>{{ item.label }}</dt>
                <dd>{{ item.value }}</dd>
            </div>
            <div v-if="images.length > 0" class="details__item details__item--wide">
                <dt>{{ $t("images") }}</dt>
                <dd>
                    <ul class="stack-images">
                        <li v-for="img in images" :key="img.ref" class="stack-images__row">
                            <router-link v-if="img.local" :to="imageLink(img.local.id, ctx.endpoint)" class="stack-images__ref">{{ img.ref }}</router-link>
                            <span v-else class="stack-images__ref stack-images__ref--missing">{{ img.ref }}</span>
                            <span class="stack-images__services">{{ img.services.join(", ") }}</span>
                            <UpdateCell v-if="img.local" :info="img.local.updateInfo" compact class="stack-images__upd" />
                            <span v-else-if="imagesLoaded" class="stack-images__muted">{{ $t("stackImageNotPulled") }}</span>
                        </li>
                    </ul>
                </dd>
            </div>
        </dl>
    </section>
</template>

<script setup lang="ts">
/** Facts about the stack, read from its compose.yaml and .env */
import { computed, getCurrentInstance, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useStackContext } from "./context";
import UpdateCell from "../images/UpdateCell.vue";
import { imageLink, normalizeRef } from "../images/images";
import type { ImageInfo } from "../images/images";

const ctx = useStackContext();
const { t } = useI18n();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

/** The host's images, to link the stack's images to their pages */
const hostImages = ref<ImageInfo[]>([]);
const imagesLoaded = ref(false);
watch(() => [ ctx.endpoint, ctx.stack.name ], () => {
    const key = ctx.endpoint;
    root.emitAgent(key, "imageList", (res: { ok: boolean; images?: ImageInfo[] }) => {
        if (res.ok && key === ctx.endpoint) {
            hostImages.value = res.images ?? [];
            imagesLoaded.value = true;
        }
    });
}, { immediate: true });

/** Each image of the stack once, with its services and the local image */
const images = computed(() => {
    const byRef = new Map<string, ImageInfo>();
    for (const image of hostImages.value) {
        for (const tag of image.tags) {
            byRef.set(normalizeRef(tag), image);
        }
    }
    const list = new Map<string, { ref: string; services: string[]; local: ImageInfo | undefined }>();
    for (const [ name, service ] of Object.entries(ctx.envsubstJSONConfig.services ?? {}) as [ string, Record<string, unknown> ][]) {
        if (typeof service?.image !== "string" || !service.image) {
            continue;
        }
        const key = normalizeRef(service.image);
        const entry = list.get(key) ?? { ref: service.image,
            services: [],
            local: byRef.get(key) };
        entry.services.push(name);
        list.set(key, entry);
    }
    return [ ...list.values() ];
});

const RESTART_POLICY_KEYS: Record<string, string> = {
    "no": "restartPolicyNo",
    "always": "restartPolicyAlways",
    "unless-stopped": "restartPolicyUnlessStopped",
    "on-failure": "restartPolicyOnFailure",
};

/**
 * A restart policy in words: "unless-stopped" → "Unless stopped"
 * @param policy As compose writes it
 * @returns Label
 */
function restartPolicyLabel(policy: string): string {
    const key = RESTART_POLICY_KEYS[policy.split(":")[0]];
    return key ? t(key) + (policy.includes(":") ? ` (${policy.split(":")[1]})` : "") : policy;
}

/** A volume entry that mounts a host path rather than a named volume */
const isBindMount = (volume: unknown) => {
    const source = typeof volume === "string" ? volume.split(":")[0] : (volume as { type?: string })?.type === "bind" ? "/" : "";
    return /^[./~$]/.test(source);
};

const items = computed(() => {
    const config = ctx.envsubstJSONConfig;
    const services = Object.values(config.services ?? {}) as Record<string, unknown>[];

    const hasEnv = (ctx.stack.composeENV ?? "").split("\n").some(line => /^\s*[^#\s]/.test(line));

    const networks = new Set<string>(Object.keys(config.networks ?? {}));
    for (const service of services) {
        const list = service.networks;
        for (const name of Array.isArray(list) ? list : Object.keys(list ?? {})) {
            networks.add(String(name));
        }
    }

    const volumes = services.flatMap(service => Array.isArray(service.volumes) ? service.volumes : []);
    const bind = volumes.filter(isBindMount).length;
    const named = Object.keys(config.volumes ?? {}).length;

    const restart = [ ...new Set(services.map(service => String(service.restart ?? "no"))) ];

    return [
        {
            label: t("composeFile"),
            value: (ctx.stack.composeFileName || "compose.yaml") + (hasEnv ? " + .env" : ""),
        },
        {
            label: t("network", 2),
            value: networks.size > 0 ? [ ...networks ].join(", ") : "default",
        },
        {
            label: t("volume", 2),
            value: t("volumeSummary", [ bind, named ]),
        },
        {
            label: t("restartPolicy"),
            value: restart.length > 0 ? restart.map(restartPolicyLabel).join(", ") : "—",
        },
    ];
});
</script>

<style scoped lang="scss">
.details__item--wide {
    grid-column: 1 / -1;
}

.stack-images {
    display: grid;
    gap: var(--dk-space-1);
    margin: 0;
    padding: 0;
    list-style: none;
}

.stack-images__row {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px var(--dk-space-3);
    font-size: var(--dk-font-size-sm);
}

.stack-images__ref {
    color: var(--dk-color-action-text);
    font-family: var(--dk-font-mono);
    text-decoration: none;
    overflow-wrap: anywhere;

    &:hover {
        text-decoration: underline;
    }

    &--missing {
        color: var(--dk-color-text-strong);
    }
}

.stack-images__services,
.stack-images__muted {
    color: var(--dk-color-text-muted);
}

.stack-images__upd {
    font-size: var(--dk-font-size-xs);
    font-weight: 600;
}
.details {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: var(--dk-space-4) var(--dk-space-6);
    margin: 0;
}

.details__item {
    min-width: 0;

    dt {
        margin-bottom: var(--dk-space-1);
        color: var(--dk-color-text-muted);
        font-size: var(--dk-font-size-xs);
        font-weight: 500;
    }

    dd {
        margin: 0;
        overflow-wrap: anywhere;
        color: var(--dk-color-text-strong);
        font-size: var(--dk-font-size-md);
    }
}
</style>

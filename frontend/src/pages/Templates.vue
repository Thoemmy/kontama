<template>
    <div class="templates-page">
        <DkPageHeader :title="$t('appTemplates')">
            <template #meta><HostPicker /></template>
            <div v-if="catalogs.length > 0" class="templates-page__source">
                <label for="templates-catalog">{{ $t("templateCatalogLabel") }}</label>
                <select id="templates-catalog" v-model="active" class="form-select form-select-sm templates-catalog" :disabled="switching" @change="switchCatalog">
                    <option v-for="item in catalogs" :key="item.url" :value="item.url">{{ item.name }}</option>
                </select>
                <span v-if="catalog">{{ $t("timeAgo", [ ago(catalog.fetchedAt) ]) }}</span>
                <router-link to="/settings/templates" class="templates-page__link">{{ $t("manageCatalogs") }}</router-link>
            </div>
        </DkPageHeader>

        <FilterTiles v-model="group" :tiles="tiles" :ariaLabel="$t('filterTemplates')" />

        <section class="dk-panel" aria-labelledby="templates-title">
            <header class="dk-panel__head templates-toolbar">
                <h2 id="templates-title" class="visually-hidden">{{ $t("appTemplates") }}</h2>
                <div class="templates-toolbar__search">
                    <font-awesome-icon icon="search" class="templates-toolbar__search-icon" aria-hidden="true" />
                    <input v-model="search" type="search" class="form-control form-control-sm" :placeholder="$t('searchTemplates')" :aria-label="$t('searchTemplates')">
                </div>
                <select v-model="kind" class="form-select form-select-sm templates-toolbar__kind" :aria-label="$t('templateKind')">
                    <option value="all">{{ $t("allKinds") }}</option>
                    <option value="compose">{{ $t("templateKindCompose") }}</option>
                    <option value="container">{{ $t("templateKindContainer") }}</option>
                </select>
                <DkButton size="sm" variant="outline-neutral" icon="rotate" class="ms-auto" :disabled="loading" :title="$t('reloadCatalog')" :aria-label="$t('reloadCatalog')" @click="load(true)" />
            </header>

            <DkSkeleton v-if="loading && !catalog" :rows="4" :label="$t('loadingTemplates')" />
            <DkErrorState v-else-if="error && !catalog" class="dk-panel__state templates-error" :title="$t('templatesLoadFailed')" :message="error" retry @retry="load(true)">
                <DkButton size="sm" variant="outline-neutral" to="/settings/templates">{{ $t("manageCatalogs") }}</DkButton>
                <DkButton v-if="active !== DEFAULT_CATALOG" size="sm" variant="outline-neutral" :disabled="switching" @click="active = DEFAULT_CATALOG; switchCatalog()">{{ $t("useDefaultCatalog") }}</DkButton>
            </DkErrorState>
            <DkEmptyState v-else-if="shown.length === 0" compact class="dk-panel__state" :title="$t('noMatchTitle')" :text="$t('noMatchText')">
                <DkButton size="sm" variant="outline-neutral" @click="clearFilters">{{ $t("clearFilters") }}</DkButton>
            </DkEmptyState>
            <template v-else>
                <ul class="template-grid">
                    <li v-for="item in visible" :key="item.id">
                        <button type="button" class="template-card" :data-template="item.title" @click="selected = item">
                            <span class="template-card__top">
                                <TemplateLogo :src="item.logo" :title="item.title" />
                                <span class="template-card__title">{{ item.title }}</span>
                            </span>
                            <span class="template-card__description">{{ item.description }}</span>
                            <span class="template-card__meta">
                                <span class="template-card__kind">{{ $t(item.kind === "compose" ? "templateKindCompose" : "templateKindContainer") }}</span>
                                <span v-for="category in item.categories.slice(0, 3)" :key="category">{{ category }}</span>
                            </span>
                        </button>
                    </li>
                </ul>
                <div v-if="shown.length > visible.length" class="templates-more">
                    <DkButton size="sm" variant="outline-neutral" @click="limit += PAGE">{{ $t("showMoreTemplates", [ shown.length - visible.length ]) }}</DkButton>
                </div>
            </template>
        </section>

        <TemplateDialog v-if="selected" :summary="selected" :endpoint="endpoint" @close="selected = null" />
    </div>
</template>

<script setup lang="ts">
/**
 * App templates from a catalog in the Portainer format: filter by group,
 * search, pick one, fill in the short form, review it in the editor.
 */
import DkSkeleton from "../components/ui/DkSkeleton.vue";
import DkEmptyState from "../components/ui/DkEmptyState.vue";
import DkErrorState from "../components/ui/DkErrorState.vue";
import DkPageHeader from "../components/ui/DkPageHeader.vue";
import { computed, getCurrentInstance, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useI18n } from "vue-i18n";
import DkButton from "../components/ui/DkButton.vue";
import HostPicker, { hostFromRoute } from "../components/HostPicker.vue";
import FilterTiles from "../components/FilterTiles.vue";
import TemplateLogo from "../components/templates/TemplateLogo.vue";
import TemplateDialog from "../components/templates/TemplateDialog.vue";
import { GROUPS } from "../components/templates/templates";
import type { TemplateGroup, TemplateSummary } from "../components/templates/templates";
import { ago } from "../components/volumes/volumes";

const DEFAULT_CATALOG = "https://raw.githubusercontent.com/Lissy93/portainer-templates/main/templates.json";
const PAGE = 60;

const { t } = useI18n();
const route = useRoute();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const endpoint = computed(() => hostFromRoute(route.query.host));

interface CatalogEntry { url: string; name: string; isDefault: boolean }
interface CatalogState { catalogs?: CatalogEntry[]; active?: string }

const catalog = ref<{ url: string; isDefault: boolean; fetchedAt: string; templates: TemplateSummary[] } | null>(null);
/** The catalogs to switch between, and the one shown */
const catalogs = ref<CatalogEntry[]>([]);
const active = ref("");
const switching = ref(false);
const loading = ref(false);
const error = ref("");
const selected = ref<TemplateSummary | null>(null);

/**
 * Take the list of catalogs from a server answer
 * @param res Answer
 */
function takeState(res: CatalogState) {
    if (Array.isArray(res.catalogs)) {
        catalogs.value = res.catalogs;
    }
    if (typeof res.active === "string") {
        active.value = res.active;
    }
}

/**
 * Load the catalog (the server keeps it a few hours)
 * @param fresh Fetch it again now
 */
function load(fresh = false) {
    loading.value = true;
    root.getSocket().emit("templateList", fresh, (res: CatalogState & { ok: boolean; msg?: string; url?: string; isDefault: boolean; fetchedAt: string; templates: TemplateSummary[] }) => {
        loading.value = false;
        takeState(res);
        if (res.ok) {
            catalog.value = { url: res.url ?? "",
                isDefault: res.isDefault,
                fetchedAt: res.fetchedAt,
                templates: res.templates };
            error.value = "";
        } else {
            error.value = res.msg ?? t("loadFailed");
            if (catalog.value) {
                root.toastError(error.value);
            }
        }
    });
}
load();

// Filters
const group = ref<"all" | TemplateGroup>("all");
const search = ref("");
const kind = ref<"all" | "compose" | "container">("all");
const limit = ref(PAGE);
watch([ group, search, kind ], () => {
    limit.value = PAGE;
});

const byKind = computed(() => (catalog.value?.templates ?? []).filter(item => kind.value === "all" || item.kind === kind.value));

const tiles = computed(() => [
    { key: "all",
        label: t("allTemplates"),
        count: byKind.value.length,
        sub: "" },
    // "Other" stays in "All": four groups and All fit in one row
    ...GROUPS.filter(key => key !== "other").map(key => ({
        key,
        label: t(`templateGroup_${key}`),
        count: byKind.value.filter(item => item.groups.includes(key)).length,
        sub: "",
    })),
]);

const shown = computed(() => {
    const words = search.value.trim().toLowerCase().split(/\s+/).filter(word => word !== "");
    return byKind.value.filter((item) => {
        if (group.value !== "all" && !item.groups.includes(group.value)) {
            return false;
        }
        if (words.length > 0) {
            const text = `${item.title} ${item.name} ${item.description} ${item.categories.join(" ")}`.toLowerCase();
            return words.every(word => text.includes(word));
        }
        return true;
    }).sort((a, b) => {
        // Title matches first
        const query = words.join(" ");
        if (query) {
            const rank = (item: TemplateSummary) => (item.title.toLowerCase().startsWith(query) ? 0 : item.title.toLowerCase().includes(query) ? 1 : 2);
            const diff = rank(a) - rank(b);
            if (diff !== 0) {
                return diff;
            }
        }
        return a.title.localeCompare(b.title);
    });
});

const visible = computed(() => shown.value.slice(0, limit.value));

/** Show the catalog chosen in `active` */
function switchCatalog() {
    switching.value = true;
    root.getSocket().emit("selectTemplateCatalog", active.value, (res: CatalogState & { ok: boolean; msg?: string }) => {
        switching.value = false;
        if (!res.ok) {
            root.toastRes(res);
            return;
        }
        takeState(res);
        catalog.value = null;
        error.value = "";
        load();
    });
}

/** "Clear filters" in the nothing-matches state */
function clearFilters() {
    search.value = "";
    group.value = "all";
    kind.value = "all";
}
</script>

<style scoped lang="scss">

.templates-page__source {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-2);
    margin: var(--dk-space-2) 0 0;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
}

.templates-catalog {
    width: auto;
    max-width: 320px;
}

.templates-page__link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--dk-color-action-text);

    &:hover {
        text-decoration: underline;
    }
}

.templates-toolbar {
    flex-wrap: wrap;
    gap: var(--dk-space-2);
}

.templates-toolbar__search {
    position: relative;
    flex: 0 1 320px;

    input {
        padding-left: 28px;
    }

    @media (max-width: 575.98px) {
        flex: 1 1 100%;
    }
}

.templates-toolbar__search-icon {
    position: absolute;
    top: 50%;
    left: 10px;
    transform: translateY(-50%);
    color: var(--dk-color-placeholder);
    font-size: var(--dk-font-size-xs);
}

.templates-toolbar__kind {
    width: auto;
}

.template-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
    gap: var(--dk-space-3);
    margin: 0;
    padding: var(--dk-space-4);
    list-style: none;

    @media (max-width: 575.98px) {
        padding: var(--dk-space-3);
    }
}

.template-card {
    display: flex;
    flex-direction: column;
    gap: var(--dk-space-2);
    width: 100%;
    height: 100%;
    padding: var(--dk-space-3);
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-sm);
    background: none;
    color: inherit;
    text-align: left;

    &:hover {
        border-color: var(--dk-color-action);
        background: var(--dk-color-hover);
    }

    &:focus-visible {
        outline: 2px solid var(--dk-color-action);
        outline-offset: 2px;
    }
}

.template-card__top {
    display: flex;
    align-items: center;
    gap: var(--dk-space-3);
    min-width: 0;
}

.template-card__title {
    overflow: hidden;
    color: var(--dk-color-text-strong);
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.template-card__description {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);
}

.template-card__meta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--dk-space-1) var(--dk-space-2);
    margin-top: auto;
    color: var(--dk-color-text-muted);
    font-size: 0.6875rem;
}

.template-card__kind {
    padding: 0 5px;
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-xs);
}

.templates-more {
    display: flex;
    justify-content: center;
    padding: 0 var(--dk-space-4) var(--dk-space-4);
}
</style>

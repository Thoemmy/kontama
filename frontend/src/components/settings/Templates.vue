<template>
    <SettingsCard :title="$t('catalogListTitle')" :description="$t('catalogListDesc')" flush>
        <p v-if="!loaded" class="catalogs__empty">{{ $t("loading") }}</p>
        <ul v-else class="catalogs">
            <li v-for="item in catalogs" :key="item.url" class="catalogs__item catalog-list__item" :data-catalog="item.url">
                <span class="catalogs__text">
                    <span class="catalogs__name">{{ item.name }}</span>
                    <span class="catalogs__url">{{ item.url }}</span>
                </span>
                <span v-if="item.isDefault" class="catalogs__tag">{{ $t("catalogDefault") }}</span>
                <span v-if="item.url === active" class="catalogs__tag catalogs__tag--shown">{{ $t("catalogShown") }}</span>
                <DkButton v-else size="sm" variant="outline-neutral" :disabled="busy" @click="select(item.url)">{{ $t("showCatalog") }}</DkButton>
                <DkButton v-if="!item.isDefault" size="sm" variant="outline-neutral" icon="trash" :disabled="busy" :title="$t('removeCatalog')" :aria-label="$t('removeCatalogNamed', [ item.name ])" @click="remove(item.url)" />
            </li>
        </ul>
    </SettingsCard>

    <SettingsCard :title="$t('addCatalog')" :description="$t('catalogURLHint')">
        <form class="catalog-add" @submit.prevent="add">
            <SettingsRow :label="$t('catalogURL')" html-for="catalog-url" stacked>
                <div class="catalog-add__row">
                    <input id="catalog-url" v-model="input" type="url" class="form-control" placeholder="https://…/templates.json" autocomplete="off" spellcheck="false" required>
                    <DkButton type="submit" variant="primary" class="catalog-add__submit" :disabled="!input.trim()" :loading="adding">{{ $t("add") }}</DkButton>
                </div>
                <p v-if="addError" class="catalog-add__error" role="alert">{{ addError }}</p>
            </SettingsRow>
        </form>
    </SettingsCard>
</template>

<script setup lang="ts">
/**
 * Settings → Template catalogs: the Portainer or Arcane catalogs the
 * templates page can show, which one it shows, and adding or removing one.
 */
import { getCurrentInstance, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import DkButton from "../ui/DkButton.vue";
import SettingsCard from "./SettingsCard.vue";
import SettingsRow from "./SettingsRow.vue";

interface CatalogEntry { url: string; name: string; isDefault: boolean }
interface CatalogState { ok: boolean; msg?: string; catalogs?: CatalogEntry[]; active?: string }

const { t } = useI18n();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const catalogs = ref<CatalogEntry[]>([]);
const active = ref("");
const loaded = ref(false);
const busy = ref(false);
const input = ref("");
const adding = ref(false);
const addError = ref("");

/**
 * Take the list from a server answer
 * @param res Answer
 */
function take(res: CatalogState) {
    if (Array.isArray(res.catalogs)) {
        catalogs.value = res.catalogs;
    }
    if (typeof res.active === "string") {
        active.value = res.active;
    }
}

onMounted(() => {
    root.getSocket().emit("templateCatalogs", (res: CatalogState) => {
        loaded.value = true;
        if (res.ok) {
            take(res);
        } else {
            root.toastRes(res);
        }
    });
});

/**
 * Show this catalog on the templates page
 * @param url Catalog URL
 */
function select(url: string) {
    busy.value = true;
    root.getSocket().emit("selectTemplateCatalog", url, (res: CatalogState) => {
        busy.value = false;
        if (res.ok) {
            take(res);
            root.toastSuccess(t("Saved"));
        } else {
            root.toastRes(res);
        }
    });
}

/**
 * Take a catalog off the list
 * @param url Catalog URL
 */
function remove(url: string) {
    busy.value = true;
    root.getSocket().emit("removeTemplateCatalog", url, (res: CatalogState) => {
        busy.value = false;
        if (res.ok) {
            take(res);
            root.toastSuccess(t("Saved"));
        } else {
            root.toastRes(res);
        }
    });
}

/** Add the URL: the server loads it once, then shows it */
function add() {
    adding.value = true;
    addError.value = "";
    root.getSocket().emit("addTemplateCatalog", input.value.trim(), (res: CatalogState) => {
        adding.value = false;
        if (!res.ok) {
            addError.value = res.msg ?? t("loadFailed");
            return;
        }
        take(res);
        input.value = "";
        root.toastSuccess(t("Saved"));
    });
}
</script>

<style scoped lang="scss">
.catalogs {
    margin: 0;
    padding: 0;
    list-style: none;
}

.catalogs__empty {
    margin: 0;
    padding: var(--dk-space-4);
    color: var(--dk-color-text-muted);
}

.catalogs__item {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-2);
    padding: var(--dk-space-3) var(--dk-space-4);

    & + & {
        border-top: 1px solid var(--dk-color-border);
    }
}

.catalogs__text {
    display: flex;
    flex: 1 1 16rem;
    flex-direction: column;
    min-width: 0;
}

.catalogs__name {
    color: var(--dk-color-text-strong);
    font-size: var(--dk-font-size-sm);
    font-weight: 600;
}

.catalogs__url {
    overflow: hidden;
    color: var(--dk-color-text-muted);
    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-xs);
    text-overflow: ellipsis;
    white-space: nowrap;
}

.catalogs__tag {
    flex: none;
    padding: 1px 6px;
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-xs);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);

    &--shown {
        border-color: var(--dk-color-action);
        color: var(--dk-color-action-text);
    }
}

.catalog-add__row {
    display: flex;
    gap: var(--dk-space-2);
    width: 100%;

    input {
        flex: 1;
        min-width: 0;
    }
}

.catalog-add__submit {
    flex: none;
    white-space: nowrap;
}

.catalog-add__error {
    margin: var(--dk-space-2) 0 0;
    color: var(--dk-color-status-exited);
    font-size: var(--dk-font-size-sm);
}
</style>

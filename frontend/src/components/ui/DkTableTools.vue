<template>
    <div class="dk-table-tools">
        <DkMenu size="sm" variant="outline-neutral" icon="bars" align="end" :aria-label="`${$t('tableDensity')}: ${density === 'compact' ? $t('densityCompact') : $t('densityComfortable')}`" :title="$t('tableDensity')" class="dk-table-tools__density">
            <li role="none">
                <button type="button" role="menuitemradio" class="dropdown-item" tabindex="-1" :aria-checked="density === 'comfortable' ? 'true' : 'false'" @click="density = 'comfortable'">
                    <font-awesome-icon :icon="density === 'comfortable' ? 'check' : 'bars'" class="me-1 dk-table-tools__mark" aria-hidden="true" />{{ $t("densityComfortable") }}
                </button>
            </li>
            <li role="none">
                <button type="button" role="menuitemradio" class="dropdown-item" tabindex="-1" :aria-checked="density === 'compact' ? 'true' : 'false'" @click="density = 'compact'">
                    <font-awesome-icon :icon="density === 'compact' ? 'check' : 'bars'" class="me-1 dk-table-tools__mark" aria-hidden="true" />{{ $t("densityCompact") }}
                </button>
            </li>
        </DkMenu>

        <DkMenu size="sm" variant="outline-neutral" icon="table-columns" align="end" :label="$t('tableColumns')" menu-class="dk-table-tools__columns" class="dk-table-tools__columns-menu">
            <li role="none" class="dk-table-tools__heading">{{ $t("tableColumnsHint") }}</li>
            <li
                v-for="(item, index) in table.allColumns.value"
                :key="item.column.key"
                role="none"
                class="dk-table-tools__column"
                :class="{ 'dk-table-tools__column--drop': dropIndex === index }"
                :draggable="true"
                @dragstart="dragKey = item.column.key"
                @dragover.prevent="dropIndex = index"
                @dragleave="dropIndex = dropIndex === index ? null : dropIndex"
                @drop.prevent="drop(index)"
                @dragend="dragKey = null; dropIndex = null"
            >
                <span class="dk-table-tools__grip" aria-hidden="true"><font-awesome-icon icon="grip-vertical" /></span>
                <button
                    type="button"
                    role="menuitemcheckbox"
                    class="dropdown-item dk-table-tools__toggle"
                    tabindex="-1"
                    :data-col="item.column.key"
                    :aria-checked="item.visible ? 'true' : 'false'"
                    :aria-disabled="item.column.hideable === false ? 'true' : undefined"
                    :title="$t('tableColumnMoveHint')"
                    @click="item.column.hideable !== false && table.setVisible(item.column.key, !item.visible)"
                    @keydown.alt.up.prevent.stop="table.move(item.column.key, index - 1)"
                    @keydown.alt.down.prevent.stop="table.move(item.column.key, index + 1)"
                >
                    <span class="dk-table-tools__box" :class="{ 'dk-table-tools__box--on': item.visible }" aria-hidden="true"><font-awesome-icon v-if="item.visible" icon="check" /></span>
                    {{ item.column.label }}
                    <span v-if="item.column.hideable === false" class="dk-table-tools__always">{{ $t("tableColumnAlways") }}</span>
                </button>
            </li>
            <DkMenuDivider />
            <li role="none" class="dk-table-tools__foot">
                <button type="button" role="menuitem" class="dropdown-item dk-table-tools__reset" tabindex="-1" :aria-disabled="table.customised.value ? undefined : 'true'" :disabled="!table.customised.value" @click="table.resetColumns()">{{ $t("tableColumnsReset") }}</button>
            </li>
        </DkMenu>

        <DkMenu size="sm" variant="outline-neutral" icon="download" align="end" :label="$t('tableExport')" class="dk-table-tools__export">
            <DkMenuItem icon="file-csv" class="dk-table-tools__csv" @click="table.exportAs('csv')">{{ $t("tableExportCsv", [ table.exportRows.value.length ]) }}</DkMenuItem>
            <DkMenuItem icon="file-code" class="dk-table-tools__json" @click="table.exportAs('json')">{{ $t("tableExportJson", [ table.exportRows.value.length ]) }}</DkMenuItem>
            <template v-if="table.selectedRows.value.length > 0">
                <DkMenuDivider />
                <DkMenuItem icon="file-csv" @click="table.exportAs('csv', true)">{{ $t("tableExportSelectedCsv", [ table.selectedRows.value.length ]) }}</DkMenuItem>
                <DkMenuItem icon="file-code" @click="table.exportAs('json', true)">{{ $t("tableExportSelectedJson", [ table.selectedRows.value.length ]) }}</DkMenuItem>
            </template>
        </DkMenu>
    </div>
</template>

<script setup lang="ts" generic="R">
/**
 * The table's own controls, for the page's toolbar next to its search:
 * row density (shared by all tables), which columns show and in which
 * order (drag, or Alt+arrow keys; saved per table in this browser), and
 * CSV / JSON export of the listed or the selected rows.
 */
import { ref } from "vue";
import DkMenu from "./DkMenu.vue";
import DkMenuItem from "./DkMenuItem.vue";
import DkMenuDivider from "./DkMenuDivider.vue";
import { density, type DataTable } from "./dataTable";

const props = defineProps<{
    table: DataTable<R>;
}>();

const dragKey = ref<string | null>(null);
const dropIndex = ref<number | null>(null);

/**
 * Drop the dragged column at a place in the list
 * @param index Place in the list
 * @returns {void}
 */
function drop(index: number) {
    if (dragKey.value) {
        props.table.move(dragKey.value, index);
    }
    dragKey.value = null;
    dropIndex.value = null;
}
</script>

<style lang="scss">
.dk-table-tools {
    display: flex;
    flex-wrap: wrap;
    gap: var(--dk-space-2);
}

.dk-table-tools__columns {
    min-width: 240px;
}

.dk-table-tools__heading {
    padding: var(--dk-space-1) var(--dk-space-3) var(--dk-space-2);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    font-weight: 600;
}

.dk-table-tools__column {
    display: flex;
    align-items: center;
    padding-left: var(--dk-space-2);
    border-top: 2px solid transparent;

    &--drop {
        border-top-color: var(--dk-color-action);
    }
}

.dk-table-tools__grip {
    color: var(--dk-color-text-faint);
    cursor: grab;
}

.dk-table-tools__toggle {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    padding-left: var(--dk-space-2);

    &[aria-disabled="true"] {
        color: var(--dk-color-text-muted);
    }
}

.dk-table-tools__box {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    border: 1px solid var(--dk-color-input-border);
    border-radius: 4px;
    font-size: 10px;

    &--on {
        border-color: var(--dk-color-action);
        background: var(--dk-color-action);
        color: var(--dk-color-text-on-action);
    }
}

.dk-table-tools__always {
    margin-left: auto;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
}

.dk-table-tools__reset:disabled {
    color: var(--dk-color-text-muted);
    opacity: 1;
}

.dk-table-tools__mark {
    width: 1em;
}
</style>

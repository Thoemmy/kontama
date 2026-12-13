<template>
    <div class="dk-table" :class="{ 'dk-table--compact': density === 'compact' }" data-testid="data-table">
        <div v-if="table.selectedRows.value.length > 0" class="dk-table__bulk" role="region" :aria-label="$t('tableSelection')">
            <strong class="dk-table__bulk-count">{{ $t("tableSelected", [ table.selectedRows.value.length ]) }}</strong>
            <slot name="bulk" :rows="table.selectedRows.value" :clear="table.clearSelection" />
            <button type="button" class="dk-table__bulk-clear" @click="table.clearSelection()">{{ $t("tableClearSelection") }}</button>
        </div>

        <div class="dk-table__scroll">
            <table :class="tableClass" :style="tableStyle">
                <colgroup v-if="actionsWidth || table.columns.value.some(c => c.width)">
                    <col v-if="table.selectable" class="dk-table__col-check">
                    <col v-for="col in table.columns.value" :key="col.key" :style="col.width ? { width: col.width } : undefined">
                    <col v-if="$slots.actions" :style="actionsWidth ? { width: actionsWidth } : undefined">
                </colgroup>
                <thead>
                    <tr>
                        <th v-if="table.selectable" scope="col" class="dk-table__check">
                            <input
                                type="checkbox"
                                class="form-check-input"
                                :checked="table.allSelected.value"
                                :indeterminate="table.selectedRows.value.length > 0 && !table.allSelected.value"
                                :disabled="table.selectableRows.value.length === 0"
                                :aria-label="selectAllLabel || $t('tableSelectAll')"
                                @change="table.toggleAll()"
                            >
                        </th>
                        <th
                            v-for="col in table.columns.value"
                            :key="col.key"
                            scope="col"
                            :class="[ col.class, { num: col.num } ]"
                            :data-col="col.key"
                            :aria-sort="col.sortable && sortKey === col.key ? (sortDesc ? 'descending' : 'ascending') : undefined"
                        >
                            <button v-if="col.sortable" type="button" class="dk-table__sort" :class="sortClass" @click="$emit('sort', col.key)">
                                {{ col.label }}
                                <font-awesome-icon :icon="sortKey !== col.key ? 'sort' : sortDesc ? 'sort-down' : 'sort-up'" class="dk-table__sort-icon" :class="{ 'dk-table__sort-icon--on': sortKey === col.key }" aria-hidden="true" />
                            </button>
                            <template v-else>{{ col.label }}</template>
                        </th>
                        <th v-if="$slots.actions" scope="col" class="dk-table__actions"><span class="visually-hidden">{{ $t("actions") }}</span></th>
                    </tr>
                </thead>
                <tbody>
                    <tr
                        v-for="row in table.pageRows.value"
                        :key="table.rowKey(row)"
                        :class="[ rowClass?.(row), { 'dk-table__row--selected': table.selected.has(table.rowKey(row)) } ]"
                        v-bind="rowAttrs?.(row)"
                        @click="$emit('row-click', row, $event)"
                    >
                        <td v-if="table.selectable" class="dk-table__check">
                            <input
                                v-if="table.selectable(row)"
                                type="checkbox"
                                class="form-check-input"
                                :checked="table.selected.has(table.rowKey(row))"
                                :aria-label="selectLabel ? selectLabel(row) : $t('tableSelectRow', [ table.rowKey(row) ])"
                                @click.stop
                                @change="table.toggle(row)"
                            >
                            <input
                                v-else-if="unselectableTitle"
                                type="checkbox"
                                class="form-check-input"
                                disabled
                                :title="unselectableTitle(row)"
                                :aria-label="selectLabel ? selectLabel(row) : $t('tableSelectRow', [ table.rowKey(row) ])"
                            >
                        </td>
                        <template v-for="col in table.columns.value" :key="col.key">
                            <th v-if="col.rowHeader" scope="row" :class="[ col.class, { num: col.num } ]">
                                <slot :name="`cell-${col.key}`" :row="row">{{ (row as Record<string, unknown>)[col.key] }}</slot>
                            </th>
                            <td v-else :class="[ col.class, { num: col.num } ]">
                                <slot :name="`cell-${col.key}`" :row="row">{{ (row as Record<string, unknown>)[col.key] }}</slot>
                            </td>
                        </template>
                        <td v-if="$slots.actions" class="dk-table__actions">
                            <slot name="actions" :row="row" />
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>

        <div v-if="table.rows.value.length > table.pageSize" class="dk-table__foot">
            <span class="dk-table__range">{{ $t("tableRange", [ first, last, table.rows.value.length ]) }}</span>
            <div class="dk-table__pager">
                <button type="button" class="dk-table__page-btn" :disabled="table.page.value === 0" :aria-label="$t('tablePrevPage')" @click="table.prevPage()">
                    <font-awesome-icon icon="chevron-left" aria-hidden="true" />
                </button>
                <span>{{ $t("tablePage", [ table.page.value + 1, table.pageCount.value ]) }}</span>
                <button type="button" class="dk-table__page-btn" :disabled="table.page.value >= table.pageCount.value - 1" :aria-label="$t('tableNextPage')" @click="table.nextPage()">
                    <font-awesome-icon icon="chevron-right" aria-hidden="true" />
                </button>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts" generic="R">
/**
 * The one table for lists: sortable headers, the shared density, the
 * columns the user picked (DkTableTools), checkboxes with a bar of bulk
 * actions, and 50 rows a page. The page owns filtering and sorting; cells
 * come from `cell-<key>` slots (default: the row's value), row actions
 * from the `actions` slot, bulk actions from the `bulk` slot.
 */
import { computed } from "vue";
import { density, type DataTable } from "./dataTable";

const props = defineProps<{
    table: DataTable<R>;
    sortKey?: string;
    sortDesc?: boolean;
    /** Class(es) of the <table>, for the page's own cell styles */
    tableClass?: string | string[] | Record<string, boolean>;
    tableStyle?: string | Record<string, string>;
    /** Extra class on the sort buttons (kept for the page's tests and styles) */
    sortClass?: string;
    rowClass?: (row: R) => unknown;
    rowAttrs?: (row: R) => Record<string, unknown>;
    /** Width of the actions column, e.g. "11rem" (for fixed layouts) */
    actionsWidth?: string;
    selectAllLabel?: string;
    selectLabel?: (row: R) => string;
    /** Shows a disabled checkbox with this hint on rows that can't be ticked */
    unselectableTitle?: (row: R) => string;
}>();

defineEmits<{
    (e: "sort", key: string): void;
    (e: "row-click", row: R, event: MouseEvent): void;
}>();

const first = computed(() => props.table.page.value * props.table.pageSize + 1);
const last = computed(() => Math.min(props.table.rows.value.length, (props.table.page.value + 1) * props.table.pageSize));
</script>

<style lang="scss">
// Not scoped: the page's own table class styles its cells, this sets the shared frame
// Wide tables scroll inside; relative so the visually hidden header text stays inside too
.dk-table__scroll {
    position: relative;
    overflow-x: auto;
}

.dk-table table {
    width: 100%;
    border-collapse: collapse;
    font-variant-numeric: tabular-nums;

    > thead > tr > th {
        height: 40px;
        padding: 0 var(--dk-space-3);
        border-bottom: 1px solid var(--dk-color-border);
        background: var(--dk-color-surface-header);
        color: var(--dk-color-text-muted);
        font-size: var(--dk-font-size-xs);
        font-weight: 600;
        text-align: left;
        white-space: nowrap;

        &.num {
            text-align: right;
        }
    }

    > tbody > tr > th,
    > tbody > tr > td {
        height: 44px;
        padding: 6px var(--dk-space-3);
        border-bottom: 1px solid var(--dk-color-border);
        vertical-align: middle;

        &.num {
            text-align: right;
            white-space: nowrap;
        }
    }

    > tbody > tr:last-child > th,
    > tbody > tr:last-child > td {
        border-bottom: 0;
    }

    > tbody > tr:hover > th,
    > tbody > tr:hover > td {
        background: var(--dk-color-hover);
    }

    > tbody > tr.dk-table__row--selected > th,
    > tbody > tr.dk-table__row--selected > td {
        background: var(--dk-color-selected);
    }

    > thead > tr > th:first-child,
    > tbody > tr > :first-child {
        padding-left: var(--dk-space-4);
    }

    > thead > tr > th:last-child,
    > tbody > tr > :last-child {
        padding-right: var(--dk-space-4);
    }
}

.dk-table--compact table {
    > tbody > tr > th,
    > tbody > tr > td {
        height: 32px;
        padding-top: 2px;
        padding-bottom: 2px;
        font-size: var(--dk-font-size-sm);
    }

    > thead > tr > th {
        height: 34px;
    }

    // Row buttons shrink with the row, so it stays 32px high
    .dk-table__actions .btn-sm {
        min-height: 0;
        height: 26px;
        padding-top: 0;
        padding-bottom: 0;
    }
}

.dk-table table > * > tr > .dk-table__check {
    width: 48px;
    min-width: 48px;
    padding-right: 0;
    padding-left: 0;
    overflow: visible;
    text-align: center;
    text-overflow: clip;
    vertical-align: middle;

    .form-check-input {
        display: block;
        float: none;
        margin: 0 auto;
    }
}

.dk-table__col-check {
    width: 48px;
}

.dk-table__actions {
    text-align: right;
    white-space: nowrap;
}

.dk-table__sort {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;

    &:hover {
        color: var(--dk-color-text-strong);
    }
}

.num > .dk-table__sort {
    flex-direction: row-reverse;
}

.dk-table__sort-icon {
    opacity: 0.45;
    font-size: 0.85em;

    &--on {
        color: var(--dk-color-action-text);
        opacity: 1;
    }
}

.dk-table__bulk {
    // One height with or without actions, so the rows don't jump when ticking
    box-sizing: border-box;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-2);
    min-height: 44px;
    padding: 0 var(--dk-space-4);
    border-bottom: 1px solid var(--dk-color-border);
    background: var(--dk-color-selected);
    font-size: var(--dk-font-size-sm);

    .btn,
    .btn-sm {
        height: 28px;
        min-height: 0;
        padding-top: 0;
        padding-bottom: 0;
        font-size: var(--dk-font-size-sm);
    }
}

.dk-table__bulk-count {
    margin-right: var(--dk-space-2);
    color: var(--dk-color-text-strong);
}

.dk-table__bulk-clear {
    margin-left: auto;
    padding: 0;
    border: 0;
    background: none;
    color: var(--dk-color-action-text);
    font-size: var(--dk-font-size-sm);

    &:hover {
        text-decoration: underline;
    }
}

.dk-table__foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-3);
    padding: var(--dk-space-2) var(--dk-space-4);
    border-top: 1px solid var(--dk-color-border);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);
}

.dk-table__pager {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    margin-left: auto;
}

.dk-table__page-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border: 1px solid var(--dk-color-border-strong);
    border-radius: var(--dk-radius-sm, 6px);
    background: var(--dk-color-surface);
    color: var(--dk-color-text-strong);

    &:disabled {
        opacity: 0.45;
    }
}
</style>

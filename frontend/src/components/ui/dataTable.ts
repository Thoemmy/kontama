/**
 * State behind DkDataTable and DkTableTools: the shared row density, the
 * columns each user shows and their order (per table), the selection,
 * paging and CSV / JSON export.
 *
 *   const table = useDataTable({
 *       id: "volumes",
 *       columns: () => [ { key: "name", label: t("name"), rowHeader: true, hideable: false }, … ],
 *       rows: () => shown.value,
 *       rowKey: vol => vol.name,
 *       selectable: vol => vol.status === "unused",
 *       exportName: "volumes",
 *   });
 */
import { computed, reactive, ref, watch, type ComputedRef } from "vue";

export interface DkColumn<R = unknown> {
    key: string;
    label: string;
    /** Header is a sort button; the page sorts and passes sort-key / sort-desc */
    sortable?: boolean;
    /** Figures: right-aligned, tabular */
    num?: boolean;
    /** The cell names the row (a <th scope="row">) */
    rowHeader?: boolean;
    /** Can be hidden in the Columns menu (default true) */
    hideable?: boolean;
    /** Hidden until the user turns it on */
    defaultHidden?: boolean;
    /** CSS width, e.g. "30%" or "8rem" */
    width?: string;
    /** Extra class on the column's cells */
    class?: string;
    /** Value in exports (default: row[key]); false leaves the column out */
    export?: ((row: R) => unknown) | false;
}

export type Density = "comfortable" | "compact";

const DENSITY_KEY = "kontama.density";
const PAGE_SIZE = 50;

/** Row density, one setting for every table, kept in this browser */
export const density = ref<Density>(localStorage.getItem(DENSITY_KEY) === "compact" ? "compact" : "comfortable");
watch(density, value => localStorage.setItem(DENSITY_KEY, value));

interface ColumnPrefs {
    order: string[];
    hidden: string[];
    shown: string[];
}

/**
 * Read a table's saved column choices
 * @param id Table id
 * @returns Saved choices, empty when none
 */
function loadPrefs(id: string): ColumnPrefs {
    try {
        const raw = JSON.parse(localStorage.getItem(`kontama.columns.${id}`) ?? "{}");
        const list = (value: unknown) => Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
        return { order: list(raw.order),
            hidden: list(raw.hidden),
            shown: list(raw.shown) };
    } catch {
        return { order: [],
            hidden: [],
            shown: [] };
    }
}

export interface DataTableOptions<R> {
    /** Key for the saved column choices */
    id: string;
    columns: () => DkColumn<R>[];
    rows: () => R[];
    rowKey: (row: R) => string;
    /** Rows that can be ticked; without it the table has no checkboxes */
    selectable?: (row: R) => boolean;
    /** File name of exports, without extension */
    exportName?: string;
    /** What an export of everything holds, when not the listed rows (e.g. without group rows) */
    exportRows?: () => R[];
}

export interface DataTable<R = unknown> {
    id: string;
    rowKey: (row: R) => string;
    selectable?: (row: R) => boolean;
    exportName: string;
    /** All columns in the user's order, with their visibility */
    allColumns: ComputedRef<{ column: DkColumn<R>; visible: boolean }[]>;
    /** Visible columns, in the user's order */
    columns: ComputedRef<DkColumn<R>[]>;
    rows: ComputedRef<R[]>;
    pageRows: ComputedRef<R[]>;
    page: { value: number };
    pageCount: ComputedRef<number>;
    prevPage(): void;
    nextPage(): void;
    pageSize: number;
    selected: Set<string>;
    selectedRows: ComputedRef<R[]>;
    selectableRows: ComputedRef<R[]>;
    allSelected: ComputedRef<boolean>;
    toggleAll(): void;
    toggle(row: R): void;
    clearSelection(): void;
    setVisible(key: string, visible: boolean): void;
    move(key: string, to: number): void;
    resetColumns(): void;
    customised: ComputedRef<boolean>;
    /** Rows an export of everything holds */
    exportRows: ComputedRef<R[]>;
    exportAs(format: "csv" | "json", onlySelected?: boolean): void;
}

/**
 * Create the state of one data table
 * @param options Columns, rows and keys
 * @returns The table's state, for DkDataTable and DkTableTools
 */
export function useDataTable<R>(options: DataTableOptions<R>): DataTable<R> {
    const prefs = ref<ColumnPrefs>(loadPrefs(options.id));
    const save = () => localStorage.setItem(`kontama.columns.${options.id}`, JSON.stringify(prefs.value));

    const allColumns = computed(() => {
        const cols = options.columns();
        const order = prefs.value.order;
        // Saved order first; columns new since then keep their place at the end
        const sorted = [ ...cols ].sort((a, b) => {
            const ia = order.indexOf(a.key);
            const ib = order.indexOf(b.key);
            if (ia === -1 && ib === -1) {
                return cols.indexOf(a) - cols.indexOf(b);
            }
            return (ia === -1 ? Infinity : ia) - (ib === -1 ? Infinity : ib);
        });
        return sorted.map(column => ({
            column,
            visible: column.hideable === false || (column.defaultHidden ? prefs.value.shown.includes(column.key) : !prefs.value.hidden.includes(column.key)),
        }));
    });
    const columns = computed(() => allColumns.value.filter(c => c.visible).map(c => c.column));

    const rows = computed(() => options.rows());
    const page = ref(0);
    const pageCount = computed(() => Math.max(1, Math.ceil(rows.value.length / PAGE_SIZE)));
    // A filter that shrinks the list never leaves an empty page behind
    watch(pageCount, count => {
        if (page.value > count - 1) {
            page.value = count - 1;
        }
    });
    const pageRows = computed(() => rows.value.slice(page.value * PAGE_SIZE, (page.value + 1) * PAGE_SIZE));

    const selected = reactive(new Set<string>());
    const selectableRows = computed(() => options.selectable ? rows.value.filter(options.selectable) : []);
    // Rows that left the list (filtered out, removed) leave the selection too
    watch(selectableRows, list => {
        const keys = new Set(list.map(options.rowKey));
        for (const key of [ ...selected ]) {
            if (!keys.has(key)) {
                selected.delete(key);
            }
        }
    });
    const exportRows = computed(() => options.exportRows ? options.exportRows() : rows.value);
    const selectedRows = computed(() => selectableRows.value.filter(row => selected.has(options.rowKey(row))));
    const allSelected = computed(() => selectableRows.value.length > 0 && selectedRows.value.length === selectableRows.value.length);

    const table: DataTable<R> = {
        id: options.id,
        rowKey: options.rowKey,
        selectable: options.selectable,
        exportName: options.exportName ?? options.id,
        allColumns,
        columns,
        rows,
        pageRows,
        page,
        pageCount,
        pageSize: PAGE_SIZE,
        prevPage() {
            page.value = Math.max(0, page.value - 1);
        },
        nextPage() {
            page.value = Math.min(pageCount.value - 1, page.value + 1);
        },
        selected,
        selectedRows,
        selectableRows,
        allSelected,
        toggleAll() {
            if (allSelected.value) {
                selected.clear();
            } else {
                for (const row of selectableRows.value) {
                    selected.add(options.rowKey(row));
                }
            }
        },
        toggle(row: R) {
            const key = options.rowKey(row);
            if (selected.has(key)) {
                selected.delete(key);
            } else {
                selected.add(key);
            }
        },
        clearSelection() {
            selected.clear();
        },
        setVisible(key: string, visible: boolean) {
            const column = options.columns().find(c => c.key === key);
            if (!column || column.hideable === false) {
                return;
            }
            const p = prefs.value;
            if (column.defaultHidden) {
                p.shown = visible ? [ ...new Set([ ...p.shown, key ]) ] : p.shown.filter(k => k !== key);
            } else {
                p.hidden = visible ? p.hidden.filter(k => k !== key) : [ ...new Set([ ...p.hidden, key ]) ];
            }
            save();
        },
        move(key: string, to: number) {
            const keys = allColumns.value.map(c => c.column.key).filter(k => k !== key);
            keys.splice(Math.max(0, Math.min(to, keys.length)), 0, key);
            prefs.value.order = keys;
            save();
        },
        resetColumns() {
            prefs.value = { order: [],
                hidden: [],
                shown: [] };
            localStorage.removeItem(`kontama.columns.${options.id}`);
        },
        exportRows,
        customised: computed(() => prefs.value.order.length + prefs.value.hidden.length + prefs.value.shown.length > 0),
        exportAs(format: "csv" | "json", onlySelected = false) {
            const list = onlySelected ? selectedRows.value : exportRows.value;
            const cols = columns.value.filter(c => c.export !== false);
            const value = (col: DkColumn<R>, row: R) => {
                const v = typeof col.export === "function" ? col.export(row) : (row as Record<string, unknown>)[col.key];
                return v === undefined || v === null ? "" : v;
            };
            let body: string;
            let type: string;
            if (format === "json") {
                body = JSON.stringify(list.map(row => Object.fromEntries(cols.map(col => [ col.key, value(col, row) ]))), null, 2);
                type = "application/json";
            } else {
                const cell = (v: unknown) => {
                    const s = typeof v === "object" ? JSON.stringify(v) : String(v);
                    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, "\"\"")}"` : s;
                };
                body = [ cols.map(col => cell(col.label)).join(","), ...list.map(row => cols.map(col => cell(value(col, row))).join(",")) ].join("\r\n");
                type = "text/csv";
            }
            const url = URL.createObjectURL(new Blob([ body ], { type }));
            const a = document.createElement("a");
            a.href = url;
            a.download = `${table.exportName}-${new Date().toISOString().slice(0, 10)}.${format}`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        },
    };
    return table;
}

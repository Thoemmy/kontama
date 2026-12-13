<template>
    <section class="dk-panel mb-4" aria-labelledby="stack-resources-title">
        <header class="dk-panel__head">
            <h2 id="stack-resources-title" class="dk-panel__title">{{ $t("resources") }}</h2>
            <span class="dk-panel__hint resources__hint">{{ hint }}</span>
            <div class="resources__view resources__range" role="group" :aria-label="$t('timeRange')">
                <button v-for="item in ranges" :key="item.value" type="button" :class="{ active: range === item.value }" :aria-pressed="range === item.value" :title="item.title" @click="range = item.value">
                    {{ item.label }}
                </button>
            </div>
            <div v-if="hasData" class="resources__view" role="group" :aria-label="$t('view')">
                <button type="button" :class="{ active: view === 'chart' }" :aria-pressed="view === 'chart'" @click="view = 'chart'">
                    <font-awesome-icon icon="chart-line" aria-hidden="true" /> {{ $t("chart") }}
                </button>
                <button type="button" :class="{ active: view === 'table' }" :aria-pressed="view === 'table'" @click="view = 'table'">
                    <font-awesome-icon icon="table" aria-hidden="true" /> {{ $t("table") }}
                </button>
            </div>
        </header>

        <DkSkeleton v-if="!details.loaded" :rows="3" />
        <p v-else-if="!hasData" class="dk-panel__empty">
            <template v-if="range !== '1h'">{{ $t("noStatsForRange") }}</template>
            <template v-else>{{ ctx.active ? $t("noSamplesYet", [ details.interval ]) : $t("noSamplesStopped") }}</template>
        </p>

        <div v-else-if="view === 'chart'" class="resources dk-panel__body">
            <ResourceChart
                :title="$t('CPU')"
                :times="chart.times"
                :series="chart.cpu"
                :from="chart.from"
                :to="chart.to"
                :format="formatCpu"
                :min-max="5"
                :total="chart.cpuNow"
            />
            <ResourceChart
                :title="$t('memory')"
                :times="chart.times"
                :series="chart.memory"
                :from="chart.from"
                :to="chart.to"
                :format="formatMemory"
                :min-max="64e6"
                :total="chart.memoryNow"
            />
        </div>

        <div v-else class="resources__table-wrap">
            <table class="resources__table">
                <thead>
                    <tr>
                        <th scope="col">{{ $t("service") }}</th>
                        <th scope="col" class="num">{{ $t("cpuNow") }}</th>
                        <th scope="col" class="num">{{ $t("cpuAverage") }}</th>
                        <th scope="col" class="num">{{ $t("cpuPeak") }}</th>
                        <th scope="col" class="num">{{ $t("memoryNow") }}</th>
                        <th scope="col" class="num">{{ $t("memoryPeak") }}</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="row in table" :key="row.key">
                        <th scope="row">
                            <span class="resources__key" :style="{ background: `var(--dk-chart-${row.color})` }" aria-hidden="true" />
                            {{ row.label }}
                        </th>
                        <td class="num">{{ row.cpuNow === null ? "—" : formatCpu(row.cpuNow) }}</td>
                        <td class="num">{{ row.cpuAverage === null ? "—" : formatCpu(row.cpuAverage) }}</td>
                        <td class="num">{{ row.cpuPeak === null ? "—" : formatCpu(row.cpuPeak) }}</td>
                        <td class="num">{{ row.memoryNow === null ? "—" : formatMemory(row.memoryNow) }}</td>
                        <td class="num">{{ row.memoryPeak === null ? "—" : formatMemory(row.memoryPeak) }}</td>
                    </tr>
                </tbody>
            </table>
        </div>
    </section>
</template>

<script setup lang="ts">
/**
 * CPU and memory of each service over the last hour, 24 hours or 7 days,
 * as two line charts or as a table of now, average and peak. The long
 * ranges show 5-minute or hourly averages; their peaks come from every
 * sample.
 */
import DkSkeleton from "../ui/DkSkeleton.vue";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import ResourceChart from "./ResourceChart.vue";
import type { ChartSeries } from "./ResourceChart.vue";
import { useStackContext } from "./context";
import { formatBytes, useStackDetails } from "./stackDetails";
import type { StatSample, StatsRange } from "./stackDetails";

const ctx = useStackContext();
const { t } = useI18n();

// The chosen range is remembered in this browser
const RANGE_KEY = "kontama.statsRange";
const stored = localStorage.getItem(RANGE_KEY);
const range = ref<StatsRange>(stored === "24h" || stored === "7d" ? stored : "1h");
watch(range, value => localStorage.setItem(RANGE_KEY, value));

const { details } = useStackDetails(ctx, range);

const ranges = computed(() => [
    { value: "1h" as const,
        label: t("range1h"),
        title: t("rangeLastHour") },
    { value: "24h" as const,
        label: t("range24h"),
        title: t("rangeLast24Hours") },
    { value: "7d" as const,
        label: t("range7d"),
        title: t("rangeLast7Days") },
]);

const hint = computed(() => {
    if (range.value === "24h") {
        return t("statsHint24h");
    }
    if (range.value === "7d") {
        return t("statsHint7d");
    }
    return t("lastHourEvery", [ details.value.interval ]);
});

const view = ref<"chart" | "table">("chart");

/** Series slots 1–8; with more services, the first seven and "Other" (slot 0, grey) */
const SLOTS = 8;
const HOUR = 60 * 60 * 1000;
const SPAN = { "1h": HOUR,
    "24h": 24 * HOUR,
    "7d": 7 * 24 * HOUR };

/**
 * CPU as text
 * @param value Percent
 * @param short For the axis
 * @returns e.g. "8.2%"
 */
function formatCpu(value: number, short = false) {
    if (short) {
        return `${Number.isInteger(value) ? value : value.toFixed(1)}%`;
    }
    return `${value < 10 ? value.toFixed(1) : Math.round(value)}%`;
}

/**
 * Memory as text
 * @param value Bytes
 * @returns e.g. "842 MB"
 */
function formatMemory(value: number) {
    return formatBytes(value);
}

interface Group {
    key: string;
    label: string;
    color: number;
    containers: string[];
}

/** Services in compose order, each with its colour slot and its containers */
const groups = computed<Group[]>(() => {
    const names = Object.keys(ctx.jsonConfig.services ?? {});
    // Containers whose service isn't in the file (anymore) still count
    for (const container of details.value.containers) {
        if (container.service && !names.includes(container.service)) {
            names.push(container.service);
        }
    }
    const fold = names.length > SLOTS;
    const result: Group[] = [];
    names.forEach((name, index) => {
        const containers = details.value.containers.filter(container => container.service === name).map(container => container.name);
        if (fold && index >= SLOTS - 1) {
            let other = result.find(group => group.key === "\nother");
            if (!other) {
                other = {
                    key: "\nother",
                    label: t("otherServices"),
                    color: 0,
                    containers: [],
                };
                result.push(other);
            }
            other.containers.push(...containers);
            return;
        }
        result.push({
            key: name,
            label: name,
            color: index + 1,
            containers,
        });
    });
    return result;
});

const hasData = computed(() => Object.values(details.value.history).some(list => list.length > 0));

const chart = computed(() => {
    const history = details.value.history;
    const interval = details.value.interval * 1000;

    // All sample times; a missing stretch (Kontama wasn't running) gets a
    // time without values, so the lines break there
    const seen = new Set<number>();
    for (const list of Object.values(history)) {
        for (const sample of list) {
            seen.add(sample[0]);
        }
    }
    const sorted = [ ...seen ].sort((a, b) => a - b);
    const times: number[] = [];
    sorted.forEach((time, index) => {
        if (index > 0 && time - sorted[index - 1] > interval * 2.5) {
            times.push(sorted[index - 1] + interval);
        }
        times.push(time);
    });

    const byTime = (list: StatSample[]) => new Map(list.map(sample => [ sample[0], sample ]));
    const maps = Object.fromEntries(Object.entries(history).map(([ name, list ]) => [ name, byTime(list) ]));

    // Fields 3 and 4: the peaks of a block; a plain sample is its own peak
    const value = (sample: StatSample, field: 1 | 2 | 3 | 4) => (field > 2 ? sample[field] ?? sample[field - 2] : sample[field]) as number;
    const series = (field: 1 | 2 | 3 | 4): ChartSeries[] => groups.value.map(group => ({
        key: group.key,
        label: group.label,
        color: group.color,
        values: times.map((time) => {
            let sum: number | null = null;
            for (const name of group.containers) {
                const sample = maps[name]?.get(time);
                if (sample) {
                    sum = (sum ?? 0) + value(sample, field);
                }
            }
            return sum;
        }),
    }));

    const cpu = series(1);
    const memory = series(2);
    const cpuPeak = series(3);
    const memoryPeak = series(4);
    const last = times.length - 1;
    const sumLast = (list: ChartSeries[]) => list.reduce((total, item) => total + (item.values[last] ?? 0), 0);
    const to = Math.max(Date.now(), times[last] ?? 0);

    return {
        times,
        from: to - SPAN[details.value.range ?? "1h"],
        to,
        cpu,
        memory,
        cpuPeak,
        memoryPeak,
        cpuNow: last >= 0 ? sumLast(cpu) : undefined,
        memoryNow: last >= 0 ? sumLast(memory) : undefined,
    };
});

const table = computed(() => {
    const { cpu, memory, cpuPeak, memoryPeak } = chart.value;
    const last = chart.value.times.length - 1;
    const stats = (values: (number | null)[]) => {
        const real = values.filter((value): value is number => value !== null);
        return {
            now: last >= 0 ? values[last] : null,
            average: real.length > 0 ? real.reduce((a, b) => a + b, 0) / real.length : null,
            peak: real.length > 0 ? Math.max(...real) : null,
        };
    };
    return cpu.map((item, index) => {
        const c = stats(item.values);
        const m = stats(memory[index].values);
        const cp = stats(cpuPeak[index].values);
        const mp = stats(memoryPeak[index].values);
        return {
            key: item.key,
            label: item.label,
            color: item.color,
            cpuNow: c.now,
            cpuAverage: c.average,
            cpuPeak: cp.peak,
            memoryNow: m.now,
            memoryPeak: mp.peak,
        };
    });
});
</script>

<style scoped lang="scss">
.resources {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--dk-space-6);

    @media (max-width: 900px) {
        grid-template-columns: minmax(0, 1fr);
    }
}

.resources__hint {
    white-space: nowrap;

    @media (max-width: 575.98px) {
        display: none;
    }
}

.resources__view {
    display: flex;
    gap: 2px;
    padding: 2px;
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-xs);

    button {
        display: flex;
        align-items: center;
        gap: var(--dk-space-1);
        padding: 2px var(--dk-space-2);
        border: 0;
        border-radius: 4px;
        background: transparent;
        color: var(--dk-color-text-muted);
        font-size: var(--dk-font-size-xs);

        &:hover {
            color: var(--dk-color-text-strong);
        }

        &.active {
            background: var(--dk-color-hover);
            color: var(--dk-color-text-strong);
        }
    }
}

.resources__range button {
    min-width: 34px;
    white-space: nowrap;
    justify-content: center;
    font-variant-numeric: tabular-nums;
}

// Without the hint (phones), the switches keep to the right
@media (max-width: 575.98px) {
    .resources__range {
        margin-left: auto;
    }
}

.resources__table-wrap {
    overflow-x: auto;
}

.resources__table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--dk-font-size-sm);

    th,
    td {
        padding: var(--dk-space-2) var(--dk-space-4);
        border-top: 1px solid var(--dk-color-border);
        text-align: left;
        white-space: nowrap;
    }

    thead th {
        color: var(--dk-color-text-muted);
        font-size: var(--dk-font-size-xs);
        font-weight: 500;
    }

    tbody th {
        color: var(--dk-color-text-strong);
        font-weight: 600;
    }

    .num {
        font-variant-numeric: tabular-nums;
        text-align: right;
    }
}

.resources__key {
    display: inline-block;
    width: 12px;
    height: 2px;
    margin-right: var(--dk-space-2);
    vertical-align: middle;
    border-radius: 1px;
}
</style>

<template>
    <figure class="chart">
        <figcaption class="chart__head">
            <span class="chart__title">{{ title }}</span>
            <span v-if="total !== undefined" class="chart__total">{{ format(total) }}</span>
        </figcaption>

        <div ref="plotEl" class="chart__plot">
            <svg
                v-if="width > 0"
                :width="width"
                :height="HEIGHT"
                :viewBox="`0 0 ${width} ${HEIGHT}`"
                role="img"
                :aria-label="ariaLabel"
                tabindex="0"
                class="chart__svg"
                @pointermove="onPointer"
                @pointerleave="hover = -1"
                @keydown="onKey"
                @focus="hover = hover === -1 ? times.length - 1 : hover"
                @blur="hover = -1"
            >
                <!-- Grid and y labels -->
                <g class="chart__grid">
                    <template v-for="tick in yTicks" :key="tick">
                        <line :x1="PAD_LEFT" :x2="width - PAD_RIGHT" :y1="y(tick)" :y2="y(tick)" :class="{ 'chart__base': tick === 0 }" />
                        <text :x="PAD_LEFT - 6" :y="y(tick)" text-anchor="end" dominant-baseline="middle">{{ format(tick, true) }}</text>
                    </template>
                </g>
                <!-- x labels -->
                <g class="chart__axis">
                    <text v-for="tick in xTicks" :key="tick.t" :x="x(tick.t)" :y="HEIGHT - 4" :text-anchor="tick.anchor">{{ tick.label }}</text>
                </g>
                <!-- Lines -->
                <path
                    v-for="line in lines"
                    :key="line.key"
                    :d="line.d"
                    class="chart__line"
                    :style="{ stroke: `var(--dk-chart-${line.color})` }"
                />
                <!-- Crosshair -->
                <g v-if="hover >= 0" class="chart__cross">
                    <line :x1="x(times[hover])" :x2="x(times[hover])" :y1="PAD_TOP" :y2="plotBottom" />
                    <template v-for="dot in hoverDots" :key="dot.key">
                        <circle :cx="x(times[hover])" :cy="y(dot.v)" r="4" :style="{ fill: `var(--dk-chart-${dot.color})` }" />
                    </template>
                </g>
            </svg>

            <div
                v-if="hover >= 0"
                class="chart__tip"
                :class="{ 'chart__tip--left': x(times[hover]) > width / 2 }"
                :style="{ left: x(times[hover]) + 'px' }"
                aria-hidden="true"
            >
                <div class="chart__tip-time">{{ tipLabel(times[hover]) }}</div>
                <div v-for="row in hoverRows" :key="row.key" class="chart__tip-row">
                    <span class="chart__key" :style="{ background: `var(--dk-chart-${row.color})` }" />
                    <b>{{ row.v === null ? "—" : format(row.v) }}</b>
                    <span>{{ row.label }}</span>
                </div>
            </div>
        </div>

        <!-- Legend: identity never by colour alone, and the latest value as text -->
        <ul v-if="series.length > 1" class="chart__legend">
            <li v-for="item in series" :key="item.key">
                <span class="chart__key" :style="{ background: `var(--dk-chart-${item.color})` }" aria-hidden="true" />
                <span class="chart__legend-name">{{ item.label }}</span>
                <span class="chart__legend-value">{{ latest(item) === null ? "—" : format(latest(item) as number) }}</span>
            </li>
        </ul>
    </figure>
</template>

<script setup lang="ts">
/**
 * A small line chart of one measure over time, one line per series: a
 * crosshair with every series' value at the pointer, a legend with the
 * latest values. Values of null leave a gap in the line.
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";

export interface ChartSeries {
    key: string;
    label: string;
    /** Slot 1–8 of --dk-chart-N */
    color: number;
    /** One value per entry of `times`; null where there is none */
    values: (number | null)[];
}

const props = defineProps<{
    title: string;
    /** Sample times (ms), oldest first, shared by all series */
    times: number[];
    series: ChartSeries[];
    /** Start and end of the time axis (ms) */
    from: number;
    to: number;
    /**
     * Value as text
     * @param value Value
     * @param short For the axis
     */
    format: (value: number, short?: boolean) => string;
    /** The y axis reaches at least this far */
    minMax: number;
    /** Sum of the latest values, shown beside the title */
    total?: number;
}>();

const { locale, t } = useI18n();

const HEIGHT = 168;
const PAD_LEFT = 52;
const PAD_RIGHT = 8;
const PAD_TOP = 8;
const PAD_BOTTOM = 22;
const plotBottom = HEIGHT - PAD_BOTTOM;

const plotEl = ref<HTMLElement | null>(null);
const width = ref(0);
let observer: ResizeObserver | undefined;

onMounted(() => {
    observer = new ResizeObserver(() => {
        width.value = Math.floor(plotEl.value?.clientWidth ?? 0);
    });
    if (plotEl.value) {
        observer.observe(plotEl.value);
        width.value = Math.floor(plotEl.value.clientWidth);
    }
});
onBeforeUnmount(() => observer?.disconnect());

/** A round step for about three grid intervals up to max */
function niceStep(max: number) {
    const raw = max / 3;
    const power = 10 ** Math.floor(Math.log10(raw));
    const unit = raw / power;
    return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 ? 2.5 : unit <= 5 ? 5 : 10) * power;
}

const yMax = computed(() => {
    let max = props.minMax;
    for (const item of props.series) {
        for (const value of item.values) {
            if (value !== null && value > max) {
                max = value;
            }
        }
    }
    const step = niceStep(max);
    return Math.ceil(max / step) * step;
});

const yTicks = computed(() => {
    const step = niceStep(yMax.value);
    const ticks: number[] = [];
    for (let value = 0; value <= yMax.value + step / 1000; value += step) {
        ticks.push(value);
    }
    return ticks;
});

const x = (time: number) => PAD_LEFT + (time - props.from) / Math.max(1, props.to - props.from) * (width.value - PAD_LEFT - PAD_RIGHT);
const y = (value: number) => plotBottom - value / yMax.value * (plotBottom - PAD_TOP);

/**
 * A time of day as the axis and tooltip show it
 * @param time ms
 * @returns e.g. "14:05"
 */
function timeLabel(time: number) {
    return new Date(time).toLocaleTimeString(locale.value, {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
    });
}

/** Charts longer than a few hours name the day too */
const long = computed(() => props.to - props.from > 3 * 60 * 60 * 1000);

/**
 * A time on the axis: "14:05"; over several days the day, "Mon 14:00"
 * @param time ms
 * @returns Text
 */
function axisLabel(time: number) {
    if (props.to - props.from > 2 * 24 * 60 * 60 * 1000) {
        return new Date(time).toLocaleDateString(locale.value, { weekday: "short",
            day: "numeric" });
    }
    return timeLabel(time);
}

/**
 * A time in the tooltip: with the day on long charts
 * @param time ms
 * @returns Text
 */
function tipLabel(time: number) {
    if (!long.value) {
        return timeLabel(time);
    }
    return new Date(time).toLocaleString(locale.value, { weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false });
}

const xTicks = computed(() => {
    const span = props.to - props.from;
    const count = width.value < 360 ? 2 : 4;
    return Array.from({ length: count + 1 }, (_, index) => {
        const time = props.from + span * index / count;
        return {
            t: time,
            label: index === count ? t("now") : axisLabel(time),
            anchor: index === 0 ? "start" : index === count ? "end" : "middle",
        };
    });
});

const lines = computed(() => props.series.map((item) => {
    let d = "";
    let pen = false;
    item.values.forEach((value, index) => {
        if (value === null) {
            pen = false;
            return;
        }
        d += `${pen ? "L" : "M"}${x(props.times[index]).toFixed(1)},${y(value).toFixed(1)}`;
        pen = true;
    });
    return {
        key: item.key,
        color: item.color,
        d,
    };
}));

/**
 * The newest value of a series
 * @param item Series
 * @returns Value, null when it has none
 */
function latest(item: ChartSeries): number | null {
    for (let index = item.values.length - 1; index >= 0; index--) {
        if (item.values[index] !== null) {
            return index === item.values.length - 1 ? item.values[index] : null;
        }
    }
    return null;
}

// Hover: the crosshair snaps to the nearest sample
const hover = ref(-1);

/**
 * Snap the crosshair to the sample nearest the pointer
 * @param event Pointer event
 */
function onPointer(event: PointerEvent) {
    if (props.times.length === 0) {
        return;
    }
    const svg = event.currentTarget as SVGElement;
    const px = event.clientX - svg.getBoundingClientRect().left;
    let best = 0;
    let bestDistance = Infinity;
    props.times.forEach((time, index) => {
        const distance = Math.abs(x(time) - px);
        if (distance < bestDistance) {
            best = index;
            bestDistance = distance;
        }
    });
    hover.value = best;
}

/**
 * Move the crosshair with the arrow keys
 * @param event Key event
 */
function onKey(event: KeyboardEvent) {
    const last = props.times.length - 1;
    if (last < 0) {
        return;
    }
    if (event.key === "ArrowLeft") {
        hover.value = Math.max(0, (hover.value < 0 ? last : hover.value) - 1);
    } else if (event.key === "ArrowRight") {
        hover.value = Math.min(last, (hover.value < 0 ? last : hover.value) + 1);
    } else if (event.key === "Home") {
        hover.value = 0;
    } else if (event.key === "End") {
        hover.value = last;
    } else if (event.key === "Escape") {
        hover.value = -1;
        return;
    } else {
        return;
    }
    event.preventDefault();
}

const hoverRows = computed(() => props.series.map(item => ({
    key: item.key,
    label: item.label,
    color: item.color,
    v: item.values[hover.value] ?? null,
})).sort((a, b) => (b.v ?? -1) - (a.v ?? -1)));

const hoverDots = computed(() => hoverRows.value.filter(row => row.v !== null) as { key: string; color: number; v: number }[]);

const ariaLabel = computed(() => {
    const parts = props.series.map((item) => {
        const value = latest(item);
        return `${item.label}: ${value === null ? "—" : props.format(value)}`;
    });
    return `${props.title}, ${t("lastHour")}. ${parts.join(", ")}`;
});
</script>

<style scoped lang="scss">
.chart {
    min-width: 0;
    margin: 0;
}

.chart__head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--dk-space-3);
    margin-bottom: var(--dk-space-2);
}

.chart__title {
    color: var(--dk-color-text-strong);
    font-size: var(--dk-font-size-sm);
    font-weight: 600;
}

.chart__total {
    color: var(--dk-color-text);
    font-size: var(--dk-font-size-sm);
    font-variant-numeric: tabular-nums;
}

.chart__plot {
    position: relative;
    height: 168px;
}

.chart__svg {
    display: block;
    overflow: visible;
    border-radius: var(--dk-radius-xs);
    cursor: crosshair;

    &:focus-visible {
        outline: 2px solid var(--dk-color-action);
        outline-offset: 2px;
    }

    text {
        fill: var(--dk-color-text-muted);
        font-size: 11px;
        font-variant-numeric: tabular-nums;
    }
}

.chart__grid line {
    stroke: var(--dk-color-border);
    stroke-width: 1;
    stroke-dasharray: 2 3;

    &.chart__base {
        stroke-dasharray: none;
    }
}

.chart__line {
    fill: none;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
}

.chart__cross {
    line {
        stroke: var(--dk-color-text-muted);
        stroke-width: 1;
    }

    circle {
        stroke: var(--dk-color-surface);
        stroke-width: 2;
    }
}

.chart__tip {
    position: absolute;
    top: 0;
    z-index: 2;
    min-width: 140px;
    padding: var(--dk-space-2) var(--dk-space-3);
    transform: translateX(12px);
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-sm);
    background: var(--dk-color-surface);
    box-shadow: var(--dk-shadow-overlay);
    font-size: var(--dk-font-size-xs);
    pointer-events: none;

    &--left {
        transform: translateX(calc(-100% - 12px));
    }
}

.chart__tip-time {
    margin-bottom: var(--dk-space-1);
    color: var(--dk-color-text-muted);
}

.chart__tip-row {
    display: flex;
    align-items: center;
    gap: var(--dk-space-2);
    white-space: nowrap;

    b {
        min-width: 7ch;
        color: var(--dk-color-text-strong);
        font-variant-numeric: tabular-nums;
    }

    span:last-child {
        color: var(--dk-color-text);
    }
}

.chart__key {
    display: inline-block;
    flex: 0 0 12px;
    width: 12px;
    height: 2px;
    border-radius: 1px;
}

.chart__legend {
    display: flex;
    flex-wrap: wrap;
    gap: var(--dk-space-1) var(--dk-space-4);
    margin: var(--dk-space-2) 0 0;
    padding: 0;
    list-style: none;
    font-size: var(--dk-font-size-xs);

    li {
        display: flex;
        align-items: center;
        gap: var(--dk-space-2);
    }
}

.chart__legend-name {
    color: var(--dk-color-text);
}

.chart__legend-value {
    color: var(--dk-color-text-strong);
    font-variant-numeric: tabular-nums;
}
</style>

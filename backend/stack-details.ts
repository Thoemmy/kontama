/**
 * What the stack page shows beyond `docker compose ps`: when each container
 * started and how often it restarted (from `docker inspect`), and its CPU
 * and memory over the last hour, 24 hours or 7 days.
 *
 * The history is sampled here every 30 seconds whether or not anyone looks,
 * so the charts are filled when a stack page opens. The last hour of samples
 * lives in memory; averages and peaks of 5-minute blocks go to the database
 * (container_stats) and are kept 7 days, so they survive a restart.
 */
import childProcessAsync from "promisify-child-process";
import { composeProjectName } from "../common/stack-name";
import { R } from "redbean-node";
import { log } from "./log";

/** Seconds between two samples */
export const SAMPLE_INTERVAL = 30;
/** How long samples are kept in memory */
const HISTORY_SECONDS = 60 * 60;
/** Length of a stored block */
export const BLOCK_MS = 5 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** How long blocks are kept in the database */
const KEEP_MS = 7 * 24 * HOUR_MS;

/** What the stack page can show */
export type StatsRange = "1h" | "24h" | "7d";
export const STATS_RANGES : StatsRange[] = [ "1h", "24h", "7d" ];

/**
 * One sample: time (ms), CPU percent, memory bytes; for the 24 h and 7 d
 * ranges the averages of a block, then its CPU and memory peaks
 */
export type StatSample = [ number, number, number ] | [ number, number, number, number, number ];

/** A block being filled: sums for the averages, peaks, sample count */
interface Block {
    bucket : number;
    cpu : number;
    cpuMax : number;
    memory : number;
    memoryMax : number;
    samples : number;
}

export interface ContainerDetails {
    name: string;
    /** com.docker.compose.service */
    service: string;
    /** running, exited, restarting, paused, created, dead */
    state: string;
    /** ISO time, "" when it never started */
    startedAt: string;
    /** ISO time of the last stop, "" when it never stopped */
    finishedAt: string;
    restartCount: number;
    exitCode: number;
    /** healthy, unhealthy, starting, or "" without a healthcheck */
    health: string;
    image: string;
}

export interface StackDetails {
    containers: ContainerDetails[];
    /** Samples per container name, oldest first */
    history: Record<string, StatSample[]>;
    /** Seconds between two points: a sample, or a block */
    interval: number;
    range: StatsRange;
}

const UNITS : Record<string, number> = {
    B: 1,
    KB: 1e3,
    MB: 1e6,
    GB: 1e9,
    TB: 1e12,
    KIB: 1024,
    MIB: 1024 ** 2,
    GIB: 1024 ** 3,
    TIB: 1024 ** 4,
};

/**
 * Bytes of a size as docker stats prints it ("842MiB")
 * @param text Size
 * @returns Bytes, 0 when unreadable
 */
export function parseBytes(text : string | undefined) : number {
    const match = text?.trim().match(/^([\d.]+)\s*([a-z]+)$/i);
    if (!match) {
        return 0;
    }
    return parseFloat(match[1]) * (UNITS[match[2].toUpperCase()] ?? 0);
}

/**
 * Docker's zero time for "never" as ""
 * @param time ISO time
 * @returns Time or ""
 */
function realTime(time : unknown) : string {
    return typeof time === "string" && !time.startsWith("0001-") ? time : "";
}

/** CPU and memory of every container: the last hour in memory, 7 days in blocks */
export class StatsHistory {
    static readonly instance = new StatsHistory();

    protected samples = new Map<string, StatSample[]>();
    /** The block being filled, per container */
    protected blocks = new Map<string, Block>();
    protected lastPrune = 0;
    /** Store finished blocks (off in tests without a database) */
    persist = true;
    protected timer? : NodeJS.Timeout;
    protected running = false;

    /** Sample now and every SAMPLE_INTERVAL seconds */
    start() {
        if (this.timer) {
            return;
        }
        this.sample();
        this.timer = setInterval(() => this.sample(), SAMPLE_INTERVAL * 1000);
    }

    stop() {
        clearInterval(this.timer);
        this.timer = undefined;
    }

    /** Take one sample of all running containers */
    async sample() {
        if (this.running) {
            return;
        }
        this.running = true;
        try {
            const res = await childProcessAsync.spawn("docker", [ "stats", "--no-stream", "--format", "json" ], {
                encoding: "utf-8",
            });
            this.add(Date.now(), (res.stdout?.toString() ?? "").split("\n"));
        } catch (e) {
            log.debug("statsHistory", e);
        } finally {
            this.running = false;
        }
    }

    /**
     * Store the lines of one `docker stats` run
     * @param now Time of the sample
     * @param lines JSON lines
     */
    add(now : number, lines : string[]) {
        for (const line of lines) {
            if (line.trim() === "") {
                continue;
            }
            try {
                const stat = JSON.parse(line);
                const name = String(stat.Name ?? "");
                if (!name) {
                    continue;
                }
                const cpu = parseFloat(String(stat.CPUPerc ?? "").replace("%", "")) || 0;
                const memory = parseBytes(String(stat.MemUsage ?? "").split("/")[0]);
                const list = this.samples.get(name) ?? [];
                list.push([ now, Math.round(cpu * 100) / 100, Math.round(memory) ]);
                this.samples.set(name, list);
                this.addToBlock(name, now, cpu, memory);
            } catch (e) {
                // Not JSON
            }
        }
        this.closeBlocks(now);
        // Forget old samples, and containers gone for an hour
        const oldest = now - HISTORY_SECONDS * 1000;
        for (const [ name, list ] of this.samples) {
            const start = list.findIndex(sample => sample[0] >= oldest);
            if (start === -1) {
                this.samples.delete(name);
            } else if (start > 0) {
                list.splice(0, start);
            }
        }
    }

    /**
     * Count a sample in its container's block
     * @param name Container
     * @param now Time of the sample
     * @param cpu CPU percent
     * @param memory Bytes
     */
    protected addToBlock(name : string, now : number, cpu : number, memory : number) {
        const bucket = now - now % BLOCK_MS;
        let block = this.blocks.get(name);
        if (block && block.bucket !== bucket) {
            this.store(name, block);
            block = undefined;
        }
        if (!block) {
            block = { bucket,
                cpu: 0,
                cpuMax: 0,
                memory: 0,
                memoryMax: 0,
                samples: 0 };
            this.blocks.set(name, block);
        }
        block.cpu += cpu;
        block.cpuMax = Math.max(block.cpuMax, cpu);
        block.memory += memory;
        block.memoryMax = Math.max(block.memoryMax, memory);
        block.samples++;
    }

    /**
     * Store the blocks of containers that stopped (no sample in this block)
     * @param now Time of the sample
     */
    protected closeBlocks(now : number) {
        const bucket = now - now % BLOCK_MS;
        for (const [ name, block ] of this.blocks) {
            if (block.bucket < bucket) {
                this.store(name, block);
                this.blocks.delete(name);
            }
        }
        if (this.persist && now - this.lastPrune > HOUR_MS) {
            this.lastPrune = now;
            R.knex("container_stats").where("bucket", "<", now - KEEP_MS).delete()
                .catch((e : unknown) => log.debug("statsHistory", e));
        }
    }

    /**
     * Write a finished block; a row for the same block (Kontama restarted
     * within it) is combined with it
     * @param name Container
     * @param block Block
     */
    protected store(name : string, block : Block) {
        if (!this.persist || block.samples === 0) {
            return;
        }
        (async () => {
            const row = await R.knex("container_stats").where({ container: name,
                bucket: block.bucket }).first();
            if (row) {
                const samples = row.samples + block.samples;
                await R.knex("container_stats").where({ container: name,
                    bucket: block.bucket }).update({
                    cpu: (row.cpu * row.samples + block.cpu) / samples,
                    cpu_max: Math.max(row.cpu_max, block.cpuMax),
                    memory: Math.round((Number(row.memory) * row.samples + block.memory) / samples),
                    memory_max: Math.max(Number(row.memory_max), Math.round(block.memoryMax)),
                    samples,
                });
            } else {
                await R.knex("container_stats").insert({
                    container: name,
                    bucket: block.bucket,
                    cpu: block.cpu / block.samples,
                    cpu_max: block.cpuMax,
                    memory: Math.round(block.memory / block.samples),
                    memory_max: Math.round(block.memoryMax),
                    samples: block.samples,
                });
            }
        })().catch((e : unknown) => log.debug("statsHistory", e));
    }

    /**
     * Samples of some containers over the last hour
     * @param names Container names
     * @returns Samples per name
     */
    of(names : string[]) : Record<string, StatSample[]> {
        const result : Record<string, StatSample[]> = {};
        for (const name of names) {
            result[name] = this.samples.get(name) ?? [];
        }
        return result;
    }

    /**
     * Blocks of some containers over the last 24 hours (5 minutes each) or
     * 7 days (combined into hours), the block being filled included
     * @param names Container names
     * @param range 24h or 7d
     * @param now Current time
     * @returns Averages and peaks per name
     */
    async blocksOf(names : string[], range : "24h" | "7d", now = Date.now()) : Promise<Record<string, StatSample[]>> {
        const from = now - (range === "24h" ? 24 : 7 * 24) * HOUR_MS;
        const size = range === "24h" ? BLOCK_MS : HOUR_MS;
        const rows : { container : string; bucket : number; cpu : number; cpu_max : number; memory : number; memory_max : number; samples : number }[] = [];
        if (this.persist && names.length > 0) {
            const stored = await R.knex("container_stats").whereIn("container", names).where("bucket", ">=", from - from % size).orderBy("bucket");
            for (const row of stored) {
                rows.push({ ...row,
                    bucket: Number(row.bucket),
                    memory: Number(row.memory),
                    memory_max: Number(row.memory_max) });
            }
        }
        for (const name of names) {
            const block = this.blocks.get(name);
            if (block && block.samples > 0) {
                rows.push({ container: name,
                    bucket: block.bucket,
                    cpu: block.cpu / block.samples,
                    cpu_max: block.cpuMax,
                    memory: block.memory / block.samples,
                    memory_max: block.memoryMax,
                    samples: block.samples });
            }
        }

        // Combine into points of the range's size: averages weighted by samples, peaks
        const points = new Map<string, Map<number, Block>>();
        for (const row of rows) {
            const time = row.bucket - row.bucket % size;
            const byTime = points.get(row.container) ?? new Map<number, Block>();
            points.set(row.container, byTime);
            const point = byTime.get(time) ?? { bucket: time,
                cpu: 0,
                cpuMax: 0,
                memory: 0,
                memoryMax: 0,
                samples: 0 };
            point.cpu += row.cpu * row.samples;
            point.cpuMax = Math.max(point.cpuMax, row.cpu_max);
            point.memory += row.memory * row.samples;
            point.memoryMax = Math.max(point.memoryMax, row.memory_max);
            point.samples += row.samples;
            byTime.set(time, point);
        }
        const result : Record<string, StatSample[]> = {};
        for (const name of names) {
            result[name] = [ ...(points.get(name)?.values() ?? []) ]
                .sort((a, b) => a.bucket - b.bucket)
                .map(point => [
                    point.bucket,
                    Math.round(point.cpu / point.samples * 100) / 100,
                    Math.round(point.memory / point.samples),
                    Math.round(point.cpuMax * 100) / 100,
                    Math.round(point.memoryMax),
                ]);
        }
        return result;
    }
}

/**
 * The containers of a compose project, with what `docker inspect` says
 * @param project Stack name
 * @returns Containers, sorted by name
 */
export async function inspectProject(project : string) : Promise<ContainerDetails[]> {
    try {
        const ids = await childProcessAsync.spawn("docker", [ "ps", "-a", "-q", "--no-trunc", "--filter", `label=com.docker.compose.project=${composeProjectName(project)}` ], {
            encoding: "utf-8",
        });
        const idList = (ids.stdout?.toString() ?? "").split("\n").map(id => id.trim()).filter(id => id !== "");
        if (idList.length === 0) {
            return [];
        }
        const res = await childProcessAsync.spawn("docker", [ "inspect", ...idList ], {
            encoding: "utf-8",
            maxBuffer: 32 * 1024 * 1024,
        });
        const list = JSON.parse(res.stdout?.toString() || "[]");
        if (!Array.isArray(list)) {
            return [];
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return list.map((obj : any) : ContainerDetails => ({
            name: String(obj.Name ?? "").replace(/^\//, ""),
            service: String(obj.Config?.Labels?.["com.docker.compose.service"] ?? ""),
            state: String(obj.State?.Status ?? ""),
            startedAt: realTime(obj.State?.StartedAt),
            finishedAt: realTime(obj.State?.FinishedAt),
            restartCount: Number(obj.RestartCount ?? 0),
            exitCode: Number(obj.State?.ExitCode ?? 0),
            health: String(obj.State?.Health?.Status ?? ""),
            image: String(obj.Config?.Image ?? ""),
        })).sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) {
        log.debug("inspectProject", e);
        return [];
    }
}

/**
 * Containers and their history for the stack page
 * @param project Stack name
 * @param range How far back: 1h (every sample), 24h (5-minute blocks), 7d (hours)
 * @returns Details
 */
export async function getStackDetails(project : string, range : StatsRange = "1h") : Promise<StackDetails> {
    const containers = await inspectProject(project);
    const names = containers.map(container => container.name);
    if (range === "1h") {
        return {
            containers,
            history: StatsHistory.instance.of(names),
            interval: SAMPLE_INTERVAL,
            range,
        };
    }
    return {
        containers,
        history: await StatsHistory.instance.blocksOf(names, range),
        interval: range === "24h" ? BLOCK_MS / 1000 : HOUR_MS / 1000,
        range,
    };
}

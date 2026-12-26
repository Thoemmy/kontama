// Test only: fill the last hour of stats, then start the server
const { StatsHistory } = await import(process.env.E2E_REPO + "/backend/stack-details.ts");
const now = Date.now();
// No database yet: the blocks of this hour are seeded below, once it is up
StatsHistory.instance.persist = false;
const wave = (i: number, base: number, amp: number, period: number) => Math.max(0, base + amp * Math.sin(i / period) + (Math.random() - 0.5) * amp * 0.6);
for (let i = 0; i < 118; i++) {
    const t = now - (118 - i) * 30000;
    const lines = [
        { Name: "nextcloud-app-1", CPUPerc: wave(i, 8, 5, 6).toFixed(2) + "%", MemUsage: (800 + wave(i, 40, 30, 15)).toFixed(0) + "MiB / 15GiB" },
        // db restarted 58 minutes ago: a gap first
        ...(i > 4 ? [{ Name: "nextcloud-db-1", CPUPerc: (i > 80 && i < 90 ? 35 + Math.random() * 10 : wave(i, 4, 2, 4)).toFixed(2) + "%", MemUsage: (1.0 + i * 0.001).toFixed(3) + "GiB / 15GiB" }] : []),
        { Name: "nextcloud-redis-1", CPUPerc: wave(i, 0.3, 0.2, 3).toFixed(2) + "%", MemUsage: "12MiB / 15GiB" },
    ];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (StatsHistory.instance as any).add(t, lines.map(l => JSON.stringify(l)));
}

// Test only: the template catalog and its compose files come from catalog.js, not from GitHub
if (process.env.E2E_REAL_CATALOG !== "1") {
    const realFetch = globalThis.fetch;
    const github = "https://raw.githubusercontent.com/";
    globalThis.fetch = (input, init) => realFetch(typeof input === "string" && input.startsWith(github)
        ? "http://localhost:5055/github/" + input.slice(github.length) : input, init);
}
await import(process.env.E2E_REPO + "/backend/index.ts");

// Test only: 7 days of 5-minute blocks, with a quiet night and a gap (Kontama was down)
// `database.db` is set once the server has connected, so it is read each time
const database = await import(process.env.E2E_REPO + "/backend/database.ts");
for (let i = 0; i < 120; i++) {
    try {
        await database.db("container_stats").count("* as n");
        break;
    } catch (e) {
        await new Promise(r => setTimeout(r, 500));
    }
}
StatsHistory.instance.persist = true;
await database.db("container_stats").delete();
const BLOCK = 5 * 60 * 1000;
const first = now - now % BLOCK - 7 * 24 * 12 * BLOCK;
const rows = [];
for (let b = first; b < now - now % BLOCK - BLOCK; b += BLOCK) {
    const hour = new Date(b).getHours();
    const day = hour >= 7 && hour < 23 ? 1 : 0.3;
    // Down for 3 hours two days ago
    if (b > now - 50 * 3600000 && b < now - 47 * 3600000) {
        continue;
    }
    const k = (b - first) / BLOCK;
    const add = (container: string, cpu: number, mem: number) => rows.push({ container, bucket: b, cpu, cpu_max: cpu * (1.3 + Math.random()), memory: Math.round(mem), memory_max: Math.round(mem * 1.05), samples: 10 });
    add("nextcloud-app-1", wave(k, 8, 4, 20) * day, (800 + wave(k, 60, 40, 80)) * 1048576);
    add("nextcloud-db-1", wave(k, 4, 2, 15) * day + (k % 288 === 30 ? 40 : 0), (1000 + k * 0.05) * 1048576);
    add("nextcloud-redis-1", wave(k, 0.3, 0.2, 9), 12 * 1048576);
}
for (let i = 0; i < rows.length; i += 300) {
    await database.db("container_stats").insert(rows.slice(i, i + 300));
}
console.log("seeded blocks", rows.length);

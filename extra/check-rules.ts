/**
 * Project rules that ESLint and TypeScript can't check. CI runs this on
 * every pull request, so the rules hold whoever (or whatever) wrote the change.
 *
 *   npm run check:rules
 *
 * Each check returns the problems it found, as "file: what is wrong".
 */
import fs from "fs";
import path from "path";

const ROOT = path.resolve(import.meta.dirname, "..");

/**
 * Colours written out in styles, per file, from before this check. Only
 * lower or remove these numbers: new colours are tokens (styles/tokens.scss).
 */
const OLD_COLOURS: Record<string, number> = {
    "frontend/src/components/images/UpdateCompare.vue": 1,
    "frontend/src/components/scans/ThreatTags.vue": 3,
    "frontend/src/components/scans/VulnBadges.vue": 2,
    "frontend/src/components/scans/scan-table.scss": 1,
    "frontend/src/components/settings/General.vue": 5,
    "frontend/src/components/stack/ComposeHints.vue": 3,
    "frontend/src/components/stack/SecurityGrade.vue": 2,
    "frontend/src/components/stack/StackLogs.vue": 1,
    "frontend/src/components/ui/DkButton.vue": 1,
    "frontend/src/components/ui/DkModal.vue": 1,
    "frontend/src/components/ui/EnvChip.vue": 10,
    "frontend/src/layouts/Layout.vue": 1,
    "frontend/src/pages/Compose.vue": 1,
    "frontend/src/pages/ImageDetail.vue": 2,
    "frontend/src/pages/Security.vue": 5,
    "frontend/src/styles/main.scss": 18,
};

/**
 * Read a file of the repository
 * @param file Path from the repository root
 * @returns Its text
 */
function read(file: string): string {
    return fs.readFileSync(path.join(ROOT, file), "utf-8");
}

/**
 * Files below a folder
 * @param dir Folder, from the repository root
 * @param pattern What the file name has to match
 * @returns Paths from the repository root, with forward slashes
 */
function files(dir: string, pattern: RegExp): string[] {
    return fs.readdirSync(path.join(ROOT, dir), { recursive: true,
        encoding: "utf-8" })
        .map(file => `${dir}/${file.replaceAll("\\", "/")}`)
        .filter(file => pattern.test(file))
        .sort();
}

/**
 * The {placeholders} of a text, sorted; each once, as plural forms repeat them
 * @param text Text
 * @returns Placeholders
 */
function placeholders(text: string): string {
    return [ ...new Set(text.match(/\{\w+\}/g) ?? []) ].sort().join(" ");
}

const en: Record<string, string> = JSON.parse(read("frontend/src/lang/en.json"));

/**
 * Every language file has the keys and placeholders of en.json
 * @returns Problems
 */
function checkLanguages(): string[] {
    const problems: string[] = [];
    for (const file of files("frontend/src/lang", /\.json$/)) {
        const texts: Record<string, string> = JSON.parse(read(file));
        for (const key of Object.keys(en)) {
            if (!texts[key]) {
                problems.push(`${file}: "${key}" is missing or empty`);
            } else if (placeholders(texts[key]) !== placeholders(en[key])) {
                problems.push(`${file}: "${key}" has other placeholders than en.json (${placeholders(en[key]) || "none"})`);
            }
        }
        for (const key of Object.keys(texts).filter(key => !(key in en))) {
            problems.push(`${file}: "${key}" is not in en.json`);
        }
    }
    return problems;
}

/**
 * Texts named in the code exist. Keys put together at run time
 * (`status_${x}`) can't be checked here.
 * @returns Problems
 */
function checkTexts(): string[] {
    const problems: string[] = [];
    const missing = (file: string, matches: Iterable<RegExpMatchArray>) => {
        for (const match of matches) {
            const key = match[2];
            if (!(key in en)) {
                problems.push(`${file}: the text "${key}" is not in en.json`);
            }
        }
    };
    for (const file of files("frontend/src", /\.(vue|ts)$/)) {
        missing(file, read(file).matchAll(/(?<!\w)\$?t\(\s*(["'])((?:(?!\1).)+)\1/g));
    }
    for (const file of files("backend", /\.ts$/)) {
        const code = read(file);
        missing(file, code.matchAll(/msg: *(")([^"]+)",\s*msgi18n: *true/g));
        // Errors that carry a key: one camelCase word
        missing(file, code.matchAll(/new ValidationError\((")([a-z]+[A-Z]\w*)"\)/g));
    }
    return problems;
}

/**
 * Every socket event has a role in backend/permissions.ts
 * @returns Problems
 */
function checkEvents(): string[] {
    const listed = new Set([ ...read("backend/permissions.ts").matchAll(/"(\w+)"/g) ].map(match => match[1]));
    const problems: string[] = [];
    for (const file of files("backend", /socket-handler\.ts$/)) {
        for (const [ , event ] of read(file).matchAll(/[sS]ocket\.on\(\s*"(\w+)"/g)) {
            if (!listed.has(event)) {
                problems.push(`${file}: the event "${event}" has no role in backend/permissions.ts`);
            }
        }
    }
    return problems;
}

/**
 * Migrations are named by date and can be undone
 * @returns Problems
 */
function checkMigrations(): string[] {
    const problems: string[] = [];
    for (const file of files("backend/migrations", /\.ts$/)) {
        if (!/\/\d{4}-\d{2}-\d{2}-\d{4}-[a-z0-9-]+\.ts$/.test(file)) {
            problems.push(`${file}: name it YYYY-MM-DD-HHMM-what-it-does.ts`);
        }
        const code = read(file);
        for (const name of [ "up", "down" ]) {
            if (!new RegExp(`export (async )?(function|const) ${name}\\b`).test(code)) {
                problems.push(`${file}: "${name}" is missing`);
            }
        }
    }
    return problems;
}

/**
 * Styles take their colours from the tokens. The fallback in
 * var(--dk-..., #fff) is fine.
 * @returns Problems
 */
function checkColours(): string[] {
    const problems: string[] = [];
    for (const file of files("frontend/src", /\.(vue|scss)$/)) {
        if (/styles\/(tokens|vars)\.scss$/.test(file)) {
            continue;
        }
        const code = read(file);
        const styles = file.endsWith(".vue") ? [ ...code.matchAll(/<style[^>]*>(.*?)<\/style>/gs) ].map(match => match[1]).join("\n") : code;
        const count = styles
            .replace(/\/\*.*?\*\//gs, "")
            .replace(/(^|\s)\/\/.*$/gm, "")
            .replace(/var\(--[\w-]+,[^)]*\)/g, "")
            .match(/#[0-9a-f]{3,8}\b|\b(rgb|hsl)a?\(\s*\d/gi)?.length ?? 0;
        const allowed = OLD_COLOURS[file] ?? 0;
        if (count > allowed) {
            problems.push(`${file}: ${count} colours written out, ${allowed} allowed; use a --dk-color-* token`);
        }
    }
    return problems;
}

/**
 * Every UI test suite runs in one CI group and is in the table of suites
 * @returns Problems
 */
function checkSuites(): string[] {
    const problems: string[] = [];
    const grouped = [ ...read("tests/e2e/run.sh").matchAll(/^GROUP\d="([^"]*)"/gm) ].flatMap(match => match[1].split(" "));
    const table = read("tests/e2e/README.md");
    for (const file of files("tests/e2e/suites", /\.js$/)) {
        const name = path.basename(file, ".js");
        const count = grouped.filter(suite => suite === name).length;
        // docshots only takes the screenshots for the docs
        if (name !== "docshots" && count !== 1) {
            problems.push(`${file}: in ${count} groups of tests/e2e/run.sh, should be in one`);
        }
        if (!table.includes(`\`${name}\``)) {
            problems.push(`${file}: not in the table in tests/e2e/README.md`);
        }
    }
    return problems;
}

/**
 * GitHub Actions are pinned to a commit
 * @returns Problems
 */
function checkActions(): string[] {
    return files(".github/workflows", /\.ya?ml$/).flatMap(file =>
        [ ...read(file).matchAll(/^\s*(?:- )?uses: *(\S+)/gm) ]
            .filter(match => !match[1].startsWith("./") && !/@[0-9a-f]{40}$/.test(match[1]))
            .map(match => `${file}: pin ${match[1]} to a commit SHA`));
}

const checks: Record<string, () => string[]> = {
    "Languages complete": checkLanguages,
    "Texts exist": checkTexts,
    "Socket events have a role": checkEvents,
    "Migrations": checkMigrations,
    "Colours from tokens": checkColours,
    "UI test suites run": checkSuites,
    "Actions pinned": checkActions,
};

for (const [ name, check ] of Object.entries(checks)) {
    const problems = check();
    console.log(`${problems.length === 0 ? "✓" : "✗"} ${name}`);
    for (const problem of problems) {
        console.log(`    ${problem}`);
        process.exitCode = 1;
    }
}

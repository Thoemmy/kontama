/**
 * Limits for signing in (see LoginGuard)
 */
interface Strikes {
    count: number;
    /** Start of the counting window */
    first: number;
    /** Blocked until (accounts only) */
    until: number;
}

/**
 * Failed sign-ins, per client address and per account. Only failures count,
 * so a busy site or other clients' typos never lock anyone out:
 * - an address may fail ipLimit times per window, then waits for the window
 *   to end (stops spraying many usernames from one place);
 * - an account gets a growing wait after accountFree failures in a row:
 *   30 s, 1 min, 2 min, … up to 15 min, reset by a successful sign-in
 *   (slows guessing one password from many addresses).
 */
export class LoginGuard {
    private ips = new Map<string, Strikes>();
    private accounts = new Map<string, Strikes>();

    constructor(
        private ipLimit = 30,
        private ipWindow = 15 * 60_000,
        private accountFree = 5,
        private accountBase = 30_000,
        private accountMax = 15 * 60_000,
        private maxEntries = 10_000,
    ) {}

    /**
     * Same account however it is typed
     * @param username Username
     * @returns Key, "" for none
     */
    private accountKey(username: unknown): string {
        return typeof username === "string" ? username.trim().toLowerCase().slice(0, 255) : "";
    }

    /**
     * How long this sign-in has to wait
     * @param ip Client address
     * @param username Username, "" for token sign-ins
     * @param now Time
     * @returns Milliseconds, 0 when it may go ahead
     */
    wait(ip: string, username: unknown, now = Date.now()): number {
        let wait = 0;
        const byIp = this.ips.get(ip);
        if (byIp && now - byIp.first < this.ipWindow && byIp.count >= this.ipLimit) {
            wait = byIp.first + this.ipWindow - now;
        }
        const key = this.accountKey(username);
        const byAccount = key ? this.accounts.get(key) : undefined;
        if (byAccount && byAccount.until > now) {
            wait = Math.max(wait, byAccount.until - now);
        }
        return wait;
    }

    /**
     * Count a failed sign-in
     * @param ip Client address
     * @param username Username, "" for token sign-ins
     * @param now Time
     */
    failed(ip: string, username: unknown, now = Date.now()) {
        let byIp = this.ips.get(ip);
        if (!byIp || now - byIp.first >= this.ipWindow) {
            byIp = { count: 0,
                first: now,
                until: 0 };
        }
        byIp.count++;
        this.keep(this.ips, ip, byIp);
        const key = this.accountKey(username);
        if (!key) {
            return;
        }
        let byAccount = this.accounts.get(key);
        if (!byAccount || now - byAccount.first >= 24 * 3600_000) {
            byAccount = { count: 0,
                first: now,
                until: 0 };
        }
        byAccount.count++;
        if (byAccount.count > this.accountFree) {
            byAccount.until = now + Math.min(this.accountMax, this.accountBase * 2 ** (byAccount.count - this.accountFree - 1));
        }
        this.keep(this.accounts, key, byAccount);
    }

    /**
     * A successful sign-in ends the account's wait
     * @param username Username
     */
    succeeded(username: unknown) {
        this.accounts.delete(this.accountKey(username));
    }

    /**
     * Store an entry; the oldest go when there are too many
     * @param map Map
     * @param key Key
     * @param value Entry
     */
    private keep(map: Map<string, Strikes>, key: string, value: Strikes) {
        map.delete(key);
        map.set(key, value);
        while (map.size > this.maxEntries) {
            map.delete(map.keys().next().value as string);
        }
    }
}

export const loginGuard = new LoginGuard();

/**
 * Local user accounts: list, add, change role or active state, set a new
 * password, remove. Only admins reach these (permissions.ts).
 *
 * Kontama always keeps an active admin with a password: the last one can't be
 * demoted, deactivated or removed, so someone can still sign in when the
 * identity provider fails. Nobody changes their own role or active state or
 * removes themselves.
 */
import { db } from "./database";
import { passwordStrength } from "check-password-strength";
import crypto from "crypto";
import { generatePasswordHash } from "./password-hash";
import { isRole } from "./permissions";
import type { Role } from "./permissions";
import { ValidationError } from "./util-server";
import { forgetUsername } from "./activity";

export interface UserInfo {
    id: number;
    username: string;
    role: Role;
    active: boolean;
    /** local: own password; oidc: signs in through single sign-on */
    source: "local" | "oidc";
    email: string;
    createdDate: string | null;
    lastLogin: string | null;
}

/** Usernames for new accounts: letters, digits and . _ @ -, 1–64 characters */
const USERNAME = /^[A-Za-z0-9._@-]{1,64}$/;

export const WEAK_PASSWORD = "Password is too weak. It should contain alphabetic and numeric characters. It must be at least 6 characters in length.";

/**
 * A database time as ISO text
 * @param value Column value
 * @returns ISO time, or null
 */
function iso(value: unknown): string | null {
    if (!value) {
        return null;
    }
    const time = new Date(String(value).includes("T") ? String(value) : String(value).replace(" ", "T") + "Z");
    return Number.isNaN(time.getTime()) ? null : time.toISOString();
}

/**
 * A row of the user table as the users page shows it
 * @param row Row
 * @returns User
 */
function toInfo(row: Record<string, unknown>): UserInfo {
    return {
        id: Number(row.id),
        username: String(row.username),
        role: isRole(row.role) ? row.role : "viewer",
        active: Boolean(row.active),
        source: row.auth_source === "oidc" ? "oidc" : "local",
        email: typeof row.email === "string" ? row.email : "",
        createdDate: iso(row.created_date),
        lastLogin: iso(row.last_login),
    };
}

/**
 * All accounts
 * @returns Users, by name
 */
export async function listUsers(): Promise<UserInfo[]> {
    const rows = await db("user").select("id", "username", "role", "active", "auth_source", "email", "created_date", "last_login").orderBy("username");
    return rows.map(toInfo);
}

/**
 * One account
 * @param id User ID
 * @returns User
 */
async function getUser(id: unknown): Promise<UserInfo> {
    if (typeof id !== "number" || !Number.isInteger(id)) {
        throw new ValidationError("Unknown user");
    }
    const row = await db("user").where({ id }).first();
    if (!row) {
        throw new ValidationError("Unknown user");
    }
    return toInfo(row);
}

/**
 * Throw if a password is too weak
 * @param password Password
 */
export function checkPassword(password: unknown): asserts password is string {
    if (typeof password !== "string" || password.length > 1000 || passwordStrength(password).value === "Too weak") {
        throw new ValidationError(WEAK_PASSWORD);
    }
}

/**
 * Throw if an account is the last active admin that signs in with a password.
 * Admins from single sign-on don't count. Removing one of those needs no
 * check: whoever does it is an active admin and stays one.
 * @param user Account about to be removed, demoted or turned off
 */
async function checkNotLastLocalAdmin(user: UserInfo): Promise<void> {
    if (user.role !== "admin" || !user.active || user.source !== "local") {
        return;
    }
    const other = await db("user").where({ role: "admin",
        active: true,
        auth_source: "local" }).whereNot({ id: user.id }).first();
    if (!other) {
        throw new ValidationError("userLastLocalAdmin");
    }
}

/**
 * Add a local account
 * @param data username, password, role
 * @returns The new user
 */
export async function addUser(data: unknown): Promise<UserInfo> {
    const { username, password, role } = (data ?? {}) as Record<string, unknown>;
    if (typeof username !== "string" || !USERNAME.test(username)) {
        throw new ValidationError("Username: 1 to 64 letters, digits or . _ @ -");
    }
    if (!isRole(role)) {
        throw new ValidationError("Unknown role");
    }
    checkPassword(password);
    const taken = await db("user").whereRaw("lower(username) = ?", [ username.toLowerCase() ]).first();
    if (taken) {
        throw new ValidationError("This username is taken");
    }
    const [ id ] = await db("user").insert({
        username,
        password: generatePasswordHash(password),
        role,
        active: true,
        created_date: db.fn.now(),
    });
    return getUser(Number(id));
}

/**
 * Change an account's role or active state
 * @param selfId The admin doing it
 * @param id User ID
 * @param changes role and/or active
 * @returns The user before and after
 */
export async function updateUser(selfId: number, id: unknown, changes: unknown): Promise<{ before: UserInfo; after: UserInfo }> {
    const before = await getUser(id);
    const { role, active } = (changes ?? {}) as Record<string, unknown>;
    const update: Record<string, unknown> = {};
    if (role !== undefined) {
        if (!isRole(role)) {
            throw new ValidationError("Unknown role");
        }
        update.role = role;
    }
    if (active !== undefined) {
        if (typeof active !== "boolean") {
            throw new ValidationError("Active must be true or false");
        }
        update.active = active;
    }
    if (Object.keys(update).length === 0) {
        return { before,
            after: before };
    }
    if (before.id === selfId) {
        throw new ValidationError("You can't change your own role or turn off your own account");
    }
    const staysAdmin = (update.role ?? before.role) === "admin" && (update.active ?? before.active) === true;
    if (!staysAdmin) {
        await checkNotLastLocalAdmin(before);
    }
    await db("user").where({ id: before.id }).update(update);
    return { before,
        after: await getUser(before.id) };
}

/**
 * Set a new password for an account
 * @param id User ID
 * @param password New password
 * @returns The user
 */
export async function resetUserPassword(id: unknown, password: unknown): Promise<UserInfo> {
    const user = await getUser(id);
    if (user.source !== "local") {
        throw new ValidationError("This account signs in through single sign-on and has no password");
    }
    checkPassword(password);
    await db("user").where({ id: user.id }).update({ password: generatePasswordHash(password) });
    return user;
}

/**
 * Remove an account
 * @param selfId The admin doing it
 * @param id User ID
 * @returns The removed user
 */
export async function deleteUser(selfId: number, id: unknown): Promise<UserInfo> {
    const user = await getUser(id);
    if (user.id === selfId) {
        throw new ValidationError("You can't remove your own account");
    }
    await checkNotLastLocalAdmin(user);
    await db("user").where({ id: user.id }).delete();
    forgetUsername(user.id);
    return user;
}

/**
 * Note a successful sign-in
 * @param id User ID
 */
export async function touchLogin(id: number): Promise<void> {
    await db("user").where({ id }).update({ last_login: db.fn.now() });
}

/**
 * A free username for a new account from single sign-on: the provider's
 * name with what isn't allowed replaced, and -sso, -sso2 … appended when an
 * account (local or not) already has it
 * @param wanted Name from the provider's claim
 * @returns Free username
 */
async function freeUsername(wanted: string): Promise<string> {
    let base = wanted.normalize("NFKD").replace(/[^A-Za-z0-9._@-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 56) || "user";
    if (!USERNAME.test(base)) {
        base = "user";
    }
    for (let n = 0; n < 1000; n++) {
        const name = n === 0 ? base : `${base}-sso${n === 1 ? "" : n}`;
        const taken = await db("user").whereRaw("lower(username) = ?", [ name.toLowerCase() ]).first();
        if (!taken) {
            return name;
        }
    }
    throw new ValidationError("No free username");
}

/**
 * The account linked to a provider's subject, created on first sign-in.
 * Accounts are linked by the subject only, never by a matching username or
 * e-mail: a local account can't be taken over through the provider.
 * @param subject "<issuer>|<sub>"
 * @param name Wanted username, from the claim set in the settings
 * @param email E-mail from the provider, "" when none
 * @param role Role of a new account
 * @returns The user, whether it was created, and its row for the session
 */
export async function oidcUser(subject: string, name: string, email: string, role: Role): Promise<{ user: UserInfo; created: boolean }> {
    const row = await db("user").where({ oidc_subject: subject }).first();
    if (row) {
        if (email && row.email !== email) {
            await db("user").where({ id: row.id }).update({ email });
        }
        return { user: await getUser(Number(row.id)),
            created: false };
    }
    const username = await freeUsername(name);
    // A password nobody knows: the session token is tied to the password
    // hash, and the password login refuses these accounts anyway
    const [ id ] = await db("user").insert({
        username,
        password: generatePasswordHash(crypto.randomBytes(32).toString("base64url")),
        role,
        active: true,
        auth_source: "oidc",
        oidc_subject: subject,
        email: email || null,
        created_date: db.fn.now(),
    });
    return { user: await getUser(Number(id)),
        created: true };
}

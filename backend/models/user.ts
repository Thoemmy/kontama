import { db } from "../database";
import { generatePasswordHash } from "../password-hash";

/** An account, as stored in the `user` table */
export interface UserRow {
    id: number;
    username: string;
    password: string;
    /** SQLite has no booleans: 0 or 1 */
    active: number | boolean;
    role: string;
    auth_source: string;
    oidc_subject: string | null;
    email: string | null;
}

/**
 * Give an account a new password
 * @param userID ID of user to update
 * @param newPassword The new password, not hashed
 */
export async function resetPassword(userID : number, newPassword : string) : Promise<void> {
    await db("user").where({ id: userID }).update({ password: generatePasswordHash(newPassword) });
}

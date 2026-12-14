/**
 * The optional reason from DkDangerDialog, sent with the action: a marker
 * argument the server takes out and writes into the audit and activity logs
 * (backend/action-reason.ts). Put it before the callback.
 */

/**
 * Arguments that carry a reason
 * @param reason What the user typed, may be empty
 * @returns [] without a reason, else the marker
 */
export function reasonArgs(reason: string | undefined): [] | [ { actionReason: string } ] {
    const text = (reason ?? "").trim();
    return text ? [{ actionReason: text }] : [];
}

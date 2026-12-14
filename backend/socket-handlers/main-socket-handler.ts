// @ts-ignore
import composerize from "composerize";
import { SocketHandler } from "../socket-handler.js";
import { KontamaServer } from "../kontama-server";
import { log } from "../log";
import { R } from "redbean-node";
import { loginGuard } from "../rate-limiter";

/** Answer to a sign-in that has to wait; the tests look for this text */
const LOGIN_LIMITED = "Too frequently, try again later.";
import { generatePasswordHash, needRehashPassword, shake256, SHAKE256_LENGTH, verifyPassword } from "../password-hash";
import { User } from "../models/user";
import {
    callbackError,
    callbackResult,
    checkLogin,
    KontamaSocket,
    doubleCheckPassword,
    ValidationError
} from "../util-server";
import { passwordStrength } from "check-password-strength";
import { usernameOf } from "../activity";
import { bindSession, cookieAnswer, issueToken, REMEMBER_DAYS, revokeSession, SESSION_HOURS, verifyToken } from "../sessions";
import { ENVIRONMENT_COLORS } from "../../common/util-common";
import { readSessionCookie } from "../session-cookie";
import crypto from "crypto";
import { isAgentMode, isBridgeSecret } from "../agent-mode";
import { isRole } from "../permissions";
import { Settings } from "../settings";
import { IMAGE_CHECK_HOURS, ImageUpdateChecker } from "../image-updates";
import fs, { promises as fsAsync } from "fs";
import path from "path";
import { AUDIT_RETENTION_DAYS, auditPage, auditQuery, lastChangeOf, objectHistory, recordAudit } from "../audit";

export class MainSocketHandler extends SocketHandler {
    create(socket : KontamaSocket, server : KontamaServer) {

        // ***************************
        // Public Socket API
        // ***************************

        // Setup
        socket.on("setup", async (username, password, callback) => {
            try {
                if (passwordStrength(password).value === "Too weak") {
                    throw new Error("Password is too weak. It should contain alphabetic and numeric characters. It must be at least 6 characters in length.");
                }

                if ((await R.knex("user").count("id as count").first()).count !== 0) {
                    throw new Error("Kontama has been initialized. If you want to run setup again, please delete the database.");
                }

                const user = R.dispense("user");
                user.username = username;
                user.password = generatePasswordHash(password);
                // The first account is the admin
                user.role = "admin";
                user.created_date = R.isoDateTime();
                await R.store(user);

                server.needSetup = false;
                recordAudit({ action: "setup",
                    socket,
                    username: String(username),
                    ok: true });

                callback({
                    ok: true,
                    msg: "successAdded",
                    msgi18n: true,
                });

            } catch (e) {
                if (e instanceof Error) {
                    callback({
                        ok: false,
                        msg: e.message,
                    });
                }
            }
        });

        // Sign in with the session cookie of the socket's handshake (session-cookie.ts)
        socket.on("loginByCookie", async (callback : unknown) => {
            // Without authentication the connection signs in by itself ("autoLogin")
            if (await Settings.get("disableAuth")) {
                callbackResult({ ok: true,
                    autoLogin: true }, callback);
                return;
            }
            const token = readSessionCookie(socket.request.headers.cookie);
            if (!token) {
                callbackResult({ ok: false,
                    msg: "authNoSession",
                    msgi18n: true }, callback);
                return;
            }
            await this.tokenLogin(server, socket, token, false, callback);
        });

        // A token kept in the browser's storage by an older version: signs in
        // once more and moves the session into the cookie
        socket.on("loginByToken", async (token : unknown, callback : unknown) => {
            await this.tokenLogin(server, socket, token, true, callback);
        });

        // Headless agent: a session opened by the control plane through the
        // local bridge (agent-home.ts). The user and role come from there; a
        // local account of the same name keeps the activity log readable.
        socket.on("agentBridgeLogin", async (secret : unknown, who : unknown, callback : unknown) => {
            if (typeof callback !== "function") {
                return;
            }
            if (!isAgentMode() || !isBridgeSecret(secret)) {
                callback({ ok: false,
                    msg: "Not allowed" });
                return;
            }
            try {
                const data = (who && typeof who === "object" ? who : {}) as { username?: unknown; role?: unknown };
                const username = typeof data.username === "string" && data.username ? data.username.slice(0, 255) : "control";
                const role = isRole(data.role) ? data.role : "viewer";
                let row = await R.knex("user").where({ username }).first();
                if (!row) {
                    await R.knex("user").insert({
                        username,
                        password: generatePasswordHash(crypto.randomBytes(32).toString("base64url")),
                        role,
                        active: true,
                        auth_source: "control",
                        created_date: R.knex.fn.now(),
                    });
                } else if (row.role !== role) {
                    await R.knex("user").where({ id: row.id }).update({ role });
                }
                row = await R.knex("user").where({ username }).first();
                const user = await R.findOne("user", " id = ? ", [ row.id ]) as User;
                // The role of this session, also if the account says otherwise
                user.role = role;
                await server.afterLogin(socket, user);
                callback({ ok: true });
            } catch (e) {
                log.error("agent", e);
                callback({ ok: false,
                    msg: e instanceof Error ? e.message : String(e) });
            }
        });

        // Login
        socket.on("login", async (data, callback) => {
            const clientIP = await server.getClientIP(socket);

            log.info("auth", `Login by username + password. IP=${clientIP}`);

            // Checking
            if (typeof callback !== "function") {
                return;
            }

            if (!data) {
                return;
            }

            // Too many failed sign-ins from this address or for this account
            if (loginGuard.wait(clientIP, data.username) > 0) {
                log.info("auth", `Too many failed sign-ins for user ${data.username}. IP=${clientIP}`);
                callback({ ok: false,
                    msg: LOGIN_LIMITED });
                recordAudit({ action: "login_blocked",
                    socket,
                    username: String(data.username ?? ""),
                    ok: false });
                return;
            }

            const user = await this.login(data.username, data.password);

            if (user) {
                loginGuard.succeeded(data.username);
                const remember = data.remember === true;
                const session = await issueToken(server, user, remember);
                bindSession(socket, session.sid, remember);
                server.afterLogin(socket, user);

                log.info("auth", `Successfully logged in user ${data.username}. IP=${clientIP}`);
                recordAudit({ action: "login",
                    socket,
                    username: String(data.username),
                    ok: true });

                callback({
                    ok: true,
                    ...cookieAnswer(session),
                });
            } else {

                loginGuard.failed(clientIP, data.username);
                log.warn("auth", `Incorrect username or password for user ${data.username}. IP=${clientIP}`);
                recordAudit({ action: "login_failed",
                    socket,
                    username: typeof data.username === "string" ? data.username : "",
                    ok: false });

                callback({
                    ok: false,
                    msg: "authIncorrectCreds",
                    msgi18n: true,
                });
            }

        });

        // Renew the session token while a tab is open (sessions.ts)
        socket.on("renewToken", async (callback : unknown) => {
            try {
                checkLogin(socket);
                if (!socket.sessionId || await R.findOne("session_revoked", " sid = ? ", [ socket.sessionId ])) {
                    throw new ValidationError("No session");
                }
                const user = await R.findOne("user", " id = ? AND active = 1 ", [ socket.userID ]) as User | null;
                if (!user) {
                    throw new ValidationError("authUserInactiveOrDeleted");
                }
                const session = await issueToken(server, user, socket.sessionRemember === true, socket.sessionId);
                callbackResult({ ok: true,
                    ...cookieAnswer(session) }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Log out: the session ends on the server too, in every tab using it
        socket.on("logout", async (callback : unknown) => {
            const wasIn = Boolean(socket.userID);
            const sid = socket.sessionId;
            try {
                if (sid) {
                    await revokeSession(server, sid, socket.id);
                }
                if (wasIn) {
                    recordAudit({ action: "logout",
                        socket,
                        username: await usernameOf(socket),
                        ok: true });
                }
            } catch (e) {
                log.warn("auth", "Logout: " + (e instanceof Error ? e.message : e));
            }
            socket.userID = 0;
            socket.userRole = undefined;
            socket.sessionId = undefined;
            callbackResult({ ok: true }, callback);
            if (wasIn) {
                // Leaves its rooms, terminals and host connections behind
                socket.disconnect(true);
            }
        });

        // Change Password
        socket.on("changePassword", async (password, callback) => {
            try {
                checkLogin(socket);

                if (! password.newPassword) {
                    throw new Error("Invalid new password");
                }

                if (passwordStrength(password.newPassword).value === "Too weak") {
                    throw new Error("Password is too weak. It should contain alphabetic and numeric characters. It must be at least 6 characters in length.");
                }

                const checked = await doubleCheckPassword(socket, password.currentPassword);
                // A plain bean here, without the model's methods
                await User.resetPassword(checked.id, password.newPassword);
                const user = await R.findOne("user", " id = ? ", [ checked.id ]) as User;

                server.disconnectAllSocketClients(user.id, socket.id);
                recordAudit({ action: "password_changed",
                    socket,
                    ok: true });

                // The old token carries the old password hash: this browser gets a new one
                const session = await issueToken(server, user, socket.sessionRemember === true, socket.sessionId);
                bindSession(socket, session.sid, socket.sessionRemember === true);
                callback({
                    ok: true,
                    msg: "Password has been updated successfully.",
                    ...cookieAnswer(session),
                });

            } catch (e) {
                if (e instanceof Error) {
                    recordAudit({ action: "password_changed",
                        socket,
                        ok: false,
                        detail: { error: e.message } });
                    callback({
                        ok: false,
                        msg: e.message,
                    });
                }
            }
        });

        socket.on("getSettings", async (callback) => {
            try {
                checkLogin(socket);
                const data = await Settings.getSettings("general");

                if (fs.existsSync(path.join(server.stacksDir, "global.env"))) {
                    data.globalENV = fs.readFileSync(path.join(server.stacksDir, "global.env"), "utf-8");
                } else {
                    data.globalENV = "# VARIABLE=value #comment";
                }

                callback({
                    ok: true,
                    data: data,
                });

            } catch (e) {
                if (e instanceof Error) {
                    callback({
                        ok: false,
                        msg: e.message,
                    });
                }
            }
        });

        // One setting, saved as soon as it changes (Settings pages)
        socket.on("setSetting", async (key : unknown, value : unknown, callback : unknown) => {
            try {
                checkLogin(socket);
                const valid: Record<string, (v: unknown) => boolean> = {
                    checkUpdate: v => typeof v === "boolean",
                    checkBeta: v => typeof v === "boolean",
                    primaryHostname: v => typeof v === "string" && v.length <= 255,
                    environmentName: v => typeof v === "string" && v.trim().length <= 24,
                    environmentColor: v => typeof v === "string" && ENVIRONMENT_COLORS.includes(v),
                    imageUpdateCheck: v => typeof v === "boolean",
                    imageUpdateHours: v => typeof v === "number" && IMAGE_CHECK_HOURS.includes(v),
                    auditRetentionDays: v => typeof v === "number" && AUDIT_RETENTION_DAYS.includes(v),
                    sessionHours: v => typeof v === "number" && SESSION_HOURS.includes(v),
                    rememberDays: v => typeof v === "number" && REMEMBER_DAYS.includes(v),
                };
                if (typeof key !== "string" || !Object.hasOwn(valid, key) || !valid[key](value)) {
                    throw new ValidationError("Invalid setting");
                }
                const before = await Settings.get(key);
                const after = typeof value === "string" ? value.trim() : value as boolean | number;
                await Settings.set(key, after, "general");
                recordAudit({ action: "setting_changed",
                    socket,
                    ok: true,
                    target: key,
                    detail: { before: before ?? null,
                        after } });
                if (key === "imageUpdateCheck" || key === "imageUpdateHours") {
                    await ImageUpdateChecker.instance?.schedule();
                }
                if (key === "checkUpdate" || key === "checkBeta") {
                    server.sendInfo(socket);
                }
                if (key === "environmentName" || key === "environmentColor") {
                    await server.sendInfoToAll();
                }
                callbackResult({ ok: true }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("setSettings", async (data, currentPassword, callback) => {
            try {
                checkLogin(socket);

                // If currently is disabled auth, don't need to check
                // Disabled Auth + Want to Disable Auth => No Check
                // Disabled Auth + Want to Enable Auth => No Check
                // Enabled Auth + Want to Disable Auth => Check!!
                // Enabled Auth + Want to Enable Auth => No Check
                const currentDisabledAuth = await Settings.get("disableAuth");
                if (!currentDisabledAuth && data.disableAuth) {
                    await doubleCheckPassword(socket, currentPassword);
                }
                const beforeSettings = await Settings.getSettings("general");
                const globalEnvPath = path.join(server.stacksDir, "global.env");
                const beforeEnv = fs.existsSync(globalEnvPath) ? fs.readFileSync(globalEnvPath, "utf-8") : "";
                // Handle global.env
                if (data.globalENV && data.globalENV != "# VARIABLE=value #comment") {
                    await fsAsync.writeFile(path.join(server.stacksDir, "global.env"), data.globalENV);
                } else {
                    await fsAsync.rm(path.join(server.stacksDir, "global.env"), {
                        recursive: true,
                        force: true
                    });
                }
                delete data.globalENV;

                await Settings.setSettings("general", data);

                // Which settings changed; global.env only as changed, its values may be secrets
                const changes: Record<string, unknown> = {};
                for (const [ key, value ] of Object.entries(data ?? {})) {
                    if (JSON.stringify(beforeSettings[key] ?? null) !== JSON.stringify(value ?? null)) {
                        changes[key] = { before: beforeSettings[key] ?? null,
                            after: value ?? null };
                    }
                }
                const afterEnv = fs.existsSync(globalEnvPath) ? fs.readFileSync(globalEnvPath, "utf-8") : "";
                if (afterEnv !== beforeEnv) {
                    changes.globalENV = "changed";
                }
                if (Object.keys(changes).length > 0) {
                    recordAudit({ action: "settings_saved",
                        socket,
                        ok: true,
                        target: Object.keys(changes).join(", "),
                        detail: changes });
                }

                callback({
                    ok: true,
                    msg: "Saved"
                });

                server.sendInfo(socket);

            } catch (e) {
                if (e instanceof Error) {
                    callback({
                        ok: false,
                        msg: e.message,
                    });
                }
            }
        });

        // Who last pulled an image or backed up a volume, for the metadata line of its page
        socket.on("objectLastChange", async (query : unknown, callback : unknown) => {
            try {
                checkLogin(socket);
                callbackResult({ ok: true,
                    change: await lastChangeOf(query) }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // The History tab of a stack, image or volume: who did what when;
        // address, browser and detail only for admins
        socket.on("objectHistory", async (query : unknown, callback : unknown) => {
            try {
                checkLogin(socket);
                const full = socket.userRole === "admin";
                callbackResult({ ok: true,
                    full,
                    ...await objectHistory(query, full) }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // The audit log of this host (the logs page)
        socket.on("auditPage", async (query : unknown, callback : unknown) => {
            try {
                checkLogin(socket);
                callbackResult({ ok: true,
                    ...await auditPage(auditQuery(query)) }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Disconnect all other socket clients of the user
        socket.on("disconnectOtherSocketClients", async () => {
            try {
                checkLogin(socket);
                server.disconnectAllSocketClients(socket.userID, socket.id);
                recordAudit({ action: "sessions_signed_out",
                    socket,
                    ok: true });
            } catch (e) {
                if (e instanceof Error) {
                    log.warn("disconnectOtherSocketClients", e.message);
                }
            }
        });

        // composerize
        socket.on("composerize", async (dockerRunCommand : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(dockerRunCommand) !== "string") {
                    throw new ValidationError("dockerRunCommand must be a string");
                }

                // Option: 'latest' | 'v2x' | 'v3x'
                let composeTemplate = composerize(dockerRunCommand, "", "latest");

                // Remove the first line "name: <your project name>"
                composeTemplate = composeTemplate.split("\n").slice(1).join("\n");

                callback({
                    ok: true,
                    composeTemplate,
                });
            } catch (e) {
                callbackError(e, callback);
            }
        });
    }

    /**
     * Sign a socket in with a session token
     * @param server Server
     * @param socket The socket
     * @param token The token (from the cookie, or an older version's storage)
     * @param migrate From storage: answer with a cookie ticket so the browser
     * moves the session into the cookie
     * @param callback Socket callback
     */
    async tokenLogin(server : KontamaServer, socket : KontamaSocket, token : unknown, migrate : boolean, callback : unknown) {
        const clientIP = await server.getClientIP(socket);
        if (loginGuard.wait(clientIP, "") > 0) {
            callbackResult({ ok: false,
                msg: LOGIN_LIMITED }, callback);
            return;
        }
        log.debug("auth", `Login by ${migrate ? "stored token" : "session cookie"}. IP=${clientIP}`);
        try {
            const decoded = await verifyToken(server, token);
            const user = await R.findOne("user", " username = ? AND active = 1 ", [
                decoded.username,
            ]) as User;

            if (!user) {
                log.info("auth", `Inactive or deleted user ${decoded.username}. IP=${clientIP}`);
                callbackResult({ ok: false,
                    msg: "authUserInactiveOrDeleted",
                    msgi18n: true }, callback);
                return;
            }
            // Check if the password changed
            if (decoded.h !== shake256(user.password, SHAKE256_LENGTH)) {
                throw new Error("The token is invalid due to password change or old token");
            }

            bindSession(socket, decoded.sid, decoded.r === 1);
            await server.afterLogin(socket, user);
            log.info("auth", `Successfully logged in user ${decoded.username}. IP=${clientIP}`);

            if (migrate) {
                const session = await issueToken(server, user, decoded.r === 1, decoded.sid);
                callbackResult({ ok: true,
                    ...cookieAnswer(session) }, callback);
            } else {
                callbackResult({ ok: true,
                    session: { iat: decoded.iat,
                        exp: decoded.exp } }, callback);
            }
        } catch (error) {
            loginGuard.failed(clientIP, "");
            log.warn("auth", `Invalid session token. IP=${clientIP}` + (error instanceof Error ? ` ${error.message}` : ""));
            callbackResult({ ok: false,
                msg: "authInvalidToken",
                msgi18n: true }, callback);
        }
    }

    async login(username : string, password : string) : Promise<User | null> {
        if (typeof username !== "string" || typeof password !== "string") {
            return null;
        }

        // Accounts from single sign-on have no password of their own
        const user = await R.findOne("user", " username = ? AND active = 1 AND auth_source = 'local' ", [
            username,
        ]) as User;

        if (user && verifyPassword(password, user.password)) {
            // Upgrade the hash to bcrypt
            if (needRehashPassword(user.password)) {
                await R.exec("UPDATE `user` SET password = ? WHERE id = ? ", [
                    generatePasswordHash(password),
                    user.id,
                ]);
            }
            return user;
        }

        return null;
    }
}

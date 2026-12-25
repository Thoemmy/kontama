import { Database, db } from "../backend/database";
import readline from "readline";
import { passwordStrength } from "check-password-strength";
import { resetPassword, UserRow } from "../backend/models/user";
import { KontamaServer } from "../backend/kontama-server";
import { log } from "../backend/log";
import { io } from "socket.io-client";
import { BaseRes } from "../common/util-common";

console.log("== Kontama Reset Password Tool ==");

const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
});

// --username <name> is this tool's own; the server's parser doesn't know it
const flag = process.argv.indexOf("--username");
const usernameArg = flag > 0 ? String(process.argv[flag + 1] ?? "") : "";
if (flag > 0) {
    process.argv.splice(flag, 2);
}

const server = new KontamaServer();

export const main = async () => {
    // Check if
    console.log("Connecting the database");
    try {
        await Database.init(server);
    } catch (e) {
        if (e instanceof Error) {
            log.error("server", "Failed to connect to your database: " + e.message);
        }
        process.exit(1);
    }

    try {
        // No need to actually reset the password for testing, just make sure no connection problem. It is ok for now.
        if (!process.env.TEST_BACKEND) {
            // The account: --username <name>, or asked for (default: the first local admin)
            const admins: Pick<UserRow, "username">[] = await db("user").where({ role: "admin",
                auth_source: "local" }).orderBy("id").select("username");
            let username = usernameArg;
            if (!username) {
                if (admins.length > 0) {
                    console.log("Local admins: " + admins.map(a => a.username).join(", "));
                }
                const fallback = admins[0]?.username ?? "";
                username = (await question(`Username${fallback ? ` [${fallback}]` : ""}: `)).trim() || fallback;
            }
            const user: UserRow | undefined = await db("user").where({ username }).first();
            if (! user) {
                throw new Error(`No account named "${username}". Have you installed Kontama?`);
            }
            if (user.auth_source === "oidc") {
                throw new Error(`"${username}" signs in through single sign-on and has no password here.`);
            }

            console.log(`Found user: ${user.username} (${user.role}${user.active ? "" : ", turned off: it is turned on again"})`);

            while (true) {
                let password = await question("New Password: ");
                let confirmPassword = await question("Confirm New Password: ");

                if (password !== confirmPassword) {
                    console.log("Passwords do not match, please try again.");
                } else if (passwordStrength(password).value === "Too weak") {
                    console.log("Password is too weak. It should contain alphabetic and numeric characters and be at least 6 characters long.");
                } else {
                    await resetPassword(user.id, password);
                    await db("user").where({ id: user.id }).update({ active: true });

                    // Reset all sessions by reset jwt secret
                    await server.initJWTSecret();

                    console.log("Password reset successfully.");

                    // Disconnect all other socket clients of the user
                    await disconnectAllSocketClients(user.username, password);

                    break;
                }
            }
        }
    } catch (e) {
        if (e instanceof Error) {
            console.error("Error: " + e.message);
        }
    }

    await Database.close();
    rl.close();

    console.log("Finished.");
};

/**
 * Ask question of user
 * @param question Question to ask
 * @returns Users response
 */
function question(question : string) : Promise<string> {
    return new Promise((resolve) => {
        rl.question(question, (answer) => {
            resolve(answer);
        });
    });
}

function disconnectAllSocketClients(username : string, password : string) : Promise<void> {
    return new Promise((resolve) => {
        const url = server.getLocalWebSocketURL();

        console.log("Connecting to " + url + " to disconnect all other socket clients");

        // Disconnect all socket connections
        const socket = io(url, {
            reconnection: false,
            timeout: 5000,
        });
        socket.on("connect", () => {
            socket.emit("login", {
                username,
                password,
            }, (res : BaseRes) => {
                if (res.ok) {
                    console.log("Logged in.");
                    socket.emit("disconnectOtherSocketClients");
                } else {
                    console.warn("Login failed.");
                    console.warn("Please restart the server to disconnect all sessions.");
                }
                socket.close();
            });
        });

        socket.on("connect_error", function () {
            // The localWebSocketURL is not guaranteed to be working for some complicated Uptime Kuma setup
            // Ask the user to restart the server manually
            console.warn("Failed to connect to " + url);
            console.warn("Please restart the server to disconnect all sessions manually.");
            resolve();
        });
        socket.on("disconnect", () => {
            resolve();
        });
    });
}

if (!process.env.TEST_BACKEND) {
    main();
}

import { io } from "socket.io-client";
import { Socket } from "socket.io-client";
import { defineComponent } from "vue";
import type { Terminal } from "@xterm/xterm";
import { AgentSocket } from "../../../common/agent-socket";
import { withManagedFlag } from "../../../common/util-common";
import { track } from "../tasks";

let socket : Socket;

let terminalMap : Map<string, Terminal> = new Map();

export default defineComponent({
    data() {
        return {
            socketIO: {
                token: null,
                firstConnect: true,
                connected: false,
                connectCount: 0,
                initedSocketIO: false,
                connectionErrorMsg: `${this.$t("Cannot connect to the socket server.")} ${this.$t("Reconnecting...")}`,
                showReverseProxyGuide: true,
                connecting: false,
                /** The page is about to reload (logout, session ended): a dropped connection is expected */
                leaving: false,
            },
            info: {

            },
            remember: (localStorage.remember !== "0"),
            /** The session's times (seconds), for renewal; the token itself is in an HttpOnly cookie */
            session: { iat: 0,
                exp: 0 },
            loggedIn: false,
            allowLoginDialog: false,
            username: null,
            // viewer, editor or admin (backend/permissions.ts); null until the server says
            userRole: null as string | null,
            userId: null as number | null,
            // local: own password; oidc: signs in through single sign-on
            userSource: null as string | null,
            composeTemplate: "",
            // From an app template: .env, stack name and host for the new stack
            envTemplate: "",
            stackNameTemplate: "",
            endpointTemplate: "",
            // A detail page's own name for the last breadcrumb (an image's tag instead of its ID)
            pageCrumb: "",

            stackList: {},

            // All stack list from all agents
            allAgentStackList: {} as Record<string, object>,

            // online / offline / connecting
            agentStatusList: {

            },

            // Agent List
            agentList: {

            },
        };
    },
    computed: {

        agentCount():number {
            return Object.keys(this.agentList).length;
        },

        completeStackList() {
            let list : Record<string, object> = {};

            for (let stackName in this.stackList) {
                list[stackName + "_"] = this.stackList[stackName];
            }

            for (let endpoint in this.allAgentStackList) {
                let instance = this.allAgentStackList[endpoint];
                for (let stackName in instance.stackList) {
                    list[stackName + "_" + endpoint] = instance.stackList[stackName];
                }
            }
            return list;
        },

        usernameFirstChar() {
            if (typeof this.username == "string" && this.username.length >= 1) {
                return this.username.charAt(0).toUpperCase();
            } else {
                return "🐬";
            }
        },

        /**
         *  Frontend Version
         *  It should be compiled to a static value while building the frontend.
         *  Please see ./frontend/vite.config.ts, it is defined via vite.js
         * @returns {string}
         */
        frontendVersion() {
            // eslint-disable-next-line no-undef
            return FRONTEND_VERSION;
        },

        /**
         * Are both frontend and backend in the same version?
         * @returns {boolean}
         */
        isFrontendBackendVersionMatched():boolean {
            if (!this.info.version) {
                return true;
            }
            return this.info.version === this.frontendVersion;
        },

    },
    watch: {

        "socketIO.connected"() {
            if (this.socketIO.connected) {
                this.agentStatusList[""] = "online";
            } else {
                this.agentStatusList[""] = "offline";
            }
        },

        remember() {
            localStorage.remember = (this.remember) ? "1" : "0";
        },

        // Reload the SPA if the server version is changed.
        "info.version"(to, from) {
            if (from && from !== to) {
                window.location.reload();
            }
        },
    },
    created() {
        this.initSocketIO();
        // Sessions expire (backend/sessions.ts): an open tab renews its token
        setInterval(() => this.renewToken(), 5 * 60 * 1000);
    },
    mounted() {
        return;

    },
    methods: {

        /**
         * Whether the signed-in user has at least a role. The server checks
         * every action again; this only hides what they can't use.
         * @param role viewer, editor or admin
         * @returns Allowed
         */
        can(role : "viewer" | "editor" | "admin") : boolean {
            const levels : Record<string, number> = { viewer: 0,
                editor: 1,
                admin: 2 };
            // Until the server says, assume nothing is allowed beyond viewing
            return (levels[this.userRole ?? ""] ?? -1) >= levels[role];
        },

        endpointDisplayFunction(endpoint : string) {
            for (const [ k, v ] of Object.entries(this.$data.agentList)) {
                if (endpoint) {
                    if (endpoint === v["endpoint"] && v["name"] !== "") {
                        return v["name"];
                    }
                    if (endpoint === v["endpoint"] && v["name"] === "" ) {
                        return endpoint;
                    }
                }
            }
        },

        /**
         * Initialize connection to socket server
         * @param bypass Should the check for if we
         * are on a status page be bypassed?
         */
        initSocketIO(bypass = false) {
            // No need to re-init
            if (this.socketIO.initedSocketIO) {
                return;
            }

            this.socketIO.initedSocketIO = true;
            let connectingMsgTimeout = setTimeout(() => {
                this.socketIO.connecting = true;
            }, 1500);

            // Always the page's own origin: the session cookie goes along with
            // the handshake. In development Vite passes it on to port 5001.
            socket = io();

            // Handling events from agents
            let agentSocket = new AgentSocket();
            socket.on("agent", (eventName : unknown, ...args : unknown[]) => {
                agentSocket.call(eventName, ...args);
            });

            socket.on("connect", () => {
                console.log("Connected to the socket server");

                clearTimeout(connectingMsgTimeout);
                this.socketIO.connecting = false;

                this.socketIO.connectCount++;
                this.socketIO.connected = true;
                this.socketIO.showReverseProxyGuide = false;
                this.loginByCookie();

                this.socketIO.firstConnect = false;
            });

            socket.on("disconnect", () => {
                console.log("disconnect");
                if (this.socketIO.leaving) {
                    return;
                }
                this.socketIO.connectionErrorMsg = `${this.$t("Lost connection to the socket server. Reconnecting...")}`;
                this.socketIO.connected = false;
            });

            socket.on("connect_error", (err) => {
                console.error(`Failed to connect to the backend. Socket.io connect_error: ${err.message}`);
                this.socketIO.connectionErrorMsg = `${this.$t("Cannot connect to the socket server.")} [${err}] ${this.$t("reconnecting...")}`;
                this.socketIO.showReverseProxyGuide = true;
                this.socketIO.connected = false;
                this.socketIO.firstConnect = false;
                this.socketIO.connecting = false;
            });

            // Custom Events

            // Who is signed in, and with which role; sent again when an admin changes the role
            socket.on("userInfo", (info : { id?: number; username?: string; role?: string; source?: string }) => {
                if (info.source) {
                    this.userSource = info.source;
                }
                if (info.username) {
                    this.username = info.username;
                }
                if (typeof info.id === "number") {
                    this.userId = info.id;
                }
                if (info.role) {
                    this.userRole = info.role;
                }
            });

            socket.on("info", (info) => {
                this.info = info;
            });

            socket.on("autoLogin", () => {
                this.loggedIn = true;
                this.socketIO.token = "autoLogin";
                this.allowLoginDialog = false;
                this.afterLogin();
            });

            socket.on("setup", () => {
                console.log("setup");
                this.$router.push("/setup");
            });

            agentSocket.on("terminalWrite", (terminalName, data) => {
                const terminal = terminalMap.get(terminalName);
                if (!terminal) {
                    //console.error("Terminal not found: " + terminalName);
                    return;
                }
                terminal.write(data);
            });

            agentSocket.on("stackList", (res) => {
                if (res.ok) {
                    Object.values(res.stackList ?? {}).forEach(withManagedFlag);
                    if (!res.endpoint) {
                        this.stackList = res.stackList;
                    } else {
                        if (!this.allAgentStackList[res.endpoint]) {
                            this.allAgentStackList[res.endpoint] = {
                                stackList: {},
                            };
                        }
                        this.allAgentStackList[res.endpoint].stackList = res.stackList;
                    }
                }
            });

            socket.on("stackStatusList", (res) => {
                if (res.ok) {
                    for (let stackName in res.stackStatusList) {
                        const stackObj = this.stackList[stackName];
                        if (stackObj) {
                            stackObj.status = res.stackStatusList[stackName];
                        }
                    }
                }
            });

            socket.on("agentStatus", (res) => {
                this.agentStatusList[res.endpoint] = res.status;

                if (res.msg) {
                    this.toastError(res.msg);
                }
            });

            socket.on("agentList", (res) => {
                if (res.ok) {
                    this.agentList = res.agentList;
                }
            });

            socket.on("refresh", () => {
                this.socketIO.leaving = true;
                location.reload();
            });

            // The session was logged out in another tab or browser
            socket.on("sessionEnded", () => {
                this.socketIO.leaving = true;
                this.clearSessionCookie().finally(() => location.reload());
            });
        },

        getSocket() : Socket {
            return socket;
        },

        /**
         * Send an event to a host. Long ones (deploy, pull, backup, scan, ...)
         * show in the notification centre (tasks.ts)
         * @param endpoint Host, "" for this one
         * @param eventName Event
         * @param args Arguments, the callback last
         */
        emitAgent(endpoint : string, eventName : string, ...args : unknown[]) {
            this.getSocket().emit("agent", endpoint, eventName, ...track(endpoint, eventName, args));
        },

        /**
         * Send an event to a host without a task in the notification centre,
         * for steps of a task that has its own (bulk actions)
         * @param endpoint Host, "" for this one
         * @param eventName Event
         * @param args Arguments, the callback last
         */
        emitAgentUntracked(endpoint : string, eventName : string, ...args : unknown[]) {
            this.getSocket().emit("agent", endpoint, eventName, ...args);
        },

        /**
         * Trade a sign-in ticket for the HttpOnly session cookie
         * (backend/session-cookie.ts) and note the session's times
         * @param res A socket answer with cookieTicket and session
         * @returns Whether the cookie was set
         */
        async applySession(res : { cookieTicket?: string, session?: { iat: number, exp: number } }) : Promise<boolean> {
            if (res.session) {
                this.session = res.session;
            }
            if (!res.cookieTicket) {
                return false;
            }
            try {
                const r = await fetch("/api/session", { method: "POST",
                    credentials: "same-origin",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ ticket: res.cookieTicket }) });
                return r.ok;
            } catch (e) {
                console.error("Could not set the session cookie", e);
                return false;
            }
        },

        /**
         * Remove the session cookie
         * @returns Done
         */
        async clearSessionCookie() : Promise<void> {
            // Tokens kept by older versions
            localStorage.removeItem("token");
            sessionStorage.removeItem("token");
            try {
                await fetch("/api/session", { method: "DELETE",
                    credentials: "same-origin" });
            } catch (e) {
                console.error("Could not remove the session cookie", e);
            }
        },

        /**
         * Send request to log user in
         * @param {string} username Username to log in with
         * @param {string} password Password to log in with
         * @param {loginCB} callback Callback to call with result
         * @returns {void}
         */
        login(username : string, password : string, callback) {
            this.getSocket().emit("login", {
                username,
                password,
                remember: this.remember === true,
            }, async (res) => {
                if (res.ok) {
                    await this.applySession(res);
                    this.loggedIn = true;
                    this.afterLogin();

                    // Trigger Chrome Save Password
                    history.pushState({}, "");
                }

                callback(res);
            });
        },

        /**
         * Sign in with the session cookie the socket's handshake carried. A
         * token kept in storage by an older version moves into the cookie.
         * @returns {void}
         */
        loginByCookie() {
            socket.emit("loginByCookie", (res) => {
                if (res.ok) {
                    if (res.session) {
                        this.session = res.session;
                    }
                    if (!res.autoLogin) {
                        this.loggedIn = true;
                        this.afterLogin();
                        this.renewToken();
                    }
                    this.allowLoginDialog = true;
                    return;
                }
                const stored = localStorage.token || sessionStorage.token;
                if (stored && stored !== "autoLogin") {
                    this.loginByToken(stored);
                } else {
                    this.allowLoginDialog = true;
                }
            });
        },

        /**
         * Log in with a token from an older version's storage, once: the
         * session moves into the cookie and the stored token is removed
         * @param {string} token Token to log in with
         * @returns {void}
         */
        loginByToken(token : string) {
            socket.emit("loginByToken", token, async (res) => {
                localStorage.removeItem("token");
                sessionStorage.removeItem("token");
                this.allowLoginDialog = true;
                if (res.ok) {
                    await this.applySession(res);
                    this.loggedIn = true;
                    this.afterLogin();
                }
            });
        },

        /**
         * Get a fresh token once half of the current one's lifetime has passed
         * @returns {void}
         */
        renewToken() {
            const { iat, exp } = this.session;
            if (!this.loggedIn || !exp || !iat) {
                return;
            }
            const now = Date.now() / 1000;
            if (exp - now > (exp - iat) / 2) {
                return;
            }
            this.getSocket().emit("renewToken", (res) => {
                if (res.ok) {
                    this.applySession(res);
                }
            });
        },

        /**
         * Log out of the web application
         * @returns {void}
         */
        logout() {
            const wasIn = this.loggedIn;
            // The server closes this connection after logging out; the page reloads
            this.socketIO.leaving = wasIn;
            // Ends the session on the server, in every tab using it
            socket.emit("logout", () => {
                this.clearSessionCookie().finally(() => {
                    if (wasIn) {
                        location.reload();
                    }
                });
            });
            this.socketIO.token = null;
            this.loggedIn = false;
            this.username = null;
            this.userRole = null;
            this.userId = null;
            this.userSource = null;
            this.clearData();
        },

        /**
         * @returns {void}
         */
        clearData() {

        },

        afterLogin() {

        },

        bindTerminal(endpoint : string, terminalName : string, terminal : Terminal) {
            // Load terminal, get terminal screen
            this.emitAgent(endpoint, "terminalJoin", terminalName, (res) => {
                if (res.ok) {
                    terminal.write(res.buffer);
                    terminalMap.set(terminalName, terminal);
                } else {
                    this.toastRes(res);
                }
            });
        },

        unbindTerminal(terminalName : string) {
            terminalMap.delete(terminalName);
        },

    }
});

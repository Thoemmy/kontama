/**
 * Headless Kontama agent: runs stacks on this host for a main Kontama,
 * which it dials (KONTAMA_CONTROL_URL, KONTAMA_JOIN_TOKEN). No pages, no
 * accounts, no open port.
 */
import { enableAgentMode } from "./agent-mode";
import { log } from "./log";

enableAgentMode();

const { KontamaServer } = await import("./kontama-server");
const { startAgentHome } = await import("./agent-home");

log.info("agent", "Welcome to the Kontama agent!");
const server = new KontamaServer();
await server.serve();
await server.listening;
startAgentHome(server, server.packageJSON.version ?? "");

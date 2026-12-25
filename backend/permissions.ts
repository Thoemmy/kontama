/**
 * Roles and what each may do. Every socket event has the lowest role that
 * may send it; the gate in kontama-server.ts checks it before any handler
 * runs, for events sent to this host and for those it passes on to other
 * hosts (the "agent" event carries the real event name).
 *
 * - viewer: sees everything a page shows, changes nothing, no shells
 * - editor: also deploys and edits stacks, images, volumes, networks,
 *   opens container shells
 * - admin: also users, settings, hosts, registries, Git repositories,
 *   trust rules, jobs, the host console, the audit and server logs
 *
 * An event that is not listed here needs admin, so a new event is never
 * open to more users than intended. Remote hosts are reached with the
 * account stored for them, so the check for the real user happens here.
 */
import { log } from "./log";

export const ROLES = [ "viewer", "editor", "admin" ] as const;
export type Role = typeof ROLES[number];

const LEVEL: Record<Role, number> = {
    viewer: 0,
    editor: 1,
    admin: 2,
};

/** Events anyone may send, also before signing in */
export const PUBLIC_EVENTS = new Set([ "setup", "login", "loginByCookie", "loginByToken", "logout", "oidcInfo", "agentBridgeLogin" ]);

const VIEWER_EVENTS = [
    // Own account
    "changePassword", "disconnectOtherSocketClients", "renewToken", "composerize",
    // Templates
    "templateList", "templateDetail", "templateBuild", "templateCatalogs",
    // Dashboard and details
    "hostOverview", "containerHealth", "activityList", "activityPage", "imageUpdates", "stackDetails",
    "stackLastChange", "objectLastChange", "objectHistory",
    // Stacks
    "getStack", "requestStackList", "serviceStatusList", "dockerStats", "getDockerNetworkList", "composeHintsHidden", "imageUsers", "stackFiles",
    "containerList", "containerLogs", "leaveContainerLogs", "enforcementStatus", "gitRepoList", "gitStackStatus", "gitStackDiff",
    // Images, scans, signatures
    "imageList", "imageDetails", "findVersionTags", "scanStatus", "imageScan", "updateCompare", "securityOverview",
    "imagePackages", "searchPackages", "sbomTicket", "stackScans", "signatureStatus",
    // Jobs, networks, registries (no secrets in the list)
    "listJobs", "imagePins", "networkList", "registryList",
    // Volumes and backups
    "volumeList", "stackVolumes", "volumeBackups", "backupOverview", "volumeDetail", "volumeFiles",
    // Following a stack's or container's output
    "terminalJoin", "leaveCombinedTerminal", "checkMainTerminal",
];

const EDITOR_EVENTS = [
    // Stacks
    "deployStack", "saveStack", "deleteStack", "startStack", "stopStack", "restartStack", "updateStack", "downStack",
    "startService", "stopService", "restartService", "setComposeHintHidden", "deleteStackPath",
    // Containers without a stack
    "startContainer", "stopContainer", "restartContainer", "removeContainer",
    // Git-linked stacks
    "gitRefresh", "gitScanRepo", "gitImportStacks", "gitLinkStack", "gitUnlinkStack", "gitSetAutoDeploy", "gitSyncStack",
    // Images
    "removeImage", "pullImage", "pruneImages", "checkImageUpdates", "scanImages", "compareUpdate", "checkSignatures", "setImagePin",
    // Networks
    "createNetwork", "removeNetwork", "pruneNetworks",
    // Volumes, their files and backups
    "createVolume", "removeVolume", "removeVolumes", "backupVolume", "restoreVolume", "volumeBackupDownload", "volumeBackupUpload",
    "deleteVolumeBackup", "testBackupRestore", "volumeFileRead", "volumeFileWrite", "volumeMakeFolder", "volumeRenamePath",
    "volumeDeletePath", "volumeFileDownload", "volumeFileUpload",
    // Container shells
    "interactiveTerminal", "terminalInput", "terminalResize",
];

const ADMIN_EVENTS = [
    // Users
    "userList", "addUser", "updateUser", "resetUserPassword", "deleteUser",
    // Single sign-on
    "getOidcSettings", "setOidcSettings", "testOidcProvider",
    // Settings and logs
    "getSettings", "setSetting", "setSettings", "auditPage", "serverLogPage",
    // Hosts
    "addAgent", "removeAgent", "updateAgent", "agentJoinToken", "agentSelfUpdate", "agentRotateKey",
    // Templates catalogs
    "addTemplateCatalog", "removeTemplateCatalog", "selectTemplateCatalog",
    // Security settings
    "setEnforcementSetting", "setScanSetting", "setSignatureSetting", "saveSignatureRule", "deleteSignatureRule",
    "registryLogin", "registryLogout", "registryTest",
    // Git repositories (their credentials)
    "gitAddRepo", "gitUpdateRepo", "gitRemoveRepo",
    // Jobs
    "saveJob", "deleteJob", "setJobEnabled", "runJob",
    // The host's own shell
    "mainTerminal",
    // Not an event: any action sent with { force: true }, i.e. "Deploy
    // anyway" past enforcement
    "deployAnyway",
];

const REQUIRED = new Map<string, Role>([
    ...VIEWER_EVENTS.map(event => [ event, "viewer" ] as [ string, Role ]),
    ...EDITOR_EVENTS.map(event => [ event, "editor" ] as [ string, Role ]),
    ...ADMIN_EVENTS.map(event => [ event, "admin" ] as [ string, Role ]),
]);

/**
 * Whether a value is a role
 * @param value Value
 * @returns Is a role
 */
export function isRole(value: unknown): value is Role {
    return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

/**
 * The lowest role that may send an event
 * @param event Event name
 * @returns Role; admin for events not listed
 */
export function requiredRole(event: string): Role {
    return REQUIRED.get(event) ?? "admin";
}

/**
 * Whether a role is at least another
 * @param role The user's role
 * @param needed Role needed
 * @returns Allowed
 */
export function roleAtLeast(role: unknown, needed: Role): boolean {
    return isRole(role) && LEVEL[role] >= LEVEL[needed];
}

/**
 * Whether a role may send an event
 * @param role The user's role
 * @param event Event name
 * @returns Allowed
 */
export function mayCall(role: unknown, event: string): boolean {
    return PUBLIC_EVENTS.has(event) || roleAtLeast(role, requiredRole(event));
}

let warned = false;

/**
 * Log events that handlers listen to but this file doesn't list (they need
 * admin until they are added), once per start
 * @param events Event names
 */
export function warnUnlisted(events: Iterable<string>) {
    if (warned) {
        return;
    }
    warned = true;
    const missing = [ ...events ].filter(event => !PUBLIC_EVENTS.has(event) && !REQUIRED.has(event) && ![ "agent", "disconnect", "error" ].includes(event));
    if (missing.length > 0) {
        log.warn("permissions", "Events without a role (admin only): " + missing.join(", "));
    }
}

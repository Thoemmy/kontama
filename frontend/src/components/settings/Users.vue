<template>
    <div class="users-page">
        <SettingsCard :title="$t('users')" :description="$t('usersDesc')" flush>
            <template #actions>
                <DkButton id="user-add" size="sm" variant="primary" icon="plus" @click="openAdd">{{ $t("userAdd") }}</DkButton>
            </template>
            <DkSkeleton v-if="!loaded" :rows="3" />
            <DkErrorState v-else-if="error" :message="error" retry @retry="load" />
            <div v-else class="users__table" role="table" :aria-label="$t('users')">
                <div class="users__row users__row--head" role="row">
                    <span role="columnheader">{{ $t("Username") }}</span>
                    <span role="columnheader">{{ $t("role") }}</span>
                    <span role="columnheader">{{ $t("userActive") }}</span>
                    <span role="columnheader">{{ $t("userLastLogin") }}</span>
                    <span role="columnheader"><span class="visually-hidden">{{ $t("actions") }}</span></span>
                </div>
                <div v-for="user in users" :key="user.id" class="users__row user-row" role="row" :data-user="user.username" :class="{ 'users__row--off': !user.active }">
                    <span class="users__name" role="cell">
                        <span class="users__username">{{ user.username }}</span>
                        <span v-if="user.id === selfId" class="users__tag">{{ $t("userYou") }}</span>
                        <span v-if="user.source === 'oidc'" class="users__tag users__tag--sso" :title="user.email ? $t('userSsoOf', [ user.email ]) : $t('userSso')">SSO</span>
                    </span>
                    <span role="cell">
                        <select
                            class="form-select form-select-sm users__role user-role"
                            :value="user.role"
                            :disabled="lockReason(user) !== '' || busy"
                            :aria-label="$t('userRoleOf', [ user.username ])"
                            :title="lockReason(user)"
                            @change="update(user, { role: ($event.target as HTMLSelectElement).value })"
                        >
                            <option v-for="role in ROLES" :key="role" :value="role">{{ $t(`role_${role}`) }}</option>
                        </select>
                    </span>
                    <span role="cell">
                        <span :id="`user-active-${user.id}`" class="visually-hidden">{{ $t("userActiveOf", [ user.username ]) }}</span>
                        <DkSwitch
                            class="user-active"
                            :model-value="user.active"
                            :disabled="lockReason(user) !== '' || busy"
                            :title="lockReason(user)"
                            :labelledby="`user-active-${user.id}`"
                            @update:model-value="update(user, { active: $event })"
                        />
                    </span>
                    <span class="users__muted" role="cell" :title="user.lastLogin ? new Date(user.lastLogin).toLocaleString() : ''">{{ user.lastLogin ? ago(user.lastLogin) : $t("userNever") }}</span>
                    <span class="users__actions" role="cell">
                        <DkButton v-if="user.source !== 'oidc'" size="sm" variant="outline-neutral" icon="key" class="user-password" :title="$t('userSetPassword')" :aria-label="$t('userSetPasswordOf', [ user.username ])" @click="openPassword(user)" />
                        <DkButton v-if="user.id !== selfId" size="sm" variant="outline-danger" icon="trash" class="user-delete" :disabled="lockReason(user) !== ''" :title="lockReason(user) || $t('userRemove')" :aria-label="$t('userRemoveOf', [ user.username ])" @click="removeTarget = user" />
                    </span>
                    <span v-if="user.id !== selfId && lockReason(user)" class="users__lock" role="cell">{{ lockReason(user) }}</span>
                </div>
            </div>
        </SettingsCard>

        <SettingsCard :title="$t('roles')" flush>
            <dl class="users__roles">
                <template v-for="role in ROLES" :key="role">
                    <dt>{{ $t(`role_${role}`) }}</dt>
                    <dd>{{ $t(`roleDesc_${role}`) }}</dd>
                </template>
            </dl>
        </SettingsCard>

        <!-- Add a user -->
        <DkModal v-model="addOpen" :title="$t('userAdd')" :busy="busy" :ok-title="$t('userAdd')" keep-open-on-ok :cancel-title="$t('cancel')" @ok="add">
            <form class="users__form" @submit.prevent="add">
                <div>
                    <label for="user-new-name" class="form-label">{{ $t("Username") }}</label>
                    <input id="user-new-name" v-model="form.username" type="text" class="form-control" required autocomplete="off" spellcheck="false" maxlength="64" aria-describedby="user-new-name-hint">
                    <p id="user-new-name-hint" class="users__hint">{{ $t("userNameHint") }}</p>
                </div>
                <div>
                    <label for="user-new-password" class="form-label">{{ $t("Password") }}</label>
                    <input id="user-new-password" v-model="form.password" type="password" class="form-control" required autocomplete="new-password">
                </div>
                <div>
                    <label for="user-new-role" class="form-label">{{ $t("role") }}</label>
                    <select id="user-new-role" v-model="form.role" class="form-select" aria-describedby="user-new-role-hint">
                        <option v-for="role in ROLES" :key="role" :value="role">{{ $t(`role_${role}`) }}</option>
                    </select>
                    <p id="user-new-role-hint" class="users__hint">{{ $t(`roleDesc_${form.role}`) }}</p>
                </div>
                <p v-if="formError" class="users__error" role="alert">{{ formError }}</p>
                <button type="submit" hidden />
            </form>
        </DkModal>

        <!-- New password for a user -->
        <DkModal :model-value="passwordTarget !== null" :title="$t('userSetPasswordOf', [ passwordTarget?.username ?? '' ])" :busy="busy" :ok-title="$t('userSetPassword')" keep-open-on-ok :cancel-title="$t('cancel')" @ok="setPassword" @update:model-value="!$event && (passwordTarget = null)">
            <form class="users__form" @submit.prevent="setPassword">
                <div>
                    <label for="user-set-password" class="form-label">{{ $t("New Password") }}</label>
                    <input id="user-set-password" v-model="newPassword" type="password" class="form-control" required autocomplete="new-password" aria-describedby="user-set-password-hint">
                    <p id="user-set-password-hint" class="users__hint">{{ $t("userSetPasswordHint") }}</p>
                </div>
                <p v-if="formError" class="users__error" role="alert">{{ formError }}</p>
                <button type="submit" hidden />
            </form>
        </DkModal>

        <!-- Remove a user -->
        <DkDangerDialog :model-value="removeTarget !== null" :title="$t('userRemove')" :ok-title="$t('userRemove')" :impact="[ $t('userRemoveConfirm', [ removeTarget?.username ?? '' ]) ]" @ok="remove($event)" @update:model-value="!$event && (removeTarget = null)" />
    </div>
</template>

<script setup lang="ts">
/**
 * Settings → Users (admins): the local accounts with their role and whether
 * they may sign in, adding accounts, setting a new password, removing.
 * The server keeps at least one active admin with a password and refuses
 * changes to your own role, active state or account.
 */
import DkSkeleton from "../ui/DkSkeleton.vue";
import DkErrorState from "../ui/DkErrorState.vue";
import { getCurrentInstance, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import SettingsCard from "./SettingsCard.vue";
import DkButton from "../ui/DkButton.vue";
import DkModal from "../ui/DkModal.vue";
import DkDangerDialog from "../ui/DkDangerDialog.vue";
import { reasonArgs } from "../ui/dangerReason";
import DkSwitch from "../ui/DkSwitch.vue";

type Role = "viewer" | "editor" | "admin";

interface UserInfo {
    id: number;
    username: string;
    role: Role;
    active: boolean;
    source: "local" | "oidc";
    email: string;
    createdDate: string | null;
    lastLogin: string | null;
}

const ROLES: Role[] = [ "viewer", "editor", "admin" ];

const { t } = useI18n();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const root = getCurrentInstance()?.proxy?.$root as any;

const users = ref<UserInfo[]>([]);
const selfId = ref<number | null>(null);
const loaded = ref(false);
const error = ref("");
const busy = ref(false);

const addOpen = ref(false);
const form = reactive({
    username: "",
    password: "",
    role: "editor" as Role,
});
const formError = ref("");
const passwordTarget = ref<UserInfo | null>(null);
const newPassword = ref("");
const removeTarget = ref<UserInfo | null>(null);

/**
 * Socket call as a promise
 * @param event Event
 * @param args Arguments
 * @returns Answer
 */
function call(event: string, ...args: unknown[]): Promise<{ ok: boolean; msg?: string; [key: string]: unknown }> {
    return new Promise(resolve => root.getSocket().emit(event, ...args, resolve));
}

/**
 * An answer's message in the app's language
 * @param res Answer
 * @returns Text
 */
function message(res: { msg?: string; msgi18n?: unknown }): string {
    return res.msgi18n ? t(String(res.msg)) : String(res.msg ?? "");
}

/** Load the accounts */
async function load() {
    const res = await call("userList");
    loaded.value = true;
    if (!res.ok) {
        error.value = message(res);
        return;
    }
    error.value = "";
    users.value = res.users as UserInfo[];
    selfId.value = res.selfId as number;
}

/**
 * Why an account's role and active state can't be changed (the server refuses it too)
 * @param user User
 * @returns Reason, "" when they can
 */
function lockReason(user: UserInfo): string {
    if (user.id === selfId.value) {
        return t("userNotSelf");
    }
    const localAdmins = users.value.filter(u => u.role === "admin" && u.active && u.source === "local");
    return localAdmins.length === 1 && localAdmins[0].id === user.id ? t("userLastLocalAdmin") : "";
}

/**
 * How long ago, in words
 * @param time ISO time
 * @returns Text
 */
function ago(time: string): string {
    const minutes = Math.max(0, Math.round((Date.now() - new Date(time).getTime()) / 60000));
    if (minutes < 1) {
        return t("justNow");
    }
    if (minutes < 60) {
        return t("timeAgo", [ t("unitMinutes", [ minutes ]) ]);
    }
    const hours = Math.round(minutes / 60);
    if (hours < 48) {
        return t("timeAgo", [ t("unitHours", [ hours ]) ]);
    }
    return t("timeAgo", [ t("unitDays", [ Math.round(hours / 24) ]) ]);
}

/**
 * Change a user's role or active state
 * @param user User
 * @param changes role and/or active
 */
async function update(user: UserInfo, changes: { role?: string; active?: boolean }) {
    busy.value = true;
    const res = await call("updateUser", user.id, changes);
    busy.value = false;
    if (!res.ok) {
        root.toastRes(res);
    }
    await load();
}

function openAdd() {
    form.username = "";
    form.password = "";
    form.role = "editor";
    formError.value = "";
    addOpen.value = true;
}

/** Add the account in the dialog */
async function add() {
    busy.value = true;
    const res = await call("addUser", { ...form });
    busy.value = false;
    if (!res.ok) {
        formError.value = message(res);
        return;
    }
    addOpen.value = false;
    root.toastRes(res);
    await load();
}

/**
 * Open the new-password dialog
 * @param user User
 */
function openPassword(user: UserInfo) {
    newPassword.value = "";
    formError.value = "";
    passwordTarget.value = user;
}

/** Set the password in the dialog */
async function setPassword() {
    if (!passwordTarget.value) {
        return;
    }
    busy.value = true;
    const res = await call("resetUserPassword", passwordTarget.value.id, newPassword.value);
    busy.value = false;
    if (!res.ok) {
        formError.value = message(res);
        return;
    }
    passwordTarget.value = null;
    root.toastRes(res);
}

/**
 * Remove the account asked about
 * @param reason Optional reason for the audit log
 */
async function remove(reason?: string) {
    const user = removeTarget.value;
    removeTarget.value = null;
    if (!user) {
        return;
    }
    const res = await call("deleteUser", user.id, ...reasonArgs(reason));
    root.toastRes(res);
    await load();
}

onMounted(load);
</script>

<style scoped lang="scss">
.users__empty {
    margin: 0;
    padding: var(--dk-space-4);
    color: var(--dk-color-text-muted);
}

.users__row {
    display: grid;
    grid-template-columns: minmax(10rem, 1.4fr) 9rem 5rem minmax(7rem, 1fr) 6rem;
    align-items: center;
    gap: var(--dk-space-3);
    padding: var(--dk-space-2) var(--dk-space-4);
    border-top: 1px solid var(--dk-color-border);
    font-size: var(--dk-font-size-sm);
}

.users__row--head {
    border-top: 0;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
    font-weight: 600;
}

.users__row--off .users__username {
    color: var(--dk-color-text-muted);
    text-decoration: line-through;
}

.users__name {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--dk-space-2);
    min-width: 0;
}

.users__username {
    color: var(--dk-color-text-strong);
    font-weight: 600;
    word-break: break-all;
}

.users__tag {
    padding: 0 var(--dk-space-2);
    border-radius: 999px;
    background: var(--dk-color-surface-sunken);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
}

.users__tag--sso {
    color: var(--dk-color-status-active);
}

.users__muted {
    color: var(--dk-color-text-muted);
}

.users__lock {
    grid-column: 1 / -1;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
}

.users__actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--dk-space-1);
}

.users__roles {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: var(--dk-space-2) var(--dk-space-4);
    margin: 0;
    padding: var(--dk-space-3) var(--dk-space-4);
    font-size: var(--dk-font-size-sm);

    dt {
        color: var(--dk-color-text-strong);
        font-weight: 600;
    }

    dd {
        margin: 0;
        color: var(--dk-color-text-muted);
    }
}

.users__form {
    display: flex;
    flex-direction: column;
    gap: var(--dk-space-3);
}

.users__hint {
    margin: var(--dk-space-1) 0 0;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-xs);
}

.users__error {
    margin: 0;
    color: var(--dk-color-status-exited);
    font-size: var(--dk-font-size-sm);
}

@media (max-width: 767.98px) {
    .users__row--head {
        display: none;
    }

    .users__row {
        grid-template-columns: 1fr auto;
        gap: var(--dk-space-2);
    }

    .users__name {
        grid-column: 1 / -1;
    }

    .users__muted {
        grid-column: 1 / -1;
    }
}
</style>

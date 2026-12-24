<template>
    <div class="login">
        <div class="login__card">
            <form @submit.prevent="submit">
                <div class="login__brand">
                    <KontamaLogo :size="40" class="login__logo" />
                    <h1 class="login__name">Kontama</h1>
                </div>
                <p class="login__host">{{ $t("signInTo", [ host ]) }}</p>

                <div v-if="ssoError" id="sso-error" class="alert alert-danger mb-3" role="alert">
                    {{ $t(ssoError) }}
                </div>

                <template v-if="sso.enabled">
                    <a id="sso-login" class="w-100 btn btn-primary sso-button" :href="`/api/oidc/login?remember=${$root.remember ? 1 : 0}`">
                        <font-awesome-icon icon="right-to-bracket" aria-hidden="true" />
                        {{ sso.label || $t("ssoSignIn") }}
                    </a>
                    <button v-if="!showLocal" id="show-local-login" type="button" class="login__local-toggle" :aria-expanded="false" @click="showLocal = true">
                        {{ $t("ssoOr") }}
                        <font-awesome-icon icon="chevron-down" aria-hidden="true" />
                    </button>
                    <div v-else class="sso-or" aria-hidden="true"><span>{{ $t("ssoOr") }}</span></div>
                </template>

                <template v-if="!sso.enabled || showLocal">
                    <div class="form-floating">
                        <input id="floatingInput" v-model="username" type="text" class="form-control" placeholder="Username" autocomplete="username" required>
                        <label for="floatingInput">{{ $t("Username") }}</label>
                    </div>

                    <div class="form-floating mt-3">
                        <input id="floatingPassword" v-model="password" type="password" class="form-control" placeholder="Password" autocomplete="current-password" required>
                        <label for="floatingPassword">{{ $t("Password") }}</label>
                    </div>
                </template>

                <div class="form-check login__remember">
                    <input id="remember" v-model="$root.remember" type="checkbox" value="remember-me" class="form-check-input">
                    <label class="form-check-label" for="remember">
                        {{ $t("Remember me") }}
                    </label>
                </div>

                <button v-if="!sso.enabled || showLocal" class="w-100 btn" :class="sso.enabled ? 'btn-outline-primary' : 'btn-primary'" type="submit" :disabled="processing">
                    {{ $t("Login") }}
                </button>

                <div v-if="res && !res.ok" class="alert alert-danger mt-3" role="alert">
                    {{ $t(res.msg) }}
                </div>
            </form>
        </div>
    </div>
</template>

<script>
import KontamaLogo from "./ui/KontamaLogo.vue";
const SSO_ERRORS = [ "ssoNotConfigured", "ssoProviderError", "ssoDenied", "ssoExpired", "ssoFailed", "ssoAccountOff", "ssoDomainNotAllowed", "ssoEmailNotVerified" ];

export default {
    components: {
        KontamaLogo,
    },
    data() {
        return {
            processing: false,
            username: "",
            password: "",
            res: null,
            // Single sign-on: on, and the button's text
            sso: { enabled: false,
                label: "" },
            ssoError: "",
            // With single sign-on on, the local form opens on request
            showLocal: false,
        };
    },

    computed: {
        /** Which instance this is: the configured hostname, else the address in the browser */
        host() {
            return this.$root.info?.primaryHostname || location.host;
        },
    },

    mounted() {
        document.title += " - Login";
        // Back from a failed single sign-on
        const params = new URLSearchParams(window.location.search);
        const error = params.get("sso_error");
        if (error) {
            this.ssoError = SSO_ERRORS.includes(error) ? error : "ssoFailed";
            params.delete("sso_error");
            const rest = params.toString();
            history.replaceState(history.state, "", window.location.pathname + (rest ? `?${rest}` : ""));
        }
        this.$root.getSocket().emit("oidcInfo", (res) => {
            if (res?.ok) {
                this.sso = { enabled: res.enabled,
                    label: res.label };
            }
        });
    },

    unmounted() {
        document.title = document.title.replace(" - Login", "");
    },

    methods: {
        /**
         * Submit the user details and attempt to log in
         * @returns {void}
         */
        submit() {
            this.processing = true;

            this.$root.login(this.username, this.password, (res) => {
                this.processing = false;
                this.res = res;
            });
        },

    },
};
</script>

<style lang="scss" scoped>
.login__logo {
    color: var(--dk-color-text-strong);
}

.login {
    display: flex;
    justify-content: center;
    padding: 12vh var(--dk-space-4) var(--dk-space-10);
}

.login__card {
    width: 100%;
    max-width: 380px;
    padding: var(--dk-space-8);
    border: 1px solid var(--dk-color-border);
    border-radius: var(--dk-radius-lg);
    background-color: var(--dk-color-surface);
    text-align: center;
}

.login__brand {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--dk-space-3);
}

.login__name {
    margin: 0;
    color: var(--dk-color-text-strong);
    font-size: var(--dk-font-size-xl);
    font-weight: 600;
}

.login__host {
    margin: var(--dk-space-2) 0 var(--dk-space-6);
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-md);
    overflow-wrap: anywhere;
}

.login__remember {
    display: flex;
    justify-content: center;
    gap: var(--dk-space-2);
    margin: var(--dk-space-4) 0;
    padding-left: 0;

    .form-check-input {
        float: none;
        margin-left: 0;
    }
}

.login__local-toggle {
    display: inline-flex;
    align-items: center;
    gap: var(--dk-space-2);
    margin-top: var(--dk-space-4);
    padding: 0;
    border: 0;
    background: none;
    color: var(--dk-color-action-text);
    font-size: var(--dk-font-size-md);

    &:hover {
        text-decoration: underline;
    }
}

.form-floating {
    > label {
        padding-left: 1.3rem;
    }

    > .form-control {
        padding-left: 1.3rem;
    }
}

.sso-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--dk-space-2);
}

.sso-or {
    display: flex;
    align-items: center;
    gap: var(--dk-space-3);
    margin: var(--dk-space-4) 0;
    color: var(--dk-color-text-muted);
    font-size: 0.875rem;

    &::before,
    &::after {
        content: "";
        flex: 1;
        border-top: 1px solid var(--dk-color-border);
    }
}
</style>

import { defineComponent } from "vue";

export default defineComponent({
    data() {
        const systemQuery = window.matchMedia("(prefers-color-scheme: dark)");
        return {
            systemQuery,
            system: systemQuery.matches ? "dark" : "light",
            userTheme: localStorage.theme,
            statusPageTheme: "light",
            forceStatusPageTheme: false,
            path: "",
        };
    },

    computed: {
        theme() {
            if (this.userTheme === "auto") {
                return this.system;
            }
            return this.userTheme;
        },

        isDark() {
            return this.theme === "dark";
        }
    },

    watch: {
        "$route.fullPath"(path) {
            this.path = path;
        },

        userTheme(to, from) {
            localStorage.theme = to;
        },

        styleElapsedTime(to, from) {
            localStorage.styleElapsedTime = to;
        },

        theme(to, from) {
            document.body.classList.remove(from);
            document.body.classList.add(this.theme);
            this.updateThemeColorMeta();
        },

        userHeartbeatBar(to, from) {
            localStorage.heartbeatBarTheme = to;
        },

        heartbeatBarTheme(to, from) {
            document.body.classList.remove(from);
            document.body.classList.add(this.heartbeatBarTheme);
        }
    },

    mounted() {
        // Default: follow the operating system
        if (! this.userTheme) {
            this.userTheme = "auto";
        }

        document.body.classList.add(this.theme);
        this.updateThemeColorMeta();

        // "Auto" follows the system setting live
        this.systemQuery.addEventListener("change", this.onSystemThemeChange);
    },

    unmounted() {
        this.systemQuery.removeEventListener("change", this.onSystemThemeChange);
    },

    methods: {
        /**
         * Track the system colour scheme
         * @param event Media query change
         * @returns {void}
         */
        onSystemThemeChange(event: MediaQueryListEvent) {
            this.system = event.matches ? "dark" : "light";
        },

        /**
         * Update the theme color meta tag
         * @returns {void}
         */
        updateThemeColorMeta() {
            // The colour comes from the `--dk-theme-color` design token (styles/tokens.scss)
            const tokenColor = getComputedStyle(document.body).getPropertyValue("--dk-theme-color").trim();
            const fallback = (this.theme === "dark") ? "#08101c" : "#eef2f7";
            document.querySelector("#theme-color").setAttribute("content", tokenColor || fallback);
        }
    }
});


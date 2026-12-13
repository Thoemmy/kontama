<template>
    <SettingsCard title="Kontama">
        <div class="about">
            <KontamaLogo class="about__logo" :size="72" />
            <div class="about__text">
                <i18n-t keypath="basedOnDockge" tag="p" class="about__credit">
                    <a href="https://github.com/louislam/dockge" target="_blank" rel="noopener">Dockge</a>
                </i18n-t>
                <a class="update-link" href="https://github.com/Thoemmy/kontama/releases" target="_blank" rel="noopener">{{ $t("Check Update On GitHub") }}</a>
            </div>
        </div>
        <SettingsRow :label="$t('Version')">
            <span class="about__value">{{ $root && $root?.info.version }}</span>
        </SettingsRow>
        <SettingsRow :label="$t('Frontend Version')">
            <span class="about__value frontend-version">{{ $root?.frontendVersion }}</span>
        </SettingsRow>
        <div v-if="!$root?.isFrontendBackendVersionMatched" class="alert alert-warning my-3" role="alert">
            ⚠️ {{ $t("Frontend Version do not match backend version!") }}
        </div>
    </SettingsCard>
</template>

<script setup lang="ts">
/** Settings → About: versions and where Kontama comes from */
import KontamaLogo from "../ui/KontamaLogo.vue";
import SettingsCard from "./SettingsCard.vue";
import SettingsRow from "./SettingsRow.vue";
</script>

<style scoped lang="scss">
.about__logo {
    color: var(--dk-color-text-strong);
}

.about {
    display: flex;
    align-items: center;
    gap: var(--dk-space-4);
    padding: var(--dk-space-4) 0;
    border-bottom: 1px solid var(--dk-color-border);
}

.about__text {
    display: flex;
    flex-direction: column;
    gap: var(--dk-space-1);
}

.about__credit {
    margin: 0;
    color: var(--dk-color-text-muted);
    font-size: var(--dk-font-size-sm);
}

.update-link {
    font-size: var(--dk-font-size-sm);
}

.about__value {
    font-family: var(--dk-font-mono);
    font-size: var(--dk-font-size-sm);
}
</style>

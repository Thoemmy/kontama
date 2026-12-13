<template>
    <div class="stats-container">
        <div class="stats-title">
            {{ stat.Name }}
        </div>
        <div class="d-flex justify-content-between stats gap-2 mt-1">
            <div class="stat">
                <div class="stat-label">
                    {{ $t('CPU') }}
                </div>
                <div>
                    {{ stat.CPUPerc }}
                </div>
            </div>
            <div class="stat">
                <div class="stat-label">
                    {{ $t('memory') }}
                </div>
                <div>
                    {{ dockerSizes(stat.MemUsage) }} ({{ stat.MemPerc }})
                </div>
            </div>
            <div class="stat">
                <div class="stat-label">
                    {{ $t('networkIO') }}
                </div>
                <div>
                    {{ dockerSizes(stat.NetIO) }}
                </div>
            </div>
            <div class="stat">
                <div class="stat-label">
                    {{ $t('blockIO') }}
                </div>
                <div>
                    {{ dockerSizes(stat.BlockIO) }}
                </div>
            </div>
        </div>
    </div>
</template>

<script>
import { dockerSizes } from "./hostData";

export default {
    props: {
        stat: {
            type: Object,
            required: true
        }
    },
    methods: {
        dockerSizes,
    },
};
</script>

<style lang="scss" scoped>
.stats-container {
    container-type: inline-size;

    .stats {
        container-type: inline-size;

        .stat {
            display: flex;
            flex-direction: column;
            gap: 4px;
        }

        @container (width < 420px) {
            flex-direction: column;

            .stat {
                flex-direction: row;
            }

            .stat-label::after {
                content: ':'
            }
        }
    }
}

.stats {
    font-size: 0.8rem;
    color: var(--dk-color-text-subtle);
}

.stat-label {
    font-weight: bold;
}

.stats-title {
    font-size: 0.9rem;
    color: var(--bs-heading-color);
}
</style>

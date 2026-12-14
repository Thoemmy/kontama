<template>
    <svg class="kontama-logo" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 718 718" :width="size" :height="size" aria-hidden="true" focusable="false">
        <defs>
            <mask :id="maskId">
                <rect x="0" y="0" width="718" height="718" fill="white" />
                <rect x="22" y="22" width="674" height="674" rx="142" ry="142" fill="black" />
            </mask>
            <clipPath :id="clipId">
                <rect x="22" y="22" width="674" height="674" rx="142" ry="142" />
            </clipPath>
        </defs>

        <rect x="0" y="0" width="718" height="718" rx="164" ry="164" fill="currentColor" :mask="`url(#${maskId})`" />

        <g :clip-path="`url(#${clipId})`" transform="translate(22, 22)" fill="currentColor">
            <path fill-rule="evenodd" d="M 164 422 L 193 428 L 285 415 L 285 556 L 164 556 Z M 416 139 L 558 139 L 392 338 L 574 556 L 431 556 L 311 410 L 371 400 L 371 265 L 332 242 Z" />
            <rect x="200" y="0" width="11" height="82" />
            <rect x="243" y="0" width="11" height="82" />
            <polygon points="200,80 253,80 263,101 246,150 207,150 190,101" />
            <path d="M 218 148 L 234 148 L 234 163 C 234 170, 214 173, 214 186 C 214 196, 222 201, 229 201 C 237 201, 242 195, 243 185 L 255 180 C 256 202, 244 214, 227 214 C 209 214, 199 202, 199 186 C 199 169, 218 164, 218 153 Z" />
            <circle cx="227" cy="203" r="13" />
            <polygon points="222,199 228,205 112,276 100,274" />
            <polygon points="223,202 230,206 192,262 180,260" />
            <polygon points="224,206 231,202 271,268 259,266" />
            <polygon points="226,205 232,199 355,275 343,276" />
            <path fill-rule="evenodd" d="M 100 274 L 180 256 L 355 275 L 355 386 L 180 406 L 100 389 Z M 114 284 L 139 279 L 139 382 L 114 378 Z M 150 278 L 168 274 L 168 387 L 150 384 Z M 191 275 L 206 277 L 206 385 L 191 387 Z M 216 278 L 236 280 L 236 381 L 216 383 Z M 246 281 L 266 283 L 266 378 L 246 380 Z M 276 284 L 297 286 L 297 374 L 276 376 Z M 306 287 L 326 289 L 326 371 L 306 373 Z M 336 290 L 345 291 L 345 369 L 336 370 Z" />
        </g>
    </svg>
</template>

<script setup lang="ts">
/**
 * The Kontama mark in one colour: it takes the text colour (currentColor),
 * so it fits light and dark mode. The coloured icon.svg stays for the
 * favicon and app icons.
 */
import { useId } from "vue";

withDefaults(defineProps<{
    size?: number | string;
}>(), {
    size: 28,
});

// Each logo on the page needs its own mask and clip ids
const id = useId();
const maskId = `kontama-logo-mask-${id}`;
const clipId = `kontama-logo-clip-${id}`;
</script>

<style scoped>
.kontama-logo {
    flex: none;
    display: block;
}
</style>

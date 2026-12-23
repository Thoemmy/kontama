# Translations

Kontama ships English (`en.json`, the source of every text) and German (`de.json`). Only complete translations are offered, so a language never shows half in English.

## How to add a language

1. Copy `en.json` to a file named after the language code, for example `fr.json`.
2. Translate every value; keep the keys and the `{0}`-style placeholders as they are.
3. Add the language to `languageList` in `frontend/src/i18n.ts`, for example `"fr": "Français"`.
4. Make a pull request. Please open a discussion first, and plan to keep the language complete: new texts are added to `en.json` and `de.json` with every feature.

## Changing a text

Add or change the key in `en.json` and in `de.json` (and in any other language file there is) in the same pull request. `npm run check:rules` finds missing keys and placeholders that differ.

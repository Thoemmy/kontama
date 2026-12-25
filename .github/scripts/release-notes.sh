#!/usr/bin/env bash
# Prints the text of a GitHub release: the version's section of CHANGELOG.md.
# Fails when there is none, so nothing is released without notes.
#
#   release-notes.sh <version, e.g. 1.6.0 or 1.6.0-beta.1> [changelog]
#
# A pre-release uses its own section if it has one, else the section of the
# version it leads to. A stable release needs a date in its heading: one that
# still says "Unreleased" was not finished.
set -euo pipefail

VERSION="$1"
FILE="${2:-CHANGELOG.md}"
STABLE="${VERSION%%-*}"

if [ ! -f "$FILE" ]; then
    echo "$FILE is missing" >&2
    exit 1
fi

# Lines between the version's heading and the next one, or the links at the end
section() {
    awk -v heading="## [$1]" '
        index($0, "## ") == 1 || /^\[[^]]+\]: / { found = (index($0, heading) == 1); next }
        found { print }
    ' "$FILE" | sed -e '/./,$!d'
}

NOTES=$(section "$VERSION")
if [ -z "$NOTES" ] && [ "$VERSION" != "$STABLE" ]; then
    NOTES=$(section "$STABLE")
fi
if [ -z "$NOTES" ]; then
    echo "$FILE has no section for $VERSION: add \"## [$STABLE] - $(date +%Y-%m-%d)\" with what changed" >&2
    exit 1
fi

if [ "$VERSION" = "$STABLE" ]; then
    if ! grep -F "## [$VERSION]" "$FILE" | grep -Eq ' - [0-9]{4}-[0-9]{2}-[0-9]{2}$'; then
        echo "The section for $VERSION in $FILE has no release date: \"## [$VERSION] - $(date +%Y-%m-%d)\"" >&2
        exit 1
    fi
else
    printf '> **This is a pre-release**, for trying %s before the stable release. Install it with the image tag `%s` or `beta`, and please report problems as an [issue](https://github.com/Thoemmy/kontama/issues/new/choose). For production, stay on the latest stable release.\n\n' "$STABLE" "$VERSION"
fi
printf '%s\n' "$NOTES"

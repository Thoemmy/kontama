#!/usr/bin/env bash
# Scans an image with Trivy, writes a summary to the job summary and fails
# when a CRITICAL vulnerability has a fixed version: a rebuild or a
# dependency update can close it, so it must not ship. Findings without a
# fix are listed but don't fail the job.
#
#   trivy-gate.sh <image ref> [platform]
#
# Environment:
#   TRIVY_IMAGE     the Trivy image to run, pinned by digest (required)
#   ALLOW_CRITICAL  "true" lists fixable critical findings as a warning instead
#                   of failing (only offered on manual release runs)
set -euo pipefail

REF="$1"
PLATFORM="${2:-}"
: "${TRIVY_IMAGE:?TRIVY_IMAGE must name the Trivy image}"

WORK="${RUNNER_TEMP:-/tmp}"
NAME="trivy-$(printf '%s %s' "$REF" "$PLATFORM" | tr -c 'A-Za-z0-9' '-' | tail -c 80).json"
mkdir -p "$WORK/trivy-cache"

mounts=(-v /var/run/docker.sock:/var/run/docker.sock -v "$WORK:/out" -v "$WORK/trivy-cache:/root/.cache/trivy")
# Registry login from docker/login-action, for images that were only pushed by digest
if [ -f "$HOME/.docker/config.json" ]; then
    mounts+=(-v "$HOME/.docker/config.json:/root/.docker/config.json:ro")
fi
args=(image --quiet --scanners vuln --format json --output "/out/$NAME")
if [ -n "$PLATFORM" ]; then
    args+=(--platform "$PLATFORM")
fi
docker run --rm "${mounts[@]}" "$TRIVY_IMAGE" "${args[@]}" "$REF"

REPORT="$WORK/$NAME"
FIXABLE=$(jq '[.Results[]?.Vulnerabilities[]? | select(.Severity == "CRITICAL" and (.FixedVersion // "") != "")] | length' "$REPORT")
{
    echo "### Trivy: ${REF##*/}${PLATFORM:+ ($PLATFORM)}"
    echo
    jq -r '[.Results[]?.Vulnerabilities[]?.Severity] | group_by(.) | map("- \(.[0]): \(length)") | .[]' "$REPORT"
    echo
    if jq -e '[.Results[]?.Vulnerabilities[]? | select(.Severity == "CRITICAL")] | length > 0' "$REPORT" > /dev/null; then
        echo "| Critical | Package | Installed | Fixed | Where |"
        echo "|---|---|---|---|---|"
        jq -r '.Results[]? | .Target as $t | .Vulnerabilities[]? | select(.Severity == "CRITICAL")
          | "| \(.VulnerabilityID) | \(.PkgName) | \(.InstalledVersion) | \(if (.FixedVersion // "") == "" then "-" else .FixedVersion end) | \($t) |"' "$REPORT"
        echo
    fi
} | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"

if [ "$FIXABLE" -gt 0 ]; then
    if [ "${ALLOW_CRITICAL:-false}" = "true" ]; then
        echo "::warning::$FIXABLE critical vulnerabilities with a fix in $REF${PLATFORM:+ ($PLATFORM)}, allowed for this run"
    else
        echo "::error::$FIXABLE critical vulnerabilities with a fix in $REF${PLATFORM:+ ($PLATFORM)}. Update the dependency or base image, or rebuild."
        exit 1
    fi
fi

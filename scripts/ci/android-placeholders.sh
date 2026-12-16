#!/bin/sh
# Single source of truth for the placeholder Android env files CI needs to
# build the Kotlin modules. google-services.json and local.properties are
# gitignored and absent on a fresh runner, so Gradle's
# :app:processDebugGoogleServices and the OAuth client-id read fail without them.
#
# Usage: sh scripts/ci/android-placeholders.sh [both|google-services|local-properties]
#   both (default) writes both files; the single-file modes write only their own.
# An unknown mode exits 2 before writing anything.
set -eu

MODE="${1:-both}"
case "$MODE" in
  both|google-services|local-properties) ;;
  *)
    printf 'unknown placeholder mode: %s\n' "$MODE" >&2
    exit 2
    ;;
esac

# GitHub calls from the repository root. Resolve the same path from any cwd.
ANDROID_DIR=$(CDPATH='' cd "$(dirname "$0")/../.." && pwd)/android-app
mkdir -p "$ANDROID_DIR/app"

if [ "$MODE" = "both" ] || [ "$MODE" = "google-services" ]; then
  cat > "$ANDROID_DIR/app/google-services.json" << 'EOF'
{
  "project_info": { "project_number": "000000000000", "project_id": "placeholder", "storage_bucket": "placeholder.appspot.com" },
  "client": [{ "client_info": { "mobilesdk_app_id": "1:000000000000:android:0000000000000000", "android_client_info": { "package_name": "com.cabeda.Convocados" } }, "api_key": [{ "current_key": "placeholder" }] }],
  "configuration_version": "1"
}
EOF
fi

if [ "$MODE" = "both" ] || [ "$MODE" = "local-properties" ]; then
  printf '%s\n' 'GOOGLE_SERVER_CLIENT_ID=placeholder.apps.googleusercontent.com' > "$ANDROID_DIR/local.properties"
fi

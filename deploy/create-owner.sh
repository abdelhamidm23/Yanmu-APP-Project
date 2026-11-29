#!/usr/bin/env bash
# Creates the first owner account on a new production server (there is no sign-up page).
#
#   deploy/create-owner.sh --email owner@example.eg --name "Full name"
#
# The temporary password is shown once on this screen. Give it to the owner in person; at the first
# sign-in the app asks them to set up two-step sign-in. Everyone else is added in the app.
source "$(dirname "$0")/lib.sh"
load_env
[ "$APP_ENV" = production ] || fail "Staging uses the demo accounts; create the owner on production only."
exec "$APP_DIR/deploy/run-tool.sh" pnpm -s user:create-owner "$@"

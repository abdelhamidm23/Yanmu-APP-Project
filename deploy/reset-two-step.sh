#!/usr/bin/env bash
# When the owner or a company manager lost both their authenticator phone and their backup codes
# (in the app, only the owner can reset those accounts). Check the person's identity face to face first.
#
#   deploy/reset-two-step.sh --email owner@example.eg            two-step sign-in off; set it up again at next sign-in
#   deploy/reset-two-step.sh --email owner@example.eg --password  also a new temporary password, shown once
source "$(dirname "$0")/lib.sh"
load_env
exec "$APP_DIR/deploy/run-tool.sh" pnpm -s user:reset-two-step "$@"

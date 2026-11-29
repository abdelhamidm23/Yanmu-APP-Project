#!/usr/bin/env bash
# Runs one command in the app's image, at the version that is running now.
#
#   deploy/run-tool.sh pnpm -s jobs          the daily money jobs (the timer runs this for you)
#   deploy/run-tool.sh pnpm -s alerts        one alert round by hand
source "$(dirname "$0")/lib.sh"
load_env
need docker
v="$(current_version)"
[ -n "$v" ] || fail "No version is running yet. Run deploy/deploy.sh first."
export APP_VERSION="$v"
compose run --rm -T tools "$@"

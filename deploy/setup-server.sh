#!/usr/bin/env bash
# First-time setup of a new server (Ubuntu 22.04 or 24.04), run once as root (spec §15.2).
#
#   curl -fsSL https://raw.githubusercontent.com/<owner>/<repo>/main/deploy/setup-server.sh -o setup-server.sh
#   sudo bash setup-server.sh --env production --domain app.example.eg --repo https://github.com/<owner>/<repo>.git
#
#   --env       production (real data) or staging (made-up data only). One environment per server.
#   --domain    the site's address; its DNS "A" record must already point at this server.
#   --repo      the GitHub address of the app.
#   --local-db  budget option: run PostgreSQL in a container on this server (no Huawei RDS).
#
# It installs Docker, a firewall (only SSH, HTTP and HTTPS open), automatic security updates, the
# backup tools, puts the app in /opt/yanmu with a .env full of fresh random passwords, makes the backup
# passphrase, and installs the timers for the nightly backup and the daily money jobs.
# It does not start the app: fill in the [SERVER: fill in] lines of .env, then run deploy/deploy.sh.
set -euo pipefail

env_name="" domain="" repo="" local_db=0
while [ $# -gt 0 ]; do
  case "$1" in
    --env) env_name="$2"; shift 2 ;;
    --domain) domain="$2"; shift 2 ;;
    --repo) repo="$2"; shift 2 ;;
    --local-db) local_db=1; shift ;;
    *) sed -n '2,16p' "$0"; exit 1 ;;
  esac
done
[ "$(id -u)" = 0 ] || { echo "Run this as root (sudo)."; exit 1; }
[ "$env_name" = production ] || [ "$env_name" = staging ] || { echo "--env must be production or staging."; exit 1; }
[ -n "$domain" ] && [ -n "$repo" ] || { sed -n '2,16p' "$0"; exit 1; }

APP_DIR=/opt/yanmu
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

say "1/7 System updates, firewall, time zone"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get upgrade -y -q
apt-get install -y -q ca-certificates curl git gnupg rclone ufw fail2ban unattended-upgrades
timedatectl set-timezone UTC   # times are stored in UTC; the app shows Cairo time (rule 11)
dpkg-reconfigure -f noninteractive unattended-upgrades
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable
systemctl enable --now fail2ban

say "2/7 Docker"
if ! command -v docker >/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --now docker

say "3/7 The 'yanmu' account that runs the app"
id yanmu >/dev/null 2>&1 || useradd --create-home --shell /bin/bash yanmu
usermod -aG docker yanmu

say "4/7 The app in $APP_DIR"
if [ ! -d "$APP_DIR/.git" ]; then git clone --quiet "$repo" "$APP_DIR"; fi
chown -R yanmu:yanmu "$APP_DIR"
install -d -o yanmu -g yanmu -m 700 /var/backups/yanmu

say "5/7 Settings (.env) with fresh random passwords"
rand() { openssl rand -base64 64 | tr -dc 'A-Za-z0-9' | cut -c1-"$1"; }
if [ ! -f "$APP_DIR/.env" ]; then
  app_pw="$(rand 32)"
  owner_pw="$(rand 32)"
  demo=false; [ "$env_name" = staging ] && demo=true
  {
    echo "# Written by deploy/setup-server.sh on $(date -u +%F). See .env.example for what each line does."
    echo "APP_ENV=$env_name"
    echo "DEMO_MODE=$demo"
    echo "APP_DOMAIN=$domain"
    echo "BETTER_AUTH_URL=https://$domain"
    echo "BETTER_AUTH_SECRET=$(rand 48)"
    echo "APP_DB_PASSWORD=$app_pw"
    if [ "$local_db" = 1 ]; then
      echo "COMPOSE_PROFILES=local-db"
      echo "DB_OWNER_PASSWORD=$owner_pw"
      echo "DATABASE_URL=postgres://yanmu_app:$app_pw@db:5432/yanmu"
      echo "MIGRATION_DATABASE_URL=postgres://yanmu:$owner_pw@db:5432/yanmu"
    else
      echo "# [SERVER: fill in] Huawei RDS: replace <rds-address> and <rds-admin-password> (RDS console → Connectivity)."
      echo "DATABASE_URL=postgres://yanmu_app:$app_pw@<rds-address>:5432/yanmu?sslmode=require"
      echo "MIGRATION_DATABASE_URL=postgres://root:<rds-admin-password>@<rds-address>:5432/yanmu?sslmode=require"
    fi
    [ "$env_name" = staging ] && echo "DEV_USER_PASSWORD=$(rand 12)-Demo"
    echo "# [SERVER: fill in] where backups go, e.g. obs:yanmu-backups (set up with: rclone config)"
    echo "BACKUP_REMOTE="
    echo "BACKUP_HEARTBEAT_URL="
    echo "# Alerts: see .env.example"
    echo "VAPID_PUBLIC_KEY="
    echo "VAPID_PRIVATE_KEY="
    echo "VAPID_SUBJECT="
    echo "SMS_API_URL="
    echo "SMS_API_KEY="
    echo "SMS_SENDER="
  } > "$APP_DIR/.env"
  chown yanmu:yanmu "$APP_DIR/.env"
  chmod 600 "$APP_DIR/.env"
fi

say "6/7 Backup passphrase"
if [ ! -s "$APP_DIR/.backup-passphrase" ]; then
  rand 40 > "$APP_DIR/.backup-passphrase"
  chown yanmu:yanmu "$APP_DIR/.backup-passphrase"
  chmod 400 "$APP_DIR/.backup-passphrase"
  passphrase_new=1
fi

say "7/7 Timers: nightly backup and daily money jobs"
install -m 644 "$APP_DIR"/deploy/systemd/*.service "$APP_DIR"/deploy/systemd/*.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable yanmu-jobs.timer
[ "$env_name" = production ] && systemctl enable yanmu-backup.timer

say "Setup finished."
cat <<EOF

Next steps (deploy/RUNBOOK.md, "First setup", explains each one):
  1. Fill in the [SERVER: fill in] lines:   sudo -u yanmu nano $APP_DIR/.env
  2. Set up the backup place in Egypt:       sudo -u yanmu rclone config
  3. Put the app on:                         sudo -u yanmu $APP_DIR/deploy/deploy.sh
  4. Start the timers:                       sudo systemctl start yanmu-jobs.timer$( [ "$env_name" = production ] && echo " yanmu-backup.timer" )
EOF
if [ "${passphrase_new:-0}" = 1 ] && [ "$env_name" = production ]; then
  cat <<EOF

  IMPORTANT: print the backup passphrase and give it to the owner to keep in a safe.
  Without it no backup can ever be opened. Show it once with:
      sudo cat $APP_DIR/.backup-passphrase
EOF
fi

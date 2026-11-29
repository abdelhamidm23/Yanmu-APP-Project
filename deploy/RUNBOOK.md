# Nursery Command Center — server runbook

For the freelance DevOps engineer who looks after the servers. Arabic version: [RUNBOOK.ar.md](RUNBOOK.ar.md).
Owner: Khaled. Developer contact: the person who maintains the GitHub repository.

**Rules that never bend** (CLAUDE.md):

- Personal data (children, families, staff) stays on servers in Egypt. Don't add a service that stores or receives it abroad: no log shippers, no error trackers, no analytics.
- Staging holds made-up data only. Never copy production data or a production backup to staging.
- Never edit or delete rows by hand in the database. Money records are append-only, and corrections are made in the app. If you think data must change, stop and call the developer.
- The app must connect as `yanmu_app`, never as the database owner. The server refuses to start otherwise; don't work around it.

---

## 1. What runs where

| Piece | Production (recommended) | Budget option |
| --- | --- | --- |
| App server | Huawei Cloud ECS, Cairo, ~4 vCPU / 8 GB, Ubuntu 24.04 | One Egyptian VPS, ≥ 4 GB RAM, Ubuntu 24.04 |
| Database | Huawei RDS for PostgreSQL 16 (automatic backups + point-in-time recovery) | PostgreSQL 16 container on the same VPS (`--local-db`) |
| Second backup place | Huawei OBS bucket, Cairo (a different service from RDS) | A second Egyptian server over SFTP, or OBS |
| HTTPS | Caddy container; free certificate, renewed automatically | Same |

Two environments, **one server each**:

- **Staging**: `APP_ENV=staging`, `DEMO_MODE=true`, made-up data only. The owner and staff try new versions here first.
- **Production**: `APP_ENV=production`, real data.

Everything lives in `/opt/yanmu` and runs as the Linux user `yanmu`:

```
/opt/yanmu/.env                 settings and passwords (chmod 600; never commit)
/opt/yanmu/.backup-passphrase   encrypts backups (chmod 400; a printed copy is in the owner's safe)
/opt/yanmu/.deploy/             which version runs now, the previous one, history.log
/var/backups/yanmu/             the last 7 nightly backups (encrypted) and last-success
```

Containers (`docker compose -f docker-compose.prod.yml …`):

- `app`: the web app. It also runs the alert job every minute.
- `caddy`: HTTPS in front of the app.
- `tools`: one-off commands such as migrations and the daily jobs.
- `db`: budget option only.

Timers (`systemctl list-timers 'yanmu-*'`):

| Timer | When (Cairo time) | Runs |
| --- | --- | --- |
| `yanmu-jobs.timer` | 00:30 and 09:05 | `deploy/run-tool.sh pnpm -s jobs`: late fees, the month's invoices, daily figures |
| `yanmu-backup.timer` | 02:00 | `deploy/backup.sh` (production only) |

---

## 2. First setup (once per server)

**Before you start, the owner provides:**

- The server (ECS or VPS), with SSH access for you.
- For the recommended setup, an RDS PostgreSQL 16 instance and an OBS bucket. Both in the **Cairo region**, in the same VPC as the ECS.
- A domain name, e.g. `app.<nursery>.com` for production and `staging.<nursery>.com` for staging. Create a DNS **A record** pointing at each server's public IP.

The owner creates these accounts and pays for them; you never enter payment details.

**On the server:**

1. Log in and run the setup script. This takes 5–10 minutes.

   ```bash
   curl -fsSL https://raw.githubusercontent.com/<owner>/<repo>/main/deploy/setup-server.sh -o setup-server.sh
   sudo bash setup-server.sh --env production --domain app.example.eg --repo https://github.com/<owner>/<repo>.git
   # budget option: add --local-db
   # staging server: --env staging --domain staging.example.eg
   ```

   It installs:
   - Docker
   - A firewall that allows only SSH, 80 and 443
   - fail2ban
   - Automatic security updates
   - rclone and gpg

   It also clones the app into `/opt/yanmu`, writes `.env` with fresh random passwords, makes the backup passphrase, and installs the timers.

2. **RDS only.** Create the database `yanmu` in the RDS console. Then open `.env` and replace `<rds-address>` and `<rds-admin-password>`:

   ```bash
   sudo -u yanmu nano /opt/yanmu/.env
   ```

   Keep `sslmode=require`. In the RDS security group, allow port 5432 **only** from the ECS's private address.

3. Fill in `BACKUP_REMOTE` in `.env` and set up the remote with rclone:

   ```bash
   sudo -u yanmu rclone config
   #   n (new remote) → name: obs → type: s3 → provider: HuaweiOBS
   #   → access key / secret key (an IAM user that can write only this bucket)
   #   → region af-north-1 / endpoint obs.af-north-1.myhuaweicloud.com   (Cairo; check the OBS console)
   # then in .env:  BACKUP_REMOTE=obs:<bucket-name>
   sudo -u yanmu rclone lsf obs:<bucket-name>      # must answer without an error
   ```

   In the OBS console, turn on **versioning** for the bucket, plus a lifecycle rule that deletes old versions after 400 days. Then a mistake or an attacker on the app server cannot wipe the history.

4. **Production only.** Print the backup passphrase and hand it to the owner for the safe. Then clear the screen.

   ```bash
   sudo cat /opt/yanmu/.backup-passphrase
   ```

5. Put the app on:

   ```bash
   sudo -u yanmu /opt/yanmu/deploy/deploy.sh
   ```

   The first build takes 5–8 minutes. It ends with `Done: version <abc1234> is running at https://…`.

6. **Production only.** Create the owner's account. The temporary password is shown once; give it to the owner in person.

   ```bash
   sudo -u yanmu /opt/yanmu/deploy/create-owner.sh --email owner@example.eg --name "Owner's full name"
   ```

   At the first sign-in the owner sets up two-step sign-in, then adds everyone else in Settings → Users and roles.

7. Start the timers and check them:

   ```bash
   sudo systemctl start yanmu-jobs.timer yanmu-backup.timer
   systemctl list-timers 'yanmu-*'
   ```

8. Run the first backup by hand and a restore test (section 5):

   ```bash
   sudo -u yanmu /opt/yanmu/deploy/backup.sh
   sudo -u yanmu /opt/yanmu/deploy/restore.sh --test latest
   ```

9. Set up the uptime monitor (section 4).

10. **Optional: alerts by push and SMS.**
    - Push: run `npx web-push generate-vapid-keys` on your own machine. Put the two keys and `VAPID_SUBJECT=mailto:<it contact>` in `.env`.
    - SMS: the owner signs up with an Egyptian SMS provider; put its `SMS_API_URL`, `SMS_API_KEY` and `SMS_SENDER` in `.env`.
    - Then restart: `sudo -u yanmu docker compose -f /opt/yanmu/docker-compose.prod.yml up -d app`

    Push and SMS carry only the kind of alert and the branch, never names.

---

## 3. Updating to a new version (monthly, or when the developer asks)

Always staging first, then production after the owner says the staging version is fine.

```bash
sudo -u yanmu /opt/yanmu/deploy/deploy.sh            # the latest approved version (main)
sudo -u yanmu /opt/yanmu/deploy/deploy.sh <commit>   # a specific version
```

The script does all of this:

1. Checks the settings.
2. Builds the new version.
3. Production only: backs up first. No backup, no update.
4. Updates the database.
5. Starts the new version.
6. Checks that it answers.

If the new version doesn't answer, the script puts the previous one back by itself. Best done after 19:00 Cairo time, when the day is closed; the app is unavailable for less than a minute.

**Rollback** (the new version runs but has a problem):

```bash
sudo -u yanmu /opt/yanmu/deploy/rollback.sh
```

This puts back the app only. If the developer says the version's database change cannot be undone, restore a backup with the developer instead (section 5).

**Monthly checklist** (first working Sunday, about 30 minutes). Write the date and result in the server log you keep for the owner:

- [ ] `sudo apt-get update && sudo apt-get upgrade -y`, then reboot if `/var/run/reboot-required` exists. After a reboot, check the app is back: `curl -fs https://<domain>/api/health`
- [ ] Deploy the latest version to staging, then production after the owner's OK.
- [ ] Backups: `sudo -u yanmu /opt/yanmu/deploy/list-backups.sh` lists last night on the second place, and its "Last good backup" line is from last night.
- [ ] Disk: `df -h /` under 80%. Old images: `docker image prune -f`
- [ ] Timers: `systemctl list-timers 'yanmu-*'` and `journalctl -u yanmu-jobs -u yanmu-backup --since -2days | tail -50` show no errors.
- [ ] Certificate: the browser shows the padlock; Caddy renews it by itself.
- [ ] Huawei RDS: automatic backups on, retention ≥ 7 days, point-in-time recovery on.

**Quarterly:** the restore test (section 5). It is required by spec §14 and is recorded.

---

## 4. Monitoring

- **Health check:** `https://<domain>/api/health` returns `{"status":"ok","version":"abc1234"}`. If the app or its database is down, it returns status 503 with `{"status":"error",…}`. It contains no personal data, so an outside monitor may call it.
- **Uptime monitor:** use any monitor (for example UptimeRobot's free plan) to check that address every 5 minutes. Set it to alert you and the owner by email or SMS after 2 failures. It must only ever receive that address, nothing else.
- **Backups stopping:** set `BACKUP_HEARTBEAT_URL` in `.env` to a "heartbeat" check (for example a healthchecks.io check with a 1-day period and 2-hour grace). The backup visits it after every good backup, and the monitor alerts you when it stops hearing from it. Only the visit is sent.
- **Where to look:**

  ```bash
  cd /opt/yanmu
  docker compose -f docker-compose.prod.yml ps
  docker compose -f docker-compose.prod.yml logs --tail 200 app
  docker compose -f docker-compose.prod.yml logs --tail 100 caddy
  journalctl -u yanmu-backup -u yanmu-jobs --since today
  cat .deploy/history.log
  ```

  Logs hold error codes, not personal data. Don't copy them to services abroad.

---

## 5. Backups and restore

**What is backed up:**

- **Every night at 02:00 Cairo time:** the whole database (children, families, money, photos and signed forms, the audit log). It is encrypted with AES-256 using `.backup-passphrase`, checked by reading it back, and copied to `BACKUP_REMOTE`. That place is in Egypt but not on the app server.
- **Kept:** 7 days on the server. On the remote, every night of the last 30 days plus the first backup of each month for 12 months.
- **Huawei RDS also keeps its own** automatic backups, with point-in-time recovery to any second of the last 7 days. That is the quickest way back from a mistake made today.

**Restore test (quarterly, required):**

```bash
sudo -u yanmu /opt/yanmu/deploy/restore.sh --test latest
```

This restores the latest backup into a temporary database on the server (production is not touched). It prints the record counts, then deletes the temporary database. Fill in the checklist in [RESTORE-TEST.md](RESTORE-TEST.md) and send it to the owner.

**Restoring production** (only after an incident, with the developer on the phone):

1. Choose the backup with the developer: `sudo -u yanmu /opt/yanmu/deploy/list-backups.sh`
   - On RDS, point-in-time recovery from the RDS console is usually better: it loses minutes, not hours.
2. Run:

   ```bash
   sudo -u yanmu /opt/yanmu/deploy/restore.sh --production yanmu-production-<date>.dump.gpg
   ```

   It asks you to type the name. Then it makes a safety backup of the database as it is now, stops the app, restores, updates the database to this version and starts the app.
3. Tell the owner the time of the backup. Everything entered after it must be entered again. Branch managers check the day's attendance, payments and incidents.

**If the server is lost entirely:**

1. Create a new server and run section 2, steps 1 to 3 (setup, database address, backup place).
2. Instead of step 4, put the passphrase from the owner's safe in place of the new one:

   ```bash
   sudo chmod 600 /opt/yanmu/.backup-passphrase
   sudo -u yanmu nano /opt/yanmu/.backup-passphrase      # replace the content with the passphrase from the safe
   sudo chmod 400 /opt/yanmu/.backup-passphrase
   ```

3. Run step 5 (`deploy.sh`): it puts the app on with an empty database.
4. Do **not** run step 6 (create owner). Restore the last backup over the empty database instead:

   ```bash
   sudo -u yanmu /opt/yanmu/deploy/list-backups.sh
   sudo -u yanmu /opt/yanmu/deploy/restore.sh --production yanmu-production-<date>.dump.gpg
   ```

5. Point the DNS record at the new server, then continue with section 2, steps 7 to 10.

---

## 6. Incident response

Commands below without `sudo` run in `/opt/yanmu` as the `yanmu` user. Commands that start with `sudo` (the firewall, `journalctl`, collecting evidence as root) run from your own admin account: leave the `yanmu` shell with `exit` first. Start with:

```bash
cd /opt/yanmu
sudo -iu yanmu bash -c 'cd /opt/yanmu && exec bash'    # a shell as yanmu, in the app folder
```

**The site doesn't open**

1. Check: `curl -fsS https://<domain>/api/health`, then `docker compose -f docker-compose.prod.yml ps`.
2. If `app` is not running or not healthy, read `docker compose -f docker-compose.prod.yml logs --tail 200 app`.
   - `"The server will not start until these settings in .env are fixed"`: fix the line it names.
   - `database: unreachable`: check the RDS instance in the console (or the `db` container), and that the security group still allows the ECS.
3. If it broke right after an update: `deploy/rollback.sh`.
4. Restart: `docker compose -f docker-compose.prod.yml up -d`
5. Still down after 30 minutes: call the developer and tell the owner. Staff carry on on paper: an attendance sheet, a receipt book and incident forms, entered later.

**Disk full:**

```bash
docker image prune -af   # removes images not in use, including old versions: rollback then needs a rebuild
docker system df
du -sh /var/backups/yanmu
```

**Backup failed** (no `last-success` from last night, or a heartbeat alert):

1. Read `sudo journalctl -u yanmu-backup --since -1day`.
2. Run `deploy/backup.sh` by hand.
3. Common causes: rclone credentials expired, the bucket is full, or the passphrase file is missing.

**Suspected break-in or data leak** (Law 151/2020: the regulator must be told within 72 hours):

1. Don't delete anything. Don't restart or rebuild the server: evidence lives on it.
2. Tell the owner at once. The owner informs the data protection officer, who decides on notifying the Personal Data Protection Centre and the families.
3. Contain:
   - Block the attacker's address: `sudo ufw deny from <ip>`.
   - If an account is compromised, the owner or company manager ends its access in Settings → Users and roles (this signs it out everywhere).
   - If needed, change `BETTER_AUTH_SECRET` in `.env` and restart the app. This signs everyone out.
4. Collect evidence for the developer, as files kept on the server (run as root, `sudo -i`):

   ```bash
   docker compose -f /opt/yanmu/docker-compose.prod.yml logs --since 72h app caddy > /root/incident-$(date +%F)-app.log
   cp /var/log/auth.log /root/incident-$(date +%F)-auth.log
   cp /opt/yanmu/.deploy/history.log /root/incident-$(date +%F)-history.log
   ```

5. Find out what was accessed. The app's audit log (Settings → Audit log, owner) shows who saw or changed what and when. Export it to Excel for the date range.
6. Write down a timeline: what happened, when it was noticed, what was done.

**Someone lost their phone or authenticator:**

1. The owner or company manager resets their two-step sign-in or password in Settings → Users and roles. This signs them out everywhere.
   - Only the **owner** can do this for the owner's own account and for company managers.
2. **The owner lost both their phone and their backup codes**, so nobody can reset them in the app. After checking the owner's identity face to face, run on the server:

   ```bash
   sudo -u yanmu /opt/yanmu/deploy/reset-two-step.sh --email owner@example.eg            # two-step sign-in off
   sudo -u yanmu /opt/yanmu/deploy/reset-two-step.sh --email owner@example.eg --password # also a new temporary password
   ```

   The owner sets up two-step sign-in again at the next sign-in. The reset is recorded in the audit log.
3. For a shared class phone, "Forget me on this phone" in My account removes the quick PIN.

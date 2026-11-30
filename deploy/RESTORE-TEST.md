# Restore test: checklist (every 3 months)

Spec §14: "quarterly restore test, recorded". Copy this page into the server log, fill it in, and send it to the owner. If any box can't be ticked, the test **failed**: tell the owner and the developer the same day.

| | |
| --- | --- |
| Date and time (Cairo) | |
| Done by | |
| Server | production |
| Backup restored (name) | `yanmu-production-…dump.gpg` |

**Steps**

1. [ ] Last night's backup exists. Run `cat /var/backups/yanmu/last-success`; the date is yesterday or today.
2. [ ] The backup is on the second place. Run `sudo -u yanmu /opt/yanmu/deploy/list-backups.sh`; it lists last night.
3. [ ] Run `sudo -u yanmu /opt/yanmu/deploy/restore.sh --test latest`. It ends with **"Restore test passed"**. Time it took: ____ min.
4. [ ] The counts it printed are close to the app today. Ask the owner to read the number of children on Home (active and past children both count in the backup, so it can be higher). The invoice and payment counts should only ever grow from one test to the next.

   | Records | In the backup | Last test |
   | --- | --- | --- |
   | children | | |
   | families | | |
   | invoices | | |
   | payments | | |
   | expenses | | |
   | incidents | | |
   | audit entries | | |
   | last change recorded (UTC) | | |

5. [ ] "Last change recorded" is within a day of the backup's date.
6. [ ] The passphrase in the owner's safe is the same as the server's. The owner reads the first and last 4 characters of the printed copy, you compare them with `sudo cat /opt/yanmu/.backup-passphrase`, then clear the screen.
7. [ ] Huawei RDS only: in the console, automatic backups are on, retention is ≥ 7 days, and the latest automatic backup is from the last 24 hours.

**Result:** ☐ passed  ☐ failed. What went wrong and what was done:

Signed (done by): ____________   Seen (owner): ____________

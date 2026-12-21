# Weekly database recovery copy

This optional job runs independently of the website. It is disabled until configured.
A dump reads the whole database and consumes Neon transfer even though the local
archive is compressed. Check the remaining budget before scheduling. It contains
all tenants, including personal records, tokens and file references. The original
Drive photos require their own protection.

1. On a trusted scheduler, install PostgreSQL client tools matching the server,
   age and rclone. Create a private Drive folder outside the photo library. Configure
   an rclone Google Drive remote named `aircraftbackup` with access to that folder.
2. Generate a dedicated age key pair offline. Securely retain the private identity
   outside both Drive and the scheduler. Only give the scheduler the public recipient.
3. Configure a read-only service in a protected PostgreSQL service file with a
   direct host, verified TLS and password file. Set PGSERVICE, BACKUP_RECIPIENT
   and BACKUP_DRIVE_FOLDER_ID in the scheduler's protected environment.
4. Run `bash scripts/backup-drive.sh` once. The script compares the uploaded ciphertext
   with the local encrypted stream. To test recovery, download the archive to a trusted
   machine and use an empty, isolated test database with no production connections.

```bash
set -o pipefail
age -d -i /secure/identity.txt aircraft-TIMESTAMP.dump.age |
  pg_restore --exit-on-error --no-owner --no-acl --dbname=aircraft_restore_test
```

Check aircraft and operator counts, assignments and review states against the source.
After a successful drill, schedule weekly in UTC, for example with cron using
`15 3 * * 0 cd /path/to/aircraft-media && bash scripts/backup-drive.sh`.
Monitor failed runs and review retention and Drive capacity monthly. No backups
are removed automatically. Never store connection secrets or identities in Git.

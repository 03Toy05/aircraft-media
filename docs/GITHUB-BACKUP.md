# Aircraft Media database backups

Run the job on a trusted scheduler outside GitHub after database access resumes.
Keep the application repository public if desired. The job uses only private
GitHub Releases in 03Toy05/aircraft-media-backups, which needs an initial commit.
Each export reads the entire database and counts against Neon transfer. Schedule
weekly only after checking the budget. All workspaces, contact details, tokens
and Drive references are included. Photos remain on Drive.

1. Install age, GitHub CLI and PostgreSQL client tools matching the server.
   Run age-keygen on a trusted device and keep the private identity backed up
   offline. Only the public age1 recipient belongs on the scheduler.
2. Configure a read-only PostgreSQL service using a direct host, verified TLS and
   a protected password file. Give the scheduler PGSERVICE, BACKUP_RECIPIENT and
   GH_TOKEN (fine-grained, only the private repository, Contents read/write).
   Keep credentials outside GitHub and out of source control.
3. Run `bash scripts/backup-github.sh`. The script checks privacy, encrypts in a
   pipeline, uploads a draft, downloads and compares ciphertext before publishing.
   Inspect any failed draft manually. Never make this repository public.
4. Restore a downloaded release on a trusted machine into an empty isolated test
   database with no production connections.

```bash
set -o pipefail
age -d -i /secure/identity.txt aircraft.dump.age |
  pg_restore --exit-on-error --no-owner --no-acl --dbname=aircraft_restore_test
```

Compare counts, aircraft assignments and review states with the source. After
the drill, schedule weekly with a protected environment and failure alerts.
Example crontab entry (scheduler timezone):

    15 3 * * 0 cd /path/to/aircraft-media && bash scripts/backup-github.sh

Review retention monthly. Nothing is automatically deleted. A lost recovery
identity makes every associated archive unreadable.

# Running it

## Try it on your own computer

You need Node 22.18 or later and PostgreSQL 16. Create the two database users once. The application signs in as `ca_app`, which cannot bypass the access rules.

```bash
sudo -u postgres psql -c "create role ca_owner login createdb password 'ca_owner'" -c "create role ca_app login password 'ca_app'" -c "create database ca owner ca_owner"
```

```bash
npm ci && npm run migrate && npm run seed:demo && npm run build && npm start
```

Open http://localhost:8080. The demo password is `demo practice 2026` for everyone:

| Email | Role |
|---|---|
| meera@demo.example | Managing partner, sees everything |
| rohan@demo.example | Partner, sees only their own clients |
| farah@demo.example, nikhil@demo.example | Managers |
| kavya@demo.example (also arjun, sana, dev) | Article assistants; use a phone-sized window |
| latha@demo.example | Front desk |

The demo is made-up data and refuses to load in production.

## Put it on a server

Use a server in India with Docker, an encrypted disk, and a domain name pointing at it. The certificate is set up automatically.

1. Copy `.env.example` to `.env` and fill it in. Make each secret with `openssl rand -hex 32`.
2. Make the backup passphrase:

```bash
openssl rand -hex 32 > backup-passphrase
```

3. **Copy `MASTER_KEY` and the backup passphrase somewhere outside this server.** Without the master key, no stored document can ever be opened again, backup or not.
4. Start it:

```bash
docker compose up -d --build
```

5. Create the firm. This prints a link, valid for 72 hours, where the administrator sets a password and an authenticator app:

```bash
docker compose run --rm migrate node server/create-firm.ts "Firm name" "Maharashtra" "Administrator name" admin@firm.example
```

For a firm that wants its own copy, give it its own server. Several firms can also share one installation, each with its own key.

To update, take a backup, get the new code, then run `docker compose up -d --build` again. Database changes apply themselves.

## First week in a new firm

1. **Due dates:** check and confirm every rule. Start with the list at the end of [due-dates.md](due-dates.md). Enter current extensions and the firm's State holidays.
2. **Settings:** add people. Confirm the retention periods with an adviser, and write the privacy notice.
3. **Import:** bring in the existing tracker as CSV or Excel, one partner's clients at a time. A preview shows what will happen first.
4. **Each client:** record the signed engagement letter and the portal authorisation. Work is held until both are there.

## Email

Without `SMTP_URL`, reminders wait in Documents needed for someone to send by WhatsApp or from their own mail. With `SMTP_URL` and `MAIL_FROM` set, the server sends them. Sending has been tested against a local mail server, not a commercial provider. The provider must support TLS.

For replies to file themselves, set `INBOUND_DOMAIN` and `INBOUND_SECRET`, and have the mail provider post each raw message to `/api/inbound/email` with these headers:

- `content-type: message/rfc822`
- `x-ca-recipient`: the address it was sent to
- `x-ca-signature`: hex HMAC-SHA256, keyed with the secret, of the recipient, a newline, then the message

## Backups

```bash
docker compose run --rm backup
```

This writes one encrypted file into `backups/` and removes files there older than 35 days. Run it from cron, and copy each file to another place in India.

- **Recovery point:** the time since the last backup. Suggested: nightly, and every four hours from July to November.
- **Recovery time:** the demo firm restores in about a second. **Time a restore of your own data** and write the figure down.

Practise a restore every quarter, on a different server with the same `.env`. Copy the backup into `backups/`, then:

```bash
docker compose up -d db
```

```bash
docker compose run --rm backup sh /scripts/restore.sh /backups/FILE_NAME
```

```bash
docker compose run --rm app node scripts/check-restore.ts
```

The restore refuses to run if there is anything in the target. The last command opens every document, compares its checksum and re-verifies the audit log. It must end with "Restore is good".

## Logs and time

- The app writes one line per request: time, address, person, route and result. It leaves out search terms and upload links. **CERT-In requires 180 days of logs kept in India.** Docker does not guarantee that, so send container logs to the system journal or a log store with at least 180 days' retention.
- Synchronise the server clock to `samay1.nic.in`, `samay2.nic.in` or `time.nplindia.org`.
- `/api/health` answers `{"ok":true}` when the app and database are up. Point an uptime monitor at it.

## Settings

| Variable | Meaning |
|---|---|
| `BASE_URL` | Public address; used in every link sent out |
| `DATABASE_URL`, `OWNER_DATABASE_URL` | The restricted and the owner database sign-ins |
| `MASTER_KEY` | 64 hex characters; unlocks every firm's document key |
| `DATA_DIR` | Where encrypted documents are kept |
| `HOSTING_REGION` | Shown to the firm as the place its data is stored |
| `TRUST_PROXY` | `true` only behind your own web server |
| `SMTP_URL`, `MAIL_FROM`, `INBOUND_DOMAIN`, `INBOUND_SECRET` | Email, above |
| `PORT`, `HOST` | Where the app listens |

## Tests

```bash
npm run typecheck && npm run build && npm test
```

`scripts/load-check.ts` times the main screens with 2,000 entities and 61 people. Give it an empty, migrated database.

Measured on a 4-core, 15 GB machine with the app and database together. Network time is not included.

| 2,000 entities, about 8,000 open filings | Typical |
|---|---|
| Morning screen, administrator | 0.19 s |
| Work list of 500, administrator | 0.18 s |
| My work, assistant | 0.02 s |
| Task page, assistant | 0.03 s |
| 61 people loading pages without a pause | 0.47 s each; 95 in 100 under 0.9 s |

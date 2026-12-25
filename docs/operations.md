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
| meera@demo.example | Admin, sees everything |
| rohan@demo.example | CA, sees only their own clients |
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

Repeat step 5 for every firm. Firms share the installation but nothing else: each has its own people, clients and document key, and the database refuses to show one firm's rows to another. A firm that wants its own copy can have its own server.

List the firms, or stop one from being used and start it again. Stopping signs everyone out, kills client links and sends nothing. It deletes nothing.

```bash
docker compose run --rm migrate node server/firms.ts
```

```bash
docker compose run --rm migrate node server/firms.ts suspend FIRM_ID "Reason"
```

```bash
docker compose run --rm migrate node server/firms.ts resume FIRM_ID
```

To update, take a backup, get the new code, then run `docker compose up -d --build` again. Database changes apply themselves.

## First week in a new firm

1. **Due dates:** check and confirm every rule. Start with the list at the end of [due-dates.md](due-dates.md). Enter current extensions and the firm's State holidays.
2. **Settings:** add people. Tick Admin for everyone who needs full access; there is no limit. For everyone else, choose a role and switch single permissions on or off where the role does not fit. Confirm the retention periods with an adviser, and write the privacy notice.
3. **Import:** bring in the existing tracker as CSV or Excel, one CA's clients at a time, up to 200,000 rows a file. A preview shows what will happen first. Large files are saved in the background. To give clients to someone else later, filter the Clients page and press Allocate.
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

`scripts/load-check.ts` fills an empty, migrated database with one large firm (100,000 clients unless you set `CLIENTS`) and times the main screens. Filling takes about three minutes. Run again on the same database, it only measures.

Measured on a 4-core, 15 GB machine with the app and database together. Network time is not included.

| 100,000 clients, 160,000 open filings, 61 people | Typical |
|---|---|
| Morning screen | 0.34 s for an admin, 0.30 s for a CA with 16,667 clients |
| Status board | 0.18 s for an admin, 0.10 s for a CA |
| Clients, first page | 0.03 s for an admin, 0.18 s for a CA |
| Search by name, PAN or GSTIN | 0.02 s for an admin, 0.21 s for a CA |
| Work list | 0.06 s for an admin, 0.22 s for a CA |
| Assistant's own work | 0.06 s |
| 61 people, each opening a screen every 2 seconds | 0.06 s; 95 in 100 under 0.6 s |
| Giving 16,667 clients to another CA | 6 s, in the background |
| Importing 5,000 clients with their calendars | 20 s, in the background |
| First calendar for the whole firm | 130 s, in the background |

The test firm is new, so it has open filings but little history, few documents and few invoices. Run your own check as real data grows.

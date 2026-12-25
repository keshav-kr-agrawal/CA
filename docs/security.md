# Security

Written so a firm can show it to a client who asks "where is our data?". Check the bracketed parts before sharing it.

**Where it is.** On [provider, city]. The same place is shown in the app under Settings. Nothing is sent to analytics, error-tracking or AI services.

**Who can see a client.**
- Every firm is separate. Nobody in one firm can see anything of another.
- An admin of the firm sees and does everything in that firm. A firm can have several.
- A CA sees only the clients given to them. Seeing other CAs' clients is off by default.
- An assistant sees a client only while they have open work for it. Reassigning the work ends that access at once.
- Only admins decide who may do what. Ten permissions, such as seeing fees or assigning work, can be switched on or off for one person. A change takes effect on their next click.
- An admin can also give or block access to one client for one person, with an end date.
- A client sees only an upload page with their own list of missing documents. Clients have no login.
- The database enforces who sees which client and who may change permissions, so a mistake in a screen cannot get round it. The other permissions are checked by the server on every request. Automated tests cover it, including between firms.

**How it is protected.**
- Documents are encrypted with AES-256-GCM, using a separate key for each firm.
- Everyone signs in with a password and an authenticator app. Shared computers sign out after 30 minutes idle and 10 hours at most. People can see and end their own sessions.
- A firm can be suspended by whoever runs the server. Everyone is signed out and client links stop at once.
- Removing a person ends their sessions immediately; their documents stay with the firm.
- Client upload links can only be used to send files, not to read them, and can be withdrawn.
- Reminders name the documents needed, such as "Sales register, Nov 2026". They never carry a PAN or the documents themselves.
- The system never asks for or stores a client's portal password.

**What is recorded.** Every change is written to a log that cannot be edited, where each entry is chained to the one before. The chain is checked in full every night, and an admin can check it at any time. The log holds fingerprints of the data, not the data.

**How long it is kept.** Each document gets a keep-until date from the longest applicable period: audit papers, GST or income tax. The system refuses to delete it earlier. After a client leaves and that date passes, deletion is automatic and logged.

## Limits you should know

- **Names, PANs, figures and extracted document text are stored readable in the database.** They rely on the server's disk encryption, so the disk must be encrypted.
- **Whoever runs the server can technically reach everything on it.** There is no vendor support login and no approval flow for one. Any such access has to be covered by contract and by the server's own logs.
- The audit log shows tampering; it cannot stop someone with full database control from destroying it. Keep backups elsewhere.
- Uploaded files are checked for type, not scanned for viruses.
- No independent security test has been done. Arrange one before real client data goes in.

## Sub-processors

| Who | For what | Where |
|---|---|---|
| [Hosting provider] | Server and storage | [City] |
| [Off-site backup provider] | Encrypted backups | [City] |
| [Email provider, if used] | Sending reminders | [City] |

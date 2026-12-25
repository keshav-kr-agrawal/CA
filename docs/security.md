# Security

Written so a firm can show it to a client who asks "where is our data?". Check the bracketed parts before sharing it.

**Where it is.** On [provider, city]. The same place is shown in the app under Settings. Nothing is sent to analytics, error-tracking or AI services.

**Who can see a client.**
- Every firm is separate. Nobody in one firm can see anything of another.
- An admin of the firm sees and does everything in that firm. A firm can have several.
- A CA sees only the clients given to them. Seeing other CAs' clients is off by default.
- An assistant sees a client only while they have open work for it. Reassigning the work ends that access at once.
- Only admins decide who may do what. Ten permissions, such as seeing fees or assigning work, can be switched on or off for one person. A change takes effect on their next click.
- An admin can also give or block access to one client for one person, with an end date. Nobody else can give themselves a client.
- A client sees only an upload page with their own list of missing documents and, when the firm asks for approval, one page with that filing's key figures. Clients have no login.
- The database enforces who sees which client and who may change permissions, so a mistake in a screen cannot get round it. The other permissions are checked by the server on every request. Automated tests cover it, including between firms.

**How it is protected.**
- Documents are encrypted with AES-256-GCM, using a separate key for each firm.
- Everyone signs in with a password and an authenticator app. Shared computers sign out after 30 minutes idle and 10 hours at most. People can see and end their own sessions.
- Eight wrong authenticator codes lock the account for 15 minutes, and guessing a password is stopped after eight tries from one place. Codes sent all at once count the same. Someone guessing from many places cannot lock a person out of the browser that person normally uses.
- Taking data out, adding people or changing their access, and changing security settings or bank details needs a fresh authenticator code, even for someone already signed in. A stolen open laptop is not enough.
- Each person gets ten recovery codes for a lost phone. Each works once, and using one sends an alert.
- A sign-in from a browser not used before, a new password, a new authenticator and new recovery codes each alert the person. Repeated reading of documents alerts the admins.
- One person can open 500 different documents a day unless the admin changes it. At the limit it stops until the next day.
- A firm can allow sign-in only from its own office addresses, with exceptions per person.
- Common and easily guessed passwords, and ones with the person's name in them, are refused.
- Files can be scanned for viruses before they are kept. This is optional and set up by whoever runs the server. While it is on and the scanner is down, no file is accepted.
- Files people upload are read by a separate process with no secrets and a cap on time and memory. A file built to freeze the server is dropped and nobody else notices.
- One upload link can send at most 2 GB a day, and all links of a firm together 20 GB.
- The app that faces the internet does not hold the database owner's password.
- **Operators**, who run the platform, sign in at a separate address with their own account and authenticator. They see each firm's name, first administrator, number of people and clients, and when it was last used. They cannot see a client, a document or a message, and cannot sign in to a firm. They can approve, suspend and resume firms, and each such act is logged.
- Removing a person ends their sessions immediately; their documents stay with the firm.
- Client upload links can only be used to send files, not to read them, and can be withdrawn.
- An approval link shows nothing until the last five characters of the PAN are typed. Five wrong tries close it, and it ends after 14 days.
- On the server, only the web server can be reached from the internet, and it cannot reach the database. The app cannot change its own files and has no administrator rights.
- Reminders name the documents needed, such as "Sales register, Nov 2026". They never carry a PAN or the documents themselves.
- The system never asks for or stores a client's portal password.

**What is recorded.** Every change is written to a log that cannot be edited, where each entry is chained to the one before. The chain is checked in full every night, and an admin can check it at any time. The log holds fingerprints of the data, not the data.

**How long it is kept.** Each document gets a keep-until date from the longest applicable period: audit papers, GST or income tax. The system refuses to delete it earlier. After a client leaves and that date passes, deletion is automatic and logged.

## Limits you should know

- **Names, PANs, figures and extracted document text are stored readable in the database.** They rely on the server's disk encryption, so the disk must be encrypted.
- **Whoever runs the server can technically reach everything on it.** The operator page does not give that access, but the server and its database do. There is no approval flow for it, so it has to be covered by contract and by the server's own logs.
- The audit log shows tampering; it cannot stop someone with full database control from destroying it. Keep backups elsewhere.
- Unless virus scanning is switched on, files are only checked for type. The Security page shows which it is. No scanner knows every virus.
- The last five characters of a PAN keep out someone who gets an approval link by mistake. They do not prove who answered, because anyone who knows the PAN can type them. An approval is a record, not a digital signature.
- Operators and firms are kept apart by the app and its key. Someone who took over the running app itself could act as an operator and read every firm's data.
- Two automated adversarial reviews were run during development. What they proved about access and sign-in was fixed and has tests, in `test/hardening.test.ts` and `test/defences.test.ts`. **No independent security test by people has been done. Arrange one before real client data goes in.**
- An administrator adding a person learns that an email address cannot be used, though not why. Each refusal is logged and there are at most ten a day.
- Limits on password guessing are kept in memory, so they start again when the app restarts.

## Sub-processors

| Who | For what | Where |
|---|---|---|
| [Hosting provider] | Server and storage | [City] |
| [Off-site backup provider] | Encrypted backups | [City] |
| [Email provider, if used] | Sending reminders | [City] |

# If something goes wrong

**The clock starts when anyone notices.** CERT-In must be told within **6 hours**, even if the facts are incomplete.

Fill in now: incident lead [name, phone]; deputy [name, phone]; lawyer or adviser [name, phone].

## First hour
1. Write down the time it was noticed, by whom, and what they saw.
2. Ring the incident lead.
3. Limit it:
   - **One account:** remove the person's access under Settings. Their sessions end at once.
   - **A client upload link:** on the client page, under Contacts, access and data, choose Cancel upload link.
   - **The server:** stop the app (`docker compose stop web app`). Do not delete or rebuild anything.
4. Keep the evidence: copy the logs, take a disk snapshot, run a backup.

## Within 6 hours
Report to CERT-In: incident@cert-in.org.in, 1800-11-4949 (check [cert-in.org.in](https://www.cert-in.org.in) for current details). Give the time noticed, the systems affected, what is known and a contact. Data breaches, data leaks, unauthorised access, compromised systems and malicious code are all reportable.

## Same day
1. Find out whose data was reached. Settings has the audit log: who, which client, when, from which address. The server log has every request.
2. The same page says whether the audit log is intact. Write down what it shows.
3. **If the software vendor noticed it, tell each affected firm.** The firm is responsible to its clients.
4. The firm, with its adviser, decides on telling clients and the Data Protection Board. The form and timing under the DPDP Rules 2025 must be confirmed with the adviser; these duties phase in during 2027.
5. Consider the duty of confidentiality to clients under the Chartered Accountants Act.

## Change the keys if they may have been seen
- Database and email passwords, and `INBOUND_SECRET`: change in `.env` (and in PostgreSQL), then restart.
- `MASTER_KEY`: **there is no tool for changing this yet.** Changing it by hand makes every document unreadable. Get a developer.
- Client upload links: cancel them client by client.

## Afterwards
Within a week, write what happened, what was reached, who was told and when, and what changes. Practise this page once a year.

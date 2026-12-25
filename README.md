# CA: practice operating system for an Indian chartered accountancy firm

This document is the product context for a firm-wide platform for a chartered accountancy practice in India. It is written to be handed to a coding agent as the single source of truth, so that the agent can build without coming back with questions. It describes the problem, the users, the feature surface, what the government systems actually allow, the data model, the legal obligations, and the parts that are genuinely hard.

Read section 12 first if you only have five minutes. It lists the assumptions this document could not verify.

## 1. What is being built, in one paragraph

One system where a CA firm keeps its entire practice: the client list and every entity inside each client group, how work arrives and who it is assigned to, what is due and when, what documents are still missing, where each engagement has reached, what the client has been told, and what has been billed. It pulls compliance status from the government portals the firm already uses (income tax e-filing, GST, MCA, TRACES, UDIN) so that a partner can see the state of the firm without opening fourteen browser tabs. It carries client conversation by email and WhatsApp next to the work it relates to.

The promise is not "AI for accountants". It is that a partner can answer, at 9am on the 12th of a month, three questions without asking anyone: what is due in the next ten days, which of those will miss, and who is overloaded. If the product does not answer those three questions reliably, nothing else in it matters.

## 2. Who this is for

A firm of roughly 15 to 120 people, with:

- 2 to 8 partners who own client relationships and sign attest reports.
- A layer of managers or paid assistants, each owning a set of clients and reviewing article work.
- 5 to 40 article assistants (CA students in training) doing the actual data entry, reconciliation, return preparation, and portal filing.
- 1 to 5 administrative staff handling front desk, document collection, DSC custody, and billing.
- 200 to 2,000 client entities, where one "client" in the firm's language is often a group: one proprietor with three GSTINs, a private limited company plus its two partners' individual returns, a trust, and an HUF.

Two things follow from that shape and they drive most design decisions.

First, the firm's real unit of work is not the client. It is the compliance obligation for a client entity for a period. A private limited company in July generates a GSTR-1 for June, a GSTR-3B for June, a TDS payment for June, a TDS return for Q1, a ROC filing if there was an event, and an ITR for the previous year in a different window. The same client appears six times in the same month with six different deadlines, six different reviewers, and six different document requirements. Any data model that treats "client" as the task will fail in the first busy season.

Second, the firm is a hierarchy of trust, not a flat team. Client confidentiality inside the firm is real: a partner's client list is commercially sensitive to the other partners, and article assistants move between clients. Access control is not a checkbox here, it is a product requirement that determines whether partners will adopt the system at all.

## 3. How a firm actually runs today, and where it breaks

This section is the problem statement. Each item is a failure that repeats every month.

### 3.1 Work arrives through every channel at once

A new client arrives by referral, usually by phone call to a partner, sometimes by a WhatsApp message to the front desk, sometimes by email to the firm's generic address. There is no intake form. The partner says yes, and the client's details arrive over the following three weeks in fragments: a PAN card photo, a GST certificate PDF, last year's ITR acknowledgement, a bank statement, a Tally backup.

The firm now has an obligation it has not recorded anywhere. The first GST return for that client is due on the 20th and no task exists. This is the single most expensive failure in a small firm: work that is owed but not tracked.

### 3.2 Assignment happens verbally and lives in one person's head

A partner assigns work by saying "you take care of Sharma ji's GST" in the corridor. The article assistant writes it in a personal notebook, or remembers it, or does not. When the partner asks on the 18th whether Sharma's 3B is done, the answer requires walking to a desk.

There is no view of who is carrying what. One assistant is on 90 filings and another is on 30, because nobody can see the load. Attrition in articleship is partly this.

### 3.3 Deadlines are tracked in Excel, and Excel is a list, not a system

The standard artefact in an Indian CA firm is a "compliance tracker" spreadsheet: rows are clients, columns are months, cells say "done" or "pending" or a colour. It is maintained by one manager, usually a week behind. It cannot answer "what is due in the next ten days across all clients and who owns each item" without a manual sort. It is not shared with the people doing the work, only with the partner who asks.

The spreadsheet also carries no state: it does not know that GSTR-1 for June was filed, that the acknowledgement ARN was received, that the client has not paid the fee, and that the client's ledger has not been reconciled.

### 3.4 Status is checked by logging into portals, one client at a time

To know whether a return was actually filed, a person logs into the income tax portal or the GST portal as that client, opens the relevant screen, and reads the status. Multiply by 200 clients and by four return types. Firms do this in a scramble at the end of every due-date week, and they do it by hand. Some firms employ one person whose entire job in the last week of the month is to check filings.

There is no push notification from any of these portals. There is no webhook. Status is discovered by polling, by a human.

### 3.5 Documents are collected over WhatsApp and lost in phone galleries

The client sends a photo of an invoice, a bank statement as a 40-page PDF photographed at an angle, a Tally backup as a zip, and a screenshot of a challan. These arrive on the assistant's personal WhatsApp, are saved to the phone, and are then uploaded somewhere or forwarded. When the assistant goes on leave or leaves the firm, the documents go with them.

The firm cannot answer "which documents did we receive from this client for FY 2025-26 and where are they". For an audit, that is a working-paper problem, not a convenience problem, because the firm has to be able to show what it relied on.

### 3.6 Review is a WhatsApp message and a printer

The assistant prepares the return, prints it or sends a PDF, the manager marks corrections by hand or by voice note, the assistant redoes it. The review chain leaves no record of who reviewed what version, what was asked for, and whether it was fixed. When a notice arrives two years later asking why a particular deduction was claimed, there is no trail beyond a file on someone's laptop.

### 3.7 Billing is decoupled from work

The firm quotes a fee at onboarding, then does unbudgeted work all year (a notice, a scrutiny assessment, an extra GST registration), and bills at year end from memory. Recoverable time is not captured because nobody fills timesheets. Partners routinely discover that a client consumed three times the quoted effort.

### 3.8 Growth is referral-only and unmeasured

New clients come from existing clients and from the partner's network. Nobody records where a client came from, what was quoted, whether the quote was accepted, or which referral source actually produces clients that stay. Marketing spend, if any, is untracked. There is no pipeline because there is no process.

### 3.9 The cost of all of this

The firm runs on the partner's memory and on one manager's spreadsheet. Every additional 100 clients adds a person, not a system. Growth is capped by the partner's ability to hold the whole picture in his head, and the picture degrades every time someone resigns.

## 4. Users and what each one needs

### 4.1 Partner (owner, signer)

Needs: a daily view of what is due and what is at risk across the whole firm; the ability to see any client's full history in one screen before a phone call; a queue of items waiting for his review or signature; fee and recovery position per client; and the ability to grant or remove access to a client for a specific person. Signs audit reports and certificates, so needs UDIN generation and DSC signing in the flow. Does not want to enter data. Will abandon the product within a week if the first screen is not the risk view.

### 4.2 Manager or paid assistant

Needs: the list of work they own, sorted by deadline, with the current blocker on each item ("waiting for client bank statement", "waiting for partner review", "filed, ARN pending"). Needs to assign work to article assistants and see the load balance. Needs a review queue where they can see what changed since they last looked. This is the heaviest user of the product and the one whose adoption decides whether it works.

### 4.3 Article assistant

Needs: today's list, on a phone as well as a desktop, with the exact document checklist for each task and a place to upload what the client sent. Needs to mark a task as blocked with a reason rather than as done. Needs to see the review comments on their own work and nothing else. Will use the product on a phone more than on a laptop. If it needs more than three taps to record progress, they will not do it, and the data will rot.

### 4.4 Admin and front desk

Needs: client onboarding, document collection follow-up, DSC register, fee invoices and receipts, and a record of every incoming call or message that turned into work. Needs to send the same reminder to forty clients without typing forty messages.

### 4.5 Client (external, limited access)

Needs: one place to see what is pending from them and to upload it, without learning a new system. In practice this means a link that works on a phone, no password if possible, and WhatsApp as the nudge channel. Must never see other clients, internal notes, review comments, or fee data about other work.

### 4.6 Principal or firm administrator

Needs: user management, role and permission templates, the audit log, data export, and the ability to prove to a client or a regulator who accessed what and when.

## 5. What the government systems actually allow, as of December 2026

This section decides the architecture. Everything here was checked against the department's own documentation in December 2026 unless marked otherwise. Do not assume any of it is stable: verify each item before you build on it, and treat every portal as a system that can change without notice and without an API version bump.

### 5.1 Income tax e-filing portal

There is no general-purpose public API. Third-party software files returns through the e-Return Intermediary (ERI) route.

The department recognises three ERI types: Type 1 files returns and forms using the department's own utility through the e-filing portal; Type 2 builds its own software and files through the API the department provides; Type 3 builds offline utilities. A "Firm of Chartered Accountants" is one of the applicant categories for ERI registration, along with companies, LLPs, firms of company secretaries, advocates and cost accountants. Registration is done on the e-filing portal and through Protean's ERI channel, and it needs the firm's PAN or TAN already registered on the portal and OTP verification to the registered mobile.

The published ERI API specification (version 1.1, first released October 2021, last revised November 2021) covers login and session establishment, prefill, validation, and submission of returns and forms. A registered Type 1 or Type 2 ERI gets access to a specific list of client services: filing ITR and other forms, viewing filed returns and forms, viewing Form 26AS and the Annual Information Statement, profile and bank and demat details, linking Aadhaar, registering as a representative assessee, outstanding demand, tax credit mismatch, rectification, condonation requests, responses to notices under sections 139(9), 143(1)(a), 154 and 245, ITBA notices, e-proceedings representation, the taxpayer ledger, e-Pay Tax, and grievances.

What this means for the product, plainly:

- To file returns inside the product, the firm must hold an ERI registration. The product cannot file on the department's behalf. The product is software the firm uses under the firm's own ERI status, or the product vendor itself becomes an ERI and the firm operates under that. The second route makes the vendor a regulated intermediary and every client relationship runs through the vendor's registration, which is a commercial and liability decision, not a technical one.
- Some services are marked "content based, one-time", meaning the data is fetched once and does not refresh by itself. Status does not arrive by push.
- Where the firm does not file through an API, the practical fallback is the department's JSON schema and utility: prepare the return as JSON, upload it, get an acknowledgement with an acknowledgement number. That number and the ITR-V are the evidence of filing. Any status board has to be built on stored acknowledgements and on periodic re-checks, not on a live feed.
- e-Verification is separate from filing. Returns are verified by Aadhaar OTP, net banking, bank account EVC, DSC, or by sending ITR-V to CPC Bengaluru. A product that files but does not drive verification to completion produces unverified returns, which are treated as not filed. This is a common and expensive failure.

### 5.2 GST

Direct API access to the GST system is not available to a firm or to a software vendor on request. Access runs through the GST Suvidha Provider (GSP) framework. GSPs are entities approved by GSTN that connect to GST system APIs and expose them onward; application providers (ASPs) build the user-facing product and sit on top of a GSP.

The published eligibility criteria for GSP 5.0 require, among other things, an Indian company or an MSME, or a partnership or LLP registered under the Indian Partnership Act 1932 or the LLP Act 2008; classification as an IT, ITES or BFSI company; average turnover of at least Rs 50 lakh over the last three financial years (relaxed for MSME firms on the turnover criterion); infrastructure for at least one lakh GST transactions a month; data security measures with certification; and a signed GSP agreement with GSTN with a five year term. Applications go through document verification and an STQC or authorised agency audit.

What this means:

- A CA firm cannot get GST API access by itself. It uses a product that sits on a GSP, or it uses the GST portal by hand.
- The taxpayer has to authorise the connection. In practice the client enables API access on the GST portal and approves the application or GSP. That authorisation is per GSTIN, can be withdrawn, and has to be renewed. Onboarding 200 GSTINs is therefore 200 separate authorisation events, each of which can fail silently.
- Return filing through the API follows the portal's own sequence: authenticate, save data, compute liability, offset credit and cash, file, and verify with an electronic verification code sent to the authorised signatory's phone. The last step needs a human with the client's phone or the client's cooperation. This is the hard constraint on "fully automated filing" and no product can design around it.
- E-invoicing runs on the Invoice Registration Portal (IRP) APIs, and e-way bill generation runs on the NIC e-way bill APIs. Both allow API access for taxpayers, transporters, GSPs and ERPs after testing on the pre-production environment and a request for API access. These are invoice-level systems used by the client's billing software, not by the CA firm's practice system. A practice system's job is to read what was generated and to reconcile, not to generate e-invoices for the client.
- Rate limits and session lifetimes are real. Treat every GST call as metered and design caching and retry around it rather than polling per screen view.

### 5.3 MCA21

Company and LLP filings (AOC-4, MGT-7, DIR-3 KYC, INC forms, charge forms) go through the MCA21 V3 portal. There is no public, documented API for filing. Programmatic read access to company master data exists through commercial resellers who maintain their own scrapers and data pipelines, and vendors do offer filing-status tracking built on top of the portal. Treat any MCA integration as either a paid third-party data feed or a browser automation against a portal that will break, and say so in the product rather than promising a stable integration. This item is the least verifiable of the four and should be re-checked before any build commitment.

### 5.4 TDS and TRACES

TDS returns are prepared with the department's return preparation utility or third-party software and uploaded as a text or CSV file with a control chart. Form 26AS and the AIS are viewable on the e-filing portal and through the ERI route. TRACES issues the consolidated TDS statement and the Form 16 and 16A files, and the justifications for defaults. There is no open public API for TRACES; access is through the portal with the deductor's credentials and DSC, or through approved software. Any automated reconciliation of TDS credits against client books is built on downloaded files, not on a live feed.

### 5.5 UDIN

Every certificate, report and attest function signed by a practising CA needs a Unique Document Identification Number, an 18-digit number generated on ICAI's UDIN portal. It has been mandatory for certificates since 1 February 2019 and applies across attest categories; CBDT validates UDIN on income tax forms and tax audit reports through an API link between the e-filing portal and the UDIN portal. UDIN can be generated at signing or within 15 days of the date on the certificate, not later. Bulk generation exists for certificates, up to 300 at a time, through an Excel upload. There is no public API for generating UDIN; a product can prepare the bulk file and record the numbers, but the generation itself happens on ICAI's portal.

### 5.6 Digital signatures

DSC tokens are issued by licensed certifying authorities and are physical USB tokens or, increasingly, cloud-based signing services. A firm holds a register of tokens: whose name, which class, expiry date, and which client entities it is registered against on which portal. Tokens expire, get lost, are left plugged into a shared machine, and are shared between people, which is both a security failure and, for attest work, a professional one. The product must treat DSC custody as a first-class feature: expiry alerts, custody assignment, and a log of every use.

### 5.7 The honest summary of portal integration

Of the four systems, only the income tax e-filing portal offers a documented API route a firm can use under its own registration. GST requires going through a GSP and per-GSTIN client authorisation with OTP verification at the end. MCA has no public API. TRACES and UDIN have none. None of them push status to you. So the product's status layer is: a polling engine with strict rate limits, a store of evidence (acknowledgement numbers, ARNs, UDINs, filed PDFs), and a human confirmation step where a human is unavoidable. Build the status board to be honest about which statuses are verified from the portal and which are reported by staff. Never show an unverified status in the same visual language as a verified one.

## 6. The feature surface

Grouped by what the firm does, not by what the software is called. Each group lists the minimum that makes it useful and the trap that makes it fail.

### 6.1 Client and entity master

The firm's client list, with entities nested under a client group. Each entity carries its legal name, entity type (proprietorship, partnership, LLP, private limited, public limited, trust, society, HUF, individual), PAN, TAN, CIN or LLPIN, GSTINs (there can be several, one per state of registration), IEC if any, registered address, state, and the professional tax and shop and establishment registrations where relevant.

Also: which partner owns the relationship, which manager runs it, the fee arrangement (fixed annual retainer, per-filing, hourly, or mixed), the fee amount, the billing cycle, the engagement start date, and the status of the engagement letter.

Trap: firms do not think in entities, they think in names. "Sharma" is a person, a proprietorship, and a private limited company with the same family name and three different PANs. Entity resolution is a core feature, not a database detail. Two GSTINs of the same legal person must be visibly the same client without collapsing their separate compliance obligations.

### 6.2 Intake and onboarding

A single intake form that a partner or the front desk fills in when a client says yes, capturing the source (referral, walk-in, digital, existing client), the scope discussed, the fee quoted, and the documents promised. From that one form, generate: the engagement letter, the document checklist, the client record, the compliance calendar for the entity type, and the first set of tasks.

Also: KYC capture (PAN, Aadhaar where held, address proof), the client's authorisation for the firm to act on the portals (the e-filing "authorise another person" flow, the GST API authorisation, the MCA login arrangement), and the record of who at the client signs.

Trap: onboarding is where the firm's compliance risk starts. A firm acting for a client without a signed engagement letter and without portal authorisation is exposed. The product should refuse to open filing tasks for an entity whose authorisations are not recorded, and say why.

### 6.3 Work intake, assignment and capacity

Work arrives from three sources: a compliance calendar rule (GSTR-3B for June, every year, due the 20th), a client request (a notice arrived, send us the reply), and an internal decision (this client needs an audit). All three should land in the same queue as a task with a type, an entity, a period, a due date, an owner, a reviewer, and a checklist.

The assignment view must show load, not just tasks: per person, how many open tasks, how many due in the next seven days, how many blocked, and the estimated effort. Assignment is drag and drop with a warning when the person is already over capacity for that week. The rule to enforce: no task without an owner and a due date.

Trap: the moment a system makes assignment feel like extra work, partners assign verbally and the system becomes a shadow of reality. Assignment has to be faster than the corridor conversation: one screen, keyboard first, and a shareable link that the assignee receives on WhatsApp.

### 6.4 The compliance calendar and recurrence engine

This is the heart of the product. A rule engine that, given an entity type, its registrations, its turnover band where the rule depends on it, and its state, generates the correct set of recurring obligations with correct due dates for each period, and adjusts when a due date is extended by a notification.

The obligations to model at minimum: ITR for individuals, firms, LLPs, companies and trusts, with the audit and non-audit due dates and the transfer pricing variant; tax audit report and the forms that follow it; TDS and TCS payments monthly, quarterly statements, and the certificates that follow; GSTR-1, GSTR-3B, GSTR-9 and 9C, CMP-08 and GSTR-4 for composition dealers, and IFF for QRMP filers; ROC annual filings (AOC-4, MGT-7 or 7A, DIR-3 KYC); GST registration and amendment deadlines where relevant; professional tax in states that levy it; and the firm's own internal deadlines, which are always earlier than the statutory ones and are the ones that actually matter.

The engine must support: a per-client override (this client's books arrive late every year, so start three weeks earlier), a per-firm offset (internal due date is seven days before statutory), a holiday and weekend shift rule, and an extension event that moves a whole set of due dates with one action and leaves a record of why.

Trap: the due date table is the most valuable asset the product holds and the easiest to get wrong. It changes by notification, sometimes weeks before the date. Treat it as versioned data with an effective date, not as code, and make it editable by the firm's own administrator with an audit trail.

### 6.5 Document collection

For each task, a document checklist generated from the task type and entity type, not typed by hand. Each checklist item has a state: not asked, asked on a date, received, rejected with a reason, waived with a reason and the name of who waived it.

Channels: an upload link the client can open on a phone with no login, email capture on a dedicated address per client or per task, and WhatsApp where the firm has a business account. Everything received is filed against the checklist item, with the original file kept, a preview, and a checksum so a re-upload does not create a duplicate.

Chasing is the feature that gets used most. A single action sends the outstanding list to the client on the channel they actually read, on a schedule the firm sets, with a record of every reminder sent and every read where the channel reports it.

Trap: clients send documents to a person's personal WhatsApp. The product cannot stop that, so it must make forwarding into the system trivial (a share target, a WhatsApp forward to a firm number, an email alias) and it must never make the assistant choose between speed and compliance.

### 6.6 Portal status and filing evidence

A connection layer per portal, holding credentials or authorisations encrypted, a polling schedule per client, and a normalised status per obligation: not started, in preparation, prepared, under review, approved, filed, verified, defect raised, notice received.

Every status change must carry evidence: the acknowledgement number for an ITR, the ARN for a GST return, the SRN for an MCA filing, the UDIN for an attest document, the filed PDF, and the timestamp. A status without evidence is a claim by a human and must be labelled as such.

Trap: portals log out, change their DOM, add captchas, and rate limit. Store credentials only where the firm has explicitly authorised it and the client has authorised the firm, encrypt at rest with per-firm keys, never log a credential, and always allow the firm to switch a client to manual status entry. Design the system to work with zero portal access on day one, because that is the state it will be in for the first month.

### 6.7 Review and sign-off

A maker-checker chain per task type: preparer, reviewer, signer. Version the working file at each handoff. Comments attach to the version, not to the task, so a correction can be tied to what it corrected. The reviewer sees a diff summary of what changed since their last review, not the whole file again.

For attest work, the sign-off step produces the UDIN and records it against the document, along with the DSC used. The product should prevent a document being marked complete without a UDIN where a UDIN is required.

Trap: review is where partners spend their time and where they will judge the product. If the review screen is a PDF viewer with a comment box, the partner will go back to printing. Give them the numbers that changed, the checklist items that were waived, and the client's open items, in one view.

### 6.8 Client communication

Email and WhatsApp in one thread per client entity, with every message linked to the task it concerns. Templates for the recurring asks (documents pending, return filed with ARN, fee due, notice received). Full text search across all client communication, because the answer to "what did we tell them about the 3B" is usually in a message from four months ago.

WhatsApp is not a simple integration. The official route is the WhatsApp Business Platform, which requires a business account, a phone number dedicated to the business, pre-approved message templates for anything sent outside a customer service window, and opt-in from the recipient. Free-form messages are only allowed inside the 24 hour customer service window that opens when the client messages the firm. Anything built on unofficial WhatsApp libraries will get the firm's number banned and the client's data exposed. Say this in the product documentation and in the sales conversation.

Trap: a firm's WhatsApp is a shared phone, not a person. Multi-agent handling of one number, with attribution, is required or messages get answered twice or not at all.

### 6.9 Billing, work in progress and collections

Time and effort captured against tasks, with a default estimate per task type so that unbilled work becomes visible without asking anyone to fill a timesheet. A fee schedule per client. Invoices raised per engagement or per period, with GST applied correctly (18 percent on professional services, with the place of supply rules), receipts recorded, and an ageing view. A monthly view of work done versus fee earned per client, which is the number that tells a partner which clients to reprice or drop.

Trap: firms do not want a full accounting system here. They already have Tally. The product should produce the invoice data and the ageing, and export cleanly, rather than trying to become the books of account.

### 6.10 Growth

A pipeline of prospective clients with source, stage, quoted fee, and outcome. A referral register: which existing client or contact referred which new client, and what that referral produced in fees. Templates for proposals and fee quotes, generated from the scope. A simple view of which acquisition channel actually produces retained clients, which no firm currently knows.

Trap: partners will not maintain a CRM. The only version of this that gets used is one where the pipeline is a by-product of the intake form and the proposal document the firm already sends.

### 6.11 Reporting and the partner's morning screen

One screen, opened first thing: work due in the next ten days, split by at-risk and on-track; filings filed but not verified; notices received in the last seven days; documents outstanding for more than seven days; clients with fees overdue beyond 60 days; staff over capacity this week. Every number links to the list behind it.

Trap: dashboards that cannot be drilled into are decoration. Every count must open the exact set of records that produced it.

### 6.12 Administration, permissions and audit

Role templates for partner, manager, article, admin and client. Per-client access grants on top of roles, because a manager may only see the clients they own. An immutable audit log of every read and write on client data, exportable, because a firm facing a client dispute or an ICAI query needs to show who did what. Data export per client in a portable format, and deletion on exit with a record of what was deleted.

## 7. The data model

Written to settle arguments. Field lists are the minimum; add freely, remove with care.

### 7.1 Core entities

**Firm**: id, legal name, firm registration number (ICAI), PAN, TAN, address, states of practice, logo, default internal lead time in days, timezone (Asia/Kolkata).

**User**: id, firm_id, name, email, phone, role, ICAI membership number where applicable, designation, date of joining, status, DSC token reference, last login. A user can hold more than one role, but a role determines the default permission set.

**ClientGroup**: id, firm_id, display name, primary partner user id, primary manager user id, source (referral, walk-in, digital, other), referral client id where the source was an existing client, status (prospect, active, dormant, exited), onboarding date, exit date.

**Entity**: id, client_group_id, legal name, entity type, PAN, TAN, CIN or LLPIN, date of incorporation, registered address, state, turnover band (used by rules), status. One client group has many entities.

**Registration**: id, entity_id, type (GSTIN, IEC, PT, S&E, other), identifier, state, registration date, cancellation date, status. GSTINs live here, not on the entity, because there can be several and each has its own filings.

**Contact**: id, client_group_id or entity_id, name, role at the client, phone, email, WhatsApp number, is_primary_for (documents, approvals, payments), consent flags per channel.

**Engagement**: id, entity_id, engagement type (statutory audit, tax audit, ITR, GST retainer, ROC, certification, advisory, notice representation), period (financial year or month), fee arrangement, fee amount, start and end dates, engagement letter document id, status. The engagement is the commercial container; the task is the unit of work.

**Obligation**: id, entity_id, engagement_id, obligation type, period, statutory due date, internal due date, applicable rule id, status, filed_at, evidence reference. This is the object the compliance calendar generates.

**Task**: id, obligation_id, title, task type, assigned_to, reviewer_id, status (not started, in progress, blocked, in review, approved, filed, verified, closed, cancelled), priority, estimate_minutes, actual_minutes, blocked_reason, created_at, due_at, completed_at.

**TaskTemplate**: id, task type, applicable entity types, checklist template id, default estimate, default lead time, required reviewer role, requires_udin (boolean), requires_dsc (boolean).

**ChecklistItem**: id, task_id, label, required (boolean), state, requested_at, received_at, received_document_id, waived_by, waived_reason.

**Document**: id, firm_id, entity_id, task_id nullable, uploaded_by, source (upload, email, whatsapp, portal), original filename, mime type, byte size, storage key, checksum, version, received_at, retention_until, is_client_visible (boolean). Documents are immutable; a new version is a new row linked to the previous.

**PortalConnection**: id, entity_id, portal (incometax, gst, mca, traces, udin), credential_reference (never the secret itself), authorised_by, authorised_at, expires_at, last_polled_at, last_status, health. Secrets live in a separate encrypted store keyed per firm.

**FilingRecord**: id, obligation_id, portal, acknowledgement_type (acknowledgement number, ARN, SRN, UDIN), acknowledgement_value, filed_at, filed_by, evidence_document_id, verification_status, verification_method, verified_at.

**ReviewEvent**: id, task_id, version, reviewer_id, action (approved, returned with comments), comments, created_at.

**Message**: id, entity_id, thread_id, channel (email, whatsapp), direction, from_address, to_addresses, body, attachments, sent_at, provider_message_id, linked_task_id, read_at.

**Invoice**: id, client_group_id, engagement_id, number, date, line items, taxable value, GST amount, total, due_date, status (draft, sent, part paid, paid, overdue, cancelled), receipt references.

**AuditLogEntry**: id, firm_id, actor_user_id, action, object_type, object_id, before_hash, after_hash, ip, user_agent, created_at. Append only.

### 7.2 Rules the schema must enforce

- Every obligation belongs to an entity and a period. There is no obligation without a period.
- Every task belongs to an obligation or is explicitly ad hoc. Ad hoc tasks carry a reason.
- A task cannot move to filed without a FilingRecord or an explicit "filed manually" record naming the person.
- A task requiring UDIN cannot move to complete without a UDIN value.
- A document cannot be deleted while a task or an audit trail references it; it can be superseded.
- An entity cannot have two open obligations of the same type for the same period.
- Access to any object resolves through client group ownership plus explicit grants. No object is readable by default.

### 7.3 Identifiers and matching

PAN is the primary key of a legal person. GSTIN contains the PAN plus a state code plus an entity number, so a GSTIN can be parsed back to a PAN. TAN is per deductor, and one PAN can have several TANs. CIN and LLPIN are per company or LLP. Build a matcher that proposes entity links from these identifiers and never merges automatically; a wrong merge of two family members' records is a confidentiality breach inside the firm.

## 8. Security and compliance obligations that come with holding client financial data in India

This is not a "nice to have" section. A firm that puts its client data into a system is the party that answers to the client, to ICAI and, from 2027, to the Data Protection Board. The product has to make the firm look careful, not exposed.

### 8.1 The Digital Personal Data Protection Act, 2023 and the Rules of 2025

The DPDP Act 2023 and the Digital Personal Data Protection Rules 2025, notified on 13 November 2025, apply. Implementation is phased over eighteen months: the Data Protection Board first, Consent Managers within a year, and the substantive obligations on Data Fiduciaries, including data principal rights, security safeguards and breach notification, within eighteen months of notification. Work on the assumption that the main obligations bite during 2027 and that a product shipped in 2026 must be ready before then.

What the Act requires of a Data Fiduciary, and how it maps to this product:

- Lawful purpose and notice. The firm must tell the client what personal data it collects, why, and how to withdraw consent. The product should generate and version that notice per firm and record acceptance per client.
- Purpose limitation and data minimisation. Collect what the engagement needs. Do not ask for Aadhaar numbers, family details or salary data unless a specific filing needs them.
- Accuracy. The firm is accountable for the accuracy of data it holds and uses. Client-provided data should be visibly marked as client-provided until verified.
- Security safeguards, with encryption or masking named in the Rules. Encryption at rest and in transit, field-level masking for PAN and bank details in logs and support views, and access logging.
- Breach notification. Notify affected data principals and the Data Protection Board. Penalties under the Act run up to Rs 250 crore, decided on the nature of the breach, the harm, the safeguards in place, severity and recurrence. That number is the reason this section exists.
- Erasure on withdrawal, unless retention is required by law. This is the hard one, because Indian tax and audit law requires retention (see 8.3). The product needs a retention policy engine that distinguishes "we may keep this" from "we must keep this", and refuses deletion where a statutory hold applies, with a record of the hold.

Role question the product must settle explicitly: when a firm processes a client's own customers' data (for example a client's sales ledger with customer names and phone numbers), the client is the Data Fiduciary and the firm is a Data Processor, and the firm needs a contract with that client that sets out the processing. The product should support both postures per client, because a firm is a fiduciary for its own relationship data and a processor for data inside the client's books.

Cross-border transfer: the Act allows transfer outside India except to countries the Government restricts by notification. The Rules and later notifications govern specifics. Practically, most Indian firms will want client data to stay in India, and several large clients will contract for it. Host in India, and make the region a stated fact, not an implementation detail.

### 8.2 CERT-In directions

CERT-In's directions of 28 April 2022 under section 70B(6) of the IT Act apply to service providers, intermediaries, data centres and body corporates. The operative obligations for a SaaS product: report specified cyber security incidents to CERT-In within six hours of noticing them, maintain logs for a rolling 180 days within Indian jurisdiction, and synchronise systems to NIC or NPL time sources. Build the incident runbook and the log retention period to those numbers from day one, because retrofitting log retention is painful.

### 8.3 Retention obligations that conflict with deletion

Three clocks run at once:

- Audit and assurance documentation: ICAI's SQC 1, as amended by the Council in August 2009, sets the retention period for engagement documentation at ordinarily no shorter than seven years from the date of the auditor's report, or the date of the group auditor's report if later. SA 230 carries the same rule for audit documentation.
- Income tax: books of account and documents under the Income Tax Act must be preserved for the period the Act specifies for the relevant assessee and assessment year. Treat this as a per-client computed retention date, not a fixed number of years typed into a field.
- GST: records under the CGST Act must be retained for the period specified in that Act (commonly understood as 72 months from the due date of the annual return for the year concerned). Verify the current text before encoding it.

The product must compute a retention-until date per document as the maximum of the applicable clocks, and block deletion before it. Deletion after it should be a scheduled, logged job, not a button.

### 8.4 ICAI professional obligations

Confidentiality is a disciplinary matter, not a preference. Clause 7 of Part I of the Second Schedule to the Chartered Accountants Act treats a member in practice as guilty of professional misconduct if he discloses information acquired in the course of a professional engagement to any person other than the client, without the client's consent, except as required by law. The Code of Ethics (2026 volumes) states the confidentiality principle in the same terms, including the duty to be alert to inadvertent disclosure, which covers a shared screen, a forwarded email, and a misconfigured notification.

What this means inside the product:

- Access to a client's data is per person and per client. A partner must not be able to read another partner's client data by default, because that is a disclosure inside the firm. Make it a configurable policy, defaulting to restricted.
- Notifications must not carry client data. "Sharma ji: 3 documents pending" is fine; "Sharma ji: PAN ABCDE1234F, bank statement attached" is a disclosure to a lock screen.
- Support access by the vendor must be logged, time-boxed and approved by the firm, and the firm must be able to see the log.
- Exit offboarding: when an article assistant leaves, their access ends the same day and their documents stay with the firm. The product must make that automatic.

Adjacent obligations to confirm with the firm's own compliance adviser before encoding: the scope of the Prevention of Money Laundering Act obligations that apply to chartered accountants acting in specified capacities (client due diligence and suspicious transaction reporting), and any firm-level policy on where client data may be stored. Do not guess at these; the product should expose them as configurable policy rather than hard-coded assumptions.

### 8.5 Minimum security baseline for the build

- Tenant isolation per firm, enforced at the data layer and tested, not only in application queries.
- Encryption in transit with TLS 1.2 or better, and at rest with per-firm keys, so that one firm's key compromise does not open another's data.
- MFA for all staff accounts, with a session policy that expires on shared machines, and device-level session listing so a user can see and kill sessions.
- Secrets for portal credentials in a dedicated secrets store, never in the application database, never in logs, never in an error report. Rotate on staff exit.
- Append-only audit log with hash chaining so tampering is detectable, retained for the longer of the statutory period and 180 days.
- Backups encrypted, tested for restore on a schedule, with a stated recovery point and recovery time objective. A firm's busy season is not the time to discover the backup was never restorable.
- No client data in third-party analytics, error trackers or model training. If a language model is used for extraction, use a deployment with a contractual no-training guarantee and redact before sending where possible.
- A written data processing agreement with each firm, naming the firm as Data Fiduciary and the product as Processor, with the sub-processor list and breach notification timelines.
- A published security page the firm can show its own clients, because firms get asked "where is our data" in vendor questionnaires and lose engagements when they cannot answer.

## 9. The hard problems that decide whether this ships

Ordered by how likely each is to kill the product.

**9.1 Portal access that is legitimate, durable and honest.** Every shortcut here (storing client portal passwords, scraping with headless browsers, unofficial WhatsApp libraries) creates a liability for the firm and a ban risk for the account. The legitimate routes are narrow: the firm's own ERI registration for income tax, a GSP for GST, paid data feeds for MCA. Decide early whether the product is the firm's tool (firm holds the registrations) or the vendor's platform (vendor holds them and the firm operates under it). The second is a regulated position and changes the company, not just the code.

**9.2 The client's phone is in the loop.** GST filing ends with an EVC sent to the authorised signatory's phone. Aadhaar e-verification of an ITR needs the client's OTP. DSC signing needs a token and a PIN. There is no design that removes the client from these steps. The product must turn that from a failure into a workflow: request the OTP, track that it was requested, wait, record who entered it, and escalate when the client does not respond. Any promise of "zero touch filing" is false and will be found out in the first month.

**9.3 Getting the assistant to record what they did.** The system's value is exactly proportional to how completely the work is recorded, and the person recording it is the least senior, most time-pressed user, on a phone. Every design decision should be tested against: can this be done in three taps while standing in a corridor. Voice input, WhatsApp-to-task, and defaults that are right most of the time matter more than a rich form.

**9.4 Document collection from clients who do not cooperate.** The client is not a user of the product and does not want to be. The realistic channel mix is WhatsApp for the nudge, a no-login upload link for the file, and email as the record. Making the upload link work on a low-end Android phone on a weak connection, with a 40-page photographed PDF, is a real engineering problem in compression, chunked upload and resumability, and it is the difference between 60 percent and 90 percent collection rates.

**9.5 Confidentiality inside the firm.** Multi-partner firms have competing client books. The permission model has to support a partner who is not allowed to see another partner's clients, while the firm's administrator can see everything, and while an assistant who moves between teams loses access to the old team on the day of the move. Getting this wrong once loses the firm.

**9.6 Busy season load.** Load is not uniform. It spikes on the days before the 11th, 15th, 20th and 31st of each month, and it spikes hard in July, September, October and November, and again at the end of every quarter. The product must be sized for the peak, and must degrade gracefully: the task board and document upload are the two things that must never be down during a peak, even if reporting, search and integrations are unavailable.

**9.7 Migration from Excel and from whatever the firm uses now.** The firm's existing tracker is the real specification of its process, and it is inconsistent, personal, and full of exceptions. Import it, do not fight it: accept a messy spreadsheet, map columns, and keep the original as an attachment to the client record. A firm that cannot import its history will not switch.

**9.8 Review integrity.** The audit trail is only worth something if it cannot be edited by the person it incriminates. That means append-only events, versioned documents, and a review step that records what was seen. It also means the product must be honest when a step was skipped, rather than showing a green tick for a status somebody typed.

**9.9 Willingness to pay.** The comparable products in this market sell to firms at roughly fifteen to twenty thousand rupees a year for income tax, GST and TDS modules, with practice management as an add-on, and many firms run on Excel because even that feels expensive. The buyer is a partner who is conservative with software and who will ask "what does this replace". The answer has to be a headcount argument: this replaces the person who spends the last week of every month checking portal statuses, and it stops the missed-filing penalty, which is larger than the subscription.

**9.10 On-premise pressure.** Some firms, and some of their larger clients, will refuse a cloud product for client financial data. Decide whether to offer a single-tenant deployment from the start or to lose those firms. Retrofitting single-tenancy later is a rewrite.

**9.11 Extraction from Indian financial documents.** Bank statements from a dozen banks, invoices in every format, Tally backups, scanned challans, handwritten ledger notes. Extraction is useful and will be wrong sometimes. In this domain a wrong number is a wrong tax return. Any extraction must show its source region on the original document and require a human confirmation before the number enters a filing.

## 10. Build order

Sequenced so that each phase is usable by a real firm on its own, and so that the riskiest assumption is tested earliest.

**Phase 0, two to three weeks: the spine.** Client group, entity, registration, obligation, task, user, role, permission. The compliance calendar rule engine for the four or five obligation types that cover most of a firm's volume (GSTR-1, GSTR-3B, ITR non-audit, ITR audit with tax audit, TDS quarterly). The partner morning screen and the assistant's phone list. No integrations at all. Success test: one firm's real client list loaded, one month of real due dates generated, and the assistant prefers it to the notebook.

**Phase 1, four to six weeks: documents and chasing.** Checklist templates per task type. No-login upload links. Email capture. Reminder scheduling with a record of every send. The document viewer with searchable text for PDFs. Success test: a firm collects a full month of documents through the product and the assistant stops using personal WhatsApp for new work.

**Phase 2, four weeks: review, evidence and UDIN.** Versioned documents, review events, maker-checker, filing records with acknowledgement numbers and ARNs, UDIN capture, DSC register with expiry alerts. Success test: a partner signs off a batch of returns without printing anything.

**Phase 3, six to eight weeks: portal status.** Income tax first, through the firm's ERI registration, polling on a schedule with evidence stored. GST second, through a GSP, with per-GSTIN authorisation tracking. Manual status entry remains available per client at all times. Success test: the status board matches what a person finds by logging in by hand, on a sample of fifty obligations, and says so when it cannot.

**Phase 4, four weeks: money.** Fee schedule, WIP from estimates and actuals, invoices with GST, ageing, and export to the firm's accounting software.

**Phase 5, ongoing: growth and intelligence.** Pipeline from intake, referral attribution, proposal generation, and extraction from documents with human confirmation. This phase is where the product becomes hard to leave, but it is worthless before the earlier phases work.

## 11. What this is not

- Not the firm's books of account. The client's books live in Tally or similar; the firm's own books live in the firm's accounting software. This product produces invoices and consumes summaries, it does not become a ledger.
- Not a GST filing engine built from scratch. Filing goes through a GSP or the portal; this product orchestrates and records.
- Not an e-invoicing or e-way bill generator for the client's business. That belongs in the client's billing software.
- Not payroll, not HR, not attendance, not a document management system for the client's own files.
- Not an advice engine. It can surface what is due and what changed. It must not generate a tax position that a partner has not reviewed.
- Not a marketplace of CAs, and not a client-facing app that disintermediates the firm. The firm is the customer and the client relationship belongs to the firm.
- Not a mobile app on day one. A responsive web app that works on a phone is the correct first build; native apps come after the workflow is settled.

## 12. What is uncertain, and what to verify before building on it

Read this list before treating anything above as settled.

1. **MCA21 programmatic access.** There is no public, documented API for company filings. Vendor claims of an "MCA API" are resale of scraped data. The exact limits of any approved access are unverified here. Confirm before promising any MCA integration.
2. **ERI registration mechanics and cost.** The categories and the three ERI types are documented on the income tax portal and through Protean's ERI channel. Fees, processing time, and whether a firm of a given size is practically granted Type 2 access were not verified. Confirm with the department or with a firm that holds one.
3. **GSP commercial terms.** The eligibility criteria for GSP 5.0 are published. What a GSP charges an ASP, and whether a GSP will onboard a small practice-management vendor, is commercial and unknown. Confirm with two or three GSPs before designing around it.
4. **GST authorisation mechanics at scale.** The taxpayer-side API authorisation and its expiry behaviour were confirmed only through vendor documentation, not from GSTN's own current documentation. Verify on a real GSTIN.
5. **DPDP operational detail.** The eighteen month phase-in and the substantive obligations are confirmed from a Government answer in Parliament (August 2026). The exact form of breach notification, the consent manager interface, and the restricted-country list are not. Re-read the Rules before shipping the compliance features.
6. **Retention periods.** SQC 1's seven years for audit documentation is confirmed from ICAI's own announcement. The Income Tax Act and CGST Act periods must be read from the current text per assessee type; the 72 month GST figure in circulation should be verified against the Act.
7. **PMLA obligations for CAs.** The scope of client due diligence and reporting obligations for chartered accountants acting in specified capacities is not verified here. Confirm with a compliance adviser before encoding any AML workflow.
8. **Due dates.** Every statutory due date in this document is illustrative. Due dates move by notification, sometimes with weeks of notice, and vary by assessee type and turnover. Encode them as versioned data with an effective date, and verify each one against the department's current notification before a firm relies on it.
9. **Firm size band and pricing.** The 15 to 120 person band and the fifteen to twenty thousand rupee annual price point for comparable software come from vendor listings and forum discussion, not from a survey. Treat as a starting hypothesis for the first ten customer conversations.
10. **Whether firms will accept a shared cloud.** Unknown until asked. Ask the first ten firms directly, before choosing the deployment model.

## 13. Sources checked for this document

All read on 24 December 2026.

- Income tax e-filing portal, ERI services available (types of ERI and the client services list): https://www.incometax.gov.in/iec/foportal/help/eri/servicesavailable
- Income tax e-filing portal, ERI registration steps: https://www.incometax.gov.in/iec/foportal/help/eri/registration
- Income tax e-filing portal, API specifications index (ERI API Specification v1.1, first release 29 October 2021, latest 17 November 2021): https://www.incometax.gov.in/iec/foportal/api-specifications
- Protean, ERI instructions and applicant categories: https://tin.tin.proteantech.in/eri/eri-instructions.html
- GSTN, GSP ecosystem: https://www.gstn.org.in/gsp-ecosystem
- GSTN, eligibility criteria for GSPs 5.0: https://gstn.org.in/assets/mainDashboard/Pdf/eligibility-batch-5.pdf
- NIC, e-way bill API documentation: https://docs.ewaybillgst.gov.in/apidocs/introduction.html
- ICAI, UDIN FAQs: https://udin.icai.org/faqs
- ICAI, amendment to SQC 1 on retention of engagement documentation: https://www.icai.org/post/announcement-on-amendment-to-sqc-1-retention-period-for-engagement-documentation-working-papers-21-08-2009
- ICAI Code of Ethics, Volume I and II (2026), including Clause 7 of Part I of the Second Schedule and the confidentiality principle: https://ethics.icai.org/
- MeitY, DPDP Rules 2025 and enforcement timeline: https://www.meity.gov.in/documents/act-and-policies/enforcement-timeline-for-the-dpdp-act-2025-gDOxUjMtQWa
- Lok Sabha Unstarred Question 3943, answered 12 August 2026, on DPDP implementation phases: https://sansad.in/getFile/lsapps/loksabhaquestions/annex/188/AU3943_458sox.pdf
- CERT-In directions under section 70B(6) of the IT Act, 28 April 2022: https://www.cert-in.org.in/PDF/CERT-In_Directions_70B_28.04.2022.pdf
- WhatsApp Business Platform, message templates and the customer service window: https://developers.facebook.com/docs/whatsapp/cloud-api/guides/send-messages

## 14. If you are the coding agent building this

Start with 6.4 (the compliance calendar), 7 (the data model) and 10 (the build order). Build the spine before any integration. Assume no portal access for the first month and make the product useful anyway. Put the assistant's phone view and the partner's morning screen in the first release, because those two screens decide whether the firm keeps using it. When a requirement in this document conflicts with what you find in the live portal documentation, the live documentation wins, and tell the user which line of this file is now wrong.

## 15. What has been built

Phases 0, 1, 2 and 4 of section 10, part of phase 5 (enquiries, referrals, proposals, and acknowledgement numbers read from uploaded files for a person to confirm), and phase 3 as manual status with evidence.

Added beyond the specification: many firms on one installation, with registration and an operator page; permissions per person; firms of a lakh of clients or more; invoices for many clients at once; types of work a firm makes up for itself; client approval of figures before filing; discussion on each piece of work; notices; staff leave that counts against the week; a morning email; a public front page with live due dates; search across everything; a firm's own logo and UPI payment code on its invoices; and a first-week checklist and help for new firms.

- **GSTR-2B against the purchase register,** bill by bill, from the two files a firm already has. It shows the credit both support, the suppliers who have not reported, and carries unreported bills into next month's check.
- **Due dates beside the law.** Each rule shows its section, the words, a link, and how well it is sourced, and a person confirms them one at a time.
- **The cost of a missed date,** estimated from the daily fee, its limit and any waiver.
- **A filing record** on the firm's letterhead for a client or a bank, which shows late and open filings as well.

Not built, because each needs something only the firm or vendor can get:

- **GST and Income Tax portal connections:** a GSP contract and ERI registration.
- **Sending WhatsApp messages by itself:** a Meta business account and approved templates. Until then a person sends each prepared message with one tap.
- **ICAI's bulk UDIN file:** its template has to be downloaded from the member's own UDIN login. UDINs are recorded one at a time.

- [Running it](docs/operations.md): try the demo, put it on a server, back it up
- [Due dates](docs/due-dates.md): where each rule comes from and which to check first
- [Security](docs/security.md), [incident runbook](docs/incident-runbook.md) and [data processing agreement outline](docs/data-processing-agreement.md)

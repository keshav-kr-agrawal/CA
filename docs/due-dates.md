# Due dates: where each rule comes from

Read on 24 and 25 December 2026. For each rule, `server/engine/law.ts` holds the section, the words, a link and how well it is sourced. The Due dates page shows the same beside the rule until the firm changes that date. **Every rule starts unconfirmed.** The morning screen says so until a named person at the firm checks each one, which they can do one at a time from that page.

| Level | Meaning | Rules |
|---|---|---|
| Read on a government site | The words were read there | 28: all GST, most returns, TDS and TCS statements, tax audit, most company filings |
| Read in a copy | The words were read on a law publisher's site, because the official page refused to open | 15: TDS and TCS payments and certificates, advance tax, audit with transfer pricing, LLP-8, DPT-3, Maharashtra monthly and Karnataka professional tax |
| Secondary | Reported, not read in the rule | Maharashtra yearly professional tax |
| Not settled | Check before relying on it | MGT-7A for one-person companies; professional tax in West Bengal, Gujarat and Telangana |

The rules start as a copy of `server/engine/catalogue.ts`. After a firm is created, only its own copy counts. Edit it on the Due dates page; do not change the code.

When a later release corrects a starting rule, the daily run (`server/engine/refresh.ts`) corrects it for firms that never confirmed or changed it. A firm that did is shown both versions on the Due dates page and chooses. An extension is entered there as an event, so the original date is kept.

## Moved for this year

| What | Original | Now | Source |
|---|---|---|---|
| Tax audit report, AY 2026-27, companies included, except where transfer pricing applies | 30 Sep 2026 | 21 Oct 2026 | [CBDT Circular 7/2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-09/Circular-7-2026.pdf) |
| ITR for the same group, and partners in audited firms | 31 Oct 2026 | 21 Nov 2026 | Same circular, [portal notice](https://www.incometax.gov.in/iec/foportal/latest-news/11961), [summary](https://www.india-briefing.com/news/india-cbdt-extends-itr-due-date-tax-audit-cases-ay-2026-27-47142.html/) |
| AOC-4, FY 2025-26 | 30 days from the AGM | Same date; no additional fee until 31 Dec 2026 | MCA General Circular 05/2026, [summary](https://ebizfiling.com/blog/aoc-4-and-mgt-7-due-date-extension/) |
| MGT-7 and 7A, FY 2025-26 | 60 days from the AGM | Same date; no additional fee until 31 Jan 2027 | Same circular, [summary](https://www.taxaj.com/learn/mca-extends-aoc-4-mgt-7-due-date-fy-2025-26/) |

The two income tax extensions are **not** entered for a new firm. They are offered under Due dates, Extensions, for about five months after the new date, and one press records them. The two MCA waivers do not move a date, so they appear in the late-fee estimate instead. After a waiver ends, the fee runs from the original date.

## Income tax and TDS

The Income-tax Act 2025 and Income-tax Rules 2026 apply from 1 April 2026, and most forms have new numbers.

| Old | New | | Old | New |
|---|---|---|---|---|
| 24Q | 138 | | 16 | 130 |
| 26Q | 140 | | 16A | 131 |
| 27Q | 144 | | 27D | 133 |
| 27EQ | 143 | | 3CD | 26 |
| 26AS | 168 | | 3CEB | 48 |

| Rule | Date used | Source |
|---|---|---|
| ITR, no business income | 31 July | [Finance Act 2026 dates](https://taxguru.in/income-tax/ay-2026-27-itr-due-dates-finance-act-2026.html) |
| ITR, business, no audit | 31 August, from AY 2026-27 | Same |
| ITR, audit or company, or a partner in an audited firm | 31 October | Same |
| ITR, transfer pricing | 30 November | Same |
| Tax audit report (Form 26) | One month before the return: 30 September, or 31 October with transfer pricing | [Form 26 FAQs](https://www.incometaxindia.gov.in/documents/d/guest/form-26-faqs) |
| TDS and TCS payment | 7th; 30 April for March | [Rule 218](https://www.incometaxindia.gov.in/w/rule-218-1) |
| TDS and TCS statements | 31 Jul, 31 Oct, 31 Jan, 31 May | [Form guide](https://taxguru.in/income-tax/quarterly-tds-tcs-statements-forms-138-140-144-143-rpu-fvu.html), [news report](https://www.businesstoday.in/personal-finance/story/tds-tcs-compliance-deadlines-in-october-and-november-2026-key-dates-and-forms-to-know-564177-2026-10-28) |
| TDS and TCS certificates | 15 days after the statement; salary, 15 June | [Rule 215](https://www.incometaxindia.gov.in/w/rule-215-1) |

## GST, company law and professional tax

| Rule | Date used | Source |
|---|---|---|
| GSTR-1, 3B, IFF, PMT-06, CMP-08 | 11th, 20th (QRMP 22nd or 24th), 13th, 25th, 18th | [Calendar](https://sovos.com/in/blog/gst-due-dates-compliance-calendar-december-2026/), [second calendar](https://busy.in/business-updates/gst-due-dates-for-december-2026-business-compliance-calendar/) |
| GSTR-9 and 9C | 31 December. No extension for FY 2025-26 found. GSTR-9 is not needed up to Rs 2 crore | [GSTR-9 guide](https://www.taxmann.com/post/blog/gstr-9-due-date) |
| DIR-3 KYC | Every third year, by 30 June, from 31 March 2026 | [ICAI](https://www.icai.org/post/clcgc-director-kyc-compliance-02012026), [summary of G.S.R. 943(E)](https://taxguru.in/corporate-law/kyc-filed-3-years-wef-31-march-2026.html) |
| AOC-4 and MGT-7 for a new company's first year | Counted from the last day allowed for the first AGM, nine months after the year ends. A company formed from January to March closes its first year the next March | Sections 2(41) and 96, Companies Act |
| Professional tax | MH 15th, or 15 March yearly. KA 20th, quarterly for small employers, and 30 May yearly. WB 21st, GJ 15th, TG 10th | [Guide one](https://salarybox.in/blog/professional-tax-in-india-2026-state-wise-slab-rates-due-dates-and-employer-compliance-guide/), [guide two](https://caclubindia.com/articles/statewise-professional-tax-payment-deadlines-in-india-comprehensive-guide-51709.asp) |

## Check these first

- **Professional tax in West Bengal, Gujarat and Telangana.** The rules could not be opened, and the summaries disagree. Only five States are included.
- **MGT-7A for a one-person company.** It holds no AGM, so section 92(4) gives no clear day. The rule uses 26 November, the earliest reading. Many use 29 November.
- **A trust's audit report (Form 112).** There is no rule for it, because its date was not settled. Add it as a kind of work.
- **An LLP formed after 30 September** may close its first year in the second March. Its dates may then start a year too early.
- **DIR-3 KYC** is asked for once every three years. A change of phone, email or address has its own 30 days and no rule here.

## Changes on the way

- **The CGST (Amendment) Bill 2026** passed the Lok Sabha on 24 December 2026. It is not law. It would change GST late fees and the time limit for late returns from 1 April 2027. Update `LATE` in `server/engine/law.ts` if it is enacted.
- **GST returns more than three years late** can no longer be filed (section 39(11)).
- **A belated income tax return for AY 2026-27** can be filed only until 31 December 2026.

## The late-filing estimate

It counts the daily fee from the due date, stops at the limit for the client's turnover, and allows for a recorded waiver. It assumes the return is not nil. Interest, and penalties an officer decides, are described in words and not added up.

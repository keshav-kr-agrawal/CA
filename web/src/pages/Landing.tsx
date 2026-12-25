import { Check, Minus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { addDays, daysBetween } from '../../../server/engine/dates.ts';
import { PRODUCT, Wordmark } from '../brand.tsx';
import { call } from '../api.ts';
import { statutoryDates, todayIST } from '../dates.ts';
import '../landing.css';

interface About { signup: boolean; company: string; support: string; region: string }
const useAbout = () => { const [a, set] = useState<About>(); useEffect(() => { call<About>('GET', '/api/public').then(set, () => {}); }, []); return a; };
const part = (d: string, o: Intl.DateTimeFormatOptions) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { ...o, timeZone: 'UTC' });
const away = (n: number) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);

const SEES: [string, string, boolean, boolean][] = [
  ['Administrator', 'Every client', true, true], ['Partner or CA', 'Their own clients', true, true], ['Manager', 'Clients they manage', false, true],
  ['Article assistant', 'Only work given to them', false, false], ['Front desk', 'Every client, unless you turn it off', true, false], ['Your client', 'Their own documents and figures, by private link', false, false],
];
const STORY: [string, string][] = [
  ['The client gets one reminder', 'It lists everything still missing, on WhatsApp or email, with a private link. No app, no password.'],
  ['Documents land where they belong', 'A photo or PDF sent from the phone ticks off its line on the checklist, and the person doing the return is told.'],
  ['A manager reviews what changed', 'If a return comes back a second time, the figures that moved are marked. Every version stays on record.'],
  ['The client approves the figures', 'They see the draft on their phone and answer yes, or say what is wrong. Name, time and address are kept.'],
  ['It counts as filed when there is proof', 'The ARN or acknowledgement number is checked for its format and kept with the receipt. Someone saying “done” is shown as exactly that.'],
];

export default function Landing() {
  const about = useAbout();
  useEffect(() => { document.title = `${PRODUCT}: practice management for CA firms`; }, []);
  const today = todayIST();
  const dates = statutoryDates(today, addDays(today, 60)).slice(0, 6);
  const join = about?.signup !== false;
  const cta = <div className="l-cta">{join && <a className="btn main" href="/register">Register your firm</a>}<a className="btn plain" href="/signin">Sign in</a></div>;
  return <div className="land">
    <header className="l-top"><Wordmark /><nav aria-label="Main"><a href="#work" className="hide-phone">How it works</a><a href="#access" className="hide-phone">Who sees what</a><a href="#safe" className="hide-phone">Security</a><a className="btn plain" href="/signin">Sign in</a></nav></header>
    <section className="l-hero"><h1>Know which due dates you will miss, while there is still time.</h1><div><p>{PRODUCT} runs the office of a CA firm: every client, every due date, who is on it, and what is holding it up. For three people or three hundred, from a hundred clients to a lakh.</p>{cta}</div></section>

    <section className="l-dates" aria-label="Coming statutory dates"><ol>{dates.map((d, i) => <li key={d.day} className={i ? '' : 'first'}><span className="display">{Number(d.day.slice(8))}</span><span className="m">{part(d.day, { month: 'long' })}, {part(d.day, { weekday: 'long' })}</span><b>{away(daysBetween(today, d.day))}</b><ul>{d.what.slice(0, 3).map((w) => <li key={w}>{w}</li>)}{d.what.length > 3 && <li>and {d.what.length - 3} more</li>}</ul></li>)}</ol>
      <p className="small muted">Usual dates, worked out today by the same rules each new firm starts with. Extensions are not included. Always check the current notification.</p></section>

    <section className="l-show"><div className="l-text"><h2>One screen before the first tea</h2><p>Not a list of everything open. The due dates you are about to miss, each with its reason: two documents still missing, a letter nobody signed, someone with more work than hours, a review that has sat for two days.</p></div><picture><source media="(max-width: 860px)" srcSet="/shots/today-phone.webp" width="780" height="1480" /><img src="/shots/today.webp" width="2880" height="1800" alt={`The Today screen in ${PRODUCT}: the next statutory dates with how much is due on each, and the filings at risk with the reason for each`} /></picture></section>

    <section className="l-story" id="work"><div><h2>One return, from reminder to proof</h2><ol>{STORY.map(([t, p]) => <li key={t}><h3>{t}</h3><p>{p}</p></li>)}</ol></div><img src="/shots/upload.webp" width="780" height="1480" alt="What the client sees on a phone: the documents still needed, each with a button to choose files or take a photo" loading="lazy" /></section>

    <section className="l-show"><div className="l-text"><h2>Every number opens the work behind it</h2><p>By type of work, by person, by manager or by CA. Give out fifty returns at once and see each person’s week before you do.</p></div><picture><source media="(max-width: 860px)" srcSet="/shots/work-phone.webp" width="780" height="1480" /><img src="/shots/work.webp" width="2880" height="1800" alt="The list of all open work, grouped by how soon it is due, with owner and status" loading="lazy" /></picture></section>

    <section className="l-show"><div className="l-text"><h2>See the credit your client is about to lose</h2><p>Give it GSTR-2B as downloaded and the client’s purchase register. It matches bill to bill, even when the number was typed differently, and lists the suppliers who have not reported, with a message ready to send them.</p></div><picture><source media="(max-width: 860px)" srcSet="/shots/credit-phone.webp" width="780" height="1480" /><img src="/shots/credit.webp" width="2880" height="1800" alt="Purchases checked against GSTR-2B: the credit that can be claimed, the credit suppliers have not reported, and each bill behind it" loading="lazy" /></picture></section>

    <section className="l-show l-law"><div className="l-text"><h2>Every due date shows its law</h2><p>Each rule sits beside the section and the words it came from, with a link to read them. You confirm it or change it, and it is then your firm’s date. Where a source is not settled, it says so. A missed date shows what the delay has cost so far.</p></div></section>

    <section className="l-access" id="access"><h2>You decide who sees what</h2><p>An article assistant’s access to a client ends the moment the work moves to someone else. An admin can widen or narrow it for any one person, and it takes effect on their next click. These are the usual settings.</p><div className="l-scroll"><table><thead><tr><th></th><th>Sees</th><th>Fees</th><th>Reviews work</th></tr></thead><tbody>{SEES.map(([who, what, ...can]) => <tr key={who}><th scope="row">{who}</th><td>{what}</td>{can.map((y, i) => <td key={i}>{y ? <Check className="i yes" aria-label="Yes" /> : <Minus className="i no" aria-label="No" />}</td>)}</tr>)}</tbody></table></div></section>

    <section className="l-safe" id="safe"><h2>Built to hold other people’s PANs</h2><dl>
      <div><dt>Firms cannot see each other</dt><dd>The database itself enforces it on every read, so a mistake in a screen cannot get round it.</dd></div>
      <div><dt>A stolen password is not enough</dt><dd>Every firm starts with an authenticator code required at sign-in. Exporting a client asks for a fresh one.</dd></div>
      <div><dt>Documents are encrypted</dt><dd>Each firm has its own key.{about && about.region !== 'not stated' && ` Everything is kept in ${about.region}.`}</dd></div>
      <div><dt>Nothing is quietly changed</dt><dd>Every change goes into a log that cannot be edited, chained entry to entry and checked every night.</dd></div>
      <div><dt>Your data leaves with you</dt><dd>Export a client in full whenever you like, documents included.</dd></div>
      <div><dt>Our screens do not show your clients</dt><dd>The people who run the platform sign in separately. They see how many clients a firm has, not who they are.</dd></div>
    </dl></section>

    <section className="l-end"><div><h2>What it does not do</h2><p>It does not file on the GST or Income Tax portal for you, and it never asks for a client’s portal password. You file as you do now, and record the proof here.</p></div><div><h2>Start with your own tracker</h2><p>Bring your clients in from the Excel sheet you already keep. {join ? 'We check each firm before opening it, then send its first administrator a private link.' : ''}</p>{cta}</div></section>
    <Foot about={about} />
  </div>;
}

function Foot({ about }: { about?: About }) {
  return <footer className="l-foot"><Wordmark /><p>{PRODUCT} is named for the <i>miti</i>, the date written beside every entry in a traditional Indian ledger.</p><nav aria-label="More"><a href="/privacy">Privacy</a>{about?.support && <a href={`mailto:${about.support}`}>{about.support}</a>}{about?.company && <span>{about.company}</span>}</nav></footer>;
}

/** Says what the software really does. A firm's own privacy notice to its clients is separate, and lives in that firm's settings. */
export function Privacy() {
  const about = useAbout();
  useEffect(() => { document.title = `Privacy · ${PRODUCT}`; }, []);
  const us = about?.company || `the people who run ${PRODUCT}`;
  return <div className="land"><header className="l-top"><Wordmark /><nav aria-label="Main"><a className="btn plain" href="/signin">Sign in</a></nav></header><article className="prose l-prose">
    <h1>How we handle data</h1>
    <h2>If you are a client of a CA firm</h2><p>Your CA firm decides what to collect about you and why. {PRODUCT} only stores and shows it on the firm’s instructions. To see, correct or remove something, or to withdraw your consent, please write to your CA. Some records must be kept for a number of years by law even if you leave.</p>
    <h2>What is stored</h2><ul><li>About clients: names, contact details, PAN and other registration numbers, documents, figures of returns, and messages between client and firm.</li><li>About people who work in a firm: name, work email, phone, role, what they did in the system, and the address and browser they signed in from.</li><li>About firms that ask to join: what is written in the registration form.</li></ul><p>We never ask for a client’s portal password.</p>
    <h2>Who can see it</h2><p>Only people in that firm whom its administrators allow. {about?.company ? `At ${about.company}, the` : 'The'} people who run the platform see how many people and clients a firm has, not who they are. Whoever runs the servers could technically reach the data on them, and may do so only to keep the service working.</p>
    <h2>Where it is kept</h2><p>{about && about.region !== 'not stated' ? `On servers in ${about.region}. ` : ''}Documents are encrypted with a key of the firm’s own. Nothing is sent to advertising, analytics or AI services. Emails go through the mail service that {us} uses. WhatsApp messages are sent by people in the firm from their own phones.</p>
    <h2>Cookies</h2><p>Two, and neither follows you anywhere else: one keeps you signed in, one remembers that you have used this browser before so that a sign-in from a new one can be reported to you.</p>
    <h2>How long</h2><p>Each document has a keep-until date worked out from audit, GST and income tax rules. It cannot be deleted sooner. After a client leaves and that date passes, it is deleted automatically.</p>
    <h2>Questions and complaints</h2><p>{about?.support ? <>Write to <a href={`mailto:${about.support}`}>{about.support}</a>. </> : 'Write to the administrator of your firm. '}If you are not satisfied with the answer, you can complain to the Data Protection Board of India.</p>
  </article><Foot about={about} /></div>;
}

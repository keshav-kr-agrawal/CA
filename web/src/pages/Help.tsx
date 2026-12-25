import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { call } from '../api.ts';
import { Page, Section, useCan } from '../ui.tsx';

/** Answers to what people ask in their first week. Each opens where the thing is done. */
export function Help() {
  const can = useCan();
  const [support, set] = useState('');
  useEffect(() => { call('GET', '/api/public').then((x) => set(x.support), () => {}); }, []);
  const topics: [boolean, string, React.ReactNode][] = [
    [true, 'How do I get my work done?', <><Link href={can.office ? '/mine' : '/'}>Your list</Link> is in order of the firm’s internal dates, which fall before the statutory ones. Press Start, collect the documents, enter the figures and send it for review. If something stops you, press Blocked and say what. Your manager sees it at once.</>],
    [can.message, 'How do I ask a client for documents?', <>Open <Link href="/chase">Documents needed</Link> and press Remind. The client gets one message listing everything missing, with a private link. WhatsApp messages wait in the outbox for you to send with one tap.</>],
    [can.assign, 'How do I give out many pieces of work at once?', <>In <Link href="/work">All work</Link>, filter to what you want, tick the rows and press Assign. You see each person’s week before you choose. To move single pieces, drag them on <Link href="/team">Team load</Link>.</>],
    [can.approve, 'What do I check before approving?', <>Everything sent to you is under <Link href="/review">Waiting for me</Link>. When a return comes back a second time, the figures that changed are marked. You can also ask the client to approve the figures from the same page.</>],
    [can.approve || !can.office, 'How do I check a client’s purchases against GSTR-2B?', <>Open the month’s GSTR-3B and press Check purchases. Give it two files: GSTR-2B as downloaded from the GST portal (Excel or JSON), and the purchase register from Tally, Busy or Excel. You see which bills the supplier has not reported, which differ, and how much credit both files support. Blocked credit and reversals stay your decision.</>],
    [can.dates, 'Can I trust the due dates?', <>Check them once. <Link href="/due-dates">Due dates</Link> shows every rule beside the words of the law it came from, one at a time. Press “Yes, this is right” or change it. Rules marked as not settled need the current notification.</>],
    [can.dates, 'A due date was extended. What now?', <>On <Link href="/due-dates">Due dates</Link>, press Record an extension. Every affected client’s date moves, and you can undo it.</>],
    [true, 'When does something count as filed?', <>When its acknowledgement number is recorded. If you mark it filed without one, it shows as “on staff word” until the number is added.</>],
    [can.office, 'A client or their bank wants proof of filings.', <>On the client’s page, beside Finished, press Filing record. It prints every filing for the dates you choose, with acknowledgement numbers, on your letterhead. Late and open ones are shown too.</>],
    [true, 'How is the late fee worked out?', <>From the due date, by the daily rate and limit for that return and the client’s turnover. It assumes the return is not nil and does not include interest, because that depends on the tax unpaid. Treat it as an estimate.</>],
    [can.admin, 'How do I limit what one person can see?', <>In <Link href="/settings?tab=people">Settings, People</Link>, press Edit beside their name. Roles set the usual limits, and the switches below change them for that one person. For a single client, use the last tab on the client’s page.</>],
    [can.fees, 'How do I bill everyone for the month?', <>On <Link href="/billing">Billing</Link>, press Invoice many clients. It makes drafts from each client’s recorded fee. Look through them, then press Issue all.</>],
    [true, 'I lost my phone or got a new one.', <>Sign in with one of your recovery codes. To move to a new phone while you still have the old one, use <Link href="/settings?tab=me">My sign-in</Link>. With neither, an administrator of your firm can reset your sign-in.</>],
  ];
  return <Page title="Help"><div className="split"><div className="panel" style={{ padding: '.2rem 1.15rem' }}><ul className="plain-list">{topics.filter(([show]) => show).map(([, q, a]) => <li key={q}><h2 style={{ marginBottom: '.2rem' }}>{q}</h2><p>{a}</p></li>)}</ul></div>
    <aside><Section title="Keys"><div className="panel"><dl className="facts"><dt><kbd>Ctrl</kbd> <kbd>K</kbd></dt><dd>Find a client, work or page from anywhere</dd>{can.office && <><dt><kbd>j</kbd> <kbd>k</kbd></dt><dd>Move down and up the work list</dd><dt><kbd>x</kbd></dt><dd>Tick the row</dd><dt><kbd>a</kbd></dt><dd>Assign it</dd><dt><kbd>/</kbd></dt><dd>Search the list</dd></>}</dl></div></Section>
      <Section title="Still stuck?"><p>Ask an administrator of your firm first: they can see your settings.{support && <> For a fault in the system, write to <a href={`mailto:${support}`}>{support}</a>. Do not put client details in the email.</>}</p></Section></aside></div></Page>;
}

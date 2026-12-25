import { Link, useLocation, useSearch } from 'wouter';
import { useData } from '../api.ts';
import { count, Empty, Loading, Page, useCan, useMe } from '../ui.tsx';

const COLS: [string, string][] = [['held', 'Not opened'], ['not_started', 'Not started'], ['in_progress', 'In progress'], ['blocked', 'Blocked'], ['in_review', 'In review'], ['to_sign', 'To sign'], ['approved', 'To file'], ['unverified', 'To verify'], ['done', 'Done']];
const BY: Record<string, string> = { type: 'Type of work', assignee: 'Person doing it', manager: 'Manager', partner: 'CA in charge' };
const shift = (month: string, n: number) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7);
const last = (month: string) => new Date(Date.parse(`${shift(month, 1)}-01`) - 86400000).toISOString().slice(0, 10);

/** Where all the work stands. Every number is a link to the work it counts. */
export function StatusBoard() {
  const { today, people } = useMe();
  const can = useCan();
  const params = new URLSearchParams(useSearch());
  const [, nav] = useLocation();
  const month = today.slice(0, 7);
  const fy = Number(month.slice(5)) < 4 ? Number(month.slice(0, 4)) - 1 : Number(month.slice(0, 4));
  const spans: Record<string, [string, string, string]> = {
    this: ['Due this month', `${month}-01`, last(month)], next: ['Due next month', `${shift(month, 1)}-01`, last(shift(month, 1))], last: ['Due last month', `${shift(month, -1)}-01`, last(shift(month, -1))],
    late: ['Past the date, any month', '2000-01-01', new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10)], fy: [`Due in FY ${fy}-${String(fy + 1).slice(2)}`, `${fy}-04-01`, `${fy + 1}-03-31`],
  };
  const span = params.get('span') && spans[params.get('span')!] ? params.get('span')! : 'this';
  const by = params.get('by') && BY[params.get('by')!] ? params.get('by')! : 'type';
  const [, from, to] = spans[span]!;
  const only = ['partner', 'manager', 'type'].filter((k) => params.get(k)).map((k) => `&${k}=${encodeURIComponent(params.get(k)!)}`).join('');
  const r = useData(`/api/board?by=${by}&from=${from}&to=${to}${only}`);
  const set = (k: string, v: string) => { const p = new URLSearchParams(params); v ? p.set(k, v) : p.delete(k); nav(`/status?${p}`); };
  const link = (row: any, stage?: string) => `/work?slice=all&from=${from}&to=${to}${only}${row ? `&${by}=${encodeURIComponent(row.id ?? 'none')}` : ''}${stage ? `&stage=${stage}` : ''}`;
  const rows: any[] = r.data?.rows ?? [];
  const sum = (k: string) => rows.reduce((n, x) => n + x[k], 0);
  const cell = (n: number, to: string) => (n ? <Link href={to}>{count(n)}</Link> : <span className="zero">0</span>);
  const staff = (role: string[]) => people.filter((p) => p.status === 'active' && p.roles.some((x) => role.includes(x)));
  return (
    <Page title="Status" note="Where every piece of work stands. Open any number to see the work behind it.">
      <div className="filters">
        <select aria-label="Period" value={span} onChange={(e) => set('span', e.target.value)}>{Object.entries(spans).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
        <select aria-label="Group by" value={by} onChange={(e) => set('by', e.target.value)}>{Object.entries(BY).map(([k, l]) => <option key={k} value={k}>By {l.toLowerCase()}</option>)}</select>
        {can.all && <select aria-label="CA in charge" value={params.get('partner') ?? ''} onChange={(e) => set('partner', e.target.value)}><option value="">Every CA</option>{staff(['partner', 'principal']).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
        <select aria-label="Manager" value={params.get('manager') ?? ''} onChange={(e) => set('manager', e.target.value)}><option value="">Every manager</option>{staff(['manager', 'partner', 'principal']).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      </div>
      {!r.data ? <Loading of={r} /> : !rows.length ? <Empty>Nothing is due in this period.</Empty> : <div className="scroll"><table className="grid-n"><thead><tr><th>{BY[by]}</th>{COLS.map(([k, l]) => <th key={k} className="n">{l}</th>)}<th className="n">Total</th><th className="n">% done</th><th className="n">Late</th></tr></thead>
        <tbody>{rows.map((x) => <tr key={x.id ?? 'none'}><td>{x.name ?? <span className="muted">Nobody yet</span>}</td>{COLS.map(([k]) => <td key={k} className="n">{cell(x[k], link(x, k))}</td>)}<td className="n">{cell(x.total, link(x))}</td><td className="n muted">{Math.floor((x.done / x.total) * 100)}%</td><td className={`n ${x.late ? 'risk-text' : 'muted'}`}>{count(x.late)}</td></tr>)}
          {rows.length > 1 && <tr><td><b>All</b></td>{COLS.map(([k]) => <td key={k} className="n">{cell(sum(k), link(null, k))}</td>)}<td className="n"><b>{cell(sum('total'), link(null))}</b></td><td className="n muted">{Math.floor((sum('done') / sum('total')) * 100)}%</td><td className={`n ${sum('late') ? 'risk-text' : 'muted'}`}>{count(sum('late'))}</td></tr>}</tbody></table></div>}
    </Page>
  );
}
export const STAGE_NAMES = Object.fromEntries(COLS);

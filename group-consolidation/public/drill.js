import { api, esc, monthLabel, ukDate } from './app.js';

// Shows the transactions behind a figure, in a panel. Used by the profit and loss and the balance sheet.
// { box, title, companies (ids, empty = all), accounts (names), asOf, months ('ytd', a number, or 'all'), choices (show a period picker) }
const gbp = (n) => (n === null || n === undefined || n === '' ? '' : (n < 0 ? '(£' : '£') + Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (n < 0 ? ')' : ''));
const OPTIONS = [['1', 'This month'], ['3', 'Last 3 months'], ['12', 'Last 12 months'], ['all', 'Everything read']];

export async function openDrill(o) {
  const { box } = o;
  let months = o.months;
  const go = async () => {
    box.innerHTML = '<div class="section rc-card" style="margin-top:12px"><p class="hint">Looking up the transactions…</p></div>';
    const d = await api('/api/drill', { companies: o.companies, accounts: o.accounts, asOf: o.asOf, months });
    const range = months === 'all' ? 'all transactions read' : months === 'ytd' ? `year to date to ${o.asOf}` : `${months === 1 ? 'the month' : months + ' months'} ending ${monthLabel(o.asOf)}`;
    box.innerHTML = `<div class="section rc-card" style="margin-top:12px">
      <div class="row" style="justify-content:space-between"><h2 style="margin:0">${esc(o.title)}</h2><span class="row">${o.choices ? `<select id="d-range" aria-label="Period">${OPTIONS.map(([k, l]) => `<option value="${k}" ${String(months) === k ? 'selected' : ''}>${l}</option>`).join('')}</select>` : ''}<button class="quiet" id="d-close">Close</button></span></div>
      <p class="hint">${d.hasData ? `${d.total} transaction${d.total === 1 ? '' : 's'} in ${esc(range)}${d.truncated ? ' (the newest 500 are shown)' : ''}. Money in is positive, money out negative.${o.note ? ' ' + esc(o.note) : ''}` : 'No transactions have been read for these companies yet. Use the Transactions page to read them from Xero.'}</p>
      ${d.hasData && !d.total ? `<p class="hint"><b>Why nothing shows:</b> ${
        !d.diag.stored ? 'no transactions are stored for these companies yet. Read them on the Transactions page.'
        : !d.diag.inPeriod ? `${d.diag.stored.toLocaleString('en-GB')} transactions are stored for these companies (from ${esc(ukDate(d.diag.earliest))} to ${esc(ukDate(d.diag.latest))}) but none are dated inside this period. ${months !== 'all' && o.choices ? 'Try a longer period above.' : 'They may not have been read back this far: read again on the Transactions page, or raise TX_MONTHS in .env.'}`
        : `${d.diag.inPeriod} transactions fall in this period but none have a line on ${esc(d.diag.asked.join(', '))}. Lines in those transactions are on: ${esc(d.diag.otherAccounts.join('; ') || 'no account')}.`}</p>` : ''}
      <div class="tablewrap" style="max-height:420px;overflow:auto"><table><thead><tr><th class="text">Date</th>${o.companies?.length === 1 ? '' : '<th class="text">Company</th>'}<th class="text">Type</th><th class="text">Number</th><th class="text">Contact</th><th class="text">Account</th><th class="text">Description</th><th>Amount</th></tr></thead><tbody>
      ${d.rows.flatMap((t) => t.lines.map((l, i) => `<tr><td class="text">${i ? '' : esc(ukDate(t.date))}</td>${o.companies?.length === 1 ? '' : `<td class="text">${i ? '' : esc(t.company)}</td>`}<td class="text">${i ? '' : esc(t.kind)}</td><td class="text">${i ? '' : esc(t.number || t.reference)}</td><td class="text">${i ? '' : esc(t.contact)}</td><td class="text">${esc((l.code + ' ' + (l.account || '')).trim())}</td><td class="text">${esc(l.description || t.narration || '')}</td><td>${gbp(l.net)}</td></tr>`)).join('') || '<tr><td class="text muted" colspan="8">Nothing found.</td></tr>'}
      </tbody><tfoot><tr class="total"><td class="text" colspan="${o.companies?.length === 1 ? 6 : 7}">Total of these transactions</td><td>${gbp(d.sum)}</td></tr></tfoot></table></div></div>`;
    box.querySelector('#d-close').onclick = () => { box.innerHTML = ''; o.onClose?.(); };
    const r = box.querySelector('#d-range'); if (r) r.onchange = () => { months = r.value === 'all' ? 'all' : Number(r.value); go(); };
    box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  await go();
}

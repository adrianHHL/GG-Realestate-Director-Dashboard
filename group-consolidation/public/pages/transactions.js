import { boot, api, esc, emptyState, ukDate } from '../app.js';

// Transaction level detail read from Xero: invoices, bills, credit notes, bank payments and receipts, payments and manual journals.
const f = { company: '', kind: '', from: '', to: '', q: '', account: '', min: '', max: '' };
let offset = 0;
const open = new Set();
const gbp = (n) => (n === null || n === undefined || n === '' ? '' : (n < 0 ? '(£' : '£') + Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (n < 0 ? ')' : ''));
const dmy = ukDate;
const qs = () => new URLSearchParams(Object.fromEntries(Object.entries(f).filter(([, v]) => v !== ''))).toString();

boot('transactions', 'Transactions', async (main, { status }) => {
  if (!status.entityCount && !status.tx?.companies) return emptyState(main, status);
  document.getElementById('sub').textContent = 'Every invoice, bill, bank payment and receipt, payment and manual journal, read from Xero and kept on this computer.';
  let timer = null;

  const draw = async () => {
    const st = await api('/api/status');
    const d = await api(`/api/transactions?${qs()}&limit=200&offset=${offset}`);
    const p = st.tx?.progress || {};
    const syncLine = p.running ? `Reading from Xero: ${p.current || ''} (${p.done}/${p.total}). ${Object.values(p.counts || {}).reduce((a, b) => a + b, 0)} transactions so far.`
      : st.tx?.last ? `Last read ${new Date(st.tx.last.finishedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}.${st.tx.last.errors?.length ? ' Some parts could not be read: ' + esc(st.tx.last.errors.slice(0, 3).join(' | ')) : ''}` : (st.demo ? 'These are made-up sample transactions.' : 'Nothing has been read from Xero yet.');
    main.innerHTML = `
      <div class="row" style="margin-bottom:10px">
        <button id="sync" ${p.running || st.demo ? 'disabled' : ''}>${st.demo ? 'Sample data' : 'Read new transactions from Xero'}</button>
        ${!st.demo && !st.tx?.canRead ? '<a href="/auth/login?transactions=1">Allow reading transactions</a>' : ''}
        <span class="hint" id="syncmsg">${syncLine}</span>
      </div>
      <div class="rc-form" style="margin-bottom:10px">
        <label>Company<select id="f-company"><option value="">All companies</option>${d.companies.map((c) => `<option value="${esc(c.id)}" ${f.company === c.id ? 'selected' : ''}>${esc(c.name)} (${c.count})</option>`).join('')}</select></label>
        <label>Type<select id="f-kind"><option value="">All types</option>${d.kinds.map((k) => `<option ${f.kind === k ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select></label>
        <label>From<input type="date" id="f-from" value="${f.from}"></label>
        <label>To<input type="date" id="f-to" value="${f.to}"></label>
        <label>Search<input id="f-q" value="${esc(f.q)}" placeholder="contact, number, description"></label>
        <label>Account<input id="f-account" value="${esc(f.account)}" placeholder="code or name"></label>
        <label>Min £<input type="number" id="f-min" value="${f.min}" style="width:6em"></label>
        <label>Max £<input type="number" id="f-max" value="${f.max}" style="width:6em"></label>
      </div>
      <p class="hint">${d.total.toLocaleString('en-GB')} transactions, adding up to ${gbp(d.sum) || '£0.00'} (money in positive, money out in brackets). <a href="/api/transactions.csv?${qs()}">Download as CSV</a></p>
      <div class="tablewrap"><table id="tx"><thead><tr><th class="text">Date</th><th class="text">Company</th><th class="text">Type</th><th class="text">Number</th><th class="text">Contact</th><th class="text">Detail</th><th class="text">Status</th><th>Amount</th></tr></thead><tbody>
      ${d.rows.map((t) => { const k = t.tenantId + t.src + t.id; const lines = t.lines || []; return `<tr data-k="${esc(k)}"><td class="text">${lines.length ? `<button class="twisty" data-k="${esc(k)}" aria-expanded="${open.has(k)}" aria-label="Show lines">${open.has(k) ? '▾' : '▸'}</button>` : '<span class="twisty-gap"></span>'}${dmy(t.date)}</td><td class="text">${esc(t.company)}</td><td class="text">${esc(t.kind)}</td><td class="text">${esc(t.number || t.reference)}</td><td class="text">${esc(t.contact)}</td><td class="text">${esc(t.narration || lines[0]?.description || '')}</td><td class="text">${esc(t.status)}</td><td>${gbp(t.amount)}</td></tr>`
        + (open.has(k) ? lines.map((l) => `<tr class="acct"><td class="indent2 text" colspan="3">${esc(l.code)} ${esc(l.account || '')}</td><td class="text" colspan="3">${esc(l.description)}</td><td></td><td>${gbp(l.net)}</td></tr>`).join('') : ''); }).join('') || '<tr><td class="text muted" colspan="8">No transactions match. Use "Read new transactions from Xero", or widen the filters.</td></tr>'}
      </tbody></table></div>
      <div class="row" style="margin-top:10px">${offset > 0 ? '<button class="quiet" id="prev">Newer</button>' : ''}${offset + 200 < d.total ? '<button class="quiet" id="next">Older</button>' : ''}<span class="hint">Showing ${d.total ? offset + 1 : 0} to ${Math.min(d.total, offset + 200)}.</span></div>
      <p class="hint" style="margin-top:10px">The first read goes back 12 months (change with TX_MONTHS in .env); after that each read only picks up what changed, so the history keeps growing. Xero's own system journals (depreciation and similar) are not included.</p>`;
    const bind = (id, key) => { const el = main.querySelector(id); el.onchange = () => { f[key] = el.value; offset = 0; draw(); }; };
    bind('#f-company', 'company'); bind('#f-kind', 'kind'); bind('#f-from', 'from'); bind('#f-to', 'to'); bind('#f-q', 'q'); bind('#f-account', 'account'); bind('#f-min', 'min'); bind('#f-max', 'max');
    main.querySelectorAll('.twisty').forEach((b) => { b.onclick = () => { open.has(b.dataset.k) ? open.delete(b.dataset.k) : open.add(b.dataset.k); draw(); }; });
    const pv = main.querySelector('#prev'), nx = main.querySelector('#next');
    if (pv) pv.onclick = () => { offset = Math.max(0, offset - 200); draw(); };
    if (nx) nx.onclick = () => { offset += 200; draw(); };
    main.querySelector('#sync').onclick = async () => { try { await api('/api/transactions/sync', {}); } catch (e) { main.querySelector('#syncmsg').textContent = e.message; return; } draw(); };
    clearTimeout(timer);
    if (p.running) timer = setTimeout(draw, 2000);
  };
  await draw();
});

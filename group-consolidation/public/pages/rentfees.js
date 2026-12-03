import { boot, api, esc, longDate, monthLabel, emptyState, ukDate } from '../app.js';

// Rent collection fees for the JVs and other entities we manage, one month at a time.
// Collected = the management fees the company paid in Xero that month. Receivable = collected scaled up from the new
// rate to the target rate. The shortfall is charged through Florin and Westchester charges; Balance is what is left.
let month = (() => { try { return localStorage.getItem('gc.view.rentfees.month') || null; } catch { return null; } })();
let drill = null; // { row, col }
const START = '2026-09-30'; // the month the balance starts from, with nothing brought forward
let chat = []; // the conversation in the ask box, kept while the page stays open
const gbp = (n) => (n === null || n === undefined ? '–' : (n < 0 ? '(£' : '£') + Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (n < 0 ? ')' : ''));
const money2 = (n) => Number(n).toFixed(2);

boot('rentfees', 'Management fees', async (main, { status, period }) => {
  if (!status.entityCount || !status.periods.length) return emptyState(main, status);
  const months = status.periods.filter((p) => p >= START); // the structure began in September 2026: nothing earlier is shown
  if (!months.length) return emptyState(main, status);
  if (!month || !months.includes(month)) month = months.includes(period) ? period : months[months.length - 1];
  try { localStorage.setItem('gc.view.rentfees.month', month); } catch { /* storage unavailable */ }
  const draw = async () => {
    const d = await api(`/api/rent-fees?asOf=${month}`);
    const by = Object.fromEntries(d.rows.map((r) => [r.id, r]));
    document.getElementById('sub').textContent = `${monthLabel(month)}. Fees collected are Timberfield's “rent collection” / “Mgmt. Fee” credit notes against each company.`;
    const sum = (k) => d.rows.reduce((t, r) => t + (r[k] || 0), 0);
    main.innerHTML = `
      <div class="row" style="margin-bottom:10px">
        <label class="hint">Month <select id="mon">${months.slice().reverse().map((p) => `<option value="${p}" ${p === month ? 'selected' : ''}>${monthLabel(p)}</option>`).join('')}</select></label>
        <button id="add" class="quiet">Add a company</button><span class="hint" id="msg"></span>
      </div>
      <div class="tablewrap"><table id="rf"><thead><tr><th class="text">Managed company</th><th>Target fee %</th><th>New rate %</th><th>Fees collected per new rate</th><th>Receivable per target rate<div class="hint" style="font-weight:400">collected × target % ÷ new rate %</div></th><th>Florin charges</th><th>Balance this month</th><th>Brought forward</th><th>Balance</th></tr></thead>
      <tbody>${d.rows.map((x, i) => `<tr data-i="${i}">
        <td class="text">${esc(x.name)}</td>
        <td>${x.current}%</td>
        <td>${x.next}%</td>
        <td class="drill" data-row="${esc(x.id)}" data-col="collected" title="${x.collectedFromXero ? 'Show the Timberfield invoices and the cross-check' : 'Show the management fee transactions'}">${gbp(x.collected)}${x.collectedFromXero && x.tfCount ? ` <span class="hint">(${x.tfCount})</span>` : ''}${x.whyNoFees ? `<div class="hint" style="max-width:15em;margin-left:auto;white-space:normal;text-align:right;font-weight:400">${esc(x.whyNoFees)}</div>` : ''}</td>
        <td>${gbp(x.receivable)}</td>
        <td>${gbp(x.florin)}</td>
        <td>${gbp(x.monthBalance)}</td>
        <td>${gbp(x.bfwd)}</td>
        <td class="${x.balance !== null && Math.abs(x.balance) >= 0.005 ? 'strong' : ''}">${gbp(x.balance)}</td></tr>`).join('')}</tbody>
      <tfoot><tr class="total"><td class="text" colspan="3">Total</td><td>${gbp(sum('collected'))}</td><td>${gbp(sum('receivable'))}</td><td>${gbp(sum('florin'))}</td><td>${gbp(sum('monthBalance'))}</td><td>${gbp(sum('bfwd'))}</td><td>${gbp(sum('balance'))}</td></tr></tfoot></table></div>
      <div id="drill"></div>
      <div class="section rc-card" id="ask" style="margin-top:12px"></div>
      <p class="hint" style="margin-top:10px"><b>Receivable per target rate</b> = fees collected per new rate × target fee % ÷ new rate %. <b>Balance this month</b> = receivable − fees collected − Florin charges. <b>Balance</b> = brought forward + balance this month. <b>Brought forward</b> is the previous month's balance; ${esc(monthLabel(START))} starts at nil. Rent collected is the rent actually paid in the month on the company's rent invoices, in its own Xero records. Click a figure in Rent collected or Fees collected to see the transactions behind it. A company that is not matched shows dashes: choose it from the list. Nothing is posted to Xero from this page.</p>`;
    const save = async () => {
      const { rows: saved, contactMap } = await api('/api/rent-fees/rows');
      main.querySelectorAll('#rf tbody tr').forEach((tr) => {
        const x = d.rows[tr.dataset.i]; const r = saved.find((q) => q.id === x.id); if (!r) return;
        
      });
      await api('/api/rent-fees', { rows: saved, contactMap });
      draw();
    };
    main.querySelector('#mon').onchange = (e) => { month = e.target.value; try { localStorage.setItem('gc.view.rentfees.month', month); } catch { /* storage unavailable */ } drill = null; draw(); };
    main.querySelectorAll('#rf input, #rf select').forEach((el) => { el.onchange = save; });
    main.querySelectorAll('.u-map').forEach((el) => { el.onchange = async () => { if (!el.value) return; const { rows: saved, contactMap } = await api('/api/rent-fees/rows'); contactMap[el.dataset.contact.toLowerCase()] = el.value; await api('/api/rent-fees', { rows: saved, contactMap }); draw(); }; });
    const showDrill = async () => {
      const box = main.querySelector('#drill');
      if (!drill) { box.innerHTML = ''; return; }
      const x = await api(`/api/rent-fees/drill?asOf=${month}&row=${encodeURIComponent(drill.row)}&col=${drill.col}`);
      if (x.source === 'rent') {
        box.innerHTML = `<div class="section rc-card" style="margin-top:12px"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Rent collected: ${esc(x.row.name)}, ${esc(monthLabel(month))}</h2><button class="quiet" id="d-close">Close</button></div>
          ${x.note ? `<p class="hint">${esc(x.note)}</p>` : '<p class="hint">Payments received in the month against rent invoices, in the company\'s own Xero records. This is what was paid, not what was invoiced.</p>'}
          <table><thead><tr><th class="text">Paid</th><th class="text">Type</th><th class="text">Invoice</th><th class="text">Customer</th><th>Invoice total</th><th>Rent paid</th></tr></thead><tbody>
          ${x.rows.map((t) => `<tr><td class="text">${esc(ukDate(t.date))}</td><td class="text">${esc(t.kind)}</td><td class="text">${esc(t.number)}</td><td class="text">${esc(t.contact)}</td><td>${gbp(t.invoiceTotal)}${t.partRent ? ' <span class="hint">part rent</span>' : ''}</td><td>${gbp(t.amount)}</td></tr>`).join('') || '<tr><td class="text muted" colspan="6">Nothing found.</td></tr>'}
          </tbody><tfoot><tr class="total"><td class="text" colspan="5">Rent collected (the figure in the table)</td><td>${gbp(x.sum)}</td></tr></tfoot></table></div>`;
        box.querySelector('#d-close').onclick = () => { drill = null; showDrill(); };
        return;
      }
      if (x.source === 'timberfield') {
        box.innerHTML = `<div class="section rc-card" style="margin-top:12px"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Management fees collected: ${esc(x.row.name)}, ${esc(monthLabel(month))}</h2><button class="quiet" id="d-close">Close</button></div>
          <p class="hint">${esc(x.company)} credit notes against this company with “rent collection” or “Mgmt. Fee” in a line description, before VAT.</p>
          <table><thead><tr><th class="text">Date</th><th class="text">Type</th><th class="text">Number</th><th class="text">Account</th><th class="text">Description</th><th>Amount (before VAT)</th></tr></thead><tbody>
          ${x.rows.flatMap((t) => (t.lines.length ? t.lines : [{ account: '', code: '', description: '', net: t.amount }]).map((l, i) => `<tr><td class="text">${i ? '' : esc(ukDate(t.date))}</td><td class="text">${i ? '' : esc(t.kind)}</td><td class="text">${i ? '' : esc(t.number || t.reference)}</td><td class="text">${esc((l.code + ' ' + (l.account || '')).trim())}</td><td class="text">${esc(l.description)}</td><td>${gbp(l.net)}</td></tr>`)).join('') || '<tr><td class="text muted" colspan="6">No credit notes found for this company in the month.</td></tr>'}
          </tbody><tfoot><tr class="total"><td class="text" colspan="5">Fees collected (the figure in the table)</td><td>${gbp(x.sum)}</td></tr></tfoot></table>
          ${x.excluded?.length ? `<p class="hint" style="margin-top:10px">Left out: charged at the old rate. For ${esc(monthLabel(month))} only the new rate counts.</p><table><tbody>${x.excluded.flatMap((t) => t.lines.map((l) => `<tr class="muted"><td class="text">${esc(ukDate(t.date))}</td><td class="text">${esc(t.number)}</td><td class="text">${esc(l.description)}</td><td>${gbp(l.net)}</td></tr>`)).join('')}</tbody></table>` : ''}</div>`;
        box.querySelector('#d-close').onclick = () => { drill = null; showDrill(); };
        return;
      }
      const title = { income: 'Rental income', collected: 'Management fees collected', westchester: 'Westchester invoices' }[x.col];
      box.innerHTML = `<div class="section rc-card" style="margin-top:12px"><div class="row" style="justify-content:space-between"><h2 style="margin:0">${title}: ${esc(x.row.name)}, ${esc(monthLabel(month))}</h2><button class="quiet" id="d-close">Close</button></div>
        ${x.note ? `<p class="hint">${esc(x.note)}</p>` : ''}
        <table><thead><tr><th class="text">Date</th><th class="text">Type</th><th class="text">Number</th><th class="text">Contact</th><th class="text">Account</th><th class="text">Description</th><th>Amount</th></tr></thead><tbody>
        ${x.rows.flatMap((t) => (t.lines.length ? t.lines : [{ code: '', account: '', description: t.narration || '', net: t.amount }]).map((l, i) => `<tr><td class="text">${i ? '' : esc(ukDate(t.date))}</td><td class="text">${i ? '' : esc(t.kind)}</td><td class="text">${i ? '' : esc(t.number || t.reference)}</td><td class="text">${i ? '' : esc(t.contact)}</td><td class="text">${esc((l.code + ' ' + (l.account || '')).trim())}</td><td class="text">${esc(l.description)}</td><td>${gbp(l.net)}</td></tr>`)).join('') || '<tr><td class="text muted" colspan="7">Nothing to show.</td></tr>'}
        </tbody><tfoot><tr class="total"><td class="text" colspan="6">Total of these transactions</td><td>${gbp(x.sum)}</td></tr>${x.figure !== undefined && x.figure !== null ? `<tr><td class="text" colspan="6">Figure in the table above</td><td>${gbp(x.figure)}</td></tr><tr><td class="text" colspan="6">Difference</td><td>${gbp(Math.round((x.figure - x.sum) * 100) / 100)}</td></tr>` : ''}</tfoot></table></div>`;
      box.querySelector('#d-close').onclick = () => { drill = null; showDrill(); };
    };
    main.querySelectorAll('td.drill').forEach((td) => { td.onclick = () => { drill = { row: td.dataset.row, col: td.dataset.col }; showDrill(); }; });
    showDrill();
    wireAsk();
    main.querySelector('#add').onclick = async () => { const nm = (window.prompt('Name of the managed company') || '').trim(); if (!nm) return; const saved = (await api('/api/rent-fees/rows')).rows; saved.push({ id: 'rf' + Date.now(), name: nm, current: 0, next: 0, match: '', entityId: null, florin: 0, westchester: 0 }); await api('/api/rent-fees', { rows: saved }); draw(); };
  };
  // ---------- ask Claude about these figures ----------
  async function wireAsk() {
    const box = main.querySelector('#ask');
    const st = await api('/api/ask/status').catch(() => ({ hasKey: false }));
    const render = (busy, err) => {
      box.innerHTML = `<h2 style="margin:0 0 6px">Ask about these figures</h2>
        <p class="hint">Instruct Claude to compare months, flag anomalies or check the matching. It sees this page's figures for ${esc(monthLabel(month))} and the six months before, and sends them to Anthropic to answer.</p>
        ${st.hasKey ? '' : `<div class="banner" style="margin:8px 0"><p style="margin:0 0 6px">An Anthropic API key is needed (or set ANTHROPIC_API_KEY before starting the server). It is kept in the data folder on this computer.</p><div class="row"><input type="password" id="k-in" placeholder="sk-ant-…" style="width:22em"><button class="quiet" id="k-save">Save key</button></div></div>`}
        <div class="row" style="gap:6px;margin:6px 0"><button class="quiet" data-q="Flag any anomalies in the management fees this month compared with earlier months and with rental income.">Flag anomalies</button><button class="quiet" data-q="Compare each company's fees collected with the previous three months and say which have moved most, and why that might be.">Compare with recent months</button><button class="quiet" data-q="Which companies show no fees collected this month, and why?">Why no fees?</button></div>
        <div id="chat">${chat.map((m) => `<div style="margin:8px 0;${m.role === 'user' ? 'font-weight:600' : 'white-space:pre-wrap'}">${m.role === 'user' ? '' : ''}${esc(m.content)}</div>`).join('')}${busy ? '<p class="hint">Thinking…</p>' : ''}${err ? `<p class="banner err">${esc(err)}</p>` : ''}</div>
        <div class="row" style="align-items:flex-end;gap:8px"><textarea id="q" rows="2" style="flex:1;min-width:20em" placeholder="e.g. Which JV's fee rate looks out of line with its rent roll?" ${busy ? 'disabled' : ''}></textarea><button id="send" ${busy || !st.hasKey ? 'disabled' : ''}>Ask</button><button class="quiet" id="clr">Clear</button></div>`;
      const q = box.querySelector('#q');
      const send = async (text) => {
        text = (text || q.value).trim(); if (!text) return;
        chat.push({ role: 'user', content: text }); render(true);
        try { const r = await api('/api/ask', { asOf: month, messages: chat }); chat.push({ role: 'assistant', content: r.answer }); render(false); }
        catch (e) { chat.pop(); render(false, e.message === 'needs-key' ? 'Save an API key first.' : e.message); box.querySelector('#q').value = text; }
      };
      box.querySelector('#send').onclick = () => send();
      q.onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send(); };
      box.querySelectorAll('[data-q]').forEach((b) => { b.onclick = () => { if (st.hasKey) send(b.dataset.q); else q.value = b.dataset.q; }; });
      box.querySelector('#clr').onclick = () => { chat = []; render(false); };
      const ks = box.querySelector('#k-save');
      if (ks) ks.onclick = async () => { const v = box.querySelector('#k-in').value.trim(); if (!v) return; const r = await api('/api/ask/key', { key: v }); st.hasKey = r.hasKey; render(false); };
    };
    render(false);
  }
  await draw();
});

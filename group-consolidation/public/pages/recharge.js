import { boot, api, esc, longDate, emptyState } from '../app.js';

// Spread a cost one company paid across the group by profit, and prepare the journals for every company.
const st = { date: '', postStatus: 'POSTED', payerId: '', expenseAccountId: '', total: '', narration: '', basis: 'ytd', rankBy: 'profit', topN: 8, step: 100, taxRate: 'No VAT', selected: null, overrides: {} };
const gbp = (n) => '£' + Number(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt0 = (n) => Number(n).toLocaleString('en-GB', { maximumFractionDigits: 0 });
const fmt2 = (n) => Number(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

boot('recharge', 'Group recharge', async (main, { status, period }) => {
  if (!status.entityCount || !status.periods.length) return emptyState(main, status);
  document.getElementById('sub').textContent = 'Share a cost that one company paid across the group in proportion to profit, and prepare the journals for every company.';
  period = period || status.periods[status.periods.length - 1];
  const plan0 = await api('/api/recharge/plan', { asOf: period });
  let draftNote = '';
  try {
    const { draft } = await api('/api/recharge/draft');
    if (draft) { const { savedAt, ...d } = draft; Object.assign(st, d); draftNote = savedAt ? `Draft from ${new Date(savedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })} restored.` : 'Draft restored.'; }
  } catch { /* no draft */ }

  main.innerHTML = `
    <div class="rc-form">
      <label>Company that paid<select id="payer"><option value="">Choose…</option>${plan0.entities.map((e) => `<option value="${esc(e.id)}">${esc(e.label)}</option>`).join('')}</select></label>
      <label>Expense account in that company<select id="expacc" disabled><option value="">Choose the company first</option></select></label>
      <label>Date on the journals<input type="date" id="jdate"></label>
      <label>Amount to recharge (£)<input type="number" id="total" min="0" step="0.01" placeholder="0.00"></label>
      <label>Description for the journals<input type="text" id="narr" placeholder="e.g. Software licence, October"></label>
      <label>Share by profit for<select id="basis"><option value="ytd">Year to date</option><option value="1">The last month</option><option value="3">The last 3 months</option><option value="6">The last 6 months</option><option value="12">The last 12 months</option></select></label>
      <label>Largest by<select id="rank"><option value="profit">Profit</option><option value="revenue">Rental income</option></select></label>
      <label>How many companies<input type="number" id="topn" min="1" max="30" value="8"></label>
      <label>Round each share to<select id="step"><option value="1">£1</option><option value="10">£10</option><option value="100" selected>£100</option><option value="1000">£1,000</option></select></label>
    </div>
    <div class="row" style="margin:4px 0 8px"><span class="hint" id="draftmsg">${esc(draftNote)}</span><button class="quiet" id="newdraft">Start a new recharge</button></div>
    <p class="hint">Only companies owned 100% are offered. Each company is weighted by its profit for the period, ending ${esc(longDate(period))}. Rounding differences go to the paying company if it is one of the group, otherwise to the biggest.</p>
    <div id="out"></div>
    <div class="section" id="postlog"></div>`;

  const out = main.querySelector('#out');
  const $ = (id) => main.querySelector('#' + id);
  let timer = null, remembered = '';
  const run = async () => {
    const plan = await api('/api/recharge/plan', { asOf: period, ...st });
    // keep the expense account choices in step with the payer
    const sel = $('expacc');
    if (st.payerId && sel.dataset.for !== st.payerId) {
      sel.disabled = false; sel.dataset.for = st.payerId;
      sel.innerHTML = '<option value="">Choose…</option>' + plan.payerExpenseChoices.map((a) => `<option value="${esc(a.id)}">${esc((a.code ? a.code + ' ' : '') + a.name)}</option>`).join('');
      const guess = plan.payerExpenseChoices.find((a) => a.id === st.expenseAccountId);
      sel.value = guess ? guess.id : '';
      if (!guess) st.expenseAccountId = '';
    }
    draw(plan);
    save();
  };
  const save = async () => {
    try {
      const { selected, overrides, ...rest } = st;
      await api('/api/recharge/draft', { ...rest, selected, overrides });
      const m = $('draftmsg'); if (m) m.textContent = 'Draft saved automatically.';
    } catch { /* a failed save should not get in the way */ }
  };
  const later = () => { clearTimeout(timer); timer = setTimeout(run, 250); };

  // Expense accounts for the cost; for intercompany lines every balance sheet account, with the likely ones first.
  const accOptions = (list, kind, other, cur) => {
    const pool = kind === 'exp' ? list.filter((a) => a.cls === 'EXPENSE') : list.filter((a) => a.cls !== 'EXPENSE');
    const rank = (a) => (a.cp && a.cp === other ? 0 : a.ic ? 1 : 2);
    const label = (a) => (a.code ? a.code + ' ' : '') + a.name + (kind !== 'exp' && a.cp === other ? '  (this company)' : '');
    return '<option value="">Choose…</option>' + pool.slice().sort((a, b) => rank(a) - rank(b) || (a.code + a.name).localeCompare(b.code + b.name))
      .map((a) => `<option value="${esc(a.id)}" ${a.id === cur ? 'selected' : ''}>${esc(label(a))}</option>`).join('');
  };

  function draw(plan) {
    const shown = plan.candidates.filter((c) => c.selected || plan.candidates.indexOf(c) < 40);
    const rows = shown.map((c) => `<tr class="${c.selected ? '' : 'rc-off'}">
      <td class="text"><label><input type="checkbox" data-pick="${esc(c.id)}" ${c.selected ? 'checked' : ''}> ${esc(c.label)}</label></td>
      <td>${fmt0(c.profit)}</td><td>${c.selected ? (c.pct * 100).toFixed(1) + '%' : '–'}</td><td><b>${c.amount ? fmt2(c.amount) : '–'}</b></td></tr>`).join('');
    const problems = plan.problems.length ? `<div class="banner" style="margin:12px 0">${plan.problems.map(esc).join('<br>')}</div>` : '';
    const note = remembered ? `<div class="banner" style="margin:12px 0">${esc(remembered)}</div>` : '';
    out.innerHTML = `${problems}${note}
      <div class="section"><h2>Who shares the cost</h2>
        <p class="help">Ticked companies share the cost. Untick or tick to change who is included. Profit is for the period chosen above.</p>
        <div class="tablewrap" style="max-height:340px"><table><thead><tr><th class="text">Company</th><th>Profit (£)</th><th>Share</th><th>Amount (£)</th></tr></thead><tbody>${rows}</tbody>
        <tfoot><tr class="total"><td class="text">Total</td><td></td><td></td><td>${fmt2(plan.sharesTotal)}</td></tr></tfoot></table></div></div>
      ${plan.journals.length ? journalsHtml(plan) : ''}`;
    out.querySelectorAll('[data-pick]').forEach((cb) => {
      cb.onchange = () => {
        const cur = new Set(st.selected || plan.candidates.filter((c) => c.selected).map((c) => c.id));
        cb.checked ? cur.add(cb.dataset.pick) : cur.delete(cb.dataset.pick);
        st.selected = [...cur]; run();
      };
    });
    out.querySelectorAll('select[data-ov]').forEach((el) => {
      el.onchange = async () => {
        const key = el.dataset.ov;
        if (key.startsWith('ic:') && el.value) {
          // Remember the choice: this account is now the one for that company, here and in the elimination matrix.
          const [, entityId, otherId] = key.split(':');
          const acct = (plan.choices[entityId] || []).find((a) => a.id === el.value);
          if (acct && !acct.ic) await api('/api/mapping/override', { entityId, accountId: acct.id, group: acct.cls === 'ASSET' ? 'IC_REC' : 'IC_PAY' });
          await api('/api/mapping/counterparty', { entityId, accountId: el.value, counterpartyId: otherId });
          remembered = `Remembered: ${acct ? (acct.code ? acct.code + ' ' : '') + acct.name : 'that account'} is now treated as the intercompany account with ${plan.entities.find((e) => e.id === otherId)?.short || 'that company'}. You can change this on Account mapping.`;
        } else if (el.value) st.overrides[key] = el.value; else delete st.overrides[key];
        run();
      };
    });
    const tx = out.querySelector('#taxrate'); if (tx) tx.oninput = () => { st.taxRate = tx.value; };
    out.querySelectorAll('[data-dl]').forEach((b) => { b.onclick = () => download(plan, b.dataset.dl); });
    const ps = out.querySelector('#poststatus'); if (ps) ps.onchange = () => { st.postStatus = ps.value; save(); };
    const pb = out.querySelector('#postbtn'); if (pb) pb.onclick = () => confirmPost(plan);
    const all = out.querySelector('#dlall'); if (all) all.onclick = () => plan.journals.filter((j) => j.ready).forEach((j, i) => setTimeout(() => download(plan, j.entityId), i * 400));
  }

  function journalsHtml(plan) {
    const ready = plan.journals.filter((j) => j.ready).length;
    const cards = plan.journals.map((j) => {
      const isPayer = j.entityId === st.payerId;
      const ch = plan.choices[j.entityId] || [];
      const lines = j.lines.map((l, i) => {
        let pick = '';
        if (!l.accountId) {
          // a line with no account yet: choose one from that company's chart
          const other = l.withId;
          const isExp = l.need === 'Expense account';
          const key = isExp ? `exp:${j.entityId}` : `ic:${j.entityId}:${other}`;
          pick = `<select data-ov="${esc(key)}" aria-label="${esc(l.need)}">${accOptions(ch, isExp ? 'exp' : 'ic', other, '')}</select> <span class="hint">${esc(l.need)} needed</span>`;
        }
        const withWho = l.with ? `<div class="hint">${l.debit ? 'Owed by' : 'Owed to'} ${esc(l.with)}</div>` : '';
        return `<tr><td class="text">${l.accountId ? esc((l.code ? l.code + ' ' : '') + l.name) : pick}${withWho}</td><td>${l.debit ? gbp(l.debit) : ''}</td><td>${l.credit ? gbp(l.credit) : ''}</td></tr>`;
      }).join('');
      return `<div class="rc-card ${j.ready ? '' : 'rc-warn'}"><div class="row" style="justify-content:space-between"><b>${esc(j.label)}</b>
        <span>${j.ready ? `<button class="quiet" data-dl="${esc(j.entityId)}">Download CSV</button>` : '<span class="pill warn">Needs an account</span>'}</span></div>
        <table><thead><tr><th class="text">Account</th><th>Debit</th><th>Credit</th></tr></thead><tbody>${lines}</tbody></table></div>`;
    }).join('');
    return `<div class="section"><h2>Journals, one for each company</h2>
      <p class="help">${ready} of ${plan.journals.length} are ready. Every journal balances. Debit and credit totals across the group's intercompany accounts are equal, so the elimination matrix will show them as matched pairs.</p>
      <div class="row" style="margin-bottom:10px">
        <button id="postbtn" ${ready === plan.journals.length && status.canPost ? '' : 'disabled'}>Post ${plan.journals.length} journals to Xero…</button>
        <label class="hint">Post as <select id="poststatus"><option value="POSTED" ${st.postStatus === 'POSTED' ? 'selected' : ''}>Final (posted)</option><option value="DRAFT" ${st.postStatus === 'DRAFT' ? 'selected' : ''}>Draft, to review in Xero</option></select></label>
        <button class="quiet" id="dlall" ${ready ? '' : 'disabled'}>Download all as CSV</button>
        <label class="hint">Tax rate name in Xero <input type="text" id="taxrate" value="${esc(st.taxRate)}" style="width:110px"></label></div>
      <div class="rc-grid">${cards}</div>
      ${status.canPost ? '' : `<p class="hint">${status.demo ? 'This is the demo, so nothing can be sent to Xero.' : 'Xero has not been given permission to post journals yet. Use “Allow posting to Xero” on <a href="/connect.html">Connect and sync</a>, then tick your organisations again.'}</p>`}
      <div id="postresult"></div>
      <p class="hint" style="margin-top:12px">Every journal is dated ${esc(st.date || period)}. A posted journal cannot be edited in Xero, only reversed. The CSV files are in Xero’s manual journal import layout if you ever prefer to import them.</p></div>`;
  }

  async function confirmPost(plan) {
    const draft = st.postStatus === 'DRAFT';
    const dlg = document.createElement('dialog');
    dlg.className = 'rc-dialog';
    dlg.innerHTML = `<h2>${draft ? 'Create drafts in Xero?' : 'Post to Xero now?'}</h2>
      <p>${plan.journals.length} manual journals dated <b>${esc(longDate(plan.date))}</b>, total <b>${gbp(plan.total)}</b> recharged.${draft ? ' They will be created as drafts for you to review and post in Xero.' : ' They will be posted as final. Xero does not let you edit a posted journal, only reverse it.'}</p>
      <div class="tablewrap" style="max-height:220px"><table><tbody>${plan.journals.map((j) => `<tr><td class="text">${esc(j.label)}</td><td>${gbp(j.lines.reduce((t, l) => t + l.debit, 0))}</td></tr>`).join('')}</tbody></table></div>
      <div class="row" style="margin-top:14px;justify-content:flex-end"><button class="quiet" id="dno">Cancel</button><button id="dyes">${draft ? 'Create drafts' : 'Post journals'}</button></div>`;
    document.body.appendChild(dlg); dlg.showModal();
    dlg.querySelector('#dno').onclick = () => { dlg.close(); dlg.remove(); };
    dlg.querySelector('#dyes').onclick = async () => {
      dlg.querySelector('#dyes').disabled = true; dlg.querySelector('#dyes').textContent = 'Sending…';
      try {
        const r = await api('/api/recharge/post', { asOf: period, ...st, confirm: true });
        showResults(r.results);
      } catch (e) { showResults(null, e.message); }
      dlg.close(); dlg.remove();
      loadLog();
    };
  }
  function showResults(results, error) {
    const el = out.querySelector('#postresult'); if (!el) return;
    if (error) { el.innerHTML = `<div class="banner err" style="margin:12px 0">${esc(error)}</div>`; return; }
    const ok = results.filter((x) => x.ok).length;
    el.innerHTML = `<div class="banner ${ok === results.length ? '' : 'err'}" style="margin:12px 0">${ok} of ${results.length} journals went into Xero.${ok < results.length ? ' Press the Post button again to retry only the ones that failed. The ones that worked will not be posted twice.' : ' Run a sync on Connect and sync to see them in the dashboard.'}</div>
      <div class="tablewrap" style="max-height:none"><table><thead><tr><th class="text">Company</th><th class="text">Result</th></tr></thead><tbody>${results.map((x) => `<tr><td class="text">${esc(x.label)}</td><td class="text">${x.ok ? `<span class="pill ok">${x.already ? 'Already posted' : x.status === 'DRAFT' ? 'Draft created' : 'Posted'}</span> <span class="hint">${esc(x.id)}</span>` : `<span class="pill bad">Failed</span> ${esc(x.error)}`}</td></tr>`).join('')}</tbody></table></div>`;
  }
  async function loadLog() {
    const el = main.querySelector('#postlog'); if (!el) return;
    try {
      const { log } = await api('/api/recharge/log');
      el.innerHTML = log.length ? `<h2>Sent to Xero</h2><div class="tablewrap" style="max-height:300px"><table><thead><tr><th class="text">When</th><th class="text">Company</th><th class="text">Description</th><th>Date</th><th>Amount</th><th class="text">Result</th></tr></thead><tbody>${log.map((x) => `<tr><td class="text">${new Date(x.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</td><td class="text">${esc(x.label)}</td><td class="text">${esc(x.narration)}</td><td>${esc(x.date)}</td><td>${fmt2(x.amount)}</td><td class="text">${x.ok ? `<span class="pill ok">${x.status === 'DRAFT' ? 'Draft' : 'Posted'}</span>` : `<span class="pill bad">Failed</span> <span class="hint">${esc(x.error)}</span>`}</td></tr>`).join('')}</tbody></table></div>` : '';
    } catch { /* the log is a convenience */ }
  }

  function download(plan, id) {
    const j = plan.journals.find((x) => x.entityId === id); if (!j) return;
    const d = new Date((j.date || st.date || period) + 'T00:00:00Z');
    const date = `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
    const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const rows = [['*Narration', '*Date', 'Description', '*AccountCode', '*TaxRate', '*Amount'].map(q).join(',')];
    j.lines.forEach((l) => rows.push([j.narration, date, j.narration, l.code, st.taxRate, (l.debit ? l.debit : -l.credit).toFixed(2)].map(q).join(',')));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([rows.join('\r\n') + '\r\n'], { type: 'text/csv' }));
    a.download = `journal - ${j.label.replace(/[^\w ]+/g, '')}.csv`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  $('payer').onchange = (e) => { st.payerId = e.target.value; st.expenseAccountId = ''; st.overrides = {}; $('expacc').dataset.for = ''; run(); };
  $('expacc').onchange = (e) => { st.expenseAccountId = e.target.value; st.overrides = {}; run(); };
  $('total').oninput = (e) => { st.total = e.target.value; later(); };
  $('narr').oninput = (e) => { st.narration = e.target.value; later(); };
  $('basis').onchange = (e) => { st.basis = e.target.value; st.selected = null; run(); };
  $('rank').onchange = (e) => { st.rankBy = e.target.value; st.selected = null; run(); };
  $('topn').oninput = (e) => { st.topN = Number(e.target.value) || 8; st.selected = null; later(); };
  $('step').onchange = (e) => { st.step = Number(e.target.value); run(); };
  if (!st.date) st.date = period;
  $('jdate').value = st.date;
  $('jdate').onchange = (e) => { st.date = e.target.value || period; run(); };
  $('payer').value = st.payerId || '';
  $('total').value = st.total || ''; $('narr').value = st.narration || '';
  $('basis').value = st.basis; $('rank').value = st.rankBy; $('topn').value = st.topN; $('step').value = String(st.step);
  $('newdraft').onclick = async () => {
    if (!confirm('Clear this draft and start again?')) return;
    await api('/api/recharge/draft', { clear: true });
    Object.assign(st, { payerId: '', expenseAccountId: '', total: '', narration: '', basis: 'ytd', rankBy: 'profit', topN: 8, step: 100, selected: null, overrides: {} });
    location.reload();
  };
  await run();
  loadLog();
}, { subtitle: ' ', noPeriod: true });

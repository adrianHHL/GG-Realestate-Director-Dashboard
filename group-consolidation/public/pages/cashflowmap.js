import { boot, api, money, emptyState, esc } from '../app.js';

boot('cashflowmap', 'Cash flow mapping', async (main, { status, period }) => {
  if (!status.entityCount || !status.periods.length) return emptyState(main, status);
  period = period || status.periods[status.periods.length - 1];
  let data = await api('/api/cashflow-map?asOf=' + period);
  let map = JSON.parse(JSON.stringify(data.map));
  const filt = { entity: '', text: '', heading: '' };
  document.getElementById('sub').textContent = 'Every balance sheet nominal is placed under a heading on the cash flow report. Rules decide first, you can place any single nominal by hand, and you can add your own headings.';
  const uid = () => 'h' + Math.random().toString(36).slice(2, 8);

  main.innerHTML = `
    <section class="section"><h2>Nominals</h2>
      <p class="help">Where each balance sheet nominal lands today. Choose a heading in the last column to place a nominal by hand; choose Automatic to go back to the rules. Nominals with no balance at the latest month end are included, so you can place them before money moves through them. Bank accounts are not listed: their movement is what the cash flow reconciles to.</p>
      <div class="row" style="gap:10px;margin-bottom:8px"><select id="f-ent"><option value="">All companies</option></select><select id="f-head"><option value="">All headings</option></select><input id="f-text" placeholder="Search nominals" style="min-width:16em"></div>
      <div class="tablewrap sticky1"><table id="noms"></table></div>
    </section>
    <section class="section"><h2>Headings on the cash flow report</h2>
      <p class="help">Each heading becomes a line under Operating, Investing or Financing activities. Open a heading on the report to see the nominals it was taken from.</p>
      <div class="tablewrap" style="max-height:none"><table id="heads"></table></div>
      <div class="row" style="margin-top:10px"><button class="quiet" id="addhead">Add a heading</button></div>
    </section>
    <section class="section"><h2>Rules</h2>
      <p class="help">Checked from the top; the first rule that matches a nominal decides its heading. A rule matches when the nominal is in one of the account groups ticked (from the Account mapping page), its name matches the words given, and it passes the special test. Leave a part empty to ignore it.</p>
      <div class="tablewrap" style="max-height:none"><table id="rules"></table></div>
      <div class="row" style="margin-top:10px"><button class="quiet" id="addrule">Add a rule</button><button id="save">Save headings and rules</button><span class="hint" id="msg"></span></div>
    </section>
`;

  const secOpts = (sel) => data.sections.filter((s) => true).map((s) => `<option value="${s.key}" ${s.key === sel ? 'selected' : ''}>${esc(s.label)}</option>`).join('');
  const headOpts = (sel, blank) => (blank ? `<option value="">${blank}</option>` : '') + map.headings.slice().sort((a, b) => a.order - b.order).map((h) => `<option value="${esc(h.id)}" ${h.id === sel ? 'selected' : ''}>${esc(h.name)}</option>`).join('');
  const specials = [['', 'No special test'], ['entity', 'Named after another company in the group'], ['building', 'A property (fixed asset with a building name)'], ['otherfa', 'A fixed asset that is not a property']];

  function drawHeads() {
    const t = main.querySelector('#heads');
    t.innerHTML = `<thead><tr><th class="text">Heading</th><th class="text">Section</th><th>Order</th><th></th></tr></thead><tbody>${map.headings.slice().sort((a, b) => a.order - b.order).map((h) => `<tr data-id="${esc(h.id)}">
      <td class="text"><input class="h-name" value="${esc(h.name)}" style="min-width:20em"></td>
      <td class="text"><select class="h-sec">${secOpts(h.section)}</select></td>
      <td><input class="h-ord" type="number" value="${h.order}" style="width:5em"></td>
      <td><button class="quiet h-del">Remove</button></td></tr>`).join('')}</tbody>`;
    t.querySelectorAll('tr[data-id]').forEach((tr) => {
      const h = map.headings.find((x) => x.id === tr.dataset.id);
      tr.querySelector('.h-name').onchange = (e) => { h.name = e.target.value; drawRules(); drawNoms(); };
      tr.querySelector('.h-sec').onchange = (e) => { h.section = e.target.value; };
      tr.querySelector('.h-ord').onchange = (e) => { h.order = Number(e.target.value) || 0; drawHeads(); drawRules(); drawNoms(); };
      tr.querySelector('.h-del').onclick = () => {
        const used = map.rules.filter((r) => r.heading === h.id).length;
        if (used && !window.confirm(`${used} rule${used === 1 ? ' uses' : 's use'} this heading. Remove it and those rules?`)) return;
        map.headings = map.headings.filter((x) => x.id !== h.id); map.rules = map.rules.filter((r) => r.heading !== h.id);
        for (const e of Object.keys(map.overrides)) for (const a of Object.keys(map.overrides[e])) if (map.overrides[e][a] === h.id) delete map.overrides[e][a];
        drawHeads(); drawRules(); drawNoms();
      };
    });
  }

  function drawRules() {
    const t = main.querySelector('#rules');
    t.innerHTML = `<thead><tr><th></th><th class="text">Rule</th><th class="text">Account groups</th><th class="text">Name contains (words, | between alternatives)</th><th class="text">Special test</th><th class="text">Heading</th><th class="text">One line per name</th><th></th></tr></thead><tbody>${map.rules.map((r, i) => `<tr data-i="${i}">
      <td><button class="quiet r-up" ${i === 0 ? 'disabled' : ''} aria-label="Move up">↑</button><button class="quiet r-dn" ${i === map.rules.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button></td>
      <td class="text"><input class="r-name" value="${esc(r.name)}" style="min-width:14em"></td>
      <td class="text"><div style="display:flex;flex-wrap:wrap;gap:2px 10px;max-width:22em">${data.groups.map((g) => `<label class="hint"><input type="checkbox" class="r-grp" value="${g.key}" ${r.groups.includes(g.key) ? 'checked' : ''}> ${esc(g.label)}</label>`).join('')}</div></td>
      <td class="text"><input class="r-pat" value="${esc(r.pattern)}" style="min-width:14em"></td>
      <td class="text"><select class="r-kind">${specials.map(([k, l]) => `<option value="${k}" ${r.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
      <td class="text"><select class="r-head">${headOpts(r.heading)}</select></td>
      <td class="text"><input type="checkbox" class="r-per" ${r.perName ? 'checked' : ''}></td>
      <td><button class="quiet r-del">Remove</button></td></tr>`).join('')}</tbody>`;
    t.querySelectorAll('tr[data-i]').forEach((tr) => {
      const i = Number(tr.dataset.i), r = map.rules[i];
      tr.querySelector('.r-name').onchange = (e) => { r.name = e.target.value; };
      tr.querySelectorAll('.r-grp').forEach((c) => { c.onchange = () => { r.groups = [...tr.querySelectorAll('.r-grp:checked')].map((x) => x.value); }; });
      tr.querySelector('.r-pat').onchange = (e) => { r.pattern = e.target.value; };
      tr.querySelector('.r-kind').onchange = (e) => { r.kind = e.target.value; };
      tr.querySelector('.r-head').onchange = (e) => { r.heading = e.target.value; };
      tr.querySelector('.r-per').onchange = (e) => { r.perName = e.target.checked; };
      tr.querySelector('.r-del').onclick = () => { map.rules.splice(i, 1); drawRules(); };
      tr.querySelector('.r-up').onclick = () => { [map.rules[i - 1], map.rules[i]] = [map.rules[i], map.rules[i - 1]]; drawRules(); };
      tr.querySelector('.r-dn').onclick = () => { [map.rules[i + 1], map.rules[i]] = [map.rules[i], map.rules[i + 1]]; drawRules(); };
    });
  }

  function drawNoms() {
    const hf = main.querySelector('#f-head'), ef = main.querySelector('#f-ent');
    hf.innerHTML = `<option value="">All headings</option>` + data.nominals.map((n) => n.headingLabel).filter((v, i, a) => a.indexOf(v) === i).sort().map((l) => `<option ${filt.heading === l ? 'selected' : ''}>${esc(l)}</option>`).join('');
    ef.innerHTML = `<option value="">All companies</option>` + data.nominals.map((n) => n.entity).filter((v, i, a) => a.indexOf(v) === i).sort().map((l) => `<option ${filt.entity === l ? 'selected' : ''}>${esc(l)}</option>`).join('');
    const q = filt.text.trim().toLowerCase();
    const rows = data.nominals.filter((n) => (!filt.entity || n.entity === filt.entity) && (!filt.heading || n.headingLabel === filt.heading) && (!q || `${n.code} ${n.name} ${n.entity}`.toLowerCase().includes(q)));
    const t = main.querySelector('#noms');
    t.innerHTML = `<thead><tr><th class="text">Company</th><th class="text">Code</th><th class="text">Nominal</th><th class="text">Account group</th><th>Balance</th><th class="text">Heading now</th><th class="text">Place under</th></tr></thead><tbody>${rows.map((n, i) => `<tr data-i="${i}">
      <td class="text">${esc(n.entity)}</td><td class="text">${esc(n.code)}</td><td class="text">${esc(n.name)}</td><td class="text">${esc(n.groupLabel)}</td><td>${money(n.balance)}</td>
      <td class="text">${esc(n.headingLabel)} <span class="hint">${n.source === 'chosen' ? 'chosen by you' : n.source === 'rule' ? esc(n.rule) : 'no rule matched'}</span></td>
      <td class="text"><select class="n-ov"><option value="">Automatic</option>${map.headings.slice().sort((a, b) => a.order - b.order).map((h) => `<option value="${esc(h.id)}" ${n.source === 'chosen' && n.heading === h.id ? 'selected' : ''}>${esc(h.name)}</option>`).join('')}</select></td></tr>`).join('') || '<tr><td class="text muted" colspan="7">No nominals match.</td></tr>'}</tbody>`;
    t.querySelectorAll('tr[data-i]').forEach((tr) => {
      const n = rows[Number(tr.dataset.i)];
      tr.querySelector('.n-ov').onchange = async (e) => {
        try {
          await api('/api/cashflow-map', { headings: map.headings, rules: map.rules }); // a heading you have just added has to exist first
          await api('/api/cashflow-map/override', { entityId: n.entityId, accountId: n.accountId, heading: e.target.value });
        } catch (err) { main.querySelector('#msg').textContent = err.message; return; }
        map.overrides[n.entityId] ||= {}; if (e.target.value) map.overrides[n.entityId][n.accountId] = e.target.value; else delete map.overrides[n.entityId][n.accountId];
        data = await api('/api/cashflow-map?asOf=' + period); drawNoms();
      };
    });
  }

  main.querySelector('#addhead').onclick = () => { map.headings.push({ id: uid(), name: 'New heading', section: 'operating', order: (Math.max(0, ...map.headings.map((h) => h.order)) || 0) + 10 }); drawHeads(); drawRules(); };
  main.querySelector('#addrule').onclick = () => { map.rules.unshift({ id: uid(), name: 'New rule', heading: map.headings[0]?.id || '', groups: [], pattern: '', kind: '', perName: false }); drawRules(); };
  main.querySelector('#save').onclick = async () => {
    const msg = main.querySelector('#msg');
    try { await api('/api/cashflow-map', { headings: map.headings, rules: map.rules }); data = await api('/api/cashflow-map?asOf=' + period); map = JSON.parse(JSON.stringify(data.map)); msg.textContent = 'Saved.'; drawHeads(); drawRules(); drawNoms(); } catch (e) { msg.textContent = e.message; }
  };
  main.querySelector('#f-ent').onchange = (e) => { filt.entity = e.target.value; drawNoms(); };
  main.querySelector('#f-head').onchange = (e) => { filt.heading = e.target.value; drawNoms(); };
  main.querySelector('#f-text').oninput = (e) => { filt.text = e.target.value; drawNoms(); };
  drawHeads(); drawRules(); drawNoms();
});

import { boot, api, money, emptyState, esc, longDate } from '../app.js';

boot('mapping', 'Account mapping', async (main, { status, period }) => {
  if (!status.entityCount || !status.periods.length) return emptyState(main, status);
  period = period || status.periods[status.periods.length - 1];
  let data = await api('/api/mapping?asOf=' + period);
  document.getElementById('sub').textContent = 'Every account in every entity is placed on one group line. Rules decide first; you can override any single account.';
  const opts = (sel) => data.groups.map((g) => `<option value="${g.key}" ${g.key === sel ? 'selected' : ''}>${esc(g.label)}</option>`).join('');

  main.innerHTML = `
    <div class="tablewrap sticky1"><table id="map"><thead></thead><tbody></tbody></table></div>
    <section class="section"><h2>Rules</h2>
      <p class="help">Checked in order against the account name. The first match wins, unless you override the account above. “By account type” sends intercompany assets to receivables, liabilities to payables, income to intercompany revenue and costs to intercompany expenses.</p>
      <div class="tablewrap" style="max-height:none"><table id="rules"><thead><tr><th class="text">Name</th><th class="text">Pattern (matches account name)</th><th class="text">Group line</th><th class="text">Applies to</th><th></th></tr></thead><tbody></tbody></table></div>
      <div class="row" style="margin-top:10px"><button class="quiet" id="addrule">Add rule</button><button id="saverules">Save rules</button><span class="hint" id="rmsg"></span></div>
    </section>`;

  const shortOf = Object.fromEntries((data.companies || []).map((c) => [c.id, c.short]));
  // Which company an intercompany balance is with. Detected from the account name, or chosen here.
  const cpCell = (a) => {
    if (!a.counterparty) return '<span class="muted">–</span>';
    const cp = a.counterparty;
    const auto = cp.id && cp.method === 'name' ? `Detected: ${shortOf[cp.id] || ''}` : 'Not found: choose a company';
    const others = (data.companies || []).filter((c) => c.id !== a.entityId);
    const chosen = cp.manual || '';
    const warn = !cp.id && cp.manual !== '-' ? ' style="border-color:var(--brass)"' : '';
    return `<select data-cpe="${esc(a.entityId)}" data-cpa="${esc(a.accountId)}" aria-label="Counterparty for ${esc(a.name)}"${warn}>
      <option value="" ${chosen === '' ? 'selected' : ''}>${esc(auto)}</option>
      ${others.map((c) => `<option value="${esc(c.id)}" ${chosen === c.id ? 'selected' : ''}>${esc(c.short)}</option>`).join('')}
      <option value="-" ${chosen === '-' ? 'selected' : ''}>Outside the group</option></select>`;
  };
  const tbody = main.querySelector('#map tbody');
  const groupLabel = Object.fromEntries(data.groups.map((g) => [g.key, g.label]));
  const mappedBy = (a) => (a.source === 'override' ? 'You' : a.source === 'rule' ? a.rule : 'Account type');
  const cpText = (a) => (!a.counterparty ? '–' : a.counterparty.id ? (shortOf[a.counterparty.id] || '') : a.counterparty.manual === '-' ? 'Outside the group' : 'Not found yet');
  // value = what is filtered on; num = what is sorted on when it is not the text
  const COLS = [
    { k: 'account', label: 'Account', kind: 'text', value: (a) => `${a.code} ${a.name}`.trim() },
    { k: 'entity', label: 'Entity', kind: 'list', value: (a) => a.entity },
    { k: 'type', label: 'Xero type', kind: 'list', value: (a) => a.type || a.cls || '–' },
    { k: 'bal', label: 'Balance', kind: 'none', value: (a) => a.net, num: true, right: true },
    { k: 'group', label: 'Group line', kind: 'list', value: (a) => groupLabel[a.group] || a.group },
    { k: 'cp', label: 'Counterparty', kind: 'list', value: cpText },
    { k: 'by', label: 'Mapped by', kind: 'list', value: mappedBy },
  ];
  const flt = {};                 // column -> Set of allowed values (list) or lower-case text (text)
  let sort = { k: null, dir: 1 };
  const th = main.querySelector('#map thead');
  th.innerHTML = '<tr>' + COLS.map((c) => `<th class="${c.right ? '' : 'text'} hd" data-k="${c.k}"><span class="hdwrap"><button class="hdsort" data-sort="${c.k}">${c.label}<i></i></button>${c.kind === 'none' ? '' : `<button class="hdfilter" data-filter="${c.k}" aria-label="Filter ${c.label}" title="Filter">▾</button>`}</span></th>`).join('') + '</tr>';
  const paintHead = () => {
    COLS.forEach((c) => {
      const cell = th.querySelector(`[data-k="${c.k}"]`);
      cell.querySelector('i').textContent = sort.k === c.k ? (sort.dir > 0 ? ' ▲' : ' ▼') : '';
      cell.classList.toggle('filtered', flt[c.k] !== undefined);
      cell.setAttribute('aria-sort', sort.k === c.k ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none');
    });
  };
  const passes = (a) => COLS.every((c) => {
    const f = flt[c.k]; if (f === undefined) return true;
    const v = c.value(a);
    return c.kind === 'text' ? String(v).toLowerCase().includes(f) : f.has(v);
  });
  const draw = () => {
    let rows = data.accounts.filter(passes);
    if (sort.k) {
      const c = COLS.find((x) => x.k === sort.k);
      rows = rows.slice().sort((x, y) => {
        const vx = c.value(x), vy = c.value(y);
        return (c.num ? vx - vy : String(vx).localeCompare(String(vy), 'en-GB', { numeric: true })) * sort.dir;
      });
    }
    paintHead();
    document.getElementById('sub').textContent = `${rows.length} of ${data.accounts.length} accounts. Every account is placed on one group line: rules decide first, and you can override any single account. Use the headings to sort and the arrows to filter.`;
    tbody.innerHTML = rows.slice(0, 600).map((a) => `<tr>
      <td class="text">${a.code ? `<span class="muted">${esc(a.code)}</span> ` : ''}${esc(a.name)}</td>
      <td class="text">${esc(a.entity)}</td><td class="text">${esc(a.type || a.cls || '–')}</td><td>${money(a.net)}</td>
      <td class="text"><select data-e="${esc(a.entityId)}" data-a="${esc(a.accountId)}" aria-label="Group line for ${esc(a.name)}">${opts(a.group)}</select></td>
      <td class="text">${cpCell(a)}</td>
      <td class="text">${a.source === 'override' ? '<span class="pill warn">You</span> <button class="quiet" data-reset="1" data-e="' + esc(a.entityId) + '" data-a="' + esc(a.accountId) + '">Reset</button>' : a.source === 'rule' ? `<span class="pill">${esc(a.rule)}</span>` : '<span class="muted">Account type</span>'}</td></tr>`).join('') +
      (rows.length > 600 ? '<tr><td colspan="7" class="muted text">Showing the first 600. Narrow the filter to see the rest.</td></tr>' : '');
  };

  // Sorting: click a heading. Ascending, then descending, then back to the original order.
  th.addEventListener('click', (ev) => {
    const sb = ev.target.closest('[data-sort]');
    if (sb) {
      const k = sb.dataset.sort;
      sort = sort.k !== k ? { k, dir: 1 } : sort.dir === 1 ? { k, dir: -1 } : { k: null, dir: 1 };
      draw(); return;
    }
    const fb = ev.target.closest('[data-filter]');
    if (fb) openFilter(fb.dataset.filter, fb);
  });

  // Filtering: a small panel under the heading, like a spreadsheet.
  let pop = null;
  const closePop = () => { if (pop) { pop.remove(); pop = null; } };
  document.addEventListener('mousedown', (ev) => { if (pop && !pop.contains(ev.target) && !ev.target.closest('[data-filter]')) closePop(); });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closePop(); });
  function openFilter(k, btn) {
    const same = pop && pop.dataset.k === k;
    closePop(); if (same) return;
    const c = COLS.find((x) => x.k === k);
    pop = document.createElement('div'); pop.className = 'fpop'; pop.dataset.k = k;
    const r = btn.getBoundingClientRect();
    pop.style.top = r.bottom + 4 + 'px';
    pop.style.left = Math.max(8, Math.min(r.left - 160, window.innerWidth - 270)) + 'px';
    if (c.kind === 'text') {
      pop.innerHTML = `<label class="hint">Account contains<input type="text" id="ft" value="${esc(flt[k] || '')}" placeholder="Code or name"></label><div class="row" style="margin-top:8px"><button class="quiet" id="fclear">Clear</button></div>`;
      document.body.appendChild(pop);
      const inp = pop.querySelector('#ft'); inp.focus();
      inp.oninput = () => { if (inp.value.trim()) flt[k] = inp.value.trim().toLowerCase(); else delete flt[k]; draw(); };
      pop.querySelector('#fclear').onclick = () => { delete flt[k]; draw(); closePop(); };
      return;
    }
    const all = [...new Set(data.accounts.map(c.value))].sort((x, y) => String(x).localeCompare(String(y), 'en-GB', { numeric: true }));
    pop.innerHTML = `<input type="text" id="fs" placeholder="Search this list" aria-label="Search this list">
      <div class="row" style="margin:6px 0"><button class="quiet" id="fall">Select all</button><button class="quiet" id="fnone">Clear all</button></div>
      <div class="flist"></div>`;
    document.body.appendChild(pop);
    const list = pop.querySelector('.flist');
    const paint = () => {
      const t = pop.querySelector('#fs').value.toLowerCase();
      list.innerHTML = all.filter((v) => String(v).toLowerCase().includes(t)).map((v) =>
        `<label><input type="checkbox" value="${esc(v)}" ${flt[k] === undefined || flt[k].has(v) ? 'checked' : ''}> ${esc(v)}</label>`).join('') || '<div class="muted">Nothing matches.</div>';
    };
    const apply = (set) => { flt[k] = set; if (set.size === all.length) delete flt[k]; draw(); };
    list.addEventListener('change', (ev) => {
      const cb = ev.target; if (cb.type !== 'checkbox') return;
      const val = all.find((v) => String(v) === cb.value);
      // like Excel's quick filter: with nothing filtered yet, choosing a value shows that one alone; after that, ticks add and unticks remove
      if (flt[k] === undefined) { apply(new Set([val])); paint(); return; }
      const cur = new Set([...flt[k]].map(String));
      cb.checked ? cur.add(val) : cur.delete(val);
      apply(new Set([...cur].map((x) => all.find((v) => String(v) === x))));
    });
    // typing narrows the list and filters the table to what matches straight away; clearing the box shows everything again
    pop.querySelector('#fs').oninput = () => {
      const t = pop.querySelector('#fs').value.trim().toLowerCase();
      if (t) apply(new Set(all.filter((v) => String(v).toLowerCase().includes(t)))); else { delete flt[k]; draw(); }
      paint();
    };
    pop.querySelector('#fall').onclick = () => { delete flt[k]; draw(); paint(); };
    pop.querySelector('#fnone').onclick = () => { flt[k] = new Set(); draw(); paint(); };
    paint(); pop.querySelector('#fs').focus();
  }
  const reload = async () => { data = await api('/api/mapping?asOf=' + period); draw(); };
  tbody.addEventListener('change', async (ev) => {
    const el = ev.target.closest('select[data-a]'); if (!el) return;
    await api('/api/mapping/override', { entityId: el.dataset.e, accountId: el.dataset.a, group: el.value });
    reload();
  });
  tbody.addEventListener('change', async (ev) => {
    const el = ev.target.closest('select[data-cpa]'); if (!el) return;
    await api('/api/mapping/counterparty', { entityId: el.dataset.cpe, accountId: el.dataset.cpa, counterpartyId: el.value });
    reload();
  });
  tbody.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button[data-reset]'); if (!b) return;
    await api('/api/mapping/override', { entityId: b.dataset.e, accountId: b.dataset.a, group: null });
    reload();
  });
  draw();

  // rules editor
  let rules = JSON.parse(JSON.stringify(data.rules));
  const rbody = main.querySelector('#rules tbody');
  const drawRules = () => {
    rbody.innerHTML = rules.map((r, i) => `<tr>
      <td class="text"><input type="text" data-i="${i}" data-f="name" value="${esc(r.name)}"></td>
      <td class="text"><input type="text" data-i="${i}" data-f="pattern" value="${esc(r.pattern)}"></td>
      <td class="text"><select data-i="${i}" data-f="group"><option value="__ic" ${r.ic ? 'selected' : ''}>By account type (intercompany)</option>${opts(r.group)}</select></td>
      <td class="text"><select data-i="${i}" data-f="roles"><option value="" ${!r.roles ? 'selected' : ''}>All entities</option><option value="subsidiary" ${r.roles ? 'selected' : ''}>Companies holding no investments</option></select></td>
      <td><button class="quiet" data-del="${i}">Remove</button></td></tr>`).join('');
  };
  drawRules();
  rbody.addEventListener('input', (ev) => { const el = ev.target; const r = rules[el.dataset.i]; if (!r) return; if (el.dataset.f === 'name' || el.dataset.f === 'pattern') r[el.dataset.f] = el.value; });
  rbody.addEventListener('change', (ev) => {
    const el = ev.target; const r = rules[el.dataset.i]; if (!r) return;
    if (el.dataset.f === 'group') { if (el.value === '__ic') { r.ic = true; delete r.group; } else { r.group = el.value; delete r.ic; } }
    if (el.dataset.f === 'roles') { if (el.value) r.roles = [el.value]; else delete r.roles; }
  });
  rbody.addEventListener('click', (ev) => { const b = ev.target.closest('button[data-del]'); if (!b) return; rules.splice(+b.dataset.del, 1); drawRules(); });
  main.querySelector('#addrule').onclick = () => { rules.push({ name: 'New rule', pattern: '', group: 'OPEX' }); drawRules(); };
  main.querySelector('#saverules').onclick = async () => {
    const msg = main.querySelector('#rmsg');
    try { await api('/api/mapping/rules', { rules: rules.filter((r) => r.pattern) }); msg.textContent = 'Saved.'; await reload(); }
    catch (e) { msg.textContent = e.message; }
  };
}, { subtitle: ' ', noPeriod: true, bare: true });

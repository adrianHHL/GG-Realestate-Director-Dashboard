import { boot, api, emptyState, esc, monthLabel } from '../app.js';

boot('entities', 'Entities', async (main, { status, period }) => {
  if (!status.entityCount) return emptyState(main, status);
  const d = await api('/api/consolidated?asOf=' + (period || ''));
  const fy = (e) => (e.fyEndMonth ? `${e.fyEndDay} ${new Date(2000, e.fyEndMonth - 1).toLocaleString('en-GB', { month: 'short' })}` : '–');
  document.getElementById('sub').textContent = 'Choose which organisations are in the group, label them, and set the share of each that the group owns.';

  main.innerHTML = `
    <div class="tablewrap sticky1"><table><thead><tr>
      <th class="text">Label</th><th class="text">Name in Xero</th><th class="text">Ownership</th><th class="text">In group</th><th>Currency</th><th>Year end</th><th class="text">Data</th></tr></thead><tbody>
      ${d.entities.map((e) => `<tr>
        <td class="text"><input type="text" data-id="${esc(e.id)}" data-f="alias" value="${esc(e.label === e.name ? '' : e.label)}" placeholder="${esc(e.name)}" aria-label="Label for ${esc(e.name)}"></td>
        <td class="text">${esc(e.name)}</td>
        <td class="text"><select data-id="${esc(e.id)}" data-f="ownership" aria-label="Ownership of ${esc(e.name)}">${[['1', '100%'], ['0.5', '50%']].map(([v, l]) => `<option value="${v}" ${String(e.ownership ?? 1) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
        <td class="text"><input type="checkbox" data-id="${esc(e.id)}" data-f="include" ${e.included ? 'checked' : ''} aria-label="Include ${esc(e.name)}"></td>
        <td>${esc(e.currency || '–')}${e.currency && e.currency !== 'GBP' ? ' <span class="pill bad">not GBP</span>' : ''}</td>
        <td>${fy(e)}</td>
        <td class="text">${e.hasData ? '<span class="pill ok">Loaded</span>' : '<span class="pill warn">No data for this period</span>'}</td>
      </tr>`).join('')}
    </tbody></table></div>
    <section class="section"><h2>Group settings</h2>
      <div class="row">
        <label>Group name<br><input type="text" id="gname" value="${esc(status.groupName)}"></label>
        <label>Rounding tolerance for intercompany (£)<br><input type="number" id="tol" min="0" step="0.5" value="${esc(String(d.tolerance ?? 1))}" style="width:100px"></label>
        <label>Group financial year ends<br><select id="fyem">${['January','February','March','April','May','June','July','August','September','October','November','December'].map((m, i) => `<option value="${i + 1}"${(status.fyEndMonth || 3) === i + 1 ? ' selected' : ''}>${m}</option>`).join('')}</select></label>
        <button id="save" style="align-self:flex-end">Save settings</button><span class="hint" id="saved"></span>
      </div>
      <p class="hint" style="margin-top:10px">Choose the share of each company that the group owns. A company you part own is counted at your share throughout: that share of its assets, liabilities, income and expenses. What the group and the company owe each other cancels to that share, and the rest shows as one line, Owed by (or to) joint ventures. This is proportionate consolidation; ask your accountant whether it suits your joint ventures. Share capital of companies that hold no investments is cancelled against your holding company’s “Investment in subsidiaries” account.</p>
    </section>`;

  const save = async (el) => {
    const body = {};
    body[el.dataset.f] = el.type === 'checkbox' ? el.checked : el.value;
    await api('/api/entities/' + encodeURIComponent(el.dataset.id), body);
  };
  main.querySelectorAll('[data-f]').forEach((el) => {
    el.onchange = async () => { await save(el); if (el.dataset.f === 'ownership') location.reload(); };
  });
  document.getElementById('save').onclick = async () => {
    await api('/api/settings', { groupName: document.getElementById('gname').value, tolerance: document.getElementById('tol').value, fyEndMonth: document.getElementById('fyem').value });
    document.getElementById('saved').textContent = 'Saved.';
    setTimeout(() => location.reload(), 400);
  };
}, { subtitle: ' ' });

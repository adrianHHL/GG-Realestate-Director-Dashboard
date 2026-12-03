// "Companies to include" dropdown: opens straight from the options row and floats over the page.
const PRESETS = [['all', 'All companies (consolidated)'], ['full', '100% owned only'], ['part', 'Joint ventures (part owned)']];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function entPickHtml(st, disabled) {
  return `<div class="entdd hint" id="o-ents"><span>Companies to include</span><button type="button" class="entbtn" ${disabled ? 'disabled' : ''} aria-haspopup="true" aria-expanded="false"></button><div class="entpop" hidden></div></div>`;
}

// st: {ents, custom:Set}; keep(e): is the company in the current selection; onChange(): redraw
export function mountEntPick(optsEl, st, keep, onChange) {
  const root = optsEl.querySelector('#o-ents'), btn = root.querySelector('.entbtn'), pop = root.querySelector('.entpop');
  let all = root._all || [];
  const label = () => {
    const n = all.length;
    btn.textContent = (st.ents === 'custom' ? `Custom: ${st.custom.size} of ${n}` : PRESETS.find((p) => p[0] === st.ents)[1]) + ' ▾';
  };
  const render = () => {
    pop.innerHTML = `<div class="entpre">${PRESETS.map(([k, l]) => `<button type="button" data-p="${k}" aria-pressed="${st.ents === k}">${l}</button>`).join('')}</div>
      <div class="entact"><button type="button" class="quiet" data-a="all">Select all</button><button type="button" class="quiet" data-a="none">Clear</button></div>
      <div class="entlist">${all.map((e) => `<label><input type="checkbox" data-e="${esc(e.id)}" ${keep(e) ? 'checked' : ''}> ${esc(e.label)}${e.ownership < 1 ? ` <span class="hint">${Math.round(e.ownership * 100)}%</span>` : ''}</label>`).join('')}</div>`;
    pop.querySelectorAll('[data-p]').forEach((b) => { b.onclick = () => { st.ents = b.dataset.p; render(); label(); onChange(); }; });
    pop.querySelectorAll('[data-a]').forEach((b) => { b.onclick = () => { st.ents = 'custom'; st.custom.clear(); if (b.dataset.a === 'all') all.forEach((e) => st.custom.add(e.id)); render(); label(); onChange(); }; });
    pop.querySelectorAll('[data-e]').forEach((c) => {
      c.onchange = () => {
        if (st.ents !== 'custom') { const was = all.filter(keep).map((e) => e.id); st.custom = new Set(was); st.ents = 'custom'; }
        c.checked ? st.custom.add(c.dataset.e) : st.custom.delete(c.dataset.e);
        pop.querySelectorAll('[data-p]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
        label(); onChange();
      };
    });
  };
  const close = () => { pop.hidden = true; btn.setAttribute('aria-expanded', 'false'); document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', esc_); };
  const outside = (e) => { if (!root.contains(e.target)) close(); };
  const esc_ = (e) => { if (e.key === 'Escape') { close(); btn.focus(); } };
  btn.onclick = () => {
    if (!pop.hidden) return close();
    render(); pop.hidden = false; btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('mousedown', outside); document.addEventListener('keydown', esc_);
  };
  label();
  // called from draw() once the company list is known
  root.setList = (list) => { all = list; root._all = list; label(); if (!pop.hidden) render(); };
  if (all.length) label();
  return root;
}

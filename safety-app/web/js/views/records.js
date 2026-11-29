import { api } from '../api.js';
import { h, icon, field, sheet, toast, confirmDialog, spinner, errorState, emptyState, fmtDate, relDay, daysFrom, busy, pullToRefresh } from '../dom.js';

const KINDS = {
  workers: {
    one: 'עובד', add: 'עובד חדש', edit: 'עריכת עובד', sheetName: 'Workers',
    labels: { name: 'שם', id_number: 'ת״ז', employer: 'מעסיק', phone: 'טלפון', notes: 'הערות' },
    types: { phone: 'tel', id_number: 'text' },
    sub: (r) => r.values.employer,
  },
  equipment: {
    one: 'פריט ציוד', add: 'ציוד חדש', edit: 'עריכת ציוד', sheetName: 'Equipment',
    labels: { name: 'שם', type: 'סוג', serial: 'מספר סידורי', notes: 'הערות' },
    types: {},
    sub: (r) => [r.values.type, r.values.serial].filter(Boolean).join(', '),
  },
};
const FILTERS = [
  ['all', 'הכול'],
  ['red', 'פג תוקף'],
  ['yellow', 'יפוג בקרוב'],
  ['green', 'בתוקף'],
];
const short = (col) => col.replace(/^תוקף /, '');

/** השורה הכי חשובה לגבי תוקף: מה פג, מה עומד לפוג, או עד מתי בתוקף. */
function expiryLine(r) {
  const dated = Object.entries(r.expiries).filter(([, d]) => d).sort((a, b) => (a[1] < b[1] ? -1 : 1));
  if (!dated.length) return h('span', { class: 'r-exp muted' }, 'אין תאריכי תוקף');
  const [col, d] = dated[0];
  if (r.color === 'red') {
    const expired = dated.filter(([, x]) => daysFrom(x) < 0);
    const first = expired[0] || dated[0]; // השעון במכשיר יכול להיות שונה מעט מהשרת
    const more = expired.length > 1 ? ` ועוד ${expired.length - 1}` : '';
    return h('span', { class: 'r-exp red' }, `פג תוקף: ${short(first[0])} (${fmtDate(first[1])})${more}`);
  }
  if (r.color === 'yellow') return h('span', { class: 'r-exp yellow' }, `${short(col)} יפוג ${relDay(d)} (${fmtDate(d)})`);
  return h('span', { class: 'r-exp green' }, `בתוקף עד ${fmtDate(d)}`);
}

export default async function records(main, { project, kind }, app) {
  const K = KINDS[kind];
  let data = { fields: [], expiryColumns: [], records: [] };
  let filter = 'all';
  const pills = h('div', { class: 'filters' });
  const search = h('input', { type: 'search', class: 'search', placeholder: 'חיפוש לפי שם', 'aria-label': 'חיפוש לפי שם' });
  const list = h('div');
  const fab = h('button', { class: 'fab', type: 'button', 'aria-label': 'הוספה', onclick: () => edit(null) }, icon('plus', 30));
  main.append(
    pills,
    h('div', { class: 'search-wrap' }, icon('search', 18), search),
    list,
    h('p', { class: 'section-note' }, `רשימה ארוכה? אפשר להדביק אותה ישירות בגיליון, בלשונית ${K.sheetName}. כל עמודה שמתחילה ב"תוקף " נספרת כתאריך תפוגה.`),
    fab
  );

  function draw() {
    const counts = { all: data.records.length, red: 0, yellow: 0, green: 0 };
    data.records.forEach((r) => counts[r.color]++);
    pills.replaceChildren(
      ...FILTERS.map(([key, label]) =>
        h('button', { class: 'pill', type: 'button', 'aria-pressed': String(filter === key), onclick: () => { filter = key; draw(); } }, `${label} (${counts[key]})`)
      )
    );
    const q = search.value.trim();
    const shown = data.records.filter((r) => (filter === 'all' || r.color === filter) && (!q || r.values.name.includes(q) || (K.sub(r) || '').includes(q)));
    if (!data.records.length) return list.replaceChildren(emptyState(`עוד אין ${kind === 'workers' ? 'עובדים' : 'ציוד'} בפרויקט.`));
    if (!shown.length) return list.replaceChildren(emptyState('אין רשומות שמתאימות לסינון.'));
    list.replaceChildren(
      ...shown.map((r) =>
        h(
          'button',
          { class: 'record', type: 'button', 'data-test': 'record', onclick: () => edit(r) },
          h('span', { class: `bar ${r.color}`, 'aria-hidden': 'true' }),
          h('span', { class: 'r-main' }, h('strong', null, r.values.name), K.sub(r) ? h('span', { class: 'r-sub' }, K.sub(r)) : null, expiryLine(r))
        )
      )
    );
  }

  async function load() {
    if (!data.records.length) list.replaceChildren(spinner());
    try {
      data = await api('listRecords', { kind, projectId: project.id });
      draw();
    } catch (e) {
      if (e.code !== 'AUTH') list.replaceChildren(errorState(e, load));
    }
  }

  function edit(r) {
    const inputs = {};
    const fields = data.fields.map((f) => {
      inputs[f] = f === 'notes'
        ? h('textarea', { maxlength: '2000', value: r ? r.values[f] : '' })
        : h('input', { type: K.types[f] || 'text', maxlength: '300', value: r ? r.values[f] : '', dir: f === 'phone' ? 'ltr' : null });
      return field(K.labels[f] || f, inputs[f]);
    });
    const dates = {};
    const dateFields = data.expiryColumns.map((c) => {
      dates[c] = h('input', { type: 'date', value: r ? r.expiries[c] || '' : '' });
      const typed = r && r.unreadable && r.unreadable[c];
      return field(c, dates[c], typed ? `בגיליון כתוב: ${typed}` : null);
    });
    const err = h('p', { class: 'form-error', role: 'alert' });
    const save = h('button', { class: 'btn btn-primary', type: 'submit' }, 'שמירה');
    const del = r ? h('button', { class: 'btn btn-ghost', type: 'button' }, icon('trash', 18), 'מחיקה') : null;
    const s = sheet(
      r ? K.edit : K.add,
      h('form', {
        novalidate: true,
        async onsubmit(e) {
          e.preventDefault();
          err.textContent = '';
          if (!inputs.name.value.trim()) return (err.textContent = 'חסר שם.');
          // בעריכה שולחים רק מה שהשתנה, כדי לא לדרוס ערכים שהוקלדו בגיליון
          const values = {};
          data.fields.forEach((f) => {
            const v = inputs[f].value.trim();
            if (!r || v !== (r.values[f] || '')) values[f] = v;
          });
          const expiries = {};
          data.expiryColumns.forEach((c) => {
            const v = dates[c].value;
            if (!r || v !== (r.expiries[c] || '')) expiries[c] = v;
          });
          try {
            await busy(save, 'שומר…', () => api('saveRecord', { kind, projectId: project.id, id: r ? r.id : '', values, expiries }));
            s.close();
            toast('נשמר');
            load();
          } catch (e2) {
            err.textContent = e2.message;
          }
        },
      }, fields, dateFields.length ? h('div', { class: 'grid-2' }, dateFields) : null, err, h('div', { class: 'row-actions' }, save, del))
    );
    if (del) {
      del.addEventListener('click', async () => {
        if (!(await confirmDialog(`למחוק את "${r.values.name}"?`, 'מחיקה', true))) return;
        try {
          await api('deleteRecord', { kind, id: r.id });
          s.close();
          toast('נמחק');
          load();
        } catch (e) {
          err.textContent = e.message;
        }
      });
    }
  }

  search.addEventListener('input', draw);
  await load();
  return pullToRefresh(load);
}

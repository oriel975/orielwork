import { api, brand, chatBox, h, waLink } from './ui.js';

const app = document.getElementById('app');
let me = null;
let dirty = false; // יש בטופס הסוכן שינויים שלא נשמרו
let navSeq = 0;

// ---------- עזרים ----------

let toastTimer;
function toast(text, bad) {
  const t = document.getElementById('toast');
  t.textContent = text;
  t.className = bad ? 'on bad' : 'on';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), 3500);
}
function fail(e) {
  if (e.status === 401) relogin(); else toast(e.message, true);
}
/** ההתחברות פגה באמצע עבודה: מתחברים בחלון, בלי לאבד את מה שהוקלד. */
function relogin() {
  if (document.getElementById('relogin')) return;
  const pass = h('input', { id: 'relogin', type: 'password', autocomplete: 'current-password', required: true });
  dialog('צריך להתחבר שוב', [h('p', null, 'מה שהקלדתם נשאר כאן. אחרי הכניסה חזרו על הפעולה.'), field('סיסמה', pass)], 'כניסה', () => api('POST', '/api/login', { password: pass.value }));
}
/** מריץ פעולה של כפתור, ומונע לחיצה כפולה. */
const act = (fn) => async (ev) => {
  const b = ev.currentTarget;
  b.disabled = true;
  try { await fn(); } catch (e) { fail(e); } finally { b.disabled = false; }
};
const copy = (text, done) => act(async () => {
  try { await navigator.clipboard.writeText(typeof text === 'function' ? text() : text); toast(done); } catch { toast('ההעתקה נחסמה. סמנו את הטקסט והעתיקו ידנית.', true); }
});
const when = (iso) => new Intl.DateTimeFormat('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
const ils = (n) => new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS', maximumFractionDigits: Math.abs(n) < 100 && n % 1 ? 2 : 0 }).format(n);
const count = (n, one, many) => (n === 1 ? one : `${n} ${many}`);

let ids = 0;
function field(label, control, hint) {
  control.id ||= 'f' + ++ids;
  const hid = hint && control.id + 'h';
  if (hid) control.setAttribute('aria-describedby', hid);
  return h('div', { class: 'field' }, h('label', { for: control.id }, label), control, hint && h('small', { id: hid }, hint));
}

function dialog(title, content, okLabel, onOk, danger) {
  const ok = h('button', { class: 'btn' + (danger ? ' danger' : ''), type: 'submit' }, okLabel);
  const error = h('p', { class: 'neg', role: 'alert', hidden: true });
  const d = h('dialog', { 'aria-label': title }, h('form', { onsubmit: async (e) => {
    e.preventDefault();
    ok.disabled = true;
    try { await onOk(); d.close(); } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      if (err.status === 401 && !d.querySelector('#relogin')) relogin();
    } finally { ok.disabled = false; }
  } }, h('h2', null, title), content, error, h('div', { class: 'actions' }, ok, h('button', { class: 'btn quiet', type: 'button', onclick: () => d.close() }, 'ביטול'))));
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
}

// ---------- כניסה ומסגרת ----------

function login() {
  const pass = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const err = h('p', { class: 'neg', role: 'alert', hidden: true });
  app.replaceChildren(h('div', { class: 'login' }, h('form', { onsubmit: async (e) => {
    e.preventDefault();
    try { await api('POST', '/api/login', { password: pass.value }); route(); } catch (x) { err.textContent = x.message; err.hidden = false; pass.select(); }
  } }, h('div', { class: 'awning', 'aria-hidden': 'true' }), h('div', { class: 'inner' }, h('h1', null, 'סטודיו סוכנים'), field('סיסמה', pass), err, h('button', { class: 'btn' }, 'כניסה')))));
  pass.focus();
}

const logout = (cls) => h('button', { class: cls, onclick: act(async () => {
  if (dirty && !confirm('יש שינויים שלא נשמרו. לצאת בלי לשמור?')) return;
  await api('POST', '/api/logout', {});
  me = null;
  dirty = false;
  login();
}) }, 'יציאה');

const NAV = [['#/', 'לקוחות'], ['#/leads', 'לידים'], ['#/conversations', 'שיחות'], ['#/finance', 'כספים']];
function frame(current, ...content) {
  app.replaceChildren(h('div', { class: 'shell' },
    h('nav', { class: 'nav', 'aria-label': 'ראשי' }, h('strong', null, 'סטודיו סוכנים'),
      NAV.map(([href, label]) => h('a', { href, 'aria-current': href === current ? 'page' : null }, label, href === '#/leads' && me.openLeads > 0 && h('span', { class: 'count' }, me.openLeads))),
      logout('link out')),
    h('div', null, me.demo && h('div', { class: 'demo' }, 'מצב הדגמה: התשובות קבועות מראש, בלי AI ובלי עלות. כדי להפעיל סוכנים אמיתיים צריך מפתח API.'), h('main', null, ...content, current === '#/' && location.hash.length < 3 && logout('link out-small')))));
}

// ---------- לקוחות ----------

async function clients(show) {
  const agents = await api('GET', '/api/agents');
  const add = h('a', { class: 'btn', href: '#/agent/new' }, 'לקוח חדש');
  show('#/', h('div', { class: 'head' }, h('h1', null, 'לקוחות'), agents.length > 0 && add),
    agents.length ? h('div', { class: 'street' }, agents.map((a) => h('a', { class: 'shop' + (a.active ? '' : ' off'), href: `#/agent/${a.id}`, style: brand(a.color) },
      h('div', { class: 'plate' }, a.name), h('div', { class: 'awning', 'aria-hidden': 'true' }),
      h('div', { class: 'inside' }, h('span', { class: 'muted' }, a.active ? a.field : 'מושהה'),
        h('span', null, `החודש: ${count(a.conversations, 'שיחה אחת', 'שיחות')}, ${count(a.leads, 'ליד אחד', 'לידים')}`),
        !!a.active && a.cost_usd >= a.monthly_cap_usd && h('span', { class: 'new' }, 'הגיע לתקרת העלות. הסוכן רק אוסף פרטים'),
        a.open_leads > 0 && h('span', { class: 'new' }, count(a.open_leads, 'ליד אחד מחכה לטיפול', 'לידים מחכים לטיפול'))))))
      : h('div', { class: 'empty' }, h('h2', null, 'עוד אין לקוחות'), h('p', null, 'ממלאים שם, שעות, שירותים ומחירים, ומקבלים סוכן שאפשר לנסות מיד.'), add));
}

// ---------- סוכן ----------

async function agentPage(show, id) {
  let a = id ? await api('GET', `/api/agents/${id}`) : { color: '#2b3a8f', model: me.defaultModel, monthly_cap_usd: 20, active: 1, corrections: [] };
  const inputs = {};
  const val = (k) => (a[k] ?? '') + '';
  const title = h('h1', null, a.name || 'לקוח חדש');
  const text = (k, label, hint, p = {}) => field(label, (inputs[k] = h('input', { value: val(k), ...p })), hint);
  const area = (k, label, hint, rows = 4) => field(label, (inputs[k] = h('textarea', { rows, value: val(k) })), hint);
  inputs.model = h('select', null, Object.entries(me.models).map(([m, x]) => h('option', { value: m, selected: m === a.model }, `${x.label}: ${x.note}`)));
  inputs.active = h('input', { type: 'checkbox', checked: !!a.active });
  const status = h('span', { class: 'muted', role: 'status' });

  const collect = () => Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.type === 'checkbox' ? el.checked : el.value]));
  async function save() {
    const sent = JSON.stringify(collect());
    const isNew = !a.id;
    a = await api(isNew ? 'POST' : 'PUT', isNew ? '/api/agents' : `/api/agents/${a.id}`, { ...JSON.parse(sent), version: a.version });
    title.textContent = a.name;
    dirty = JSON.stringify(collect()) !== sent; // אולי הקלידו בזמן השמירה
    status.textContent = dirty ? 'יש שינויים שלא נשמרו' : 'נשמר';
    if (isNew) location.hash = `#/agent/${a.id}`;
  }

  const fixList = h('ul', { class: 'fixes' });
  const fixSet = h('fieldset', null, h('legend', null, 'תיקונים'), fixList);
  function renderFixes(list) {
    a.corrections = list;
    fixSet.hidden = !list.length;
    fixList.replaceChildren(...list.map((c) => h('li', null, h('div', null, h('p', { class: 'muted' }, c.question), h('p', null, c.answer)),
      h('button', { class: 'link', type: 'button', 'aria-label': `מחיקת התיקון: ${c.question}`, onclick: act(async () => { await api('DELETE', `/api/corrections/${c.id}`); renderFixes(a.corrections.filter((x) => x.id !== c.id)); }) }, 'מחיקה'))));
  }
  renderFixes(a.corrections);

  // --- ניסיון ---
  const phone = h('section', { class: a.id ? 'phone' : 'phone idle', 'aria-label': 'ניסיון הסוכן' });
  function resetTest() {
    let conversationId;
    phone.style.cssText = brand(a.color);
    const top = [h('div', { class: 'plate' }, h('b', null, a.id ? `ניסיון: ${a.bot_name}` : 'ניסיון'), a.id && h('button', { class: 'link', type: 'button', onclick: resetTest }, 'שיחה חדשה')), h('div', { class: 'awning', 'aria-hidden': 'true' })];
    phone.replaceChildren(...top, a.id ? chatBox({
      greeting: a.greeting_shown, placeholder: 'שאלו כמו לקוח',
      send: async (t) => {
        try {
          if (dirty) await save(); // מנסים תמיד את מה שרואים בטופס
          const r = await api('POST', `/api/agents/${a.id}/test`, { text: t, conversationId });
          conversationId = r.conversationId;
          return r;
        } catch (e) { if (e.status === 401) relogin(); throw e; }
      },
      botActions: (question, answer) => h('button', { class: 'link fix', type: 'button', onclick: () => {
        const right = h('textarea', { rows: 4, value: answer, required: true, maxlength: '2000' });
        dialog('תיקון תשובה', [h('p', null, `השאלה: ${question}`), field('מה הסוכן צריך לענות', right, 'משפיע כבר מההודעה הבאה.')], 'שמירת תיקון', async () => {
          renderFixes(await api('POST', `/api/agents/${a.id}/corrections`, { question, answer: right.value }));
          toast('התיקון נשמר');
        });
      } }, 'תיקון'),
    }) : h('p', { class: 'wait muted' }, 'שמרו את הפרטים, וכאן אפשר יהיה לדבר עם הסוכן.'));
  }
  resetTest();

  const link = a.slug && `${location.origin}/c/${a.slug}`;
  const embed = () => `<script src="${location.origin}/embed.js" data-agent="${a.slug}" data-color="${a.color}" async></script>`;
  const share = a.slug && h('section', { class: 'share' }, h('h2', null, 'קישור ללקוח'), h('code', null, link),
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: copy(link, 'הקישור הועתק') }, 'העתקת קישור'),
      h('a', { class: 'btn quiet', href: waLink('', link), target: '_blank', rel: 'noopener' }, 'שליחה בוואטסאפ'),
      h('a', { class: 'btn quiet', href: link, target: '_blank', rel: 'noopener' }, 'פתיחה'),
      h('button', { class: 'btn quiet', type: 'button', onclick: copy(embed, 'קוד ההטמעה הועתק') }, 'העתקת קוד לאתר')));

  const saveBtn = h('button', { class: 'btn', type: 'submit' }, a.id ? 'שמירה' : 'יצירת סוכן');
  const form = h('form', { class: 'fields', novalidate: true,
    oninput: () => { dirty = true; status.textContent = 'יש שינויים שלא נשמרו'; },
    onsubmit: async (e) => {
      e.preventDefault();
      saveBtn.disabled = true;
      try { const had = a.id; await save(); if (had) resetTest(); toast(had ? 'נשמר' : 'הסוכן מוכן לניסיון'); } catch (x) { fail(x); } finally { saveBtn.disabled = false; }
    } },
    h('fieldset', null, h('legend', null, 'העסק'),
      h('div', { class: 'pair' }, text('name', 'שם העסק'), text('field', 'תחום', 'למשל: מספרה, אינסטלציה, קליניקה')),
      h('div', { class: 'pair' }, text('address', 'כתובת ואזור שירות'), text('owner_phone', 'טלפון בעל העסק', 'לשם מועברים לידים ובקשות לדבר עם אדם', { type: 'tel', dir: 'ltr' })),
      area('hours', 'שעות פעילות', null, 2),
      area('services', 'שירותים ומחירים', 'שורה לכל שירות. מחיר שלא כתוב כאן, הסוכן יגיד שאינו יודע.', 7),
      area('faq', 'שאלות נפוצות', 'שאלה ותשובה, כמו שבעל העסק עונה בטלפון', 7)),
    h('fieldset', null, h('legend', null, 'הסוכן'),
      h('div', { class: 'pair' }, text('bot_name', 'שם הסוכן'), text('tone', 'סגנון', 'למשל: קליל ובגובה העיניים'), text('color', 'צבע', null, { type: 'color' })),
      area('greeting', 'הודעת פתיחה', 'אם ריק, ניצור הודעה עם שם העסק', 2),
      area('rules', 'הנחיות מיוחדות', 'למשל: לא לקבוע תורים לשישי בלי אישור', 3)),
    fixSet,
    h('fieldset', null, h('legend', null, 'תפעול'),
      h('div', { class: 'pair' }, text('monthly_fee_ils', 'תשלום חודשי מהלקוח (₪)', null, { type: 'number', min: 0, step: 'any', inputmode: 'decimal' }),
        text('monthly_cap_usd', 'תקרת עלות AI לחודש ($)', 'כשמגיעים אליה, הסוכן מפנה ישירות לעסק', { type: 'number', min: 0, step: 'any', inputmode: 'decimal' }),
        field('מודל', inputs.model)),
      h('label', { class: 'check' }, inputs.active, 'הסוכן פעיל וזמין ללקוחות')),
    h('div', { class: 'savebar' }, saveBtn, status));

  show('#/', h('div', { class: 'head' }, title), h('div', { class: 'bench' }, h('div', null, share, form), phone));
}

// ---------- לידים ----------

/** רשימה עם סינון לפי לקוח וטעינה של עוד שורות. */
let filter = '0';
async function pagedList(path, render, empty) {
  const agents = await api('GET', '/api/agents');
  const list = h('ul', { class: 'rows' });
  const none = h('div', { class: 'empty', hidden: true });
  const more = h('button', { class: 'btn quiet', hidden: true, onclick: act(() => load()) }, 'הצגת עוד');
  let offset = 0;
  async function load(reset) {
    if (reset) offset = 0;
    const wanted = filter;
    const rows = await api('GET', `${path}?agent=${filter}&offset=${offset}`);
    if (wanted !== filter) return;
    if (reset) list.replaceChildren();
    offset += rows.length;
    list.append(...rows.map(render));
    more.hidden = rows.length < 100;
    none.hidden = offset > 0;
    none.replaceChildren(...(filter === '0' ? empty : [h('p', null, 'אין כלום מהלקוח הזה.')]));
  }
  if (!agents.some((a) => String(a.id) === filter)) filter = '0';
  const select = h('select', { onchange: () => { filter = select.value; load(true).catch(fail); } }, h('option', { value: '0' }, 'כל הלקוחות'), agents.map((a) => h('option', { value: a.id, selected: String(a.id) === filter }, a.name)));
  await load(true);
  return { select: agents.length > 1 && field('לקוח', select), body: [list, none, h('p', null, more)] };
}

async function leads(show) {
  const item = (l) => h('li', { class: 'lead' + (l.handled ? ' done' : ''), style: brand(l.color) },
    h('div', { class: 'top' }, h('span', { class: 'who' }, l.name || 'לקוח בלי פרטים'), h('span', { class: 'muted' }, `${l.agent_name}, ${when(l.created_at)}`)),
    l.phone && h('p', null, h('a', { href: `tel:${l.phone}`, dir: 'ltr' }, l.phone)),
    l.request && h('p', null, l.request),
    l.human_reason && h('p', { class: 'neg' }, `צריך מענה אנושי: ${l.human_reason}`),
    h('div', { class: 'actions' },
      l.owner_wa ? h('a', { class: 'btn', target: '_blank', rel: 'noopener', href: waLink(l.owner_wa, [`פנייה חדשה מהצ'אט של ${l.agent_name}`, l.name && `שם: ${l.name}`, l.phone && `טלפון: ${l.phone}`, l.request && `בקשה: ${l.request}`, l.human_reason && `הערה: ${l.human_reason}`].filter(Boolean).join('\n')) }, 'שליחה לבעל העסק')
        : h('a', { class: 'btn quiet', href: `#/agent/${l.agent_id}` }, 'הוספת טלפון של בעל העסק'),
      h('button', { class: 'btn quiet', onclick: act(async () => { await api('PATCH', `/api/leads/${l.id}`, { handled: !l.handled }); await route(); }) }, l.handled ? 'החזרה לטיפול' : 'סימון כטופל'),
      h('a', { href: `#/conversations/${l.conversation_id}` }, 'לשיחה')));
  const l = await pagedList('/api/leads', item, [h('h2', null, 'עוד אין לידים'), h('p', null, 'כשלקוח ישאיר פרטים בצ\'אט או יבקש לדבר עם אדם, זה יופיע כאן. לידים מניסיון לא נשמרים.')]);
  show('#/leads', h('div', { class: 'head' }, h('h1', null, 'לידים'), l.select), ...l.body);
}

// ---------- שיחות ----------

async function conversations(show) {
  const l = await pagedList('/api/conversations', (c) => h('li', null, h('a', { class: 'convo', href: `#/conversations/${c.id}`, style: brand(c.color) },
      h('span', null, c.first), h('span', { class: 'muted' }, `${c.agent_name}, ${when(c.updated_at)}, ${c.count} הודעות`))),
  [h('h2', null, 'עוד אין שיחות'), h('p', null, 'שלחו לעסק את הקישור לסוכן שלו. כל שיחה עם לקוח תופיע כאן.')]);
  show('#/conversations', h('div', { class: 'head' }, h('h1', null, 'שיחות'), l.select), ...l.body);
}

async function conversation(show, id) {
  const c = await api('GET', `/api/conversations/${id}`);
  show('#/conversations', h('div', { class: 'head' }, h('div', null, h('h1', null, c.agent_name), h('span', { class: 'muted' }, when(c.started_at))),
    h('button', { class: 'btn danger', onclick: () => dialog('מחיקת שיחה', h('p', null, 'השיחה והליד שלה יימחקו לתמיד.'), 'מחיקה', async () => { await api('DELETE', `/api/conversations/${id}`); location.hash = '#/conversations'; }, true) }, 'מחיקת שיחה')),
  h('div', { class: 'transcript', style: brand(c.color) }, c.messages.map((m) => h('div', { class: `msg ${m.role === 'user' ? 'user' : 'bot'}` }, h('div', { class: 'bubble', dir: 'auto' }, m.text)))));
}

// ---------- כספים ----------

async function finance(show) {
  const f = await api('GET', '/api/finance');
  const t = f.total;
  const cls = (n) => (n < 0 ? 'neg' : 'pos');
  const rate = h('input', { type: 'number', step: '0.01', min: '0.1', value: f.usdIls, inputmode: 'decimal' });
  const [y, m] = f.month.split('-');
  const month = new Intl.DateTimeFormat('he-IL', { month: 'long', year: 'numeric' }).format(new Date(+y, +m - 1, 1));
  show('#/finance', h('div', { class: 'head' }, h('h1', null, `כספים, ${month}`)),
    f.rows.length ? [h('p', { class: 'verdict' }, `הלקוחות משלמים ${ils(t.fee)} החודש, וה-AI עלה עד עכשיו ${ils(t.cost)}. נשארים ${ils(t.profit)}, לפני שרת, מסים וזמן עבודה.`),
      h('div', { class: 'table-wrap', tabindex: '0', role: 'region', 'aria-label': 'עלות ורווח לכל לקוח' }, h('table', null,
        h('thead', null, h('tr', null, ['לקוח', 'תשלום', 'עלות AI', 'נשאר', 'ניצול התקרה', 'שיחות', 'לידים'].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', null, f.rows.map((r) => h('tr', { style: brand(r.color) }, h('td', null, h('span', { class: 'dot' }), h('a', { href: `#/agent/${r.id}` }, r.name), !r.active && ' (מושהה)'),
          h('td', null, ils(r.fee)), h('td', null, ils(r.cost)), h('td', { class: cls(r.profit) }, ils(r.profit)),
          h('td', null, r.capUsd ? `${Math.round((r.costUsd / r.capUsd) * 100)}% מתוך $${r.capUsd}` : 'תקרה 0, חסום'), h('td', null, r.conversations), h('td', null, r.leads)))),
        h('tfoot', null, h('tr', null, h('td', null, 'סה"כ'), h('td', null, ils(t.fee)), h('td', null, ils(t.cost)), h('td', { class: cls(t.profit) }, ils(t.profit)), h('td'), h('td'), h('td'))))),
      h('form', { class: 'rate', onsubmit: async (e) => { e.preventDefault(); try { await api('PUT', '/api/settings', { usdIls: rate.value }); await route(); toast('השער עודכן'); } catch (x) { fail(x); } } },
        field('שער הדולר לחישוב', rate), h('button', { class: 'btn quiet' }, 'עדכון שער')),
      h('p', { class: 'muted' }, 'העלות מחושבת לפי המחירון של Anthropic וכוללת גם ניסיונות בסטודיו. החיוב בפועל מופיע בחשבון שלכם שם.')]
      : h('div', { class: 'empty' }, h('h2', null, 'עוד אין מה לחשב'), h('p', null, 'הוסיפו לקוח ותשלום חודשי, וכאן תראו כמה נשאר אחרי עלות ה-AI.'), h('a', { class: 'btn', href: '#/agent/new' }, 'לקוח חדש')));
}

// ---------- ניתוב ----------

const ROUTES = [
  [/^#?\/?$/, clients], [/^#\/agent\/new$/, agentPage], [/^#\/agent\/(\d+)$/, agentPage],
  [/^#\/leads$/, leads], [/^#\/conversations$/, conversations], [/^#\/conversations\/([0-9a-f]{32})$/, conversation], [/^#\/finance$/, finance],
];
let lastHash = location.hash;
async function route() {
  const seq = ++navSeq;
  const hash = location.hash;
  // מסך שהתשובה שלו הגיעה אחרי שכבר עברו הלאה לא דורס את המסך החדש
  const show = (...a) => {
    if (seq !== navSeq) return;
    frame(a[0], ...a.slice(1).flat());
    if (hash !== lastHash) scrollTo(0, 0);
    lastHash = hash;
  };
  try {
    me = await api('GET', '/api/me');
    for (const [re, fn] of ROUTES) {
      const m = re.exec(hash);
      if (m) return await fn(show, m[1]);
    }
    location.hash = '#/';
  } catch (e) {
    if (seq !== navSeq) return;
    if (e.status === 401) return login();
    if (me) show('', h('div', { class: 'empty' }, h('h2', null, 'המסך לא נטען'), h('p', null, e.message), h('button', { class: 'btn', onclick: route }, 'ניסיון נוסף')));
    else app.replaceChildren(h('div', { class: 'empty' }, h('p', null, e.message), h('button', { class: 'btn', onclick: route }, 'ניסיון נוסף')));
  }
}
addEventListener('hashchange', () => {
  if (dirty && !confirm('יש שינויים שלא נשמרו. לצאת בלי לשמור?')) { history.replaceState(null, '', lastHash || '#/'); return; }
  dirty = false;
  route();
});
addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });
route();

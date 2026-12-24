const PROPS = new Set(['value', 'checked', 'disabled', 'selected', 'hidden', 'required']);

/** יוצר אלמנט. טקסט נכנס תמיד כ-textNode, כך שתוכן של לקוחות לא יכול להזריק קוד. */
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (PROPS.has(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false).map((k) => (k instanceof Node ? k : String(k))));
  return el;
}

export async function api(method, path, body) {
  let r;
  try {
    r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  } catch { throw new Error('אין חיבור לשרת. בדקו את האינטרנט ונסו שוב.'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || 'משהו השתבש. נסו שוב.'), { status: r.status });
  return data;
}

/** צבע טקסט קריא על רקע צבע המותג, לפי יחס הניגודיות של WCAG. */
export function inkOn(hex) {
  const lin = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const lum = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  return 1.05 / (lum + 0.05) >= (lum + 0.05) / 0.066 ? '#ffffff' : '#1c2340';
}
export const brand = (color) => `--brand:${color};--on-brand:${inkOn(color)}`;

export const waLink = (number, text) => `https://wa.me/${number || ''}${text ? '?text=' + encodeURIComponent(text) : ''}`;

/** אזור הצ'אט, משותף לניסיון בסטודיו ולדף הציבורי. send(text) מחזיר את תשובת השרת. */
export function chatBox({ greeting, send, botActions, onReply, initial = [], placeholder = 'כתבו הודעה' }) {
  const log = h('div', { class: 'log', role: 'log', 'aria-live': 'polite', tabindex: '0', 'aria-label': 'השיחה' });
  const input = h('textarea', { rows: '1', maxlength: '1500', placeholder, 'aria-label': 'הודעה', enterkeyhint: 'send' });
  const button = h('button', { class: 'send', type: 'submit' }, 'שליחה');
  const form = h('form', { class: 'composer' }, input, button);
  let pending = false;
  const scroll = () => { log.scrollTop = log.scrollHeight; };
  function add(role, text, extra) {
    const el = h('div', { class: `msg ${role}` }, h('div', { class: 'bubble', dir: 'auto' }, text), extra);
    log.append(el);
    scroll();
    return el;
  }
  const addBot = (text, question) => add('bot', text, botActions && question ? botActions(question, text) : null);
  addBot(greeting);
  const waButton = (n) => h('a', { class: 'wa', href: waLink(n), target: '_blank', rel: 'noopener' }, 'לדבר עם העסק בוואטסאפ');
  for (const m of initial) {
    add(m.role === 'user' ? 'user' : 'bot', m.text);
    if (m.whatsapp) log.append(waButton(m.whatsapp));
  }

  async function submit(text) {
    pending = button.disabled = true;
    const mine = add('user', text);
    const typing = h('div', { class: 'msg bot' }, h('div', { class: 'bubble typing', role: 'status', 'aria-label': 'כותב תשובה' }, h('i'), h('i'), h('i')));
    log.append(typing);
    scroll();
    try {
      const r = await send(text);
      typing.remove();
      addBot(r.text, text);
      const extra = [
        r.captured && h('div', { class: 'note good' }, `נשמר ליד: ${r.captured.name}, ${r.captured.phone}`),
        r.handoff && h('div', { class: 'note' }, 'הסוכן ביקש שאדם ימשיך את השיחה'),
        r.whatsapp && waButton(r.whatsapp),
      ].filter(Boolean);
      log.append(...extra);
      scroll();
      onReply?.(text, r);
    } catch (e) {
      typing.remove();
      mine.remove();
      const err = h('div', { class: 'note bad', role: 'alert' }, e.message);
      log.append(err);
      setTimeout(() => err.remove(), 8000);
      if (!input.value) { input.value = text; grow(); }
      scroll();
    } finally {
      pending = button.disabled = false;
      if (matchMedia('(pointer: fine)').matches) input.focus();
    }
  }
  const grow = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 120) + 'px'; };
  input.addEventListener('input', grow);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || pending) return;
    input.value = '';
    grow();
    submit(text);
  });
  return h('div', { class: 'chat' }, log, form);
}

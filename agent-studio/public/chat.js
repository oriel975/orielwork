import { api, brand, chatBox, h, waLink } from './ui.js';

const slug = location.pathname.split('/').pop();
const KEY = 'chat:' + slug;
const app = document.getElementById('app');
// בתוך iframe הדפדפן עלול לחסום אחסון. אז השיחה פשוט לא נשמרת ברענון.
const load = () => { try { return JSON.parse(sessionStorage.getItem(KEY)) || {}; } catch { return {}; } };
const save = (s) => { try { sessionStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ראו למעלה */ } };

try {
  const a = await api('GET', `/api/public/${slug}`);
  document.title = a.name;
  app.style.cssText = brand(a.color);
  const head = [
    h('header', { class: 'shop-sign' }, h('h1', null, a.name), h('p', null, `${a.botName}, עוזר דיגיטלי`)),
    h('div', { class: 'awning', 'aria-hidden': 'true' }),
    a.demo && h('div', { class: 'demo' }, 'מצב הדגמה: התשובות קבועות מראש, בלי AI'),
  ].filter(Boolean);
  if (!a.active) {
    app.append(...head, h('div', { class: 'closed' }, h('p', null, 'הצ\'אט לא פעיל כרגע. אפשר לפנות ישירות לעסק.'),
      a.whatsapp && h('a', { class: 'wa', href: waLink(a.whatsapp) }, 'לדבר עם העסק בוואטסאפ')));
  } else {
    const state = { messages: [], ...load() };
    app.append(...head, chatBox({
      greeting: a.greeting,
      initial: state.messages,
      send: async (text) => {
        const post = () => api('POST', `/api/public/${slug}/messages`, { text, conversationId: state.id });
        try { return await post(); } catch (e) {
          if (e.status !== 404 || !state.id) throw e;
          state.id = undefined; // השיחה נמחקה בשרת, מתחילים חדשה
          return post();
        }
      },
      onReply: (text, r) => {
        if (r.ended) { state.id = undefined; state.messages = []; } else {
          state.id = r.conversationId;
          state.messages.push({ role: 'user', text }, { role: 'assistant', text: r.text });
        }
        save(state);
      },
    }), h('p', { class: 'small-print' }, 'עונה כאן בוט, והוא עלול לטעות. השיחה נשמרת ומועברת לעסק. לא לשלוח פרטי אשראי.'));
  }
} catch (e) {
  app.append(h('div', { class: 'closed' }, h('h1', null, e.status === 404 ? 'הקישור לא נמצא' : 'הצ\'אט לא נטען'), h('p', null, e.status === 404 ? 'בקשו מהעסק קישור מעודכן.' : e.message)));
}

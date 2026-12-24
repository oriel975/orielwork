// לקוח הדגמה: כשאין מפתח API. לא מודל שפה, רק כמה תשובות קבועות שמראות את המסכים והכלים בפעולה.
const PHONE = /(?:\+?972|0)[\d\s-]{8,12}/;

function firstLines(system, title) {
  const m = system.match(new RegExp(`## ${title}\\n([\\s\\S]*?)(?:\\n\\n## |\\n## |$)`));
  return m ? m[1].trim().split('\n').slice(0, 4).join('\n') : '';
}

export function createDemoClient() {
  let n = 0;
  const reply = (content, stop_reason, model) => ({
    id: 'demo_' + ++n, model, content, stop_reason,
    usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  });
  const say = (text, model) => reply([{ type: 'text', text }], 'end_turn', model);

  async function create({ system, messages, model }) {
    const last = messages.at(-1);
    if (Array.isArray(last.content) && last.content[0]?.type === 'tool_result') {
      const r = last.content[0];
      if (r.is_error) return say('המספר לא נראה תקין. אפשר לבדוק ולשלוח שוב?', model);
      return say(r.content.includes('הפרטים') ? 'תודה! הפרטים נשמרו והעסק יחזור אליך.' : 'סימנתי לבעל העסק שצריך לחזור אליך.', model);
    }
    const text = messages.findLast((m) => m.role === 'user').content;
    const sys = system[0].text;
    const tool = (name, input) => reply([{ type: 'tool_use', id: 'tu_' + n, name, input }], 'tool_use', model);

    const fix = [...sys.matchAll(/שאלה: (.*)\nתשובה נכונה: ([\s\S]*?)(?=\n\nשאלה: |\n*$)/g)].findLast((m) => m[1].trim() === text.trim());
    if (fix) return say(fix[2].trim(), model);
    const phone = text.match(PHONE);
    if (phone) {
      const name = text.replace(phone[0], '').replace(/[,.\n]/g, ' ').trim().split(/\s+/).slice(0, 2).join(' ') || 'לקוח';
      return tool('save_lead', { name, phone: phone[0], request: messages.find((m) => m.role === 'user').content });
    }
    if (/נציג|אנושי|מנהל|תלונה/.test(text)) return tool('request_human', { reason: text });
    const topic = /מחיר|כמה|עולה|שירות/.test(text) ? 'שירותים ומחירים' : /שעות|פתוח|מתי/.test(text) ? 'שעות פעילות' : /כתובת|איפה/.test(text) ? 'כתובת ואזור שירות' : '';
    const found = topic && firstLines(sys, topic);
    return say(found || 'אין לי את המידע הזה. אפשר להשאיר שם וטלפון, והעסק יחזור אליך.', model);
  }
  return { beta: { messages: { create } } };
}

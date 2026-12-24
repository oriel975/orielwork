import { buildSystemPrompt, nowNote } from './prompt.js';
import { normalizePhone } from './phone.js';

const TOOLS = [
  {
    name: 'save_lead',
    description: 'שומר פרטי לקוח מתעניין, כדי שבעל העסק יחזור אליו. קריאה נוספת באותה שיחה מעדכנת את הפרטים.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'שם הלקוח כפי שמסר' },
        phone: { type: 'string', description: 'מספר טלפון ישראלי כפי שהלקוח מסר' },
        request: { type: 'string', description: 'מה הלקוח רוצה, במשפט אחד עם הפרטים החשובים' },
      },
      required: ['name', 'phone', 'request'],
      additionalProperties: false,
    },
  },
  {
    name: 'request_human',
    description: 'מסמן לבעל העסק שהשיחה דורשת מענה אנושי.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: { reason: { type: 'string', description: 'למה צריך אדם, במשפט אחד' } },
      required: ['reason'],
      additionalProperties: false,
    },
  },
];

const MAX_CALLS = 5;
export const FALLBACK_TEXT = 'לא הצלחתי לענות על זה. אפשר לנסח אחרת, או להשאיר שם וטלפון והעסק יחזור אליך.';

/** אחרי מעבר למודל גיבוי, מחשבות וקריאות לכלים שקדמו למעבר לא נשלחות חזרה. */
function echoable(content) {
  const cut = content.findLastIndex((b) => b.type === 'fallback');
  return cut < 0 ? content : content.filter((b, i) => i >= cut || b.type === 'text');
}

function runTool(block, { onLead, onHuman }) {
  const input = block.input || {};
  if (block.name === 'save_lead') {
    const name = String(input.name || '').trim();
    const phone = normalizePhone(input.phone);
    if (!name) return { error: 'חסר שם. לא נשמר. יש לבקש מהלקוח את שמו.' };
    if (!phone) return { error: 'מספר הטלפון לא תקין. לא נשמר. יש לבקש מהלקוח לבדוק את המספר.' };
    onLead({ name: name.slice(0, 100), phone, request: String(input.request || '').slice(0, 1000) });
    return { ok: 'הפרטים נשמרו לבעל העסק.' };
  }
  if (block.name === 'request_human') {
    onHuman(String(input.reason || '').slice(0, 1000));
    return { ok: 'הפנייה סומנה לבעל העסק.' };
  }
  return { error: 'כלי לא מוכר.' };
}

/**
 * תור אחד בשיחה. history הוא טקסט בלבד: מחשבות המודל חיות רק בתוך התור,
 * ולכן מותר לערוך את פרטי העסק באמצע שיחה.
 */
export async function runTurn({ client, agent, corrections = [], history, text, now = new Date(), onUsage = () => {}, onLead = () => {}, onHuman = () => {} }) {
  const messages = [
    ...history.map((m) => ({ role: m.role, content: m.text })),
    { role: 'user', content: text },
    { role: 'system', content: nowNote(now) },
  ];
  const request = {
    model: agent.model,
    max_tokens: 6000,
    system: [{ type: 'text', text: buildSystemPrompt(agent, corrections), cache_control: { type: 'ephemeral' } }],
    output_config: { effort: 'low' },
    tools: TOOLS,
    // ל-Haiku אין גיבוי בצד השרת
    ...(agent.model.includes('haiku') ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }),
  };
  let handoff = false;
  const said = [];
  for (let i = 0; i < MAX_CALLS; i++) {
    const res = await client.beta.messages.create({ ...request, messages });
    onUsage(res);
    if (res.stop_reason === 'schema_enforcement_failed') continue;
    if (res.stop_reason === 'refusal') break;
    const t = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
    if (t) said.push(t);
    if (res.stop_reason !== 'tool_use') break;
    const content = echoable(res.content);
    const results = content.filter((b) => b.type === 'tool_use').map((b) => {
      const r = runTool(b, { onLead, onHuman: (reason) => { handoff = true; onHuman(reason); } });
      return { type: 'tool_result', tool_use_id: b.id, content: r.ok || r.error, ...(r.error ? { is_error: true } : {}) };
    });
    messages.push({ role: 'assistant', content }, { role: 'user', content: results });
  }
  return { text: said.join('\n\n') || FALLBACK_TEXT, handoff };
}

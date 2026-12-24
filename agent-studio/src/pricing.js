// מחירים בדולר למיליון טוקנים (מחירון Anthropic, דצמבר 2026). לעדכן כאן כשהמחירון משתנה.
export const MODELS = {
  'claude-opus-5-6': { label: 'Opus 5.6', note: 'הכי חכם', input: 4, output: 20, cacheRead: 0.2 },
  'claude-sonnet-5-6': { label: 'Sonnet 5.6', note: 'מאוזן, כחצי מחיר', input: 2, output: 10, cacheRead: 0.1 },
  'claude-haiku-5-5': { label: 'Haiku 5.5', note: 'הכי זול, לשאלות פשוטות', input: 0.1, output: 0.5, cacheRead: 0.01, long: { over: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05 } },
};
export const DEFAULT_MODEL = 'claude-opus-5-6';

// מודל שלא מוכר לנו (למשל מודל גיבוי) מתומחר ביוקר, כדי שלא נציג עלות נמוכה מהאמת.
const UNKNOWN = { input: 10, output: 50, cacheRead: 1 };

export function costUsd(model, u) {
  const base = MODELS[model] || UNKNOWN;
  const prompt = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
  const p = base.long && prompt > base.long.over ? base.long : base;
  const oneHour = u.cache_creation?.ephemeral_1h_input_tokens || 0;
  const fiveMin = (u.cache_creation_input_tokens || 0) - oneHour;
  return (
    ((u.input_tokens || 0) * p.input +
      fiveMin * p.input * 1.25 +
      oneHour * p.input * 2 +
      (u.cache_read_input_tokens || 0) * p.cacheRead +
      (u.output_tokens || 0) * p.output) / 1e6
  );
}

/** עלות של תשובה אחת מה-API. כשהיה מודל גיבוי, usage.iterations מפרט כל ניסיון, וסוכמים את כולם. */
export function responseCost(res) {
  const usage = res.usage || {};
  const attempts = usage.iterations?.length ? usage.iterations : [usage];
  let cost = 0, inputTokens = 0, outputTokens = 0;
  for (const a of attempts) {
    cost += costUsd(a.model || res.model, a);
    inputTokens += (a.input_tokens || 0) + (a.cache_creation_input_tokens || 0) + (a.cache_read_input_tokens || 0);
    outputTokens += a.output_tokens || 0;
  }
  return { costUsd: cost, inputTokens, outputTokens };
}

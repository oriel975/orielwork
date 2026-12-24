/** מספר ישראלי בכל כתיב נפוץ -> 0XXXXXXXXX, או null אם הוא לא תקין. */
export function normalizePhone(raw) {
  let d = String(raw ?? '').replace(/[^\d+]/g, '').replace(/^\+/, '');
  if (d.startsWith('00972')) d = d.slice(2);
  if (d.startsWith('972')) d = '0' + d.slice(3).replace(/^0/, '');
  return /^0(5\d{8}|7\d{8}|[23489]\d{7})$/.test(d) ? d : null;
}

/** הפורמט ש-wa.me דורש. */
export function waNumber(phone) {
  const p = normalizePhone(phone);
  return p ? '972' + p.slice(1) : null;
}

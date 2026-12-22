// מראה: אוטומטי (לפי הטלפון), בהיר או כהה. נשמר במכשיר.
const KEY = 'ss.theme';

export function getTheme() {
  try {
    const t = localStorage.getItem(KEY);
    return t === 'dark' || t === 'light' ? t : 'auto';
  } catch {
    return 'auto';
  }
}

export function setTheme(t) {
  try {
    if (t === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, t);
  } catch {
    /* אחסון חסום — המראה יחול רק עד שהאפליקציה תיסגר */
  }
  if (t === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}

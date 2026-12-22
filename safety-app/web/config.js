// הגדרות חיבור לשרת. אחרי פרסום ה-Web App ב-Apps Script מדביקים כאן את הכתובת (ראו SETUP.md).
export const CONFIG = {
  apiUrl: 'PASTE_WEB_APP_URL_HERE', // https://script.google.com/macros/s/.../exec

  // תמונות נשמרות ב-Google Drive ומשותפות בקישור. כך הדפדפן מציג אותן:
  photoUrl: (id, w = 1200) => 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(id) + '&sz=w' + w,
  photoFallbackUrl: (id, w = 1200) => 'https://lh3.googleusercontent.com/d/' + encodeURIComponent(id) + '=w' + w,
  fileUrl: (id) => 'https://drive.google.com/file/d/' + encodeURIComponent(id) + '/view',
};

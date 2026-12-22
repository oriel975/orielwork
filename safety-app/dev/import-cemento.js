/**
 * טוען ייצוא מ-Cemento (הפלט של tools/cemento/convert.js + download.js) לשרת הפיתוח המקומי,
 * במקום נתוני הדמו. הנתונים נשארים בזיכרון בלבד.
 *
 *   CEMENTO_DIR="C:\Users\<user>\Documents\cemento-export" npm run dev
 *
 * מבנה התיקייה: csv/normalized.json, files/manifest.json, files/<kind>/<file>.
 * נטען: פרויקטים, עובדים וציוד פעילים, פוסטים של בטיחות עם תמונות ותגובות, הדוחות האחרונים,
 * ויומני העבודה (כולם; ה-PDF מצורף רק לאחרונים).
 * פוסטים, תגובות ומשתמשים נכתבים ישירות לגיליון, כדי לשמור תאריכים ומחברים מקוריים.
 */
const fs = require('node:fs');
const path = require('node:path');

const ADMIN = { name: 'מנהל מערכת', phone: '0500000000', pin: '1234' };
const SAFETY_GROUPS = new Set(['safety_task', 'safety_record', 'issue']);
const MAX_PHOTOS = 5;
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.pdf': 'application/pdf' };

function importCemento(server, { dir, maxReports = 24, maxLogFiles = 60, log = () => {} } = {}) {
  const { ctx, call } = server;
  const data = JSON.parse(fs.readFileSync(path.join(dir, 'csv', 'normalized.json'), 'utf8'));
  const manifestPath = path.join(dir, 'files', 'manifest.json');
  const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : {};
  const localFile = (uri) => {
    const rel = uri && manifest[uri];
    const full = rel && path.join(dir, 'files', rel);
    return full && fs.existsSync(full) ? full : null;
  };
  const must = (r) => {
    if (!r.ok) throw new Error('import failed: ' + JSON.stringify(r));
    return r.data;
  };

  ctx.SETUP_ADMIN = { ...ADMIN };
  ctx.setup();
  const admin = must(call('login', { phone: ADMIN.phone, pin: ADMIN.pin })).token;

  // ---- משתמשים: אנשים מ-Cemento נשמרים כמשתמשים לא פעילים (לשם בלבד, בלי כניסה) ----
  const userIds = {};
  const userId = (name) => {
    const n = String(name || '').trim();
    if (!n) return '';
    if (!userIds[n]) {
      userIds[n] = ctx.newId_();
      ctx.insertRow_('Users', { id: userIds[n], name: n, phone: '', role: 'member', active: false, created_at: new Date().toISOString(), token_ver: 0 });
    }
    return userIds[n];
  };

  // ---- עמודות תוקף: מוסיפים לגיליון כל עמודה שחסרה ----
  const ensureColumns = (sheetName, cols) => {
    const sh = ctx.SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
    const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map((h) => String(h).trim());
    let col = headers.length;
    cols.filter((c) => !headers.includes(c)).forEach((c) => sh.getRange(1, ++col).setValue(c));
    delete ctx.MEMO_['t:' + sheetName];
  };
  const expiryCols = (rows) => [...new Set(rows.flatMap((r) => Object.keys(r.expiries || {})))];

  const upload = (projectId, uri) => {
    const file = localFile(uri);
    const mime = file && MIME[path.extname(file).toLowerCase()];
    if (!mime || mime === 'application/pdf') return null;
    return must(call('uploadPhoto', { projectId, base64: fs.readFileSync(file).toString('base64'), mime }, admin)).fileId;
  };

  const counts = [];
  for (const p of data.projects) {
    const cover = localFile(p.coverUri);
    const project = must(call('saveProject', {
      name: p.name, address: p.address || '', active: true,
      ...(cover ? { coverBase64: fs.readFileSync(cover).toString('base64'), coverMime: MIME[path.extname(cover).toLowerCase()] } : {}),
    }, admin));
    const mine = (list) => list.filter((x) => x.projectName === p.name);

    // ---- עובדים וציוד פעילים ----
    const workers = mine(data.workers).filter((w) => w.active && !w.expelled);
    ensureColumns('Workers', expiryCols(workers));
    for (const w of workers) {
      const notes = [w.profession && `מקצוע: ${w.profession}`, w.citizenship && w.citizenship !== 'ישראלי' && `אזרחות: ${w.citizenship}`].filter(Boolean).join(' · ');
      must(call('saveRecord', {
        kind: 'workers', projectId: project.id,
        values: { name: w.name || 'ללא שם', id_number: w.idNumber || '', employer: w.employer || '', phone: w.phone || '', notes },
        expiries: w.expiries,
      }, admin));
    }
    const equipment = mine(data.equipment).filter((q) => q.active);
    ensureColumns('Equipment', expiryCols(equipment));
    for (const q of equipment) {
      const notes = [q.location && `מיקום: ${q.location}`, q.year && `שנת ייצור: ${q.year}`].filter(Boolean).join(' · ');
      must(call('saveRecord', {
        kind: 'equipment', projectId: project.id,
        values: { name: q.name || q.type || 'ללא שם', type: q.type || '', serial: q.serial || '', notes },
        expiries: q.expiries,
      }, admin));
    }

    // ---- פוסטים של בטיחות ותגובות, עם התאריכים והמחברים המקוריים ----
    const postIds = {};
    const posts = mine(data.posts).filter((x) => SAFETY_GROUPS.has(x.group));
    for (const x of posts) {
      const photoIds = x.photoUris.slice(0, MAX_PHOTOS).map((u) => upload(project.id, u)).filter(Boolean);
      const id = ctx.newId_();
      postIds[x.cementoId] = id;
      const isIssue = x.type === 'issue';
      const description = [x.description, x.severity && `(${x.severity})`].filter(Boolean).join(' ');
      ctx.insertRow_('Posts', {
        id, project_id: project.id, type: x.type, category: x.category || (isIssue ? 'אחר' : ''), location: x.location || '',
        description, photo_ids: photoIds.join(','), author_id: userId(x.author), created_at: x.createdAt,
        assignee_id: isIssue ? userId(x.assignee) : '', responsible: isIssue ? x.responsible || '' : '',
        due_date: isIssue ? x.dueDate || '' : '', status: isIssue ? x.status || 'open' : '',
        closed_by: x.status === 'closed' ? userId(x.closedBy) : '', closed_at: x.status === 'closed' ? x.closedAt || '' : '',
      });
    }
    let commentCount = 0;
    for (const c of mine(data.comments)) {
      const postId = postIds[c.postCementoId];
      if (!postId) continue;
      const photoIds = c.photoUris.slice(0, MAX_PHOTOS).map((u) => upload(project.id, u)).filter(Boolean);
      ctx.insertRow_('Comments', {
        id: ctx.newId_(), post_id: postId, author_id: userId(c.author), created_at: c.createdAt,
        kind: c.kind, text: c.text || '', photo_ids: photoIds.join(','),
      });
      commentCount += 1;
    }

    // ---- דוחות: האחרונים שיש להם קובץ מקומי ----
    const reports = mine(data.reports).filter((r) => localFile(r.uri)).slice(-maxReports);
    for (const r of reports) {
      must(call('addReport', {
        projectId: project.id, reportDate: r.reportDate, mime: 'application/pdf',
        base64: fs.readFileSync(localFile(r.uri)).toString('base64'), fileName: 'report.pdf',
      }, admin));
    }
    // ---- יומני עבודה: נכתבים ישירות, עם המספר הסידורי, התאריכים והחותמים המקוריים ----
    const logs = mine(data.dailyLogs || []);
    const logIds = {};
    for (const l of logs) {
      const id = ctx.newId_();
      logIds[l.cementoId] = id;
      const [signer, approver] = l.signedBy || [];
      const officials = {
        projectManager: l.officials.projectManager || [],
        foreman: [...new Set([...(l.officials.signedForeman || []), ...(l.officials.foreman || [])])],
        safetyAssistant: l.officials.safetyAssistant || [],
        additional: l.officials.additional || [],
      };
      const json = (v) => JSON.stringify(v);
      ctx.insertRow_('DailyLogs', {
        id, project_id: project.id, log_date: l.date, serial: l.serial || '', status: l.status,
        work_start: l.workStart, work_end: l.workEnd, weather: l.weather, weather_note: l.weatherNote, total_workers: l.totalWorkers,
        officials: json(officials),
        contractors: json(l.contractors.map(({ company, trade, workers, description, location }) => ({ company, trade, workers, description, location }))),
        tools: json(l.tools), pourings: json(l.pourings.map(({ approvalUris, ...rest }) => rest)), notes: json(l.notes),
        author_id: userId(l.author), created_at: l.createdAt, updated_at: l.createdAt,
        signed_by: l.status !== 'draft' ? userId(signer || l.author) : '', signed_at: l.status !== 'draft' ? l.createdAt : '',
        approved_by: l.status === 'approved' ? userId(approver || signer) : '', approved_at: l.status === 'approved' ? l.createdAt : '',
      });
    }
    const logFiles = logs.filter((l) => localFile(l.pdfUri)).slice(-maxLogFiles);
    for (const l of logFiles) {
      must(call('attachLogFile', { id: logIds[l.cementoId], mime: 'application/pdf', base64: fs.readFileSync(localFile(l.pdfUri)).toString('base64') }, admin));
    }

    counts.push({ project: p.name, workers: workers.length, equipment: equipment.length, posts: posts.length, comments: commentCount, reports: reports.length,
      dailyLogs: logs.length, logFiles: logFiles.length });
  }

  ctx.CacheService.getScriptCache().remove(ctx.DASH_CACHE_KEY);
  log(counts);
  return { admin: ADMIN, counts };
}

module.exports = { importCemento, ADMIN };

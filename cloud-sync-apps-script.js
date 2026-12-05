/*
  DVI Job Card System - Google Apps Script cloud sync
  Cloud owner: dviugandaow@gmail.com only.

  One-time setup:
  1. Sign in as dviugandaow@gmail.com and open the DVI Apps Script project.
  2. Replace everything in Code.gs with this whole file and save.
  3. Deploy > New deployment > Web app.
  4. Execute as: Me.
  5. Who has access: Anyone.
  6. Authorize the permissions when Google asks.
  7. Copy the Web app URL ending in /exec and paste it into Cloud Sync settings.

  The script creates or reuses a Sheet named "DVI Job Card Cloud Database"
  and also keeps a JSON backup file in dviugandaow@gmail.com's Google Drive.

  GOOGLE CALENDAR (added December 2026): every job card saved, edited or printed in the app (Classic or Pro)
  updates the DVI Google Calendar by itself. See the CALENDAR section at the end for the one-time switch-on.
*/

const SPREADSHEET_NAME = 'DVI Job Card Cloud Database';
const SPREADSHEET_ID_KEY = 'DVI_CLOUD_SPREADSHEET_ID';
const SHEET_NAME = 'DVI_CLOUD_DATA';
const CHUNK_SIZE = 45000;
const DRIVE_FOLDER_NAME = 'DVI Job Card Cloud Backups';
const DRIVE_FILE_NAME = 'DVI Job Card System Cloud Data.json';
const DRIVE_FILE_MIME = 'application/json';

function doGet(e) {
  const action = String((e.parameter && e.parameter.action) || 'ping').toLowerCase();
  let out;
  try {
    if (action === 'load') {
      const state = readState_();
      const meta = getMeta_();
      out = { ok: true, state, meta, updatedAt: meta.updatedAt || 0, driveFileUrl: meta.driveFileUrl || '' };
    } else if (action === 'meta') {
      const meta = getMeta_();
      out = { ok: true, hasState: !!readStateText_(), updatedAt: meta.updatedAt || 0, client: meta.client || '', clientName: meta.clientName || '', account: meta.account || '', driveFileId: meta.driveFileId || '', driveFileUrl: meta.driveFileUrl || '' };
    } else if (action === 'calendar') {
      // >>> CALENDAR: the app asks for this when a job card is printed or "Update Google Calendar" is clicked
      out = syncDviCalendar_(readState_(), String((e.parameter && e.parameter.job) || ''), 20, 15000);
    } else {
      const meta = getMeta_();
      out = { ok: true, message: 'DVI Google Drive cloud sync ready', updatedAt: meta.updatedAt || 0, account: meta.account || effectiveEmail_(), driveFileUrl: meta.driveFileUrl || '' };
    }
  } catch (err) {
    out = { ok: false, error: String((err && err.message) || err) };
  }
  return respond_(e, out);
}

function doPost(e) {
  let out;
  try {
    const body = JSON.parse((e.postData && e.postData.contents) || '{}');
    const action = String(body.action || 'save').toLowerCase();
    if (action !== 'save') throw new Error('Unsupported action');
    if (!body.state || !Array.isArray(body.state.jobs)) throw new Error('Invalid DVI state payload');
    writeState_(body.state, body.client || '', body.clientName || '', body.savedAt || Date.now());
    out = { ok: true, updatedAt: body.savedAt || Date.now() };
    // >>> CALENDAR: bring the calendar in line with what was just saved. It can never undo or block the save.
    try { out.calendar = syncDviCalendar_(body.state, '', 15, 3000); } catch (calErr) { console.warn('Calendar sync: ' + calErr); }
  } catch (err) {
    out = { ok: false, error: String((err && err.message) || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function respond_(e, obj) {
  const callback = e.parameter && e.parameter.callback;
  const json = JSON.stringify(obj);
  if (callback) {
    return ContentService
      .createTextOutput(String(callback).replace(/[^\w$]/g, '') + '(' + json + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

function spreadsheet_() {
  try {
    const active = SpreadsheetApp.getActiveSpreadsheet();
    if (active) return active;
  } catch (err) {}

  const props = PropertiesService.getScriptProperties();
  const savedId = props.getProperty(SPREADSHEET_ID_KEY);
  if (savedId) {
    try {
      return SpreadsheetApp.openById(savedId);
    } catch (err) {
      props.deleteProperty(SPREADSHEET_ID_KEY);
    }
  }

  const files = DriveApp.getFilesByName(SPREADSHEET_NAME);
  while (files.hasNext()) {
    const file = files.next();
    if (file.getMimeType && file.getMimeType() === MimeType.GOOGLE_SHEETS) {
      props.setProperty(SPREADSHEET_ID_KEY, file.getId());
      return SpreadsheetApp.openById(file.getId());
    }
  }

  const ss = SpreadsheetApp.create(SPREADSHEET_NAME);
  props.setProperty(SPREADSHEET_ID_KEY, ss.getId());
  try {
    const folder = driveFolder_(true);
    const file = DriveApp.getFileById(ss.getId());
    folder.addFile(file);
    DriveApp.getRootFolder().removeFile(file);
  } catch (err) {}
  return ss;
}

function sheet_() {
  const ss = spreadsheet_();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
    sheet.getRange(1, 1, 1, 3).setValues([['type', 'part', 'value']]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function writeState_(state, client, clientName, savedAt) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = sheet_();
    const text = JSON.stringify(state);
    const drive = writeDriveBackup_(state, client, clientName, savedAt);
    const rows = [['type', 'part', 'value']];
    let chunks = 0;
    for (let i = 0; i < text.length; i += CHUNK_SIZE) {
      rows.push(['state', String(chunks++), text.slice(i, i + CHUNK_SIZE)]);
    }
    rows.push(['meta', 'updatedAt', String(savedAt)]);
    rows.push(['meta', 'client', String(client || '')]);
    rows.push(['meta', 'clientName', String(clientName || '')]);
    rows.push(['meta', 'account', String(effectiveEmail_() || '')]);
    rows.push(['meta', 'driveFileId', drive.id || '']);
    rows.push(['meta', 'driveFileUrl', drive.url || '']);
    rows.push(['meta', 'driveUpdatedAt', String(savedAt)]);
    rows.push(['meta', 'chunks', String(chunks)]);
    sheet.clearContents();
    sheet.getRange(1, 1, rows.length, 3).setValues(rows);
  } finally {
    lock.releaseLock();
  }
}

function readState_() {
  const text = readStateText_();
  if (text) return JSON.parse(text);
  return readDriveState_();
}

function readStateText_() {
  const sheet = sheet_();
  const last = sheet.getLastRow();
  if (last < 2) return '';
  const rows = sheet.getRange(2, 1, last - 1, 3).getValues();
  return rows
    .filter(row => row[0] === 'state')
    .sort((a, b) => Number(a[1]) - Number(b[1]))
    .map(row => row[2])
    .join('');
}

function getMeta_() {
  const sheet = sheet_();
  const last = sheet.getLastRow();
  const meta = {};
  if (last >= 2) {
    const rows = sheet.getRange(2, 1, last - 1, 3).getValues();
    rows.forEach(row => {
      if (row[0] === 'meta') meta[row[1]] = row[2];
    });
  }
  if (!meta.account) meta.account = effectiveEmail_();
  if (!meta.driveFileUrl) {
    const file = findDriveBackup_();
    if (file) {
      meta.driveFileId = file.getId();
      meta.driveFileUrl = file.getUrl();
    }
  }
  return meta;
}

function effectiveEmail_() {
  try {
    return Session.getEffectiveUser().getEmail() || '';
  } catch (err) {
    return '';
  }
}

function driveFolder_(createIfMissing) {
  const folders = DriveApp.getFoldersByName(DRIVE_FOLDER_NAME);
  if (folders.hasNext()) return folders.next();
  return createIfMissing ? DriveApp.createFolder(DRIVE_FOLDER_NAME) : null;
}

function findDriveBackup_() {
  const folder = driveFolder_(false);
  if (!folder) return null;
  const files = folder.getFilesByName(DRIVE_FILE_NAME);
  return files.hasNext() ? files.next() : null;
}

function writeDriveBackup_(state, client, clientName, savedAt) {
  const folder = driveFolder_(true);
  let file = findDriveBackup_();
  const payload = {
    app: 'DVI Job Card System',
    savedAt,
    client: String(client || ''),
    clientName: String(clientName || ''),
    account: effectiveEmail_(),
    state
  };
  const text = JSON.stringify(payload, null, 2);
  if (file) {
    file.setContent(text);
  } else {
    file = folder.createFile(DRIVE_FILE_NAME, text, DRIVE_FILE_MIME);
  }
  file.setDescription('DVI Job Card System cloud backup. Last saved: ' + new Date(savedAt).toISOString());
  return { id: file.getId(), url: file.getUrl() };
}

function readDriveState_() {
  const file = findDriveBackup_();
  if (!file) return null;
  const text = file.getBlob().getDataAsString();
  if (!text) return null;
  const payload = JSON.parse(text);
  if (payload && payload.state && Array.isArray(payload.state.jobs)) return payload.state;
  if (payload && Array.isArray(payload.jobs)) return payload;
  return null;
}

/* =====================================================================================================
   CALENDAR: the DVI Google Calendar updates itself from the job cards.

   - Saving or editing a job card (Classic or Pro) updates the calendar straight away (see doPost).
   - Printing a job card, or "Update Google Calendar" in the app, updates that job card's entries (see doGet).
   - A safety check every 15 minutes catches anything missed.
   Each job card gets a "Setup" entry (teal) and an "Event" entry coloured by the kind of event, with the client,
   venue, dates, site manager, crew, equipment, notes and a link back to the job card. Completed jobs turn grey.
   Cancelled or deleted job cards lose their entries. Only entries this script made are ever changed, plus an
   entry someone typed by hand for the same event on the same dates, which is adopted instead of duplicated.

   SWITCH IT ON (once, signed in as dviugandaow@gmail.com, in this Apps Script project):
   1. Save this file.
   2. In the toolbar choose the function installCalendarSync, click Run, and allow Calendar access.
      It puts every current and upcoming job card on the calendar and starts the 15-minute safety check.
   3. Deploy > Manage deployments > pencil (Edit) > Version: New version > Deploy.
      The /exec link stays the same, and saving or printing in the app now updates the calendar at once.
   Until step 2 is done, nothing touches the calendar.
   SWITCH IT OFF: run removeCalendarSync. Saving and printing stop updating the calendar; entries already there stay.
   ===================================================================================================== */
const CAL_SYNC = {
  calendarId: '',          // '' = this account's main calendar (the DVI calendar shown in the app)
  includeDrafts: false,    // true = drafts appear too, in lavender
  emoji: true,             // a small symbol at the start of each title
  keepPastDays: 45,        // job cards that ended longer ago than this are left as they are
  adoptManualEntries: true,
  appUrl: 'https://dvi256.github.io/DIGITAL-VISUAL-INTERFACE-Job-Card-System-v2.0/'
};
const CAL_PROP = 'dvical:';  // one script property per job card: its calendar entry ids and a fingerprint
const CAL_ON = 'DVI_CALENDAR_ON';  // set by installCalendarSync, removed by removeCalendarSync
const CAL_BUSY = 'DVI_CALENDAR_BUSY';  // set while a calendar update runs (any user, or the timer)
const CAL_TIME_LIMIT_MS = 240000;  // Google stops a script after 6 minutes: start no new job card after 4; the next run carries on
const CAL_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// The colour follows the job card's Event type. Only strong words in the event NAME (last column true) win over the
// type: a ministry or parliament event, or a wedding. If the type says nothing, the event name decides.
// [whole words, title symbol, Google Calendar colour, name wins over type]
const CAL_FAMILIES = [
  [/\b(weddings?|kwanjula|kuhingira|okuhingira|marriage|nikah)\b/, '💍', 'PALE_RED', true],
  [/\b(government|ministry|minister|parliament|state house|presidential|budget)\b/, '🏛', 'GREEN', true],
  [/\b(exhibitions?|expo|fair|trade show|showcase)\b/, '🖼', 'YELLOW'],
  [/\b(graduations?|commencement)\b/, '🎓', 'RED'],
  [/\b(concerts?|festival|party|birthday|shows?|gala|music|awards?|premiere)\b/, '🎵', 'RED'],
  [/\b(agm|annual general|board|corporate|retreat|dinner|launch|cocktail)\b/, '📊', 'MAUVE'],
  [/\b(conferences?|symposium|workshop|seminar|summit|congress|training|forum|meetings?)\b/, '🎤', 'BLUE'],
  [/\b(run|marathon|sports?|race|tournament|match|walk)\b/, '🏃', 'PALE_GREEN'],
  [/\b(introduction|engagement|bridal)\b/, '💍', 'PALE_RED']
];

function installCalendarSync() {
  removeCalendarSync();
  PropertiesService.getScriptProperties().setProperty(CAL_ON, '1');
  ScriptApp.newTrigger('syncDviCalendarTrigger').timeBased().everyMinutes(15).create();
  const res = syncDviCalendar_(readState_(), '', 400);
  Logger.log('Calendar sync is on: ' + JSON.stringify(res));
  return res;
}

function removeCalendarSync() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'syncDviCalendarTrigger')
    .forEach(t => ScriptApp.deleteTrigger(t));
  PropertiesService.getScriptProperties().deleteProperty(CAL_ON);   // saving and printing stop updating the calendar too
}

function syncDviCalendarTrigger() {
  try { syncDviCalendar_(readState_(), '', 60); } catch (err) { console.warn('Calendar sync: ' + err); }
}

// Brings the calendar in line with the job cards. onlyJobId limits it to one job card; maxChanges caps the work per run.
function syncDviCalendar_(state, onlyJobId, maxChanges, waitMs) {
  const started = Date.now();
  if (!state || !Array.isArray(state.jobs)) return { ok: false, error: 'No job cards to put on the calendar' };
  const res = { ok: true, created: 0, updated: 0, removed: 0, unchanged: 0, more: false, errors: [] };
  if (!PropertiesService.getScriptProperties().getProperty(CAL_ON)) return Object.assign(res, { ok: false, off: true, error: 'Google Calendar updates are not switched on yet: run installCalendarSync in the DVI Cloud script (see CALENDAR-SETUP)' });
  // One calendar update at a time, for every user and the timer. The save lock is only held for a moment, so saves never wait on the calendar.
  if (!calBegin_(waitMs || 20000)) return Object.assign(res, { ok: false, error: 'The calendar is busy; try again in a moment' });
  try {
    const cal = CAL_SYNC.calendarId ? CalendarApp.getCalendarById(CAL_SYNC.calendarId) : CalendarApp.getDefaultCalendar();
    if (!cal) throw new Error('Calendar not found');
    const props = PropertiesService.getScriptProperties();
    const stored = props.getProperties();
    const look = calLookup_(state);
    const names = state.jobs.map(x => calNorm_(x && x.event)).filter(Boolean);   // so a hand-typed entry goes to the job card it names best
    const oldest = calAddDays_(calToday_(), -CAL_SYNC.keepPastDays);
    const budget = maxChanges || 15;
    let changes = 0;
    const live = {};
    for (const j of state.jobs) {
      if (!j || !j.id) continue;
      live[j.id] = true;
      if (onlyJobId && j.id !== onlyJobId) continue;
      try {
        const key = CAL_PROP + j.id;
        const rec = stored[key] ? JSON.parse(stored[key]) : null;
        const want = calWanted_(j, look);
        const ends = calJobEnd_(j);
        if (!rec && !want.length) continue;
        if (ends && ends < oldest && want.length) continue;     // long finished: leave its entries alone
        const fp = calFingerprint_(want);
        // printing or the job card's button also checks the entries are still there, and puts back any deleted by hand
        if (rec && rec.fp === fp && !(onlyJobId && calMissing_(cal, rec))) { res.unchanged++; continue; }
        if (changes >= budget || Date.now() - started > CAL_TIME_LIMIT_MS) { res.more = true; continue; }
        changes++;
        const next = { fp: fp, ids: {} };
        for (const kind of ['setup', 'event']) {
          const w = want.find(x => x.kind === kind);
          const oldId = rec && rec.ids ? rec.ids[kind] : '';
          let ev = oldId ? calGet_(cal, oldId) : null;
          if (w) {
            if (!ev && kind === 'event' && !rec && CAL_SYNC.adoptManualEntries) ev = calAdopt_(cal, w, j, names);
            if (ev) { calApply_(ev, w); res.updated++; } else { ev = calCreate_(cal, w); res.created++; }
            ev.setTag('dviJobId', j.id);
            ev.setTag('dviKind', kind);
            next.ids[kind] = ev.getId();
          } else if (ev) {
            ev.deleteEvent();
            res.removed++;
          }
        }
        if (Object.keys(next.ids).length) props.setProperty(key, JSON.stringify(next));
        else props.deleteProperty(key);
      } catch (err) {
        res.errors.push((j.no || j.id) + ': ' + ((err && err.message) || err));
      }
    }
    if (!onlyJobId) {
      // job cards that were deleted: take their entries off the calendar
      Object.keys(stored).filter(k => k.indexOf(CAL_PROP) === 0 && !live[k.slice(CAL_PROP.length)]).forEach(k => {
        if (Date.now() - started > CAL_TIME_LIMIT_MS) { res.more = true; return; }
        try {
          const rec = JSON.parse(stored[k]);
          Object.keys(rec.ids || {}).forEach(kind => {
            const ev = calGet_(cal, rec.ids[kind]);
            if (ev) { ev.deleteEvent(); res.removed++; }
          });
          props.deleteProperty(k);
        } catch (err) {
          res.errors.push(k + ': ' + ((err && err.message) || err));
        }
      });
    }
  } catch (err) {
    res.errors.push(String((err && err.message) || err));
  } finally {
    calEnd_();
  }
  res.ok = !res.errors.length;
  return res;
}

// The entries one job card should have: a setup entry and an event entry (none when cancelled, or a draft).
function calWanted_(j, look) {
  if (j.status === 'Cancelled' || (j.status === 'Draft' && !CAL_SYNC.includeDrafts)) return [];
  const sFrom = j.setupFrom || j.setupDate || j.setupTo || '', sTo = j.setupTo || j.setupFrom || j.setupDate || '';
  const eFrom = j.eventFrom || j.eventTo || '', eTo = j.eventTo || j.eventFrom || '';
  if (!sFrom && !eFrom) return [];
  const type = look.name('eventTypes', j.typeId);
  const fam = calFamily_(type, j.event);
  const venue = look.get('venues', j.venueId);
  const where = venue ? [venue.name, venue.area].filter(Boolean).join(', ') : '';
  const short = venue ? String(venue.name || '') : '';
  const description = calDescription_(j, look, type);
  const done = j.status === 'Completed', draft = j.status === 'Draft';
  const tail = (short ? ' · ' + short : '') + (draft ? ' (draft)' : '');
  const out = [];
  if (sFrom) {
    const t = calTime_(j.setupStartAt);
    out.push({ kind: 'setup', start: sFrom, end: sTo < sFrom ? sFrom : sTo, location: where, description: description,
      title: (CAL_SYNC.emoji ? '🛠 ' : '') + 'Setup · ' + j.event + (t ? ' · ' + t : '') + tail,
      color: done ? 'GRAY' : draft ? 'PALE_BLUE' : 'CYAN' });
  }
  if (eFrom) {
    const t = calTime_(j.eventStartAt);
    out.push({ kind: 'event', start: eFrom, end: eTo < eFrom ? eFrom : eTo, location: where, description: description,
      title: (CAL_SYNC.emoji ? fam.emoji + ' ' : '') + j.event + (t ? ' · ' + t : '') + tail,
      color: done ? 'GRAY' : draft ? 'PALE_BLUE' : fam.color });
  }
  return out;
}

function calDescription_(j, look, type) {
  const lines = [];
  const add = s => lines.push(s);
  add([j.no, j.status, j.priority && j.priority !== 'Normal' ? j.priority + ' priority' : ''].filter(Boolean).join(' · '));
  if (type) add(type);
  const c = look.get('clients', j.clientId);
  if (c) add('Client: ' + [c.name, c.contact, c.phone].filter(Boolean).join(' · '));
  const v = look.get('venues', j.venueId);
  if (v) add('Venue: ' + [v.name, v.area].filter(Boolean).join(', '));
  const sFrom = j.setupFrom || j.setupDate || j.setupTo || '', sTo = j.setupTo || j.setupFrom || j.setupDate || '';
  const eFrom = j.eventFrom || j.eventTo || '', eTo = j.eventTo || j.eventFrom || '';
  const st = calTime_(j.setupStartAt), et = calTime_(j.eventStartAt), ft = calTime_(j.finishAt);
  if (sFrom) add('Set up: ' + calRange_(sFrom, sTo) + (st ? ' (from ' + st + ')' : ''));
  if (eFrom) add('Event: ' + calRange_(eFrom, eTo) + (et ? ' (' + et + (ft ? ' – ' + ft : '') + ')' : ''));
  const sm = calPerson_(look, j.siteManagerId, j.siteManager);
  if (sm) add('Site manager: ' + sm);
  const by = calPerson_(look, j.jobCardCreatorId, j.jobCardCreator);
  if (by) add('Job card by: ' + by);
  const crew = (j.crew || []).filter(x => x && x.techId);
  if (crew.length) {
    add('');
    add('CREW (' + crew.length + ')');
    const roles = {};
    crew.forEach(x => {
      const role = look.name('roles', x.roleId) || 'Crew';
      (roles[role] = roles[role] || []).push(calPerson_(look, x.techId, '') || 'To be confirmed');
    });
    Object.keys(roles).forEach(r => add(r + ': ' + roles[r].join(', ')));
  }
  const kit = (j.equipment || []).filter(e => e && (e.name || e.itemId));
  if (kit.length) {
    add('');
    add('EQUIPMENT (' + kit.length + ')');
    kit.forEach((e, i) => add((i + 1) + '. ' + [e.spec, e.name || look.name('equipment', e.itemId)].filter(Boolean).join(' ') + (Number(e.hire) > 0 ? ' (hire ' + e.hire + ')' : '')));
  }
  if (j.notes) {
    add('');
    add('NOTES');
    add(String(j.notes));
  }
  add('');
  add('Open the job card: ' + CAL_SYNC.appUrl + '#job/' + encodeURIComponent(j.id));
  add('Updated automatically by the DVI Job Card System. Change the job card, not this calendar entry.');
  return lines.join('\n').slice(0, 7900);
}

function calLookup_(state) {
  const maps = {};
  ['clients', 'venues', 'technicians', 'roles', 'eventTypes', 'equipment'].forEach(k => {
    maps[k] = {};
    (state[k] || []).forEach(x => { if (x && x.id) maps[k][x.id] = x; });
  });
  return {
    get: (k, id) => (id && maps[k][id]) || null,
    name: (k, id) => { const x = id && maps[k][id]; return x ? String(x.name || '') : ''; }
  };
}

function calPerson_(look, id, fallback) {
  const t = look.get('technicians', id);
  return t ? String(t.name || '') : String(fallback || '').trim();
}

function calFamily_(type, name) {
  const ty = String(type || '').toLowerCase(), nm = String(name || '').toLowerCase();
  const find = (t, strongOnly) => CAL_FAMILIES.find(f => (!strongOnly || f[3]) && f[0].test(t));
  const f = find(nm, true) || (ty && find(ty)) || find(nm);
  return f ? { emoji: f[1], color: f[2] } : { emoji: '🎬', color: 'ORANGE' };
}

function calTime_(stamp) {
  return typeof stamp === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(stamp) ? stamp.slice(11, 16) : '';
}

function calJobEnd_(j) {
  return [j.eventTo, j.eventFrom, j.setupTo, j.setupFrom, j.setupDate].filter(Boolean).sort().pop() || '';
}

function calDate_(iso) {
  const p = String(iso).split('-').map(Number);
  return new Date(p[0], p[1] - 1, p[2]);
}

function calIso_(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function calAddDays_(iso, n) {
  const d = calDate_(iso);
  d.setDate(d.getDate() + n);
  return calIso_(d);
}

function calToday_() {
  return calIso_(new Date());
}

function calNice_(iso) {
  const d = calDate_(iso);
  return d.getDate() + ' ' + CAL_MONTHS[d.getMonth()] + ' ' + d.getFullYear();
}

function calRange_(a, b) {
  return a && b && a !== b ? calNice_(a) + ' – ' + calNice_(b) : calNice_(a || b);
}

function calFingerprint_(want) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(want), Utilities.Charset.UTF_8);
  return Utilities.base64Encode(bytes);
}

// Waits (up to waitMs) until no other calendar update is running, then marks the calendar busy.
// A mark older than the longest possible run (Google stopped that script) is ignored.
function calBegin_(waitMs) {
  const props = PropertiesService.getScriptProperties();
  const until = Date.now() + waitMs;
  for (;;) {
    const lock = LockService.getScriptLock();
    if (lock.tryLock(5000)) {
      try {
        const since = Number(props.getProperty(CAL_BUSY) || 0);
        if (!since || Date.now() - since > 7 * 60 * 1000) { props.setProperty(CAL_BUSY, String(Date.now())); return true; }
      } finally {
        lock.releaseLock();
      }
    }
    if (Date.now() >= until) return false;
    Utilities.sleep(1000);
  }
}

function calEnd_() {
  PropertiesService.getScriptProperties().deleteProperty(CAL_BUSY);
}

// The entry with this id, or null when it is gone. An entry deleted by hand can still be found by its id
// (it sits in the calendar's bin), so it only counts while it still shows on the calendar.
function calGet_(cal, id) {
  try {
    const ev = id ? cal.getEventById(id) : null;
    if (!ev) return null;
    return cal.getEvents(ev.getStartTime(), ev.getEndTime()).some(x => x.getId() === ev.getId()) ? ev : null;
  } catch (err) { return null; }
}

// True when an entry this job card should have is no longer on the calendar.
function calMissing_(cal, rec) {
  return Object.keys(rec.ids || {}).some(kind => !calGet_(cal, rec.ids[kind]));
}

function calCreate_(cal, w) {
  const ev = cal.createAllDayEvent(w.title, calDate_(w.start), calDate_(calAddDays_(w.end, 1)), { description: w.description, location: w.location });
  ev.setColor(CalendarApp.EventColor[w.color]);
  return ev;
}

function calApply_(ev, w) {
  ev.setTitle(w.title);
  ev.setAllDayDates(calDate_(w.start), calDate_(calAddDays_(w.end, 1)));
  ev.setDescription(w.description);
  ev.setLocation(w.location);
  ev.setColor(CalendarApp.EventColor[w.color]);
}

// An entry someone typed by hand for this event (its name in the title, on these dates) is taken over, not duplicated.
// The name must appear as whole words, and a one-word name ("Wedding") only matches a title that is exactly that word.
// An entry carrying a longer job name ("... Retreat Event") is left for that job card. Recurring entries and
// invitations from other people are never touched. If several entries match, the closest title wins.
function calAdopt_(cal, w, j, names) {
  const name = calNorm_(j.event);
  if (name.length < 6) return null;
  const has = (t, n) => (' ' + t + ' ').indexOf(' ' + n + ' ') >= 0;
  const longer = (names || []).filter(n => n.length > name.length && has(n, name));
  const oneWord = name.indexOf(' ') < 0;
  let best = null, bestExtra = Infinity;
  for (const ev of cal.getEvents(calDate_(w.start), calDate_(calAddDays_(w.end, 1)))) {
    if (ev.getTag('dviJobId')) continue;
    if (ev.isRecurringEvent && ev.isRecurringEvent()) continue;
    if (ev.isOwnedByMe && !ev.isOwnedByMe()) continue;
    const t = calNorm_(ev.getTitle());
    if (oneWord ? t !== name : !has(t, name)) continue;
    if (longer.some(n => has(t, n))) continue;
    if (t.length - name.length < bestExtra) { best = ev; bestExtra = t.length - name.length; }
  }
  return best;
}

function calNorm_(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

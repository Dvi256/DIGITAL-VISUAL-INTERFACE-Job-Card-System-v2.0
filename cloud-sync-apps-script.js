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

  COMBINING (added December 2026, sync protocol 2): when several devices change the records, their changes are
  combined instead of the last device's copy replacing everything. Every save gets a revision number. A device
  sends the revision its records were combined with; if another device saved in between, the save is refused
  and that device combines again. A copy of the app from before December 2026 sends no revision: its records
  are combined with DVI Cloud's here (DviMerge, at the end of this file), so it can add and update records but
  never wipe anything. Such a copy is not given DVI Cloud's records: it would replace its own job cards with them,
  losing those made only on that device. It is told to refresh instead, and its job cards stay on that device.

  SAFETY COPIES (added December 2026): before a device joins DVI Cloud for the first time, the app saves a copy of
  that device's records in this account's Google Drive (DVI Job Card Cloud Backups › Device copies before joining),
  one file per device. A device that cannot save its copy does not join. Import Backup in the app opens these files.
  All records stay on the devices themselves and in this Google account (its own Drive and Sheets storage).
  BLOCKED_CLIENTS lists browsers that are kept off this cloud.

  SELF-CHECK (added December 2026): the web app link with ?action=joincheck compares every safety copy with the
  records in this cloud: for each device, how many of its job cards are here, deleted later on purpose, or missing.
  It also lists the devices that have saved here (name, first and last save). It only reads; nothing is changed.

  ACCESS CODE (added December 2026): DVI Cloud can ask for the company's access code, so that someone who finds the
  app's address cannot open the records. Set it with setAccessCode, just below this note. (Project Settings cannot do
  it once the script keeps more than 50 properties, as it does with the calendar on.) The code is kept in the script's
  properties (DVI_ACCESS_CODE), never in this file, in the app or on GitHub. Capitals and spaces at either end do not
  matter. From then on DVI Cloud answers only devices that send the code. Each phone or computer types it once in the
  app (Classic or Pro) and keeps it. A device without it gets nothing and can change nothing; its job cards stay on it.
  To change the code, set it again: every device then asks for the new one. removeAccessCode opens DVI Cloud again to
  anyone who has its link, as before. Wrong codes are answered slowly. After 30 wrong codes in an hour from devices
  that have never saved here, such devices are kept out until the hour is over; devices that have saved here carry
  on. The self-check (?action=joincheck) without the code gives counts only.
*/

// SET THE ACCESS CODE (see ACCESS CODE above). Double-click TYPE_THE_CODE_HERE on the next line and type the code in
// its place. Choose setAccessCode in the list of functions at the top of the editor and click Run. Then put
// TYPE_THE_CODE_HERE back in its place and save, so the code is not kept in this file.
const ACCESS_CODE_TO_SET = 'TYPE_THE_CODE_HERE';
function setAccessCode() {
  const code = String(ACCESS_CODE_TO_SET || '').trim().slice(0, 200);
  if (!code || code === 'TYPE_THE_CODE_HERE') { Logger.log('Type the access code in place of TYPE_THE_CODE_HERE first. Nothing was changed.'); return; }
  const props = PropertiesService.getScriptProperties();
  props.setProperty(ACCESS_CODE_KEY, code);
  props.deleteProperty(ACCESS_WRONG_KEY);
  Logger.log('The access code is set (' + accessNorm_(code).length + ' characters). Each device asks for it once. Now put TYPE_THE_CODE_HERE back in its place and save.');
}
// Opens DVI Cloud again to anyone who has its link, as before the access code.
function removeAccessCode() {
  PropertiesService.getScriptProperties().deleteProperty(ACCESS_CODE_KEY);
  Logger.log('The access code is removed. DVI Cloud answers anyone who has its link again.');
}

const SPREADSHEET_NAME = 'DVI Job Card Cloud Database';
const SPREADSHEET_ID_KEY = 'DVI_CLOUD_SPREADSHEET_ID';
const SHEET_NAME = 'DVI_CLOUD_DATA';
const CHUNK_SIZE = 45000;
const DRIVE_FOLDER_NAME = 'DVI Job Card Cloud Backups';
const DRIVE_FILE_NAME = 'DVI Job Card System Cloud Data.json';
const DRIVE_FILE_MIME = 'application/json';
const SYNC_PROTOCOL = 2;                  // combining (see COMBINING above)
const REV_KEY = 'DVI_CLOUD_REV';          // revision of the records: +1 at every save
const SAVES_KEY = 'DVI_CLOUD_SAVES';      // the latest saves, so a device can check that its save went in
// SAFETY COPIES (see above): where they go, and a brake on how many can be made in a day.
const DEVICE_COPY_FOLDER = 'Device copies before joining';
const DEVICE_COPY_DAY_KEY = 'DVI_DEVICE_COPIES_TODAY';
const DEVICE_COPY_DAY_LIMIT = 60;
const DEVICE_COPY_MAX_CHARS = 9000000;
// SELF-CHECK (see above): the devices that saved here, the most recent first.
const DEVICES_KEY = 'DVI_CLOUD_DEVICES';
const DEVICES_MAX = 40;
// ACCESS CODE (see above).
const ACCESS_CODE_KEY = 'DVI_ACCESS_CODE';      // the company's access code, set with setAccessCode (see above)
const ACCESS_WRONG_KEY = 'DVI_ACCESS_WRONG';    // wrong codes in the current hour: {since, n}
const ACCESS_WRONG_LIMIT = 30;                  // after this many in an hour, unknown devices wait until the hour is over
// Browsers kept off this cloud, by the device ID shown in the app's Settings, with what they are told. Such a browser
// is given no records and none of its records are saved: they stay on that device. In a copy of this script for
// another company, leave it empty: {}.
const BLOCKED_CLIENTS = {
  xmvmn16b1fgfnk: 'This browser was used for practice on 5 December 2026, so DVI Cloud does not take its records. They stay on this device.'
};

function doGet(e) {
  const p = (e && e.parameter) || {};
  const action = String(p.action || 'ping').toLowerCase();
  let out;
  try {
    const denied = accessDenied_(p.code, p.client);   // see ACCESS CODE above
    if (denied && action === 'joincheck') {
      out = joinCheckCounts_();            // the self-check without the code: counts only
    } else if (denied) {
      out = denied;
    } else if ((action === 'load' || action === 'rev') && blockedClient_(p.client)) {
      out = blockedAnswer_(p.client);   // see BLOCKED_CLIENTS
    } else if (action === 'load' && Number(p.sync) !== SYNC_PROTOCOL) {
      // A copy of the app from before December 2026 (see COMBINING above): no records for it.
      out = { ok: false, outdated: true, protocol: SYNC_PROTOCOL, error: 'This copy of the app is out of date, so it was not synced. Its job cards are safe on this device. Press Ctrl+F5 (on a phone, close the tab and open the app again).' };
    } else if (action === 'load') {
      // The records and their revision are read together, never in the middle of a save.
      out = withLock_(10000, () => {
        const rev = getRev_();
        const state = readState_();
        const meta = getMeta_();
        // With saveId (a device lost the answer to its last save): did that save go in (its revision, else 0)?
        const savedRev = p.saveId ? savedRev_(String(p.saveId)) : 0;
        return { ok: true, protocol: SYNC_PROTOCOL, rev, savedRev, state, meta, updatedAt: meta.updatedAt || 0, driveFileUrl: meta.driveFileUrl || '' };
      });
    } else if (action === 'rev') {
      // Asked every 15 seconds by each open app: a few bytes. With saveId: did that save go in (its revision, else 0)?
      out = { ok: true, protocol: SYNC_PROTOCOL, rev: getRev_(), savedRev: p.saveId ? savedRev_(String(p.saveId)) : 0 };
    } else if (action === 'meta') {
      const meta = getMeta_();
      out = { ok: true, protocol: SYNC_PROTOCOL, rev: getRev_(), hasState: !!readStateText_(), updatedAt: meta.updatedAt || 0, client: meta.client || '', clientName: meta.clientName || '', account: meta.account || '', driveFileId: meta.driveFileId || '', driveFileUrl: meta.driveFileUrl || '' };
    } else if (action === 'calendar') {
      // >>> CALENDAR: the app asks for this when a job card is printed or "Update Google Calendar" is clicked
      out = syncDviCalendar_(readState_(), String((e.parameter && e.parameter.job) || ''), 20, 15000);
    } else if (action === 'joincheck') {
      out = joinCheck_();                  // see SELF-CHECK above
    } else {
      const meta = getMeta_();
      out = { ok: true, protocol: SYNC_PROTOCOL, message: 'DVI Google Drive cloud sync ready', updatedAt: meta.updatedAt || 0, account: meta.account || effectiveEmail_(), driveFileUrl: meta.driveFileUrl || '' };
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
    const denied = accessDenied_(body.code, body.client);   // see ACCESS CODE above: nothing is saved without the code
    if (denied) {
      out = denied;
    } else if (blockedClient_(body.client)) {
      out = blockedAnswer_(body.client);   // see BLOCKED_CLIENTS: nothing is saved
    } else if (action === 'devicecopy') {
      out = saveDeviceCopy_(body);         // see SAFETY COPIES above
    } else {
      if (action !== 'save') throw new Error('Unsupported action');
      if (!body.state || !Array.isArray(body.state.jobs)) throw new Error('Invalid DVI state payload');
      const res = saveState_(body);
      out = { ok: res.ok, protocol: SYNC_PROTOCOL, rev: res.rev, conflict: !!res.conflict, updatedAt: res.savedAt || 0 };
      // >>> CALENDAR: bring the calendar in line with what was just saved. It can never undo or block the save.
      if (res.written) {
        try { out.calendar = syncDviCalendar_(res.state, '', 15, 3000); } catch (calErr) { console.warn('Calendar sync: ' + calErr); }
      }
    }
  } catch (err) {
    out = { ok: false, error: String((err && err.message) || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function blockedClient_(client) {
  return Object.prototype.hasOwnProperty.call(BLOCKED_CLIENTS, String(client || '').toLowerCase());
}

function blockedAnswer_(client) {
  return { ok: false, blocked: true, protocol: SYNC_PROTOCOL, error: BLOCKED_CLIENTS[String(client || '').toLowerCase()] };
}

// ACCESS CODE (see above): null when the request may go ahead, otherwise DVI Cloud's answer. code is what the device
// sent: nothing at all from a copy of the app from before the access code (it cannot ask for the code), '' from a
// device that does not have the code yet.
function accessDenied_(code, client) {
  const props = PropertiesService.getScriptProperties();
  const want = accessNorm_(props.getProperty(ACCESS_CODE_KEY));
  if (!want) return null;                       // no code set: DVI Cloud answers anyone who has its link, as before
  const got = accessNorm_(code), now = Date.now(), known = knownDevice_(props, client);
  // Many wrong codes this hour: a device that has never saved here is kept out whatever it sends, so the answer
  // says nothing about the code and guessing gets nowhere. Devices that have saved here carry on.
  if (!known && accessWrongCount_(props, now) >= ACCESS_WRONG_LIMIT) {
    return { ok: false, needCode: true, locked: true, protocol: SYNC_PROTOCOL,
      error: 'Many wrong access codes were typed in the last hour, so DVI Cloud is not letting new devices in for now. Try again in an hour. Job cards stay saved on this device.' };
  }
  if (got === want) return null;
  if (got) {
    if (!known) accessWrong_(props, now);       // not counted: a device that has saved here and still has the old code
    Utilities.sleep(1000);                      // wrong codes are answered slowly
  }
  return { ok: false, needCode: true, wrongCode: !!got, protocol: SYNC_PROTOCOL,
    error: code === undefined || code === null
      ? 'DVI Cloud now asks for the company\'s access code. Reload the app to type it in (press Ctrl+F5; on a phone, close the tab and open the app again). Job cards stay saved on this device.'
      : got ? 'That access code is not right. Job cards stay saved on this device.'
        : 'DVI Cloud asks for the company\'s access code. Job cards stay saved on this device until it is typed in.' };
}

// Capitals, and spaces at either end or doubled, do not matter.
function accessNorm_(x) {
  return x === undefined || x === null ? '' : String(x).trim().replace(/\s+/g, ' ').toLowerCase().slice(0, 200);
}

function accessWrongCount_(props, now) {
  try {
    const w = JSON.parse(props.getProperty(ACCESS_WRONG_KEY) || 'null');
    return w && now - Number(w.since) < 3600000 ? Number(w.n) || 0 : 0;
  } catch (err) { return 0; }
}

function accessWrong_(props, now) {
  try {
    withLock_(3000, () => {
      let w = null;
      try { w = JSON.parse(props.getProperty(ACCESS_WRONG_KEY) || 'null'); } catch (err) { w = null; }
      if (!w || !(now - Number(w.since) < 3600000)) w = { since: now, n: 0 };
      w.n = (Number(w.n) || 0) + 1;
      props.setProperty(ACCESS_WRONG_KEY, JSON.stringify(w));
    });
  } catch (err) { /* not counted */ }
}

// A device that has saved here, or saved its safety copy here (see SELF-CHECK).
function knownDevice_(props, client) {
  const id = String(client || '').slice(0, 40);
  if (!id) return false;
  try { return Object.prototype.hasOwnProperty.call(JSON.parse(props.getProperty(DEVICES_KEY) || '{}') || {}, id); } catch (err) { return false; }
}

// SAFETY COPIES: one device's records as they were just before it joined, in a file of their own (never combined).
function saveDeviceCopy_(body) {
  const state = body.state;
  if (!state || !Array.isArray(state.jobs)) throw new Error('Invalid DVI state payload');
  const text = JSON.stringify(state, null, 2);
  if (text.length > DEVICE_COPY_MAX_CHARS) throw new Error('This device has too many records for a safety copy.');
  const zone = Session.getScriptTimeZone();
  const props = PropertiesService.getScriptProperties();
  const today = Utilities.formatDate(new Date(), zone, 'yyyy-MM-dd');
  let count = {};
  try { count = JSON.parse(props.getProperty(DEVICE_COPY_DAY_KEY) || '{}'); } catch (err) { count = {}; }
  const made = count.day === today ? Number(count.n) || 0 : 0;
  if (made >= DEVICE_COPY_DAY_LIMIT) throw new Error('Too many safety copies were made today. Please try again tomorrow.');
  props.setProperty(DEVICE_COPY_DAY_KEY, JSON.stringify({ day: today, n: made + 1 }));
  const parent = driveFolder_(true);
  const found = parent.getFoldersByName(DEVICE_COPY_FOLDER);
  const folder = found.hasNext() ? found.next() : parent.createFolder(DEVICE_COPY_FOLDER);
  const device = String(body.clientName || '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Device';
  const when = /^\d{4}-\d{2}-\d{2} \d{2}\.\d{2}$/.test(String(body.localTime || '')) ? String(body.localTime) : Utilities.formatDate(new Date(), zone, 'yyyy-MM-dd HH.mm');
  const jobs = state.jobs.length;
  const name = device + ' – ' + when + ' – ' + jobs + (jobs === 1 ? ' job card' : ' job cards') + '.json';
  const file = folder.createFile(name, text, DRIVE_FILE_MIME);
  file.setDescription('Safety copy of the records on ' + device + ' (device ID ' + String(body.client || '').slice(0, 40) + '), made just before it joined. Import Backup in the app opens this file.');
  withLock_(5000, () => {
    const devices = deviceLog_(props, body, 'copy', Date.now());
    if (devices) props.setProperty(DEVICES_KEY, devices);
  });
  return { ok: true, protocol: SYNC_PROTOCOL, file: name, jobs: jobs };
}

// SELF-CHECK: the devices that saved here, as the text to store under DEVICES_KEY ('' if it cannot be worked out).
// kind: 'save' (records saved) or 'copy' (safety copy made). Never throws: it must not stop a save.
function deviceLog_(props, body, kind, at) {
  try {
    const id = String(body.client || '').slice(0, 40);
    if (!id) return '';
    let all = {};
    try { all = JSON.parse(props.getProperty(DEVICES_KEY) || '{}') || {}; } catch (err) { all = {}; }
    const d = all[id] || { first: at, saves: 0, copies: 0 };
    d.name = String(body.clientName || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    d.last = at;
    if (kind === 'copy') d.copies = (Number(d.copies) || 0) + 1;
    else { d.saves = (Number(d.saves) || 0) + 1; d.protocol = Number(body.protocol) || 1; }
    all[id] = d;
    const keep = {};
    Object.keys(all).sort((a, b) => (Number(all[b].last) || 0) - (Number(all[a].last) || 0)).slice(0, DEVICES_MAX).forEach(k => { keep[k] = all[k]; });
    return JSON.stringify(keep);
  } catch (err) {
    return '';
  }
}

// SELF-CHECK: is everything each device had just before it joined still here? Reads only.
function joinCheck_() {
  const snap = withLock_(10000, () => ({ rev: getRev_(), state: readState_() }));
  const state = snap.state && Array.isArray(snap.state.jobs) ? snap.state : { jobs: [] };
  const lists = ['jobs', 'clients', 'venues', 'technicians', 'roles', 'equipment', 'eventTypes'];
  const tombs = state.tombstones && typeof state.tombstones === 'object' ? state.tombstones : {};
  const byId = {}, byName = {};
  lists.forEach(k => {
    byId[k] = {}; byName[k] = {};
    (Array.isArray(state[k]) ? state[k] : []).forEach(x => {
      if (!x || x.id == null) return;
      byId[k][x.id] = x;
      const n = checkName_(x);
      if (n) byName[k][n] = 1;
    });
  });
  const copies = [];
  const parent = driveFolder_(false);
  const found = parent ? parent.getFoldersByName(DEVICE_COPY_FOLDER) : null;
  if (found && found.hasNext()) {
    const files = found.next().getFiles(), list = [];
    while (files.hasNext()) {
      const f = files.next();
      if (!f.isTrashed()) list.push(f);
    }
    list.sort((a, b) => b.getDateCreated().getTime() - a.getDateCreated().getTime());
    list.slice(0, 100).forEach(f => copies.push(checkCopy_(f, lists, byId, byName, tombs)));
  }
  let devices = {};
  try { devices = JSON.parse(PropertiesService.getScriptProperties().getProperty(DEVICES_KEY) || '{}') || {}; } catch (err) { devices = {}; }
  return {
    ok: true, protocol: SYNC_PROTOCOL, rev: snap.rev, jobs: state.jobs.length,
    allPresent: copies.every(c => !c.error && !c.missing.length && !c.newerOnDevice.length),
    copies: copies,
    devices: Object.keys(devices).map(id => Object.assign({ id: id }, devices[id])).sort((a, b) => (Number(b.last) || 0) - (Number(a.last) || 0))
  };
}

// The self-check for a request without the access code (see ACCESS CODE): counts only, no names, dates or job cards.
function joinCheckCounts_() {
  const c = joinCheck_();
  const len = a => (Array.isArray(a) ? a.length : 0), sum = f => c.copies.reduce((n, x) => n + f(x), 0);
  return {
    ok: true, limited: true, protocol: SYNC_PROTOCOL, rev: c.rev, jobs: c.jobs, allPresent: c.allPresent,
    copies: c.copies.length, copyErrors: sum(x => (x.error ? 1 : 0)), devices: c.devices.length,
    missing: sum(x => len(x.missing)), newerOnDevice: sum(x => len(x.newerOnDevice)),
    recordsMissing: sum(x => len(x.records && x.records.missing)), recordsDiffer: sum(x => len(x.records && x.records.differ))
  };
}

function checkName_(x) {
  return String((x && x.name) || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

// One safety copy against the records here. missing: job cards that are not here and were not deleted on purpose;
// newerOnDevice: job cards whose copy on the device was changed after the one here (a change that did not come in).
function checkCopy_(file, lists, byId, byName, tombs) {
  const out = { file: file.getName(), made: file.getDateCreated().getTime(), jobs: 0, inCloud: 0, deletedLater: 0, missing: [], newerOnDevice: [], records: { missing: [], differ: [] } };
  let st;
  try { st = JSON.parse(file.getBlob().getDataAsString()); } catch (err) { out.error = 'could not be read'; return out; }
  if (st && st.state && Array.isArray(st.state.jobs)) st = st.state;
  if (!st || !Array.isArray(st.jobs)) { out.error = 'no job cards in the file'; return out; }
  const stamp = x => Number(x && (x.updatedAt || x.createdAt)) || 0;
  const gone = (k, id) => !!(tombs[k] && Number(tombs[k][id]));
  out.jobs = st.jobs.length;
  st.jobs.forEach(j => {
    if (!j || j.id == null) return;
    const here = byId.jobs[j.id];
    if (here) {
      out.inCloud++;
      if (stamp(j) > stamp(here) && out.newerOnDevice.length < 50) out.newerOnDevice.push({ id: j.id, no: String(j.no || ''), event: String(j.event || '').slice(0, 80) });
    } else if (gone('jobs', j.id)) out.deletedLater++;
    else if (out.missing.length < 50) out.missing.push({ id: j.id, no: String(j.no || ''), event: String(j.event || '').slice(0, 80) });
  });
  // Clients, venues, crew … : not here under their ID or name (and not deleted on purpose), or here without a detail
  // the device had (DVI Cloud kept its own value).
  lists.forEach(k => {
    if (k === 'jobs' || !Array.isArray(st[k])) return;
    st[k].forEach(x => {
      if (!x || x.id == null) return;
      const here = byId[k][x.id], label = k + ': ' + String(x.name || x.id).slice(0, 60);
      if (!here) {
        if (!byName[k][checkName_(x)] && !gone(k, x.id) && out.records.missing.length < 50) out.records.missing.push(label);
      } else if (!checkKept_(x, here) && out.records.differ.length < 50) out.records.differ.push(label);
    });
  });
  return out;
}

// Every detail the device's copy of a record had is in the one here. Blank fields on the device do not count, nor a
// crew member's list of roles that only repeats the main role (the two looks of the app fill that in differently).
function checkKept_(device, here) {
  return Object.keys(device || {}).every(k => {
    const v = device[k];
    if (v === '' || v === null || v === undefined || (Array.isArray(v) && !v.length)) return true;
    if (k === 'roles' && Array.isArray(v) && v.length === 1 && v[0] === device.role) return true;
    return DviMerge.same(v, here[k]);
  });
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

// One save, under the script lock (see COMBINING above). Returns { ok, written, conflict, rev, state, savedAt }.
function saveState_(body) {
  const savedAt = Number(body.savedAt) || Date.now();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const rev = getRev_();
    let next;
    if (body.protocol === SYNC_PROTOCOL) {
      // Combined with an older revision: refused, and that device combines again. Import Backup sends force.
      if (!body.force && Number(body.baseRev) !== rev) return { ok: false, conflict: true, rev };
      next = body.state;
    } else {
      // An app from before December 2026 sends its whole copy: combine it with DVI Cloud's.
      const current = readState_();
      next = current && Array.isArray(current.jobs) ? DviMerge.mergeStates(null, body.state, current, { now: savedAt }).state : body.state;
      next.meta = Object.assign({}, next.meta, { updatedAt: savedAt });
    }
    const newRev = rev + 1;
    writeStateUnlocked_(next, body.client || '', body.clientName || '', savedAt, newRev);
    noteSave_(String(body.saveId || ''), newRev, savedAt, body);
    return { ok: true, written: true, rev: newRev, state: next, savedAt };
  } finally {
    lock.releaseLock();
  }
}

// Writes the records to the Sheet and the Drive backup. The caller holds the script lock.
function writeStateUnlocked_(state, client, clientName, savedAt, rev) {
  const sheet = sheet_();
  const text = JSON.stringify(state);
  const drive = writeDriveBackup_(state, client, clientName, savedAt);
  const rows = [['type', 'part', 'value']];
  // Google Sheets reads a cell that starts with = + or - as a formula, and drops a leading ', so no piece of the
  // records may start with one of them: such a piece starts a few characters earlier instead.
  let chunks = 0;
  for (let i = 0; i < text.length;) {
    let end = Math.min(i + CHUNK_SIZE, text.length);
    while (end < text.length && end > i + 1 && "=+-'".indexOf(text.charAt(end)) >= 0) end--;
    rows.push(['state', String(chunks++), text.slice(i, end)]);
    i = end;
  }
  rows.push(['meta', 'updatedAt', String(savedAt)]);
  rows.push(['meta', 'client', String(client || '')]);
  rows.push(['meta', 'clientName', String(clientName || '')]);
  rows.push(['meta', 'account', String(effectiveEmail_() || '')]);
  rows.push(['meta', 'driveFileId', drive.id || '']);
  rows.push(['meta', 'driveFileUrl', drive.url || '']);
  rows.push(['meta', 'driveUpdatedAt', String(savedAt)]);
  rows.push(['meta', 'chunks', String(chunks)]);
  rows.push(['meta', 'rev', String(rev)]);
  sheet.clearContents();
  sheet.getRange(1, 1, rows.length, 3).setValues(rows);
  SpreadsheetApp.flush();
}

function getRev_() {
  const v = Number(PropertiesService.getScriptProperties().getProperty(REV_KEY));
  if (v > 0) return v;
  return Number(sheetMeta_().rev) || 0;
}

function noteSave_(saveId, rev, at, body) {
  const props = PropertiesService.getScriptProperties();
  let saves = [];
  try { saves = JSON.parse(props.getProperty(SAVES_KEY) || '[]'); } catch (err) { saves = []; }
  if (saveId) saves.push({ id: saveId, rev, at });
  const out = { [REV_KEY]: String(rev), [SAVES_KEY]: JSON.stringify(saves.slice(-60)) };
  const devices = body ? deviceLog_(props, body, 'save', at) : '';   // see SELF-CHECK
  if (devices) out[DEVICES_KEY] = devices;
  props.setProperties(out);
}

function savedRev_(saveId) {
  try {
    const saves = JSON.parse(PropertiesService.getScriptProperties().getProperty(SAVES_KEY) || '[]');
    const hit = saves.filter(s => s.id === saveId)[0];
    return hit ? Number(hit.rev) || 0 : 0;
  } catch (err) {
    return 0;
  }
}

// Runs fn under the script lock when it can be had within ms; otherwise runs it anyway (reading only).
function withLock_(ms, fn) {
  const lock = LockService.getScriptLock();
  const locked = lock.tryLock(ms);
  try {
    return fn();
  } finally {
    if (locked) lock.releaseLock();
  }
}

function readState_() {
  const text = readStateText_();
  if (text) {
    try {
      return JSON.parse(text);
    } catch (err) {
      // The Sheet copy is damaged: every save also writes the records to the Drive file, so read that instead.
      console.warn('The Sheet copy of the records could not be read, so the Drive copy is used: ' + err);
    }
  }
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

// The meta rows of the Sheet only (no Drive lookups).
function sheetMeta_() {
  const sheet = sheet_();
  const last = sheet.getLastRow();
  const meta = {};
  if (last >= 2) {
    const rows = sheet.getRange(2, 1, last - 1, 3).getValues();
    rows.forEach(row => {
      if (row[0] === 'meta') meta[row[1]] = row[2];
    });
  }
  return meta;
}

function getMeta_() {
  const meta = sheetMeta_();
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
   venue, dates, site manager, crew, equipment and notes. Completed jobs turn grey. The entries carry no link to
   the app (CAL_SYNC.jobCardLink), because people outside the company may see the calendar.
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
  // A link back to the job card at the foot of each entry, with a note to change the job card instead: the app's
  // address here, or '' for none. DVI shows none (December 2026): people outside the company may see the calendar,
  // and the app's address is only given to people the company knows.
  jobCardLink: ''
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
  if (CAL_SYNC.jobCardLink) {   // see CAL_SYNC: none for DVI
    add('');
    add('Open the job card: ' + CAL_SYNC.jobCardLink + '#job/' + encodeURIComponent(j.id));
    add('Updated automatically by the DVI Job Card System. Change the job card, not this calendar entry.');
  }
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
// >>> DVIMERGE: copied from app-update/dvi-merge.js by app-update/tools/copy_shared_sync_code.py. Edit that file, then run the tool.
/* DVI Cloud combining (December 2026).
   One copy of this code runs in three places, and the three must stay identical: the Classic app (index.html),
   the Pro look (pro/dvi-merge.js) and the DVI Cloud script (cloud-sync-apps-script.js). The master copy is
   app-update/dvi-merge.js.

   When several devices change the records, their changes are combined instead of one device's copy replacing
   the others:
   - job cards, clients, venues, crew, crew roles, equipment and event types are combined record by record, and
     within a record field by field;
   - on a job card, equipment and crew lines are combined line by line (Out / Back ticks and crew sign-ins made
     on different phones are all kept), and the Activity history keeps the entries of both sides;
   - company details and every other part of the records are combined field by field;
   - when two devices change the same field differently, the later change wins;
   - a record deleted on one device is deleted everywhere, unless another device changed it meanwhile. Deletions
     are remembered for 400 days (tombstones), so an old copy cannot bring them back;
   - a device whose copy suddenly lacks many records (cleared or damaged browser data) does not delete them
     everywhere;
   - a device joining for the first time adds its job cards and records; a record DVI Cloud already has keeps DVI
     Cloud's details, with the blanks filled in from the device (December 2026);
   - two new job cards given the same number on different devices: the one DVI Cloud did not have yet gets the
     next free number, with a note in its Activity.
   Pure functions only: no storage, no network, no page. */
var DviMerge = (function () {
  'use strict';
  var LISTS = ['jobs', 'clients', 'venues', 'technicians', 'roles', 'equipment', 'eventTypes'];
  var NOBASE = { noEarlierCopy: true };
  var TOMBSTONE_DAYS = 400;

  function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
  function arr(x) { return Array.isArray(x) ? x : []; }
  function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }
  // The same text for the same content, whatever the order of the fields.
  function canon(x) {
    if (Array.isArray(x)) return '[' + x.map(canon).join(',') + ']';
    if (isObj(x)) {
      var keys = Object.keys(x).filter(function (k) { return x[k] !== undefined && typeof x[k] !== 'function'; }).sort();
      return '{' + keys.map(function (k) { return JSON.stringify(k) + ':' + canon(x[k]); }).join(',') + '}';
    }
    if (x === undefined || typeof x === 'function' || (typeof x === 'number' && !isFinite(x))) return 'null';
    return JSON.stringify(x);
  }
  function same(a, b) { return a === b || canon(a) === canon(b); }
  function dataOnly(s) {
    var out = {};
    if (isObj(s)) Object.keys(s).forEach(function (k) { if (k !== 'meta' && k !== 'tombstones') out[k] = s[k]; });
    return out;
  }
  // Same records, leaving out the save stamps (meta) and the deletion notes (tombstones).
  function sameData(a, b) { return canon(dataOnly(a)) === canon(dataOnly(b)); }
  function stamp(x) { return isObj(x) ? (Number(x.updatedAt) || Number(x.createdAt) || 0) : 0; }
  function index(list) {
    var m = Object.create(null);
    arr(list).forEach(function (x) { if (isObj(x) && x.id != null && x.id !== '') m[x.id] = x; });
    return m;
  }
  function unionKeys(objs) {
    var seen = Object.create(null), out = [];
    objs.forEach(function (o) { if (isObj(o)) Object.keys(o).forEach(function (k) { if (!seen[k]) { seen[k] = 1; out.push(k); } }); });
    return out;
  }
  function isIdList(a) {
    if (!Array.isArray(a)) return false;
    var seen = Object.create(null);
    for (var i = 0; i < a.length; i++) {
      var x = a[i];
      if (!isObj(x) || (typeof x.id !== 'string' && typeof x.id !== 'number') || x.id === '' || seen[x.id]) return false;
      seen[x.id] = 1;
    }
    return true;
  }

  /* ---- deletions (tombstones): { jobs: { id: time }, clients: { … }, … } */
  function tombsOf(s) { return isObj(s) && isObj(s.tombstones) ? s.tombstones : {}; }
  function joinTombs(list, now) {
    var out = {}, oldest = now - TOMBSTONE_DAYS * 864e5;
    list.forEach(function (t) {
      Object.keys(t).forEach(function (kind) {
        if (!isObj(t[kind])) return;
        Object.keys(t[kind]).forEach(function (id) {
          var at = Number(t[kind][id]) || 0;
          if (!at || at < oldest) return;
          if (!out[kind]) out[kind] = {};
          if (!(out[kind][id] >= at)) out[kind][id] = at;
        });
      });
    });
    return out;
  }
  function tombAt(T, kind, id) { return (T && kind && T[kind] && Number(T[kind][id])) || 0; }
  function bury(T, kind, id, at) {
    if (!T || !kind) return;
    if (!T[kind]) T[kind] = {};
    if (!(T[kind][id] >= at)) T[kind][id] = at;
  }
  function unbury(T, kind, id) { if (T && kind && T[kind] && T[kind][id] != null) delete T[kind][id]; }
  // Deleted, and not changed since.
  function buried(T, kind, id, item) { var at = tombAt(T, kind, id); return at > 0 && at >= stamp(item); }
  function tidyTombs(T) { Object.keys(T).forEach(function (k) { if (!Object.keys(T[k]).length) delete T[k]; }); return T; }
  // Deletion notes, three ways like the records: a note DVI Cloud dropped since the earlier copy (another device
  // kept that record) is dropped here too, unless this device changed it.
  function mergeTombs3(b, l, r, now) {
    var out = {}, oldest = now - TOMBSTONE_DAYS * 864e5;
    unionKeys([b, l, r]).forEach(function (kind) {
      var B = isObj(b[kind]) ? b[kind] : {}, L = isObj(l[kind]) ? l[kind] : {}, R = isObj(r[kind]) ? r[kind] : {};
      unionKeys([B, L, R]).forEach(function (id) {
        var bv = Number(B[id]) || 0, lv = Number(L[id]) || 0, rv = Number(R[id]) || 0;
        var v = lv === rv ? lv : lv === bv ? rv : rv === bv ? lv : Math.max(lv, rv);
        if (v && v >= oldest) { if (!out[kind]) out[kind] = {}; out[kind][id] = v; }
      });
    });
    return out;
  }

  /* ---- one value, three ways: b = the earlier copy both sides started from (NOBASE if there is none),
     l = this device's, r = DVI Cloud's. preferLocal settles a true conflict (both changed it differently). */
  function merge3(b, l, r, preferLocal) {
    if (same(l, r)) return clone(l);
    if (b !== NOBASE) {
      if (same(l, b)) return clone(r);
      if (same(r, b)) return clone(l);
    }
    if (isObj(l) && isObj(r)) {
      var out = {};
      unionKeys([b === NOBASE ? null : b, l, r]).forEach(function (k) {
        var v = merge3(b === NOBASE ? NOBASE : (isObj(b) ? b[k] : undefined), l[k], r[k], preferLocal);
        if (v !== undefined) out[k] = v;
      });
      return out;
    }
    if (isIdList(l) && isIdList(r) && (b === NOBASE || b === undefined || isIdList(b))) {
      return mergeList(b === NOBASE || b === undefined ? null : b, l, r, preferLocal, null, null);
    }
    return clone(preferLocal ? l : r);
  }

  /* ---- lists of records with ids, record by record. kind and ctx are given for the main lists, whose
     deletions are remembered. */
  function mergeList(b, l, r, preferLocal, kind, ctx) {
    var hasBase = Array.isArray(b), B = index(b), L = index(l), R = index(r), out = [], ids = [];
    var T = ctx ? ctx.T : null, now = ctx ? ctx.now : 0, guard = !!(ctx && ctx.guard);
    arr(r).forEach(function (x) { if (isObj(x) && x.id != null) ids.push(x.id); });
    arr(l).forEach(function (x) { if (isObj(x) && x.id != null && !(x.id in R)) ids.push(x.id); });
    ids.forEach(function (id) {
      var bi = hasBase && (id in B) ? B[id] : null, li = (id in L) ? L[id] : null, ri = (id in R) ? R[id] : null, v;
      if (li && ri) v = bi ? mergeRecord(kind, bi, li, ri, preferLocal) : mergeNew(kind, li, ri);
      else if (li) {
        if (bi) {                                   // deleted on another device: gone, unless changed here meanwhile
          if (same(li, bi)) { bury(T, kind, id, now); return; }
          v = clone(li);
        } else {                                    // new on this device
          if (buried(T, kind, id, li)) return;
          v = clone(li);
        }
      } else {
        if (bi) {                                   // deleted on this device: gone, unless changed on another device meanwhile
          if (same(ri, bi) && !guard) { bury(T, kind, id, now); return; }
          v = clone(ri);
        } else {                                    // new on another device
          if (buried(T, kind, id, ri)) return;
          v = clone(ri);
        }
      }
      unbury(T, kind, id);
      out.push(v);
    });
    if (hasBase) arr(b).forEach(function (x) { if (isObj(x) && x.id != null && !(x.id in L) && !(x.id in R)) bury(T, kind, x.id, now); });
    return out;
  }
  // One record that both sides have, with the earlier copy they started from.
  function mergeRecord(kind, b, l, r, preferLocal) {
    if (same(l, r)) return clone(l);
    if (same(l, b)) return clone(r);
    if (same(r, b)) return clone(l);
    var ls = stamp(l), rs = stamp(r), pl = ls !== rs ? ls > rs : preferLocal, out = {};
    unionKeys([b, l, r]).forEach(function (k) {
      var v;
      if (kind === 'jobs' && k === 'history') v = mergeHistory(l[k], r[k]);
      else if (kind === 'jobs' && (k === 'equipment' || k === 'crew')) v = mergeRows(k, arr(b[k]), l[k], r[k], pl);
      else if (k === 'updatedAt') v = Math.max(Number(l[k]) || 0, Number(r[k]) || 0) || undefined;
      else if (k === 'updatedDeviceId' || k === 'updatedDeviceName') v = clone(pl ? l[k] : r[k]);
      else v = merge3(b[k], l[k], r[k], pl);
      if (v !== undefined) out[k] = v;
    });
    return out;
  }
  // The same record arrived from both sides without an earlier common copy: the newer copy wins
  // (DVI Cloud's when neither has a date); a job card keeps the Activity entries of both.
  function mergeNew(kind, l, r) {
    if (same(l, r)) return clone(l);
    var out = clone(stamp(l) > stamp(r) ? l : r);
    if (kind === 'jobs' && (Array.isArray(l.history) || Array.isArray(r.history))) out.history = mergeHistory(l.history, r.history);
    return out;
  }
  // Activity entries of both sides, each once, in time order.
  function mergeHistory(l, r) {
    var a = arr(l), c = arr(r);
    if (same(a, c)) return clone(a);
    var seen = Object.create(null), rows = [];
    c.concat(a).forEach(function (h, i) {
      var key = canon(h);
      if (seen[key]) return;
      seen[key] = 1; rows.push({ h: h, i: i });
    });
    rows.sort(function (x, y) { return ((Number(x.h && x.h.ts) || 0) - (Number(y.h && y.h.ts) || 0)) || (x.i - y.i); });
    return rows.map(function (x) { return clone(x.h); });
  }

  /* ---- equipment and crew lines of a job card, line by line. A line is known by its item (equipment) or by
     its person and role (crew); repeats are counted (#2, #3 …). */
  function rowKey(field, x) {
    if (!isObj(x)) return 'v:' + canon(x);
    if (field === 'equipment') return x.itemId ? 'i:' + x.itemId : 'n:' + String(x.name || '') + '|' + String(x.spec || '');
    return 't:' + String(x.techId || x.techName || x.name || '') + '|' + String(x.roleId || '');
  }
  function keyRows(field, rows) {
    var count = Object.create(null), keys = [], map = Object.create(null);
    arr(rows).forEach(function (x) {
      var k = rowKey(field, x);
      count[k] = (count[k] || 0) + 1;
      k += '#' + count[k];
      keys.push(k); map[k] = x;
    });
    return { keys: keys, map: map };
  }
  function mergeRows(field, b, l, r, preferLocal) {
    if (same(l, r)) return clone(arr(l));
    var hasBase = Array.isArray(b);
    if (hasBase && same(l, b)) return clone(arr(r));
    if (hasBase && same(r, b)) return clone(arr(l));
    var B = keyRows(field, hasBase ? b : []), L = keyRows(field, l), R = keyRows(field, r), order;
    var lSame = hasBase && B.keys.join('\n') === L.keys.join('\n'), rSame = hasBase && B.keys.join('\n') === R.keys.join('\n');
    if (rSame) order = L.keys;                      // only this side added, removed or moved lines
    else if (lSame) order = R.keys;                 // only the other side did
    else {                                          // both did: DVI Cloud's lines, minus this side's removals, plus its additions
      order = R.keys.filter(function (k) { return !((k in B.map) && !(k in L.map)); });
      L.keys.forEach(function (k) { if (!(k in R.map) && !(k in B.map)) order.push(k); });
    }
    return order.map(function (k) {
      var li = (k in L.map) ? L.map[k] : undefined, ri = (k in R.map) ? R.map[k] : undefined;
      if (li !== undefined && ri !== undefined) return merge3((k in B.map) ? B.map[k] : NOBASE, li, ri, preferLocal);
      return clone(li !== undefined ? li : ri);
    });
  }

  /* ---- a record saved from a form that was open while other devices changed it. base: the record when the form
     opened; form: the form's values; current: the record now. What the form left as it was keeps the current
     value, and what the form changed wins. A form shows "none", null and "" alike, so they count as the same.
     Job card equipment and crew lines are combined line by line. skip: keys taken from the form as they are. */
  function blank(v) { return v === undefined || v === null || v === ''; }
  function mergeForm(kind, base, form, current, skip) {
    var out = {};
    Object.keys(form || {}).forEach(function (k) {
      var f = form[k], b = isObj(base) ? base[k] : undefined, c = isObj(current) ? current[k] : undefined;
      if (skip && skip.indexOf(k) >= 0) out[k] = f;
      else if (blank(f) && blank(b)) out[k] = blank(c) ? f : clone(c);
      else if (kind === 'jobs' && (k === 'equipment' || k === 'crew')) out[k] = mergeRows(k, arr(b), f, c, true);
      else out[k] = merge3(b, f, c, true);
    });
    return out;
  }

  /* ---- whole records */
  // base: the copy this device last shared with DVI Cloud (null if it never has); local: this device's;
  // remote: DVI Cloud's. Returns { state, notes, guarded }.
  function mergeStates(base, local, remote, opts) {
    opts = opts || {};
    var now = Number(opts.now) || Date.now(), notes = [];
    if (!isObj(remote)) return { state: clone(local), notes: notes, guarded: false };
    if (!isObj(local)) return { state: clone(remote), notes: notes, guarded: false };
    var T = isObj(base) ? mergeTombs3(tombsOf(base), tombsOf(local), tombsOf(remote), now) : joinTombs([tombsOf(local), tombsOf(remote)], now);
    var ctx = { T: T, now: now, guard: false };
    var out = isObj(base) ? threeWay(base, local, remote, ctx, notes) : firstContact(local, remote, ctx, notes);
    renumber(out, remote, now, notes);
    out.tombstones = tidyTombs(ctx.T);
    return { state: out, notes: notes, guarded: ctx.guard };
  }
  function threeWay(b, l, r, ctx, notes) {
    var preferLocal = (Number(l.meta && l.meta.updatedAt) || 0) > (Number(r.meta && r.meta.updatedAt) || 0);
    // A copy that suddenly lacks many records (cleared or damaged browser data) does not delete them everywhere.
    var gone = 0, goneJobs = 0, all = 0, allJobs = 0;
    LISTS.forEach(function (k) {
      var B = index(b[k]), L = index(l[k]), R = index(r[k]);
      Object.keys(B).forEach(function (id) {
        all++; if (k === 'jobs') allJobs++;
        if (!(id in L) && (id in R) && same(R[id], B[id])) { gone++; if (k === 'jobs') goneJobs++; }
      });
    });
    if ((goneJobs >= 3 && goneJobs >= allJobs / 4) || (gone >= 10 && gone >= all / 4)) {
      ctx.guard = true;
      notes.push({ kind: 'kept', jobs: goneJobs, records: gone });
    }
    var out = {};
    unionKeys([b, l, r]).forEach(function (k) {
      if (k === 'meta' || k === 'tombstones') return;
      var v;
      if (LISTS.indexOf(k) >= 0) v = mergeList(arr(b[k]), arr(l[k]), arr(r[k]), preferLocal, k, ctx);
      else if (k === 'seq') v = Math.max(Number(b.seq) || 0, Number(l.seq) || 0, Number(r.seq) || 0) || undefined;
      else v = merge3(b[k], l[k], r[k], preferLocal);
      if (v !== undefined) out[k] = v;
    });
    out.meta = clone(isObj(l.meta) ? l.meta : r.meta) || {};
    return out;
  }
  // Records of the starter lists the app fills a new device with (c1, v3, r_admin …). Records added in the app get
  // ids like x1a2b3c….
  var STARTER = /^[a-z](\d{1,3}|_admin)$/;
  function nameKey(x) { return isObj(x) ? String(x.name || '').trim().toLowerCase().replace(/\s+/g, ' ') : ''; }
  // Points references (any value equal to an id in map) to other ids, in place. Ids and Activity are left alone.
  function remapIds(x, map) {
    if (Array.isArray(x)) {
      for (var i = 0; i < x.length; i++) {
        if (typeof x[i] === 'string' && map[x[i]]) x[i] = map[x[i]];
        else if (x[i] && typeof x[i] === 'object') remapIds(x[i], map);
      }
    } else if (isObj(x)) {
      Object.keys(x).forEach(function (k) {
        if (k === 'id' || k === 'history') return;
        var v = x[k];
        if (typeof v === 'string' && map[v]) x[k] = map[v];
        else if (v && typeof v === 'object') remapIds(v, map);
      });
    }
    return x;
  }
  // A device meeting DVI Cloud for the first time (or after its browser data was cleared): DVI Cloud's records,
  // plus this device's own job cards that DVI Cloud does not have (or has an older copy of), plus the clients,
  // venues, crew … it added. A client, venue, person, item … that DVI Cloud has under another id with the same name
  // is the same one: this device's job cards point to DVI Cloud's. Records of the starter list that no job card of
  // this device uses are left out (DVI Cloud's list may have dropped them on purpose).
  function firstContact(l, r, ctx, notes) {
    var out = clone(r), T = ctx.T, R = index(r.jobs), pos = Object.create(null), mine = [];
    out.jobs = arr(out.jobs);
    out.jobs.forEach(function (j, i) { if (isObj(j)) pos[j.id] = i; });
    arr(l.jobs).forEach(function (j) {
      if (!isObj(j) || j.id == null) return;
      if (j.id in R) {
        if (same(j, R[j.id])) return;
        var m = mergeNew('jobs', j, R[j.id]);
        out.jobs[pos[j.id]] = m;
        if (stamp(j) > stamp(R[j.id])) mine.push(m);
      } else if (!buried(T, 'jobs', j.id, j)) {
        var c = clone(j);
        out.jobs.push(c); mine.push(c);
      }
    });
    var remap = Object.create(null);
    LISTS.forEach(function (k) {
      if (k === 'jobs') return;
      var have = index(out[k]), byName = Object.create(null);
      arr(out[k]).forEach(function (x) { var n = nameKey(x); if (n && !(n in byName)) byName[n] = x.id; });
      arr(l[k]).forEach(function (x) {
        if (!isObj(x) || x.id == null || (x.id in have)) return;
        var n = nameKey(x);
        if (n && (n in byName)) remap[x.id] = byName[n];
      });
    });
    // A client, venue, person, item … DVI Cloud already has (same id, or same name) keeps DVI Cloud's details, and
    // gets what this device filled in where DVI Cloud's copy is blank (a phone number, a contact person …). So do the
    // company details.
    LISTS.forEach(function (k) {
      if (k === 'jobs') return;
      var have = index(out[k]);
      arr(l[k]).forEach(function (x) {
        if (!isObj(x) || x.id == null) return;
        fillBlanks((x.id in have) ? have[x.id] : (remap[x.id] ? have[remap[x.id]] : null), x);
      });
    });
    if (isObj(l.company)) { if (!isObj(out.company)) out.company = {}; fillBlanks(out.company, l.company); }
    mine.forEach(function (j) { remapIds(j, remap); });
    var wanted = Object.create(null);
    function want(x) {
      if (typeof x === 'string') wanted[x] = 1;
      else if (Array.isArray(x)) x.forEach(want);
      else if (isObj(x)) Object.keys(x).forEach(function (k) { if (k !== 'id' && k !== 'history') want(x[k]); });
    }
    mine.forEach(want);
    for (var pass = 0; pass < 3; pass++) {
      LISTS.forEach(function (k) {
        if (k === 'jobs') return;
        var have = index(out[k]);
        arr(l[k]).forEach(function (x) {
          if (!isObj(x) || x.id == null || (x.id in have) || remap[x.id] || buried(T, k, x.id, x)) return;
          if (!wanted[x.id] && (pass < 2 || STARTER.test(String(x.id)))) return;   // last pass: what this device added
          var c = remapIds(clone(x), remap);
          out[k] = arr(out[k]).concat([c]);
          have[x.id] = c; want(c);
        });
      });
    }
    Object.keys(l).forEach(function (k) { if (!(k in out) && k !== 'meta' && k !== 'tombstones') out[k] = clone(l[k]); });
    var seq = Math.max(Number(l.seq) || 0, Number(r.seq) || 0);
    if (seq) out.seq = seq;
    if (mine.length) notes.push({ kind: 'joined', jobs: mine.length });
    out.meta = clone(r.meta) || {};
    return out;
  }
  // Fields of from that are filled in where to is blank (texts and numbers only; the id and name are left alone).
  function fillBlanks(to, from) {
    if (!isObj(to) || !isObj(from) || to === from) return;
    Object.keys(from).forEach(function (f) {
      if (f !== 'id' && f !== 'name' && blank(to[f]) && !blank(from[f]) && typeof from[f] !== 'object') to[f] = from[f];
    });
  }
  // Two job cards with the same number: the one DVI Cloud already had (else the older) keeps it.
  function renumber(s, remote, now, notes) {
    var jobs = arr(s.jobs), inCloud = index(isObj(remote) ? remote.jobs : null), groups = Object.create(null), used = Object.create(null), top = 0;
    jobs.forEach(function (j) {
      if (!isObj(j)) return;
      var no = String(j.no || ''), m = no.match(/(\d+)$/);
      if (m) top = Math.max(top, Number(m[1]));
      if (!no) return;
      used[no] = 1;
      (groups[no] = groups[no] || []).push(j);
    });
    var seq = Math.max(Number(s.seq) || 1, top + 1);
    Object.keys(groups).forEach(function (no) {
      var list = groups[no];
      if (list.length < 2) return;
      list.sort(function (a, c) {
        return ((c.id in inCloud) - (a.id in inCloud)) || ((Number(a.createdAt) || 0) - (Number(c.createdAt) || 0)) || (String(a.id) < String(c.id) ? -1 : 1);
      });
      var keep = list[0], m = no.match(/^(.*?)(\d+)$/);
      list.slice(1).forEach(function (j) {
        var next;
        do { next = m ? m[1] + String(seq++).padStart(Math.max(3, m[2].length), '0') : no + '-' + (seq++); } while (used[next]);
        used[next] = 1;
        j.history = arr(j.history).concat([{ ts: now, text: 'Job number changed from ' + no + ' to ' + next + ': another device gave ' + no + ' to "' + String(keep.event || keep.no || '') + '" at the same time' }]);
        notes.push({ kind: 'renumbered', from: no, to: next, event: String(j.event || '') });
        j.no = next; j.updatedAt = now;
      });
    });
    s.seq = seq;
  }
  // "Make these the records everywhere" (importing a backup): this device's records exactly; what DVI Cloud has
  // and they do not is remembered as deleted, so no other device brings it back.
  function forceState(local, remote, now) {
    now = Number(now) || Date.now();
    var out = clone(local), T = joinTombs([tombsOf(local), tombsOf(remote)], now);
    LISTS.forEach(function (k) {
      var L = index(local && local[k]);
      if (isObj(remote)) arr(remote[k]).forEach(function (x) { if (isObj(x) && x.id != null && !(x.id in L)) bury(T, k, x.id, now); });
      arr(local && local[k]).forEach(function (x) { if (isObj(x) && x.id != null) unbury(T, k, x.id); });
    });
    out.tombstones = tidyTombs(T);
    return out;
  }

  return { version: 1, LISTS: LISTS, NOBASE: NOBASE, canon: canon, same: same, sameData: sameData, merge3: merge3, mergeRows: mergeRows, mergeForm: mergeForm, mergeStates: mergeStates, forceState: forceState };
}());
// <<< DVIMERGE

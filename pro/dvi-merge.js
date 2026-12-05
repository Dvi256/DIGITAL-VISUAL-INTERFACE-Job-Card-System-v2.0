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

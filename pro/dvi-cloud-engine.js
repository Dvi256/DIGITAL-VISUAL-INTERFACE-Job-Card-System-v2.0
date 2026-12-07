/* DVI Cloud sync engine (December 2026), shared by the Classic app (index.html) and the Pro look
   (pro/dvi-cloud-engine.js). The master copy is app-update/dvi-cloud-engine.js. It needs DviMerge.

   How a device syncs (protocol 2):
   1. It asks DVI Cloud for the records and their revision number.
   2. It combines DVI Cloud's records with its own (DviMerge). To tell what changed where, it uses the copy it
      last shared with DVI Cloud (the "base", kept in this browser next to the records).
   3. If the combined records differ from DVI Cloud's, it sends them with the revision they were combined with.
      DVI Cloud takes them only if no other device saved in between; otherwise this device combines again.
   Every 15 seconds (while the page is visible) a device asks only for the revision number, a few bytes, and
   syncs fully only when something changed here or in DVI Cloud. If the connection drops before DVI Cloud
   confirms a save, the next sync asks whether that save went in, so the device knows what it shared.
   Requests for the records carry sync=2. DVI Cloud does not hand its records to a copy of the app from before
   December 2026, because that copy would replace its own job cards with them.
   Since 7 December 2026 the page adds the company's access code to every request (see ACCESS CODE in the page). When
   DVI Cloud asks for it, the sync stops with "Access code needed" and nothing on this device changes. */
var DviCloudEngine = (function () {
  'use strict';
  var PROTOCOL = 2;
  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  function clone(x) { return x == null ? x : JSON.parse(JSON.stringify(x)); }
  function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }
  // Messages for what combining did, as [text, type].
  function describe(notes) {
    var out = [], renumbered = (notes || []).filter(function (n) { return n.kind === 'renumbered'; }).length;
    if (renumbered > 3) out.push([plural(renumbered, 'job card') + ' got new numbers, because another device had given the same numbers to other job cards. Each one\'s Activity shows its old number.', '']);
    (notes || []).forEach(function (n) {
      if (n.kind === 'renumbered') { if (renumbered <= 3) out.push(['Job card ' + n.from + (n.event ? ' ("' + n.event + '")' : '') + ' is now ' + n.to + ': another device gave ' + n.from + ' to a job card at the same time.', '']); }
      else if (n.kind === 'kept') out.push(['This device was missing ' + (n.jobs ? plural(n.jobs, 'job card') : plural(n.records, 'record')) + ' that DVI Cloud still has, so nothing was deleted. To remove many records at once, use Import Backup.', 'err']);
      else if (n.kind === 'joined') out.push([plural(n.jobs, 'job card') + ' from this device joined DVI Cloud.', '']);
    });
    return out;
  }

  /* h: what the page provides
     db                     storage entry of the records (dvi_jobcards_v1)
     endpoint()             the DVI Cloud web app link
     jsonp(action, extra, timeoutMs), post(payload)   talk to DVI Cloud
     getState()             this page's records
     refresh()              optional: take what another tab on this device saved
     adopt(next, info)      put combined records in place: save them on this device, unstamped and unsent; show them
     normalize(s)           make DVI Cloud's records ready to use, or throw if they cannot be read
     clientId(), deviceName(), uid(), appVersion
     status(kind, title, detail), note(text, type), synced(info)
     storage                optional, default localStorage */
  function create(h) {
    var BASE = h.db + '_cloudbase', FORCE = h.db + '_cloudforce', ASIDE = h.db + '_before_first_sync', RESTORE = h.db + '_before_restore';
    var PENDING = h.db + '_cloudpending';                              // a save sent but not yet confirmed
    var store = h.storage || window.localStorage, busy = false, again = null;
    function get(k) { try { return store.getItem(k); } catch (e) { return null; } }
    function put(k, v) { try { store.setItem(k, v); return true; } catch (e) { return false; } }
    function del(k) { try { store.removeItem(k); } catch (e) {} }
    function readBase() {
      try {
        var b = JSON.parse(get(BASE) || 'null');
        if (b && b.endpoint === h.endpoint() && typeof b.rev === 'number' && b.state && Array.isArray(b.state.jobs)) return b;
      } catch (e) {}
      return null;
    }
    function writeBase(rev, st) { if (!put(BASE, JSON.stringify({ rev: rev, endpoint: h.endpoint(), at: Date.now(), state: st }))) del(BASE); }
    function readPending() {
      try {
        var p = JSON.parse(get(PENDING) || 'null');
        if (p && p.saveId && p.endpoint === h.endpoint() && p.state && Array.isArray(p.state.jobs)) return p;
      } catch (e) {}
      return null;
    }
    function checkCloud(res) {
      if (res && res.needCode) {                                        // DVI Cloud asks for the company's access code
        var c = new Error(res.error || 'DVI Cloud asks for the access code. Job cards stay saved on this device.');
        c.needCode = true; throw c;
      }
      if (!res || res.ok === false) throw new Error((res && res.error) || 'DVI Cloud did not answer.');
      if (res.protocol !== PROTOCOL) {
        var e = new Error('DVI Cloud is running an older script, so nothing was sent. Job cards stay saved on this device.');
        e.oldCloud = true; throw e;
      }
    }
    function touch(s) {
      s.meta = Object.assign({}, s.meta, { updatedAt: Date.now(), appVersion: h.appVersion || '', updatedDeviceId: h.clientId(), updatedDeviceName: h.deviceName(), syncProtocol: PROTOCOL });
      return s;
    }
    // One sync at a time across this browser's tabs (Classic and Pro share the records).
    function locked(fn) {
      try { if (typeof navigator !== 'undefined' && navigator.locks && navigator.locks.request) return navigator.locks.request('dvi-cloud-sync ' + h.db, fn); } catch (e) {}
      return fn();
    }
    function tell(notes) { describe(notes).forEach(function (m) { h.note(m[0], m[1]); }); }

    // opts: quick (ask for the revision first), live (automatic: no error messages), force (make this device's
    // records the records everywhere, after Import Backup), restore (take DVI Cloud's records as they are).
    async function sync(opts) {
      opts = opts || {};
      if (busy) {
        var a = again || { live: true, quick: true };
        again = { force: !!(a.force || opts.force), restore: !!(a.restore || opts.restore), live: !!(a.live && opts.live), quick: !!(a.quick && opts.quick) };
        return { ok: true, queued: true };
      }
      busy = true;
      try {
        return await locked(function () { return opts.restore ? restore() : run(opts); });
      } catch (e) {
        var offline = typeof navigator !== 'undefined' && navigator.onLine === false;
        h.status('err', e && e.needCode ? 'Access code needed' : e && e.oldCloud ? 'DVI Cloud needs updating' : (offline ? 'Offline' : 'DVI Cloud error'), (e && e.message) || 'Unable to sync');
        if (!opts.live && !(e && e.needCode)) h.note((e && e.message) || 'DVI Cloud sync failed', 'err');   // the page asks for the code itself
        return { ok: false, error: e };
      } finally {
        busy = false;
        if (again) { var o = again; again = null; setTimeout(function () { sync(o); }, 150); }
      }
    }
    async function run(opts) {
      if (h.refresh) h.refresh();
      if (opts.quick && !opts.force && !get(FORCE) && !get(PENDING)) {
        var b0 = readBase();
        if (b0 && DviMerge.sameData(h.getState(), b0.state)) {           // nothing new here: has DVI Cloud changed?
          var q = await h.jsonp('rev', {}, 12000);
          checkCloud(q);
          if (Number(q.rev) === b0.rev) { h.synced({ rev: b0.rev, same: true }); return { ok: true, same: true, rev: b0.rev }; }
        }
      }
      h.status('busy', 'Syncing…', 'Combining this device\'s records with DVI Cloud.');
      for (var attempt = 1; attempt <= 5; attempt++) {
        var pending = readPending();
        var res = await h.jsonp('load', pending ? { sync: PROTOCOL, saveId: pending.saveId } : { sync: PROTOCOL }, 30000);
        checkCloud(res);
        if (pending) {                                                  // the answer to the last save was lost: did it go in?
          if (Number(res.savedRev) > 0) writeBase(Number(res.savedRev), pending.state);
          del(PENDING);
        }
        if (h.refresh) h.refresh();
        var forced = !!(opts.force || get(FORCE)), rev = Number(res.rev) || 0, remote = null;
        if (res.state && Array.isArray(res.state.jobs)) remote = h.normalize(clone(res.state));
        var base = readBase(), local = clone(h.getState()), merged, notes = [], how;
        if (forced) { merged = DviMerge.forceState(local, remote, Date.now()); how = 'force'; }
        else if (!remote) { merged = local; how = 'first'; }
        else {
          if (!base) put(ASIDE, JSON.stringify(local));                // the device's own copy, kept aside once
          var m = DviMerge.mergeStates(base ? base.state : null, local, remote, { now: Date.now() });
          merged = m.state; notes = m.notes; how = base ? 'merge' : 'join';
        }
        var cur = h.getState();
        if (!DviMerge.sameData(merged, cur) || !DviMerge.same(merged.tombstones || {}, cur.tombstones || {})) h.adopt(clone(merged), { how: how, live: !!opts.live });
        tell(notes);
        if (remote && !forced) writeBase(rev, remote);                // DVI Cloud's records are now part of this device's
        if (remote && !forced && DviMerge.sameData(merged, remote)) { h.synced({ rev: rev, how: how }); return { ok: true, rev: rev, how: how }; }
        var payload = touch(clone(merged)), saveId = h.uid();
        h.status('busy', 'Syncing…', 'Sending this device\'s changes to DVI Cloud.');
        put(PENDING, JSON.stringify({ saveId: saveId, endpoint: h.endpoint(), state: payload }));
        await h.post({ action: 'save', protocol: PROTOCOL, baseRev: rev, force: forced, saveId: saveId, client: h.clientId(), clientName: h.deviceName(), savedAt: Date.now(), state: payload });
        var c = null;
        for (var k = 0; k < 4; k++) {                                   // did it go in?
          await wait(k ? 1200 : 300);
          c = await h.jsonp('rev', { saveId: saveId }, 12000);
          checkCloud(c);
          if (c.savedRev || Number(c.rev) !== rev) break;
        }
        if (c && c.savedRev) {
          writeBase(Number(c.savedRev), payload);
          del(PENDING);
          if (forced) del(FORCE);
          h.synced({ rev: Number(c.savedRev), sent: true, how: how });
          return { ok: true, sent: true, rev: Number(c.savedRev), how: how };
        }
        await wait(200 + Math.random() * 800);                          // another device saved first: combine again
      }
      throw new Error('DVI Cloud was busy. This device\'s changes are kept here and will be sent shortly.');
    }
    async function restore() {
      h.status('busy', 'Syncing…', 'Getting DVI Cloud\'s records.');
      var res = await h.jsonp('load', { sync: PROTOCOL }, 30000);
      checkCloud(res);
      var rev = Number(res.rev) || 0;
      if (!res.state || !Array.isArray(res.state.jobs)) { h.synced({ rev: rev, empty: true }); return { ok: true, empty: true }; }
      var remote = h.normalize(clone(res.state));
      put(RESTORE, JSON.stringify(h.getState()));                     // this device's copy, kept aside
      h.adopt(clone(remote), { how: 'restore' });
      writeBase(rev, remote); del(FORCE); del(PENDING);
      h.synced({ rev: rev, how: 'restore' });
      return { ok: true, restored: true, jobs: remote.jobs.length };
    }
    return {
      sync: sync,
      markForce: function () { put(FORCE, String(Date.now())); },        // after Import Backup
      forget: function () { del(BASE); del(FORCE); del(PENDING); },       // after Clear All Data
      hasBase: function () { return !!readBase(); },
      busy: function () { return busy; }
    };
  }
  return { PROTOCOL: PROTOCOL, create: create, describe: describe };
}());

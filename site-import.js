/* =========================================================
   FLO Studio - site-import.js
   Administrator: add or update studio data from CSV files, and
   download the current data in the same format.

   A file is first checked against a copy of the data and shown
   as a preview. Nothing is saved until the administrator
   confirms, every row must be valid, and nothing is deleted.
   An empty cell keeps the value that is already there.
   ========================================================= */
(function () {
  'use strict';

  var FLO = (window.FLO = window.FLO || {});
  var esc = function (v) { return FLO.esc(v); };
  var MAX_BYTES = 1024 * 1024, MAX_ROWS = 1000;
  var DAYS = ['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  var LISTS = ['rooms', 'tracks', 'instructors', 'classes', 'classSlots', 'programs', 'programSlots'];

  function real() {
    return { rooms: rooms, tracks: tracks, instructors: instructors, classes: classes,
             classSlots: classSlots, programs: programs, programSlots: programSlots };
  }
  function copyAll() {
    var r = real(), out = {};
    LISTS.forEach(function (k) { out[k] = r[k].map(function (o) { return Object.assign({}, o); }); });
    return out;
  }
  function low(v) { return String(v == null ? '' : v).trim().toLowerCase(); }
  function byId(list, id) { return list.filter(function (o) { return o.id === id; })[0] || null; }

  /* ── CSV ────────────────────────────────────────────── */
  function delimiter(text) {
    var n = { ',': 0, ';': 0, '\t': 0 }, q = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (c === '"') q = !q;
      else if (!q && c === '\n') break;
      else if (!q && n[c] !== undefined) n[c]++;
    }
    if (n['\t'] > n[','] && n['\t'] > n[';']) return '\t';
    return n[';'] > n[','] ? ';' : ',';
  }

  // Returns [{ line, cells }], leaving out empty rows.
  function parseCSV(text) {
    text = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
    var d = delimiter(text), out = [], row = [], cell = '', q = false, line = 1, start = 1;
    function endRow() {
      row.push(cell); cell = '';
      if (row.some(function (c) { return c.trim() !== ''; })) out.push({ line: start, cells: row });
      row = [];
    }
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (c === '\n') line++;
      if (q) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') q = false;
        else cell += c;
      } else if (c === '"' && cell === '') q = true;
      else if (c === d) { row.push(cell); cell = ''; }
      else if (c === '\n') { endRow(); start = line; }
      else cell += c;
    }
    if (q) throw new Error('A quotation mark is opened but never closed, starting near line ' + start + '.');
    endRow();
    return out;
  }

  // A cell that a spreadsheet could run as a formula gets a leading
  // apostrophe, which is taken off again when the file is imported.
  function toCell(v) {
    v = String(v == null ? '' : v);
    if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;
    return /[",;\t\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }
  function fromCell(v) { return String(v == null ? '' : v).trim().replace(/^'(?=[=+\-@])/, ''); }

  function download(name, rows) {
    var text = '﻿' + rows.map(function (r) { return r.map(toCell).join(','); }).join('\r\n') + '\r\n';
    var url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  /* ── Cell readers: return the value or throw a message ─ */
  function text(max) {
    return function (v) {
      if (/[<>"]/.test(v)) throw new Error('may not contain the characters < > or "');
      if (v.length > max) throw new Error('is longer than ' + max + ' characters');
      return v;
    };
  }
  function whole(min, max) {
    return function (v) {
      var n = v.replace(/^MVR\s*/i, '').replace(/,(?=\d{3}(\D|$))/g, '').replace(/\.0+$/, '');
      if (!/^\d+$/.test(n) || +n < min || +n > max) throw new Error('must be a whole number from ' + min + ' to ' + max);
      return +n;
    };
  }
  function yesNo(v) {
    if (/^(yes|y|true|1)$/i.test(v)) return true;
    if (/^(no|n|false|0)$/i.test(v)) return false;
    throw new Error('must be Yes or No');
  }
  function choice(map) {
    return function (v) {
      var k = low(v).replace(/[^a-z]/g, '');
      if (!Object.prototype.hasOwnProperty.call(map, k)) {
        throw new Error('must be one of: ' + Object.keys(map).map(function (x) { return map[x]; }).join(', '));
      }
      return map[k];
    };
  }
  function day(v) {
    if (!/^(sat(urday)?|sun(day)?|mon(day)?|tue(s|sday)?|wed(nesday)?|thu(r|rs|rsday)?|fri(day)?)$/.test(low(v))) {
      throw new Error('must be a day, such as Mon');
    }
    return DAYS.filter(function (x) { return low(v).slice(0, 3) === x.toLowerCase(); })[0];
  }
  function days(v) {
    var list = v.split(/[;,|\/]+/).map(function (x) { return x.trim(); }).filter(Boolean).map(day);
    return DAYS.filter(function (d) { return list.indexOf(d) > -1; });
  }
  function time(v) {
    var m = /^(\d{1,2}):(\d{2})(?::00)?\s*(?:([ap])\.?m\.?)?$/i.exec(v);
    var h = m ? +m[1] : 99;
    if (m && m[3]) h = h < 1 || h > 12 ? 99 : h % 12 + (low(m[3]) === 'p' ? 12 : 0);
    if (!m || h > 23 || +m[2] > 59) throw new Error('must be a time, such as 07:00 or 6:30 PM');
    return ('0' + h).slice(-2) + ':' + m[2];
  }
  var MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  function date(v) {
    var m, y, mo, d;
    if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
    else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
    else if ((m = /^(\d{1,2})[- ]([a-z]{3})[a-z]*[- ](\d{4})$/i.exec(v))) { d = +m[1]; mo = MONTHS.indexOf(low(m[2])) + 1; y = +m[3]; }
    var t = m ? new Date(Date.UTC(y, mo - 1, d)) : null;
    if (!t || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d || y < 1900 || t > new Date()) {
      throw new Error('must be a past date written as 1990-05-15 or 15/05/1990 (day first)');
    }
    return y + '-' + ('0' + mo).slice(-2) + '-' + ('0' + d).slice(-2);
  }

  // Finds one record by ID or by name; two records with one name need the ID.
  function lookup(listName, what) {
    return function (v, W) {
      var hits = W[listName].filter(function (o) { return low(o.name) === low(v); });
      if (hits.length === 1) return hits[0];
      var exact = byId(W[listName], v);
      if (exact) return exact;
      throw new Error(hits.length ? '"' + v + '" matches ' + hits.length + ' records: use the ID instead'
        : '"' + v + '" is not an existing ' + what);
    };
  }
  function idOf(find) { return function (v, W) { return find(v, W).id; }; }
  var findClass = lookup('classes', 'class'), findProgram = lookup('programs', 'program'),
      findInstr = lookup('instructors', 'instructor'), findRoom = lookup('rooms', 'room'),
      findTrack = lookup('tracks', 'track');
  function trackLabel(v, W) {
    // Labels are saved without spaces ("Sat set" becomes "satset"), so compare them that way.
    var key = low(v).replace(/\s+/g, '');
    var t = W.tracks.filter(function (x) { return low(x.label).replace(/\s+/g, '') === key; })[0];
    return (t || findTrack(v, W)).label;
  }
  function refName(listName, id) {
    var list = real()[listName], o = byId(list, id);
    if (!o) return '';
    var same = list.filter(function (x) { return low(x.name) === low(o.name); });
    return same.length > 1 ? o.id : o.name;
  }

  /* ── Clashes ────────────────────────────────────────── */
  function mins(t) { return +t.slice(0, 2) * 60 + +t.slice(3); }
  function clash(slot, W) {
    var cls = byId(W.classes, slot.classId);
    var a = mins(slot.time), b = a + (cls.durationMin || 50), found = '';
    W.classSlots.concat(W.programSlots).some(function (o) {
      if (o === slot || o.active === false || o.day !== slot.day) return false;
      var oc = byId(W.classes, o.classId), op = o.programId ? byId(W.programs, o.programId) : null;
      if (!oc || oc.active === false || (o.programId && (!op || op.active === false))) return false;
      var s = mins(o.time);
      if (!(a < s + (oc.durationMin || 50) && s < b)) return false;
      var where = oc.name + ' on ' + o.day + ' at ' + FLO.studio.fmt12(o.time);
      var i = slot.instructorId && o.instructorId === slot.instructorId ? byId(W.instructors, slot.instructorId) : null;
      if (i) found = i.name + ' already teaches ' + where;
      else if (cls.room && oc.room === cls.room) found = cls.room + ' is already used by ' + where;
      return !!found;
    });
    return found;
  }
  // strict: a clash is an error (class times) rather than a note (program sessions).
  function slotChecks(o, W, isNew, changed, strict) {
    var notes = [];
    if (o.active === false) return notes;
    var newInstr = isNew || changed.indexOf('instructorId') > -1;
    if (newInstr && o.instructorId) {
      var i = byId(W.instructors, o.instructorId);
      if (i && i.status === 'inactive') throw new Error(i.name + ' is inactive');
      if (i && i.status === 'on-leave') notes.push(i.name + ' is on leave');
    }
    if (newInstr || changed.indexOf('active') > -1) {
      var c = clash(o, W);
      if (c && strict) throw new Error(c);
      if (c) notes.push(c);
    }
    return notes;
  }

  /* ── What can be imported ───────────────────────────────
     h heading, k field, read cell reader, show value for a download,
     need required for a new record, def value when a field is not set. */
  var ID = { h: 'ID', k: 'id', read: function (v) { return v; }, show: function (o) { return o.id; },
             help: 'Leave empty for new records. Keep it when editing a download.' };
  function col(h, k, read, help, more) {
    return Object.assign({ h: h, k: k, read: read, help: help || '',
      show: function (o) { return o[k] == null ? '' : o[k]; } }, more || {});
  }
  function bool(h, k, def) {
    return col(h, k, yesNo, 'Yes or No', { def: def,
      show: function (o) { return (o[k] === undefined ? def : o[k]) ? 'Yes' : 'No'; } });
  }
  function ref(h, k, find, listName, help, need) {
    return col(h, k, idOf(find), help, { need: need, show: function (o) { return refName(listName, o[k]); } });
  }
  function named(listName) {
    return function (v, W) {
      if (v.id) {
        var hit = byId(W[listName], v.id);
        if (!hit) throw new Error('ID "' + v.id + '" does not exist. Leave ID empty for a new record');
        return hit;
      }
      var same = W[listName].filter(function (o) { return low(o.name) === low(v.name); });
      if (same.length > 1) throw new Error('Several records have this name: fill in the ID');
      return same[0] || null;
    };
  }
  function finder(listName, keys) {
    return function (v, W) {
      return W[listName].filter(function (o) {
        return keys.every(function (k) { return low(o[k]) === low(v[k]); });
      })[0] || null;
    };
  }
  function slotId(o) { return (o.programId ? o.programId + '-' : '') + o.classId + '-' + o.day + '-' + o.time.replace(':', ''); }
  function newSlot() { return { instructorId: '', active: true, full: false }; }
  function plain() { return {}; }
  var AT = [col('Day', 'day', day, 'Such as Mon', { need: true }),
            col('Time', 'time', time, '07:00 or 6:30 PM', { need: true }),
            ref('Instructor', 'instructorId', findInstr, 'instructors', 'An existing instructor')];
  var FLAGS = [bool('Full', 'full', false), bool('Running', 'active', true)];

  var TYPES = [
    { key: 'rooms', label: 'Rooms', list: 'rooms', idBase: 'room',
      cols: [col('Name', 'name', text(60), '', { need: true })],
      find: finder('rooms', ['name']), make: plain },

    { key: 'tracks', label: 'Tracks', list: 'tracks', idBase: 'track',
      cols: [
        col('Label', 'label', function (v) { return text(40)(v.toLowerCase().replace(/\s+/g, '')); }, 'Short code, such as satmon', { need: true }),
        col('Name', 'name', text(60), 'Such as Sat & Mon', { need: true }),
        col('Days', 'days', days, 'Separated by ; such as Sat; Mon', { need: true, show: function (o) { return (o.days || []).join('; '); } })
      ],
      find: finder('tracks', ['label']), make: plain },

    { key: 'instructors', label: 'Instructors', list: 'instructors', idBase: 'instructor', isPrivate: true, uniqueName: true,
      cols: [ID,
        col('Name', 'name', text(80), '', { need: true }),
        col('Nickname', 'nickname', text(80), 'Used on the public site'),
        col('Phone', 'phone', text(40)),
        col('Date of birth', 'dob', date, '1990-05-15 or 15/05/1990 (day first)'),
        col('Status', 'status', choice({ active: 'active', onleave: 'on-leave', inactive: 'inactive' }), 'active, on-leave or inactive', { def: 'active' }),
        col('Qualifications', 'qualifications', text(1000)),
        col('Experience', 'experience', text(1000)),
        col('Bio', 'bio', text(1000), 'Shown to the public')
      ],
      find: named('instructors'),
      make: function (v) {
        return { nickname: v.name, status: 'active', phone: '', dob: '', qualifications: '', experience: '', bio: '', profileId: null };
      } },

    { key: 'classes', label: 'Classes', list: 'classes', idBase: 'class', uniqueName: true,
      cols: [ID,
        col('Name', 'name', text(60), '', { need: true }),
        col('Audience', 'audience', choice({ adult: 'adult', kids: 'kids' }), 'adult or kids', { need: true }),
        col('Type', 'type', text(80), 'Such as Vinyasa Yoga', { need: true }),
        col('Room', 'room', function (v, W) { return findRoom(v, W).name; }, 'An existing room'),
        col('Duration', 'durationMin', whole(5, 600), 'Minutes', { need: true }),
        col('Max size', 'maxSize', whole(1, 500), 'Number of students'),
        col('Price', 'priceMvr', whole(0, 100000), 'MVR per month'),
        col('Color', 'colorKey', choice({ teal: 'teal', tangerine: 'tangerine', pink: 'pink', lavender: 'lavender', skyblue: 'skyblue' }),
          'teal, tangerine, pink, lavender or skyblue'),
        bool('Fixed roster', 'fixed', false), bool('Show on website', 'showOnWebsite', true), bool('Active', 'active', true)
      ],
      find: named('classes'),
      make: function () {
        return { colorKey: 'teal', fixed: false, maxSize: null, priceMvr: null, room: '', active: true, showOnWebsite: true };
      } },

    { key: 'times', label: 'Class times', list: 'classSlots', idBase: 'time', slot: true,
      cols: [ref('Class', 'classId', findClass, 'classes', 'An existing class', true)].concat(AT, FLAGS),
      find: finder('classSlots', ['classId', 'day', 'time']), make: newSlot,
      check: function (o, W, isNew, changed) { return slotChecks(o, W, isNew, changed, true); } },

    { key: 'programs', label: 'Programs', list: 'programs', idBase: 'program', needsPrograms: true, uniqueName: true,
      cols: [ID,
        col('Name', 'name', text(60), '', { need: true }),
        col('Price', 'priceRf', whole(1, 1000000), 'MVR per billing period', { need: true }),
        col('Billing', 'billingPeriod', choice({ month: 'month', term: 'term', year: 'year' }), 'month, term or year'),
        col('Classes', 'classIds', function (v, W) {
          var ids = v.split(/[;|]+/).map(function (x) { return x.trim(); }).filter(Boolean).map(function (x) { return findClass(x, W).id; });
          ids = ids.filter(function (id, i) { return ids.indexOf(id) === i; });
          if (!ids.length || ids.length > 20) throw new Error('must list 1 to 20 classes');
          return ids;
        }, 'Existing classes, separated by ;', { need: true,
          show: function (o) { return (o.classIds || []).map(function (id) { return refName('classes', id); }).join('; '); } }),
        col('Description', 'description', text(500)),
        bool('Show on website', 'showOnWebsite', true), bool('Active', 'active', true)
      ],
      find: named('programs'),
      make: function () { return { billingPeriod: 'month', description: '', active: true, showOnWebsite: true }; },
      check: function (o, W) {
        var lost = W.programSlots.some(function (s) {
          return s.programId === o.id && s.active !== false && o.classIds.indexOf(s.classId) < 0;
        });
        return lost ? ['Some existing sessions are for a class that is no longer in this program'] : [];
      } },

    { key: 'sessions', label: 'Program sessions', list: 'programSlots', idBase: 'session', slot: true, needsPrograms: true,
      cols: [ref('Program', 'programId', findProgram, 'programs', 'An existing program', true),
             ref('Class', 'classId', findClass, 'classes', 'A class in that program', true)].concat(AT,
            [col('Track', 'trackLabel', trackLabel, 'The label of an existing track')], FLAGS),
      find: finder('programSlots', ['programId', 'classId', 'day', 'time']), make: newSlot,
      check: function (o, W, isNew, changed) {
        if (isNew && byId(W.programs, o.programId).classIds.indexOf(o.classId) < 0) throw new Error('That class is not part of this program');
        return slotChecks(o, W, isNew, changed, false);
      } }
  ];

  /* ── Checking a file against a copy of the data ─────── */
  function norm(h) { return low(h).replace(/[^a-z0-9]/g, ''); }
  function same(a, b) { return JSON.stringify(a == null ? '' : a) === JSON.stringify(b == null ? '' : b); }

  function headings(T, cells) {
    var used = {};
    var map = cells.map(function (h) {
      if (!norm(h)) return null;
      var c = T.cols.filter(function (x) { return norm(x.h) === norm(h); })[0];
      if (!c) {
        throw new Error('The column "' + h.trim() + '" is not part of ' + T.label +
          '. Check that the right tab is open, or start from the template.');
      }
      if (used[c.k]) throw new Error('The column "' + c.h + '" appears twice.');
      used[c.k] = true;
      return c;
    });
    var missing = T.cols.filter(function (c) { return c.need && !used[c.k] && !used.id; });
    if (missing.length) throw new Error('Missing column: ' + missing.map(function (c) { return c.h; }).join(', ') + '.');
    return map;
  }

  function plan(T, rows) {
    if (!rows.length) throw new Error('The file is empty.');
    if (rows.length - 1 > MAX_ROWS) throw new Error('The file has more than ' + MAX_ROWS + ' rows. Please split it.');
    var map = headings(T, rows[0].cells);
    if (rows.length < 2) throw new Error('The file has headings but no rows.');

    var W = copyAll(), seen = [];
    return rows.slice(1).map(function (r) {
      var item = { line: r.line, name: '', status: 'error', notes: [], changes: [] };
      var vals = {}, label = [];
      r.cells.forEach(function (raw, i) {
        var v = fromCell(raw), c = map[i];
        if (!v) return;
        if (!c) { item.notes.push('There is a value in a column with no heading: ' + v); return; }
        if (T.slot ? c.need : c.k === 'name') label.push(v);
        try { vals[c.k] = c.read(v, W); } catch (e) { item.notes.push(c.h + ' ' + e.message); }
      });
      item.name = label.join(' · ');
      if (item.notes.length) return item;
      try { planRow(T, W, seen, vals, item); }
      catch (e) { item.notes.push(e.message); item.status = 'error'; }
      return item;
    });
  }

  function planRow(T, W, seen, vals, item) {
    if (!vals.id) {
      var gaps = T.cols.filter(function (c) { return c.need && vals[c.k] === undefined; });
      var keyGap = T.slot ? gaps.length : gaps.some(function (c) { return c.k === 'name' && T.key !== 'tracks' || c.k === 'label'; });
      if (keyGap) throw new Error('Missing: ' + gaps.map(function (c) { return c.h; }).join(', '));
    }
    var target = T.find(vals, W);
    if (target && seen.indexOf(target) > -1) throw new Error('This record is already in an earlier row');
    if (target) {
      item.name = item.name || target.name || '';
      item.id = target.id;
      item.vals = {};
      T.cols.forEach(function (c) {
        if (c.k === 'id' || c.k === 'label' || vals[c.k] === undefined) return;
        var old = target[c.k] === undefined ? c.def : target[c.k];
        // A record found by its name keeps that name, whatever its capitals.
        if (c.k === 'name' && T.key !== 'tracks' && !vals.id) return;
        if (same(old, vals[c.k])) return;
        item.vals[c.k] = vals[c.k];
        item.changes.push(c.h);
      });
      Object.assign(target, item.vals);
      if (T.uniqueName && item.vals.name && W[T.list].some(function (o) { return o !== target && low(o.name) === low(target.name); })) {
        throw new Error('Another record already has this name');
      }
    } else {
      if (gaps.length) throw new Error('Missing: ' + gaps.map(function (c) { return c.h; }).join(', '));
      target = Object.assign(T.make(vals), vals);
      target.id = FLO.studio.newId(W[T.list], T.slot ? slotId(target) : (target.label || target.name), T.idBase);
      W[T.list].push(target);
      item.obj = target;
    }
    seen.push(target);
    if (T.check && (item.obj || item.changes.length)) item.notes = T.check(target, W, !!item.obj, Object.keys(item.vals || {}));
    item.status = item.obj ? 'new' : (item.changes.length ? 'update' : 'same');
  }

  /* ── Saving ─────────────────────────────────────────── */
  function redraw() { document.dispatchEvent(new CustomEvent('flo:studio')); }

  async function save(T, list0) {
    var first = await FLO.studio.syncNow();              // nothing else may be waiting
    if (!first || !first.ok) return { ok: false, error: 'Earlier changes could not be saved, so the import was not started.' };
    var list = real()[T.list];
    var before = copyAll()[T.list];
    list0.forEach(function (it) {
      if (it.status === 'new') list.push(Object.assign({}, it.obj));
      if (it.status === 'update') Object.assign(byId(list, it.id), it.vals);
    });
    var r = await FLO.studio.syncNow();
    if (r && r.ok) { redraw(); return { ok: true }; }
    // Put the data back, and send that too in case part of the import arrived.
    list.length = 0;
    before.forEach(function (o) { list.push(o); });
    var undo = await FLO.studio.syncNow();
    redraw();
    return { ok: false, error: ((r && r.error) || 'The import could not be saved.') + (undo && undo.ok
      ? ' The import was undone.' : ' Part of it may have been saved. Reload the page and check before trying again.') };
  }

  /* ── Screen ─────────────────────────────────────────── */
  var root = null, type = TYPES[0], rows = null, items = null, busy = false, pick = 0;

  function say(msg, kind) {
    var el = root.querySelector('#impStatus');
    el.textContent = msg || '';
    el.className = 'wsite-status' + (kind ? ' wsite-status--' + kind : '');
  }

  function render() {
    root.innerHTML =
      '<div class="portal-view-header"><h2>Import</h2>' +
        '<p class="portal-view-sub">Add or update many records at once with a CSV file from Excel or Google Sheets.</p></div>' +
      '<div class="admin-section-toolbar"><div class="admin-audience-tabs wsite-tabs">' +
        TYPES.map(function (t) {
          return '<button type="button" class="admin-audience-tab' + (t === type ? ' active' : '') + '" data-imp="' + t.key + '">' + esc(t.label) + '</button>';
        }).join('') + '</div></div>' +
      '<div class="portal-section wsite-card">' +
        '<p class="portal-section-desc">Import in the order of the tabs: what a file mentions must already exist. Nothing is deleted, and an empty cell keeps the current value.</p>' +
        '<div class="imp-buttons">' +
          '<button type="button" class="wsite-small" id="impTemplate">Download empty template</button>' +
          '<button type="button" class="wsite-small" id="impExport">Download current ' + esc(type.label.toLowerCase()) + '</button>' +
        '</div>' +
        (type.isPrivate ? '<p class="imp-note">This download contains phone numbers and dates of birth. Keep it somewhere safe.</p>' : '') +
        '<details class="imp-help"><summary>Columns</summary><ul>' + type.cols.map(function (c) {
          return '<li><strong>' + esc(c.h) + '</strong>' + (c.need ? ' (required)' : '') + (c.help ? ': ' + esc(c.help) : '') + '</li>';
        }).join('') + '</ul></details>' +
        '<label class="imp-file">Choose a CSV file <input type="file" id="impFile" accept=".csv,text/csv"></label>' +
        '<p class="wsite-status" id="impStatus" role="status"></p>' +
        '<div id="impPreview"></div>' +
      '</div>';
  }

  function count(s) { return items.filter(function (i) { return i.status === s; }).length; }
  var LABEL = { 'new': 'New', update: 'Update', same: 'No change', error: 'Error' };

  function details(i) {
    var info = [];
    if (i.status === 'update') {
      info.push('Changes: ' + type.cols.filter(function (c) { return i.vals[c.k] !== undefined; }).map(function (c) {
        return c.h + ' → ' + c.show(i.vals);
      }).join(', '));
    }
    if (i.notes.length) info.push((i.status === 'error' ? '' : 'Please note: ') + i.notes.join('. '));
    return info.join('. ');
  }

  function renderPreview() {
    var box = root.querySelector('#impPreview');
    if (!items) { box.innerHTML = ''; return; }
    var todo = count('new') + count('update'), bad = count('error');
    box.innerHTML =
      '<p class="imp-summary">' + count('new') + ' new · ' + count('update') + ' to update · ' + count('same') + ' unchanged · ' + bad + ' with errors</p>' +
      '<div class="imp-scroll"><table class="imp-table"><thead><tr><th>Line</th><th>Record</th><th>Result</th><th>Details</th></tr></thead><tbody>' +
      items.map(function (i) {
        return '<tr class="imp-' + i.status + '"><td>' + i.line + '</td><td>' + esc(i.name) + '</td><td>' + LABEL[i.status] + '</td><td>' + esc(details(i)) + '</td></tr>';
      }).join('') + '</tbody></table></div>' +
      '<div class="imp-buttons">' +
        '<button type="button" class="btn-admin-primary" id="impGo"' + (bad || !todo ? ' disabled' : '') + '>Import ' + todo + ' record' + (todo === 1 ? '' : 's') + '</button>' +
        '<button type="button" class="wsite-small" id="impCancel">Cancel</button></div>' +
      (bad ? '<p class="imp-note">Fix the rows with errors in your file, then choose it again. Nothing has been saved.</p>' : '');
  }

  function reset() {
    rows = items = null;
    pick++;                                   // a file still being read is ignored
    render();
  }

  function ready() {
    if (!FLO.studio || !FLO.studio.canWrite) { say('Studio data is still loading or is not connected. Please try again in a moment.', 'err'); return false; }
    if (type.needsPrograms && !FLO.studio.progLive) { say('Programs are not stored yet, so they cannot be imported.', 'err'); return false; }
    return true;
  }

  async function readFile(file) {
    var mine = ++pick;
    items = rows = null;
    renderPreview();
    say('');
    if (!file || !ready()) return;
    if (file.size > MAX_BYTES) { say('That file is larger than 1 MB. Please split it.', 'err'); return; }
    try {
      var buf = await file.arrayBuffer();
      if (mine !== pick) return;
      var b = new Uint8Array(buf), t;
      if (b[0] === 0x50 && b[1] === 0x4B) throw new Error('That is an Excel workbook. In Excel choose Save As, then CSV UTF-8.');
      try { t = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
      catch (e) { throw new Error('The text in that file could not be read. In Excel choose Save As, then CSV UTF-8.'); }
      rows = parseCSV(t);
      items = plan(type, rows);
    } catch (e) { rows = items = null; say(e.message, 'err'); }
    renderPreview();
  }

  function signature(list) { return JSON.stringify(list.map(function (i) { return [i.status, i.id, i.vals, i.notes]; })); }

  async function go() {
    if (busy || !items || !ready()) return;
    // The data may have changed since the preview: check again first.
    var again = plan(type, rows);
    if (signature(again) !== signature(items)) {
      items = again;
      renderPreview();
      say('The data has changed since this preview. Please look at it again before importing.', 'err');
      return;
    }
    busy = true;
    var n = count('new') + count('update'), b = root.querySelector('#impGo'), res;
    b.disabled = true;
    b.textContent = 'Saving…';
    root.querySelector('#impFile').disabled = true;
    try { res = await save(type, again); }
    catch (e) { res = { ok: false, error: 'The import stopped unexpectedly. Reload the page and check the data.' }; }
    busy = false;
    root.querySelector('#impFile').disabled = false;
    if (!res.ok) { renderPreview(); say(res.error, 'err'); return; }
    reset();
    say(n + ' record' + (n === 1 ? '' : 's') + ' imported into ' + type.label + '.', 'ok');
  }

  function onClick(e) {
    if (busy) return;
    var tab = e.target.closest('[data-imp]');
    if (tab) {
      type = TYPES.filter(function (t) { return t.key === tab.getAttribute('data-imp'); })[0];
      reset();
      return;
    }
    var id = e.target.id;
    var heads = type.cols.map(function (c) { return c.h; });
    if (id === 'impTemplate') download('flo-' + type.key + '-template.csv', [heads]);
    if (id === 'impExport' && ready()) {
      download('flo-' + type.key + '-' + new Date().toISOString().slice(0, 10) + '.csv',
        [heads].concat(real()[type.list].map(function (o) { return type.cols.map(function (c) { return c.show(o); }); })));
    }
    if (id === 'impCancel') reset();
    if (id === 'impGo') go();
  }

  function init() {
    root = document.getElementById('aview-import');
    if (!root) return;
    root.addEventListener('click', onClick);
    root.addEventListener('change', function (e) { if (e.target.id === 'impFile' && !busy) readFile(e.target.files[0]); });
    document.querySelector('.admin-sidebar-link[data-aview="import"]').addEventListener('click', function () { if (!busy) reset(); });
  }
  init();
})();

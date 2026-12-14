/* =========================================================
   FLO Studio - site-attendance.js
   Attendance: Present or Absent for each class date.

   - Instructor: Attendance shows the classes they teach on a chosen day
     (today or up to 7 days back), with the students and children on
     each register. Mark Present or Absent and save.
   - Administrator: the same for any class on any past date.
   - Client: past classes show Attended or Missed, and Membership shows
     how many classes were attended this month, for the client and for
     each child.

   The rules are enforced by the database (flo_stage8_attendance.sql);
   this file shows the screens. Sample information stays separate.
   ========================================================= */
(function () {
  'use strict';

  var FLO = (window.FLO = window.FLO || {});
  var COLS = 'id,kind,slot_id,class_date,status,label,child_id,enrolment_id,program_enrolment_id';
  var WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var INSTRUCTOR_DAYS = 7;

  function $(id) { return document.getElementById(id); }
  function esc(v) { return FLO.esc(v); }

  var A = (FLO.attendance = { role: '', rows: [], error: '', loaded: false });
  var token = 0, busy = false;
  var date = '';            // the day shown to an instructor or the administrator
  var panels = {};          // slot id -> { list: [{id, name, saved, mark}], error, loading }
  var dayToken = 0;

  /* ── Dates, in Maldives time (UTC+5 all year) ───────── */
  function today() { return new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10); }
  function addDays(iso, n) { return new Date(Date.parse(iso + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10); }
  function weekday(iso) { return WEEK[new Date(iso + 'T12:00:00Z').getUTCDay()]; }
  function fmtDate(iso, opts) {
    try {
      return new Date(String(iso).slice(0, 10) + 'T12:00:00Z')
        .toLocaleDateString('en-GB', opts || { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
    } catch (e) { return ''; }
  }
  function monthKey() { return today().slice(0, 8) + '01'; }
  function monthName(key) { return fmtDate(key, { month: 'long', year: 'numeric', timeZone: 'UTC' }); }
  // How many times a weekday comes up in the month that `key` starts.
  // from: optional first day counted (YYYY-MM-DD), e.g. the day a child joined.
  function timesInMonth(day, key, from) {
    var p = key.split('-').map(Number), n = 0;
    var first = from && from.slice(0, 7) === key.slice(0, 7) ? Number(from.slice(8, 10)) : 1;
    if (from && from.slice(0, 7) > key.slice(0, 7)) return 0;
    for (var d = first; d <= 31; d++) {
      var x = new Date(Date.UTC(p[0], p[1] - 1, d));
      if (x.getUTCMonth() !== p[1] - 1) break;
      if (WEEK[x.getUTCDay()] === day) n++;
    }
    return n;
  }

  /* ── Helpers ────────────────────────────────────────── */
  function message(err) {
    if (err && err.code === 'P0001') return String(err.message);       // written by our own rules
    return 'Could not reach the server. Please try again.';
  }
  async function rpc(name, args) {
    try { return await FLO.sb.rpc(name, args); } catch (err) { return { error: err }; }
  }
  function toast(text) { if (FLO.toast) FLO.toast(text); }
  function fmt12(t) { return FLO.studio && FLO.studio.fmt12 ? FLO.studio.fmt12(t) : t; }
  function slotInDay(s) { var t = String(s.time).split(':'); return Number(t[0]) * 60 + Number(t[1]); }

  /* ── Client: loading ────────────────────────────────── */
  A.reload = async function () {
    if (!FLO.sb || A.role !== 'client' || !FLO.account) return;
    var mine = ++token, res;
    try {
      res = await FLO.sb.from('attendance').select(COLS).eq('client_id', FLO.account.id)
        .order('class_date', { ascending: false }).limit(1000);
    } catch (err) { res = { error: err }; }
    if (mine !== token) return;                     // a newer load has started
    A.error = res.error ? 'Attendance could not be loaded. Please check your connection.' : '';
    if (!res.error) { A.rows = res.data || []; A.loaded = true; }
    drawClient();
  };

  // The sign-up screens call this after they draw, so the counts use
  // the latest sign-ups.
  A.redraw = function () { if (A.role === 'client' && FLO.account) drawClient(); };

  /* ── Client: screens ────────────────────────────────── */
  function statusPill(st) {
    return st === 'present'
      ? '<span class="booking-status status--attended">Attended</span>'
      : '<span class="booking-status status--missed">Missed</span>';
  }

  // Adult sign-ups approved for this month, and how many classes each has.
  function adultMonth(key) {
    var rows = (FLO.enrol && FLO.enrol.rows) || [];
    return rows.filter(function (r) { return r.status === 'approved' && r.month === key; }).map(function (r) {
      var slot = typeof classSlots !== 'undefined' && classSlots.filter(function (s) { return s.id === r.slot_id; })[0];
      return { r: r, total: timesInMonth(slot ? slot.day : r.day, key) };
    });
  }
  // Kids' programs approved now, and how many sessions each has this month,
  // counted from the day the place was approved.
  function kidsMonth(key) {
    var rows = (FLO.programs && FLO.programs.rows) || [];
    return rows.filter(function (r) { return r.status === 'approved'; }).map(function (r) {
      var total = 0;
      var from = r.decided_at ? new Date(new Date(r.decided_at).getTime() + 5 * 3600000).toISOString().slice(0, 10) : '';
      (typeof programSlots !== 'undefined' ? programSlots : []).forEach(function (s) {
        // Same track key as the timetable uses (site-studio.js trackKey).
        var k = s.trackLabel || s.dayOptionGroup || s.id;
        if (s.programId === r.program_id && k === r.track_key && s.active !== false) total += timesInMonth(s.day, key, from);
      });
      return { r: r, total: total };
    });
  }

  function progress(title, attended, missed, total) {
    var pct = total ? Math.min(100, Math.round(attended / total * 100)) : 0;
    return '<div class="membership-progress-wrap att-progress">' +
      '<div class="membership-progress-label"><span>' + esc(title) + '</span>' +
      '<span>' + attended + ' of ' + total + '</span></div>' +
      '<div class="membership-progress-bar"><div class="membership-progress-fill" style="width:' + pct + '%"></div></div>' +
      '<p class="membership-progress-sub">' + esc(missed ? missed + ' missed' : 'None missed') + '</p></div>';
  }

  function drawClient() {
    var past = $('clientRealAttendance'), mem = $('clientRealAttendMem');
    if (!past || !mem) return;
    if (A.error && !A.loaded) {
      past.innerHTML = mem.innerHTML = '<div class="portal-section"><p class="admin-empty-note">' + esc(A.error) + '</p></div>';
      return;
    }

    /* My Classes: past classes, newest first */
    var list = A.rows.slice(0, 40);
    past.innerHTML = '<div class="portal-section"><h3 class="portal-section-title">Past classes</h3>' +
      (list.length ? '<div class="booking-list">' + list.map(function (a) {
        return '<div class="booking-item booking-item--past"><div class="booking-dot booking-dot--muted"></div>' +
          '<div class="booking-info"><p class="booking-name">' + esc(a.label) + '</p>' +
          '<p class="booking-meta">' + esc(fmtDate(a.class_date)) + '</p></div>' + statusPill(a.status) + '</div>';
      }).join('') + '</div>' : '<p class="admin-empty-note">No attendance has been recorded yet. It appears here after your instructor marks a class.</p>') +
      '</div>';

    /* Membership: this month */
    var key = monthKey(), end = today();
    function count(match) {
      var got = { present: 0, absent: 0 };
      A.rows.forEach(function (a) {
        if (a.class_date >= key && a.class_date <= end && match(a)) got[a.status] = (got[a.status] || 0) + 1;
      });
      return got;
    }
    var html = '';
    var adults = adultMonth(key);
    if (adults.length) {
      var ids = adults.map(function (x) { return x.r.id; });
      var total = adults.reduce(function (n, x) { return n + x.total; }, 0);
      var c = count(function (a) { return a.kind === 'class' && ids.indexOf(a.enrolment_id) > -1; });
      html += progress('Classes attended', c.present, c.absent, total);
    }
    var kids = {};
    kidsMonth(key).forEach(function (x) {
      var id = x.r.child_id;
      var k = kids[id] || (kids[id] = { name: (x.r.children && x.r.children.full_name) || 'Child', ids: [], total: 0 });
      k.ids.push(x.r.id);
      k.total += x.total;
    });
    Object.keys(kids).forEach(function (id) {
      var k = kids[id];
      var c2 = count(function (a) { return a.kind === 'program' && k.ids.indexOf(a.program_enrolment_id) > -1; });
      html += progress(k.name + ' · sessions attended', c2.present, c2.absent, k.total);
    });
    mem.innerHTML = html ? '<div class="portal-section"><h3 class="portal-section-title">Attendance · ' + esc(monthName(key)) + '</h3>' +
      html + '<p class="enrol-note">Counts every class this month, including the ones still to come.</p></div>' : '';
  }

  /* ── Instructor and administrator: the registers ────── */
  // The class times to show for the chosen day.
  function slotsForDay(day) {
    var mine = null;
    if (A.role === 'instructor') {
      var me = FLO.studio && FLO.account ? FLO.studio.instructorFor(FLO.account.id) : null;
      if (!me) return null;
      mine = getSlotsForInstructor(me.id);
    } else {
      mine = classSlots.concat(programSlots);
    }
    return mine.filter(function (s) {
      var cls = getClass(s.classId);
      if (s.day !== day || s.active === false || !cls || cls.active === false) return false;
      if (s.programId) { var p = getProgram(s.programId); if (!p || p.active === false) return false; }
      return true;
    }).sort(function (a, b) { return slotInDay(a) - slotInDay(b); });
  }

  function box() { return A.role === 'admin' ? $('adminAttend') : $('instrRealAttend'); }

  function datePicker() {
    var t = today();
    if (A.role === 'admin') {
      return '<div class="wsite-field att-date"><label class="wsite-label" for="attDate">Date</label>' +
        '<input type="date" id="attDate" class="admin-panel-input" max="' + t + '" min="' + addDays(t, -730) + '" value="' + esc(date) + '"></div>';
    }
    var opts = '';
    for (var i = 0; i <= INSTRUCTOR_DAYS; i++) {
      var d = addDays(t, -i);
      opts += '<option value="' + d + '"' + (d === date ? ' selected' : '') + '>' +
        esc((i === 0 ? 'Today · ' : i === 1 ? 'Yesterday · ' : '') + fmtDate(d)) + '</option>';
    }
    return '<div class="wsite-field att-date"><label class="wsite-label" for="attDate">Day</label>' +
      '<select id="attDate" class="settings-select">' + opts + '</select>' +
      '<p class="wsite-hint">You can mark a class from its day until 7 days after. For older changes, please ask the studio.</p></div>';
  }

  function panelHTML(s) {
    var cls = getClass(s.classId), prog = s.programId ? getProgram(s.programId) : null;
    var title = (cls ? cls.name : 'Class') + ' — ' + fmt12(s.time);
    var sub = [prog && prog.name + ' program', cls && cls.room].filter(Boolean).join(' · ');
    return '<div class="attend-panel active att-panel" data-att-slot="' + esc(s.id) + '">' +
      '<div class="attend-panel-header"><div><p class="attend-class-title">' + esc(title) + '</p>' +
      '<p class="attend-date">' + esc(sub || fmtDate(date)) + '</p></div>' +
      '<div class="attend-summary" data-att-summary></div></div>' +
      '<div class="attend-roster" data-att-roster><p class="admin-empty-note">Loading the register…</p></div>' +
      '<div class="attend-save-wrap" data-att-actions hidden>' +
      '<button type="button" class="wsite-small" data-att-all>All present</button>' +
      '<button type="button" class="btn-attend-save" data-att-save>Save attendance</button>' +
      '<p class="attend-saved-note" data-att-note role="status"></p></div></div>';
  }

  async function drawDay() {
    var el = box();
    if (!el) return;
    if (!date) date = today();
    var mine = ++dayToken;
    if (A.role === 'instructor' && FLO.studio && FLO.studio.load) {
      el.innerHTML = '<p class="admin-empty-note">Loading your classes…</p>';
      await FLO.studio.load();
      if (mine !== dayToken) return;
    }
    var slots = slotsForDay(weekday(date));
    panels = {};
    var head = datePicker();
    if (slots === null) {
      el.innerHTML = '<p class="admin-empty-note">Your account is not linked to an active instructor profile yet. Please contact the studio.</p>';
      return;
    }
    el.innerHTML = head + '<p class="att-day-title">' + esc(fmtDate(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })) + '</p>' +
      (slots.length ? slots.map(panelHTML).join('')
        : '<p class="admin-empty-note">' + (A.role === 'admin' ? 'No classes run on this day.' : 'You have no classes on this day.') + '</p>');
    slots.forEach(function (s) { loadPanel(s.id, mine); });
  }

  async function loadPanel(slotId, mine) {
    panels[slotId] = { list: [], loading: true };
    var res = await rpc('attendance_register', { p_slot_id: slotId, p_date: date });
    if (mine !== dayToken) return;
    var p = panels[slotId];
    p.loading = false;
    if (res.error) { p.error = message(res.error); }
    else {
      p.list = (res.data || []).map(function (x) {
        return { id: x.sign_up_id, name: x.student_name || 'Student', saved: x.status || '', mark: x.status || '' };
      });
    }
    drawPanel(slotId);
  }

  function panelEl(slotId) { return document.querySelector('[data-att-slot="' + CSS.escape(slotId) + '"]'); }

  function drawPanel(slotId) {
    var el = panelEl(slotId), p = panels[slotId];
    if (!el || !p) return;
    var roster = el.querySelector('[data-att-roster]');
    var actions = el.querySelector('[data-att-actions]');
    if (p.error) {
      roster.innerHTML = '<p class="admin-empty-note">' + esc(p.error) + '</p>';
      actions.hidden = true;
      summary(slotId);
      return;
    }
    if (!p.list.length) {
      roster.innerHTML = '<p class="admin-empty-note">No one is signed up for this class on this date.</p>';
      actions.hidden = true;
      summary(slotId);
      return;
    }
    roster.innerHTML = p.list.map(function (x) {
      return '<div class="attend-row" data-att-id="' + esc(x.id) + '"><div class="attend-client-info">' +
        '<div class="attend-avatar">' + esc((x.name.trim()[0] || '?').toUpperCase()) + '</div>' +
        '<div><p class="attend-client-name">' + esc(x.name) + '</p></div></div>' +
        '<div class="attend-toggle-wrap">' +
        '<button type="button" class="attend-btn attend-btn--present' + (x.mark === 'present' ? ' active' : '') + '" data-att-mark="present" aria-pressed="' + (x.mark === 'present') + '">Present</button>' +
        '<button type="button" class="attend-btn attend-btn--absent' + (x.mark === 'absent' ? ' active' : '') + '" data-att-mark="absent" aria-pressed="' + (x.mark === 'absent') + '">Absent</button>' +
        '</div></div>';
    }).join('');
    actions.hidden = false;
    summary(slotId);
  }

  function changed(p) { return p.list.some(function (x) { return x.mark !== x.saved; }); }
  function anyChanged() { return Object.keys(panels).some(function (k) { return panels[k] && changed(panels[k]); }); }

  function summary(slotId) {
    var el = panelEl(slotId), p = panels[slotId];
    if (!el || !p) return;
    var marked = p.list.filter(function (x) { return x.mark; }).length;
    el.querySelector('[data-att-summary]').textContent = p.list.length ? marked + ' / ' + p.list.length + ' marked' : '';
    var save = el.querySelector('[data-att-save]');
    if (save) save.disabled = busy || !changed(p);
  }

  function note(slotId, text, err) {
    var el = panelEl(slotId);
    var n = el && el.querySelector('[data-att-note]');
    if (!n) return;
    n.textContent = text || '';
    n.classList.toggle('att-note--err', !!err);
  }

  async function save(slotId) {
    var p = panels[slotId];
    if (!p || busy || !changed(p)) return;
    var marks = p.list.filter(function (x) { return x.mark !== x.saved; })
      .map(function (x) { return { id: x.id, status: x.mark }; });
    busy = true;
    summary(slotId);
    note(slotId, 'Saving…');
    var mine = dayToken;
    var res = await rpc('save_attendance', { p_slot_id: slotId, p_date: date, p_marks: marks });
    busy = false;
    if (mine !== dayToken) return;
    if (res.error) { note(slotId, message(res.error), true); summary(slotId); return; }
    p.list.forEach(function (x) { x.saved = x.mark; });
    summary(slotId);
    note(slotId, '✓ Attendance saved.');
    toast('Attendance saved.');
  }

  function leaveOk() {
    return !anyChanged() || window.confirm('Some attendance has not been saved. Leave it without saving?');
  }

  /* ── Start, after sign-in ───────────────────────────── */
  A.start = function (role) {
    A.role = role;
    date = '';
    if (role === 'client') A.reload();
    if (role === 'instructor') drawDay();
  };

  document.addEventListener('change', function (e) {
    var t = e.target;
    if (!t || t.id !== 'attDate' || (A.role !== 'admin' && A.role !== 'instructor')) return;
    var v = t.value;
    if (!v || v > today()) { t.value = date; return; }
    if (!leaveOk()) { t.value = date; return; }
    date = v;
    drawDay();
  });

  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target : null;
    if (!t) return;
    if (A.role === 'admin' || A.role === 'instructor') {
      var panel = t.closest('[data-att-slot]');
      if (panel && (A.role === 'admin' ? panel.closest('#adminAttend') : panel.closest('#instrRealAttend'))) {
        var id = panel.getAttribute('data-att-slot'), p = panels[id];
        if (!p) return;
        var b = t.closest('[data-att-mark]');
        if (b && !busy) {
          var row = b.closest('[data-att-id]');
          var x = p.list.filter(function (y) { return y.id === row.getAttribute('data-att-id'); })[0];
          if (!x) return;
          var want = b.getAttribute('data-att-mark');
          x.mark = x.mark === want ? '' : want;       // pressing the chosen one again clears it
          drawPanel(id);
          note(id, '');
          return;
        }
        if (t.closest('[data-att-all]') && !busy) {
          p.list.forEach(function (y) { y.mark = 'present'; });
          drawPanel(id);
          note(id, '');
          return;
        }
        if (t.closest('[data-att-save]')) { save(id); return; }
      }
      if (A.role === 'admin' && t.closest('[data-aview="attendance"]')) { if (!box().innerHTML || leaveOk()) drawDay(); return; }
      if (A.role === 'instructor' && t.closest('[data-iview="attendance"]')) { if (leaveOk()) drawDay(); return; }
    }
    if (A.role === 'client' && t.closest('#clientPortal [data-view]') && !busy) A.reload();
  });

  window.addEventListener('beforeunload', function (e) {
    if ((A.role === 'admin' || A.role === 'instructor') && anyChanged()) { e.preventDefault(); e.returnValue = ''; }
  });
})();

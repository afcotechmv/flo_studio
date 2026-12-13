/* =========================================================
   FLO Studio - site-enrol.js
   Adult class sign-ups.

   - A client asks for class times in a month and may withdraw
     while the request is pending.
   - The administrator approves, declines or cancels.
   - An instructor sees the names of students in their classes.

   The rules are enforced by the database (flo_stage4_enrolments.sql);
   this file shows the screens. Sample information stays separate.
   ========================================================= */
(function () {
  'use strict';

  var FLO = (window.FLO = window.FLO || {});
  var POLL_MS = 60000;
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var COLS = 'id,client_id,slot_id,month,status,class_name,day,time,price_mvr,decline_reason,requested_at';
  var LABEL = { pending: 'Pending', approved: 'Approved', declined: 'Declined', withdrawn: 'Withdrawn', cancelled: 'Cancelled' };

  function $(id) { return document.getElementById(id); }
  function esc(v) { return FLO.esc(v); }

  var E = (FLO.enrol = { role: '', rows: [], error: '', month: '', places: {}, loaded: false });
  var token = 0, busy = false, timer = null, lastSig = '';

  /* ── Dates, in Maldives time (UTC+5 all year) ───────── */
  function now() { return new Date(Date.now() + 5 * 3600000); }
  function monthKey(offset) {
    var d = now();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1)).toISOString().slice(0, 10);
  }
  function fmtDate(iso, opts) {
    opts.timeZone = 'Indian/Maldives';
    return new Date(iso).toLocaleDateString('en-GB', opts);
  }
  function monthName(key) { return fmtDate(key + 'T12:00:00Z', { month: 'long', year: 'numeric' }); }

  /* ── Helpers ────────────────────────────────────────── */
  function isClient() { return E.role === 'client' && !!FLO.account; }
  function previewing() { return $('clientPortal').classList.contains('sample-on'); }
  function money(n) { return 'MVR ' + Number(n || 0).toLocaleString('en-US'); }

  // Where a sign-up's class is now. Falls back to what was recorded when the
  // request was made, if that time is no longer on the timetable.
  function place(r) {
    var slot = r.slot_id && classSlots.filter(function (s) { return s.id === r.slot_id; })[0];
    var cls = slot && getClass(slot.classId);
    if (!cls) return { name: r.class_name, day: r.day, time: r.time, room: '', gone: FLO.studio.live };
    return { name: cls.name, day: slot.day, time: slot.time, room: cls.room || '',
             gone: slot.active === false || cls.active === false };
  }
  function when(p) { return p.day + ' · ' + FLO.studio.fmt12(p.time); }

  function message(err) {
    if (err && err.code === 'P0001') return String(err.message);       // written by our own rules
    return 'Could not reach the server. Please try again.';
  }
  async function rpc(name, args) {
    try { return await FLO.sb.rpc(name, args); } catch (err) { return { error: err }; }
  }

  // Paid / Payment due, from site-payments.js.
  function payTag(r) { return FLO.payments && FLO.payments.tag ? FLO.payments.tag('class', r) : ''; }

  function badge(status) {
    return '<span class="queue-status-badge enr-status--' + esc(status) + '">' + esc(LABEL[status] || status) + '</span>';
  }

  /* ── Client: loading ────────────────────────────────── */
  E.reload = async function () {
    if (!FLO.sb || !E.role) return;
    if (E.role === 'admin') return loadAdmin();
    if (E.role !== 'client') return;
    var mine = ++token, month = E.month;
    var res;
    try {
      res = await Promise.all([
        FLO.sb.from('enrolments').select(COLS).eq('client_id', FLO.account.id).order('requested_at', { ascending: false }).limit(500),
        rpc('enrolment_availability', { p_month: month })
      ]);
    } catch (err) { res = [{ error: err }, { error: err }]; }
    if (mine !== token) return;                     // a newer load has started
    E.error = res[0].error || res[1].error ? 'Your sign-ups could not be loaded. Please check your connection.' : '';
    if (!res[0].error) { E.rows = res[0].data || []; E.loaded = true; }
    if (!res[1].error) {
      E.places = {};
      (res[1].data || []).forEach(function (p) { E.places[p.slot_id] = p.places_left; });
    }
    drawClient();
    buildAdultEnrolGrid();
  };

  // The live sign-up for a class time in the chosen month, if any.
  function liveFor(slotId) {
    return E.rows.filter(function (r) {
      return r.slot_id === slotId && r.month === E.month && (r.status === 'pending' || r.status === 'approved');
    })[0];
  }

  // Called each time the timetable is drawn: places left and own sign-ups.
  E.decorate = function (grid) {
    if (!isClient()) return;
    grid.querySelectorAll('.tt-slot[data-slot]').forEach(function (b) {
      var id = b.dataset.slot, own = liveFor(id), left = E.places[id];
      var text = own ? (own.status === 'approved' ? 'Enrolled' : 'Requested') : left === 0 || b.disabled ? 'Full' : '';
      if (text) {
        b.classList.remove('available');
        b.classList.add('full');
        b.disabled = true;
        b.dataset.state = text;
      } else if (left > 0) {
        b.dataset.spots = left;
        text = left + (left === 1 ? ' spot' : ' spots');
      }
      if (text) b.querySelector('.tt-slot-meta').textContent = text;
    });
  };

  /* ── Client: screens ────────────────────────────────── */
  function rowHTML(r, withActions) {
    var p = place(r);
    return '<div class="booking-item enr-item--' + esc(r.status) + '"><div class="booking-dot"></div>' +
      '<div class="booking-info"><p class="booking-name">' + esc(p.name) + '</p>' +
      '<p class="booking-meta">' + esc([when(p), p.room, r.price_mvr == null ? '' : money(r.price_mvr)].filter(Boolean).join(' · ')) + '</p>' +
      (p.gone && (r.status === 'pending' || r.status === 'approved')
        ? '<p class="booking-meta">This time is no longer on the timetable. Please contact the studio.</p>' : '') +
      (r.decline_reason ? '<p class="booking-meta">Reason: ' + esc(r.decline_reason) + '</p>' : '') + '</div>' +
      '<span class="enr-row-end">' + payTag(r) + badge(r.status) +
      (withActions && r.status === 'pending' ? '<button type="button" class="wsite-small" data-enr-withdraw="' + esc(r.id) + '">Withdraw</button>' : '') +
      '</span></div>';
  }

  function group(title, rows, actions) {
    return '<div class="portal-section"><h3 class="portal-section-title">' + esc(title) + '</h3><div class="booking-list">' +
      rows.map(function (r) { return rowHTML(r, actions); }).join('') + '</div></div>';
  }
  function notice(text) { return '<div class="portal-section"><p class="admin-empty-note">' + esc(text) + '</p></div>'; }

  // The next class within the months this client is approved for.
  function nextClass(rows) {
    var t = now(), best = null;
    rows.forEach(function (r) {
      var p = place(r), day = DAYS.indexOf(p.day), hm = String(p.time).split(':');
      if (p.gone || day < 0) return;
      var first = new Date(r.month + 'T00:00:00Z');
      for (var d = 1; d <= 31; d++) {
        var x = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), d, Number(hm[0]), Number(hm[1])));
        if (x.getUTCMonth() !== first.getUTCMonth()) break;
        if (x.getUTCDay() !== day || x < t) continue;
        if (!best || x < best.at) best = { at: x, p: p };
        break;
      }
    });
    return best;
  }

  function drawClient() {
    var dash = $('clientRealDash'), mine = $('clientRealMine'), mem = $('clientRealMembership');
    if (E.error && !E.loaded) { dash.innerHTML = mine.innerHTML = mem.innerHTML = notice(E.error); return; }

    var cur = monthKey(0), months = [cur, monthKey(1)];
    function byWeek(a, b) {
      var x = place(a), y = place(b);
      return DAYS.indexOf(x.day) - DAYS.indexOf(y.day) || String(x.time).localeCompare(y.time);
    }
    function pick(status, month) {
      return E.rows.filter(function (r) { return r.status === status && (!month || r.month === month); }).sort(byWeek);
    }
    var waiting = E.rows.filter(function (r) { return r.status === 'pending'; });
    var approved = pick('approved').filter(function (r) { return months.indexOf(r.month) > -1; });

    /* Dashboard */
    if (!approved.length && !waiting.length) {
      dash.innerHTML = '<div class="portal-section"><h3 class="portal-section-title">Your classes</h3>' +
        '<p class="admin-empty-note">You are not enrolled in any classes yet. Open the Enrolment tab to choose your classes.</p></div>';
    } else {
      var next = nextClass(approved);
      dash.innerHTML = '<div class="portal-stats">' +
        '<div class="stat-card"><p class="stat-label">' + esc(monthName(cur)) + '</p><p class="stat-value">' + pick('approved', cur).length + '</p><p class="stat-detail">Approved class times</p></div>' +
        '<div class="stat-card"><p class="stat-label">Waiting</p><p class="stat-value">' + waiting.length + '</p><p class="stat-detail">Requests with the studio</p></div>' +
        (next ? '<div class="stat-card stat-card--next-class"><p class="stat-label">Next Class</p><p class="stat-value">' + esc(next.p.name) + '</p>' +
          '<p class="stat-next-when">' + esc(next.at.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) + ' · ' + FLO.studio.fmt12(next.p.time)) + '</p>' +
          '<p class="stat-detail">' + esc(next.p.room) + '</p></div>' : '') + '</div>' +
        months.map(function (m) {
          var rows = pick('approved', m);
          return rows.length ? group('Your classes · ' + monthName(m), rows) : '';
        }).join('') +
        (waiting.length ? group('Waiting for approval', waiting, true) : '');
    }

    /* My Classes: every sign-up, newest month first */
    var keys = [];
    E.rows.forEach(function (r) { if (keys.indexOf(r.month) < 0) keys.push(r.month); });
    keys.sort().reverse();
    mine.innerHTML = keys.length ? keys.map(function (m) {
      var order = ['approved', 'pending', 'declined', 'cancelled', 'withdrawn'];
      var rows = E.rows.filter(function (r) { return r.month === m; }).sort(function (a, b) {
        return order.indexOf(a.status) - order.indexOf(b.status) || byWeek(a, b);
      });
      return group(monthName(m), rows, true);
    }).join('') + '<p class="enrol-note">To change an approved class, please contact the studio.</p>'
      : notice('You have no classes yet. Open the Enrolment tab to choose your classes.');

    /* My Enrolment */
    mem.innerHTML = months.map(function (m) {
      var rows = pick('approved', m), total = 0, unknown = false;
      if (!rows.length) return '';
      return '<div class="portal-section"><div class="membership-card"><div class="membership-card-top"><div>' +
        '<p class="membership-plan-label">' + esc(monthName(m)) + '</p>' +
        '<p class="membership-plan-name">' + rows.length + (rows.length === 1 ? ' class time' : ' class times') + '</p></div>' +
        '<span class="membership-badge">Approved</span></div><div class="membership-details">' +
        rows.map(function (r) {
          var p = place(r);
          if (r.price_mvr == null) unknown = true; else total += r.price_mvr;
          return '<div class="membership-detail-row"><span class="enrol-breakdown-name">' + esc(p.name) +
            ' <span class="enrol-breakdown-days">· ' + esc(when(p)) + '</span></span><span>' +
            (r.price_mvr == null ? 'To be confirmed' : esc(money(r.price_mvr))) + ' ' + payTag(r) + '</span></div>';
        }).join('') +
        '<div class="membership-detail-row membership-total-row"><span>Monthly total' + (unknown ? ' so far' : '') + '</span>' +
        '<span class="membership-total-value">' + esc(money(total)) + '</span></div></div></div></div>';
    }).join('') || notice('You have no approved classes for this month or next month. Choose your classes in the Enrolment tab.');
    if (FLO.attendance && FLO.attendance.redraw) FLO.attendance.redraw();   // attendance counts use these sign-ups
  }

  function drawMonth() {
    var name = monthName(E.month);
    $('enrolViewTitle').textContent = 'Enrol for ' + name;
    $('enrolStatusSub').textContent = name + ' · Closes when slots fill up';
    $('enrolSidebarMonth').textContent = name;
    var sel = $('enrolMonth');
    sel.hidden = false;
    sel.innerHTML = [0, 1].map(function (n) {
      var k = monthKey(n);
      return '<option value="' + k + '"' + (k === E.month ? ' selected' : '') + '>' + esc(monthName(k)) + '</option>';
    }).join('');
  }

  // If the calendar month turns over while the page is open.
  function checkMonth() {
    if (E.month !== monthKey(0) && E.month !== monthKey(1)) E.month = monthKey(0);
    drawMonth();
  }

  function say(text, kind) {
    var el = $('enrolMsg');
    el.textContent = text || '';
    el.className = 'enr-msg' + (kind ? ' enr-msg--' + kind : '');
  }

  // Returns true when this click was handled here. In the example preview the
  // sample payment window is shown instead and nothing is sent.
  E.submit = function () {
    if (!isClient()) return false;
    if (previewing()) { FLO.toast('Example only. No request has been sent.'); return false; }
    send();
    return true;
  };

  async function send() {
    if (busy) return;
    var ids = Object.keys(enrolment).map(function (k) { return enrolment[k].slotId; });
    if (!ids.length) return;
    if (ids.some(function (id) { return !id; })) { say('The timetable could not be loaded. Please reload the page and try again.', 'err'); return; }
    busy = true;
    $('btnEnrol').disabled = true;
    say('Sending your request…');
    var res = await rpc('request_enrolment', { p_slot_ids: ids, p_month: E.month });
    if (!res.error) {
      // Only what was sent: the client may have picked another class meanwhile.
      Object.keys(enrolment).forEach(function (k) { if (ids.indexOf(enrolment[k].slotId) > -1) delete enrolment[k]; });
    }
    await E.reload();
    busy = false;
    updateEnrolSidebar();
    if (res.error) say(message(res.error), 'err');
    else say('Request sent. The studio will review it. You can follow it in My Classes.', 'ok');
  }

  async function withdraw(id, btn) {
    if (!window.confirm('Withdraw this request?')) return;
    btn.disabled = true;
    var res = await rpc('withdraw_enrolment', { p_id: id });
    await E.reload();
    FLO.toast(res.error ? message(res.error) : 'Request withdrawn.');
  }

  /* ── Administrator ──────────────────────────────────── */
  async function loadAdmin() {
    var mine = ++token, cols = COLS + ',profiles(full_name,email,phone)', res;
    try {
      res = await Promise.all([
        FLO.sb.from('enrolments').select(cols).eq('status', 'pending').order('requested_at', { ascending: true }).limit(1000),
        FLO.sb.from('enrolments').select(cols).in('status', ['approved', 'declined', 'withdrawn', 'cancelled'])
          .order('requested_at', { ascending: false }).limit(1000)
      ]);
    } catch (err) { res = [{ error: err }]; }
    if (mine !== token) return;
    var bad = res[0].error || res[1].error;
    E.error = bad ? 'Sign-up requests could not be loaded. Please check your connection.' : '';
    if (!bad) E.rows = (res[0].data || []).concat(res[1].data || []);
    var sig = JSON.stringify(E.rows) + E.error;
    if (sig === lastSig) return;
    lastSig = sig;
    // Do not wipe a reason that is being typed.
    var typing = Array.prototype.some.call(document.querySelectorAll('.admin-queue-decline-input'), function (i) { return i.value; });
    if (typing && !busy) { lastSig = ''; updateEnrBadges(); } else buildEnrolmentRequestList();
    buildAdminDashboardStats();
  }

  // Called by site-payments.js when payments change.
  E.redraw = function () {
    if (isClient() && E.loaded) drawClient();
    if (E.role === 'admin' && !busy && typeof buildEnrolmentRequestList === 'function' &&
        !Array.prototype.some.call(document.querySelectorAll('.admin-queue-decline-input'), function (i) { return i.value; })) buildEnrolmentRequestList();
  };

  E.pendingCount = function () {
    return E.role === 'admin' ? E.rows.filter(function (r) { return r.status === 'pending'; }).length : 0;
  };

  E.adminHTML = function (filter) {
    if (E.role !== 'admin') return '';
    var head = E.error ? '<p class="admin-empty-note">' + esc(E.error) + '</p>' : '';
    return head + E.rows.filter(function (r) { return filter === 'all' || r.status === filter; }).map(function (r) {
      var p = place(r), who = r.profiles || {}, id = esc(r.id);
      var contact = [who.email, who.phone].filter(Boolean).join(' · ');
      return '<div class="admin-queue-card' + (r.status !== 'pending' ? ' admin-queue-card--resolved' : '') + '" data-enr="' + id + '">' +
        '<div class="admin-queue-card-top"><div class="admin-queue-type-icon admin-queue-type--adult">🧘</div>' +
        '<div class="admin-queue-info"><p class="admin-queue-name">' + esc(who.full_name || who.email || 'Client') + '</p>' +
        '<p class="admin-queue-detail">' + esc(p.name + ' · ' + when(p) + ' · ' + monthName(r.month)) + '</p>' +
        '<p class="admin-queue-date">' + esc(contact) + '</p>' +
        '<p class="admin-queue-date">Submitted ' + esc(fmtDate(r.requested_at, { day: 'numeric', month: 'short', year: 'numeric' })) + '</p>' +
        (p.gone ? '<p class="admin-queue-decline-reason">This time is no longer on the timetable.</p>' : '') +
        (r.decline_reason ? '<p class="admin-queue-decline-reason">Reason: ' + esc(r.decline_reason) + '</p>' : '') + '</div>' +
        '<span class="enr-row-end">' + payTag(r) + badge(r.status) + '</span></div>' +
        (r.status === 'pending' ? '<div class="admin-queue-actions"><button type="button" class="btn-queue-approve" data-enr-act="approved">✓ Approve</button>' +
          '<div class="admin-queue-decline-wrap"><button type="button" class="btn-queue-decline" data-enr-act="declined">✕ Decline</button>' +
          '<input type="text" maxlength="300" class="admin-panel-input admin-queue-decline-input" aria-label="Reason for declining" placeholder="Reason for declining (optional)"></div></div>' : '') +
        (r.status === 'approved' ? '<div class="admin-queue-actions"><button type="button" class="btn-queue-decline" data-enr-act="cancelled">Cancel sign-up</button></div>' : '') +
        '<p class="enr-msg enr-msg--err" role="alert"></p></div>';
    }).join('');
  };

  async function decide(btn) {
    var card = btn.closest('[data-enr]'), act = btn.getAttribute('data-enr-act');
    if (busy || !card) return;
    if (act === 'cancelled' && !window.confirm('Cancel this approved sign-up? The place becomes free again.')) return;
    var input = card.querySelector('input');
    var reason = act === 'declined' && input ? input.value.replace(/[<>"]/g, '').trim() : '';
    busy = true;
    card.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
    var id = card.getAttribute('data-enr');
    var res = await rpc('admin_decide_enrolment', { p_id: id, p_status: act, p_reason: reason });
    lastSig = '';
    await loadAdmin();
    busy = false;
    if (res.error) {
      var again = document.querySelector('[data-enr="' + CSS.escape(id) + '"] .enr-msg');
      if (again) again.textContent = message(res.error); else FLO.toast(message(res.error));
    } else FLO.toast(LABEL[act] + '.');
  }

  /* ── Instructor: student names under each class time ── */
  E.fillRoster = async function () {
    var boxes = document.querySelectorAll('#instrRealMine [data-roster]');
    if (!boxes.length || !FLO.sb) return;
    var months = [monthKey(0), monthKey(1)];
    var res = await Promise.all(months.map(function (m) { return rpc('instructor_roster', { p_month: m }); }));
    document.querySelectorAll('#instrRealMine [data-roster]').forEach(function (box) {
      if (res[0].error || res[1].error) { box.textContent = 'Student list could not be loaded.'; return; }
      var lines = months.map(function (m, i) {
        var names = (res[i].data || []).filter(function (x) { return x.slot_id === box.getAttribute('data-roster'); })
          .map(function (x) { return x.student_name || 'Student'; });
        return names.length ? '<p><strong>' + esc(monthName(m)) + ' (' + names.length + ')</strong> ' + esc(names.join(', ')) + '</p>' : '';
      }).join('');
      box.innerHTML = lines || 'No students yet.';
    });
  };

  /* ── Start, after sign-in ───────────────────────────── */
  E.start = function (role) {
    E.role = role;
    if (role === 'client') { E.month = monthKey(0); drawMonth(); $('btnEnrol').textContent = 'Send Request'; }
    E.reload();
    if (!timer) {
      timer = setInterval(tick, POLL_MS);
      document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });
    }
  };
  function tick() {
    if (busy) return;
    if (E.role === 'client') checkMonth();
    if (E.role === 'instructor') E.fillRoster(); else E.reload();
  }

  document.addEventListener('change', function (e) {
    if (e.target.id !== 'enrolMonth') return;
    E.month = e.target.value;
    E.places = {};
    say('');
    drawMonth();
    buildAdultEnrolGrid();
    E.reload();
  });
  document.addEventListener('click', function (e) {
    var t = e.target.closest ? e.target : null;
    if (!t) return;
    var b = t.closest('[data-enr-withdraw]');
    if (b) { withdraw(b.getAttribute('data-enr-withdraw'), b); return; }
    b = t.closest('[data-enr-act]');
    if (b) { decide(b); return; }
    if (t.closest('.tt-slot, .ms-slot-btn')) say('');
    if (E.role === 'admin' && t.closest('[data-aview="enrolment-requests"]')) E.reload();
    if (isClient() && t.closest('#clientPortal [data-view]') && !busy) E.reload();
  });
  // The timetable may arrive after the sign-ups.
  document.addEventListener('flo:studio', function () {
    if (isClient() && E.loaded) drawClient();
    if (E.role === 'admin' && !busy &&
        !Array.prototype.some.call(document.querySelectorAll('.admin-queue-decline-input'), function (i) { return i.value; })) buildEnrolmentRequestList();
  });
})();

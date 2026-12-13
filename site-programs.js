/* =========================================================
   FLO Studio - site-programs.js
   Kids' program sign-ups.

   - A parent asks for an approved child to join a program on one
     choice of days (a "track"), and may withdraw while pending.
   - Sign-ups are ongoing until cancelled.
   - The administrator approves, declines, cancels, or moves a child
     to another track of the same program.
   - An instructor sees the children's names in the sessions they teach.

   The rules are enforced by the database (flo_stage6_program_enrolments.sql);
   this file shows the screens. Sample information stays separate.
   ========================================================= */
(function () {
  'use strict';

  var FLO = (window.FLO = window.FLO || {});
  var POLL_MS = 60000;
  var COLS = 'id,client_id,child_id,program_id,track_key,status,program_name,track_title,price_mvr,' +
             'billing_period,decline_reason,requested_at,decided_at';
  var LABEL = { pending: 'Pending', approved: 'Approved', declined: 'Declined', withdrawn: 'Withdrawn', cancelled: 'Cancelled' };
  var PERIOD = { month: 'month', term: 'term', year: 'year' };
  var STATUS_ORDER = ['approved', 'pending', 'declined', 'cancelled', 'withdrawn'];

  function $(id) { return document.getElementById(id); }
  function esc(v) { return FLO.esc(v); }

  var P = (FLO.programs = { role: '', rows: [], error: '', loaded: false, places: {}, child: '' });
  var token = 0, busy = false, timer = null, lastSig = '';

  /* ── Helpers ────────────────────────────────────────── */
  function isClient() { return P.role === 'client' && !!FLO.account; }
  function previewing() { return $('clientPortal').classList.contains('sample-on'); }
  function message(err) {
    if (err && err.code === 'P0001') return String(err.message);      // written by our own rules
    return 'Could not reach the server. Please try again.';
  }
  async function rpc(name, args) {
    try { return await FLO.sb.rpc(name, args); } catch (err) { return { error: err }; }
  }
  function toast(text) { if (FLO.toast) FLO.toast(text); }
  // Paid until ... / Payment due, from site-payments.js.
  function payTag(r) { return FLO.payments && FLO.payments.tag ? FLO.payments.tag('program', r) : ''; }

  function badge(status) {
    return '<span class="queue-status-badge enr-status--' + esc(status) + '">' + esc(LABEL[status] || status) + '</span>';
  }
  function money(n, period) {
    return n == null ? 'Price to be confirmed' : 'MVR ' + Number(n).toLocaleString('en-US') + ' / ' + (PERIOD[period] || 'month');
  }
  function fmtDate(iso) {
    try { return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Indian/Maldives' }); }
    catch (e) { return ''; }
  }
  function program(id) { return typeof getProgram === 'function' ? getProgram(id) : null; }
  function options(programId) {
    var p = program(programId);
    return p && FLO.studio && FLO.studio.programOptions ? FLO.studio.programOptions(p) : [];
  }
  // The days as the timetable shows them now; what was recorded if the
  // track is no longer on offer.
  function trackText(r) {
    var o = options(r.program_id).filter(function (x) { return x.key === r.track_key; })[0];
    return o ? o.title : r.track_title;
  }
  function childName(r) { return (r.children && r.children.full_name) || 'Child'; }
  function live(r) { return r.status === 'pending' || r.status === 'approved'; }
  function byStatus(a, b) {
    return STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
      String(b.requested_at).localeCompare(String(a.requested_at));
  }

  /* ── Loading ────────────────────────────────────────── */
  P.reload = async function () {
    if (!FLO.sb || (P.role !== 'client' && P.role !== 'admin')) return;
    var mine = ++token, res;
    try {
      res = P.role === 'admin'
        ? await Promise.all([
            FLO.sb.from('program_enrolments').select(COLS + ',children(full_name,date_of_birth),profiles(full_name,email,phone)')
              .order('requested_at', { ascending: true }).limit(1000)
          ])
        : await Promise.all([
            FLO.sb.from('program_enrolments').select(COLS + ',children(full_name)').eq('client_id', FLO.account.id)
              .order('requested_at', { ascending: false }).limit(200),
            rpc('program_availability', {})
          ]);
    } catch (err) { res = [{ error: err }, { error: err }]; }
    if (mine !== token) return;                     // a newer load has started
    var bad = res[0].error || (res[1] && res[1].error);
    P.error = bad ? (P.role === 'admin' ? 'Kids’ program requests could not be loaded.' : 'Your children’s programs could not be loaded.') +
      ' Please check your connection.' : '';
    if (!res[0].error) { P.rows = res[0].data || []; P.loaded = true; }
    if (res[1] && !res[1].error) {
      P.places = {};
      (res[1].data || []).forEach(function (x) { P.places[x.program_id + '|' + x.track_key] = x.places_left; });
    }
    if (P.role === 'admin') adminChanged(); else drawClient();
  };

  /* ── Client: the Kids step of Enrolment ─────────────── */
  function approvedChildren() {
    var C = FLO.children;
    return C && C.rows ? C.rows.filter(function (c) { return c.status === 'approved'; }) : [];
  }
  function liveFor(childId, programId) {
    return P.rows.filter(function (r) { return r.child_id === childId && r.program_id === programId && live(r); })[0];
  }

  // Which child is being enrolled: buttons for the approved children.
  function drawChildPicker() {
    var box = $('kidsRealChildren');
    if (!box || !isClient()) return;
    var kids = approvedChildren(), prog = selectedKidsPackage;
    if (!kids.some(function (c) { return c.id === P.child; })) P.child = '';
    if (!kids.length) {
      var waiting = FLO.children && FLO.children.rows.some(function (c) { return c.status === 'pending'; });
      box.innerHTML = '<p class="kids-sessions-note">' + (waiting
        ? 'Your child is waiting for the studio’s approval. You can enrol her once she is approved.'
        : 'No children are on your account yet. Add a child from the Dashboard first; the studio approves each child before she can be enrolled.') + '</p>';
      return;
    }
    if (kids.length === 1 && !P.child) P.child = kids[0].id;
    box.innerHTML = '<div class="kids-child-options">' + kids.map(function (c) {
      var r = prog && liveFor(c.id, prog);
      return '<button type="button" class="kids-child-btn' + (c.id === P.child ? ' active' : '') + '" data-kid="' + esc(c.id) + '">' +
        '<span class="kids-child-avatar">' + esc(c.avatar) + '</span> ' + esc(c.full_name) +
        (r ? ' <span class="kids-child-note">· ' + (r.status === 'approved' ? 'Enrolled' : 'Requested') + '</span>' : '') + '</button>';
    }).join('') + '</div>';
  }

  function say(text, kind) {
    var el = $('kidsMsg');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'enr-msg' + (kind ? ' enr-msg--' + kind : '');
  }

  // Called by index.html each time the day choices are drawn.
  P.decorate = function (container, programId) {
    if (!isClient()) return;
    container.querySelectorAll('input[name="kidsDayOption"]').forEach(function (input) {
      var left = P.places[programId + '|' + input.value];
      var meta = input.closest('label').querySelector('.kids-session-name');
      if (left === 0 && !input.disabled) {
        input.disabled = true;
        input.checked = false;
        input.closest('label').classList.add('is-full');
        meta.textContent += ' · Full';
      } else if (left > 0 && !input.disabled) {
        meta.textContent += ' · ' + left + (left === 1 ? ' place left' : ' places left');
      }
    });
  };

  // Called by site-children.js when the children change (one approved, etc.).
  P.childrenChanged = function () {
    if (!isClient()) return;
    drawChildPicker();
    if (typeof checkKidsSelection === 'function') checkKidsSelection();
  };

  // Called by index.html when a program is chosen.
  P.chose = function () {
    say('');
    drawChildPicker();
  };

  // True when the Confirm button may be pressed (a child is picked who is
  // not already in this program). Always true outside a real account.
  P.ready = function () {
    if (!isClient() || previewing()) return true;
    return !!P.child && !liveFor(P.child, selectedKidsPackage);
  };

  // Returns true when this click was handled here. In the example preview the
  // sample payment window is shown instead and nothing is sent.
  P.submit = function () {
    if (!isClient()) return false;
    if (previewing()) { toast('Example only. No request has been sent.'); return false; }
    send();
    return true;
  };

  async function send() {
    if (busy) return;
    var prog = selectedKidsPackage, track = selectedDayOptionGroup, child = P.child;
    if (!child) { say('Please choose which child to enrol.', 'err'); return; }
    if (!prog || !track) { say('Please choose the days.', 'err'); return; }
    busy = true;
    $('btnKidsConfirm').disabled = true;
    say('Sending your request…');
    var res = await rpc('request_program', { p_child_id: child, p_program_id: prog, p_track: track });
    await P.reload();
    busy = false;
    if (res.error) { say(message(res.error), 'err'); refreshKidsEnrol(); return; }
    var kid = approvedChildren().filter(function (c) { return c.id === child; })[0];
    refreshKidsEnrol();
    say('Request sent for ' + (kid ? kid.full_name : 'your child') + '. The studio will review it. You can follow it in My Classes.', 'ok');
  }

  async function withdraw(id, btn) {
    if (!window.confirm('Withdraw this request?')) return;
    btn.disabled = true;
    var res = await rpc('withdraw_program_enrolment', { p_id: id });
    await P.reload();
    toast(res.error ? message(res.error) : 'Request withdrawn.');
  }

  /* ── Client: My Classes, Dashboard and Membership ──── */
  function rowHTML(r) {
    return '<div class="booking-item enr-item--' + esc(r.status) + '"><div class="booking-dot"></div>' +
      '<div class="booking-info"><p class="booking-name">' + esc(childName(r)) + ' · ' + esc(r.program_name) + '</p>' +
      '<p class="booking-meta">' + esc(trackText(r)) + '</p>' +
      '<p class="booking-meta">' + esc(money(r.price_mvr, r.billing_period)) + ' · Ongoing until cancelled</p>' +
      (r.decline_reason ? '<p class="booking-meta">Reason: ' + esc(r.decline_reason) + '</p>' : '') + '</div>' +
      '<span class="enr-row-end">' + payTag(r) + badge(r.status) +
      (r.status === 'pending' ? '<button type="button" class="wsite-small" data-penr-withdraw="' + esc(r.id) + '">Withdraw</button>' : '') +
      '</span></div>';
  }

  function drawClient() {
    var box = $('clientRealKids');
    if (box) {
      if (P.error && !P.loaded) box.innerHTML = '<div class="portal-section"><p class="admin-empty-note">' + esc(P.error) + '</p></div>';
      else if (!P.rows.length) box.innerHTML = '';
      else {
        box.innerHTML = '<div class="portal-section"><h3 class="portal-section-title">Kids’ programs</h3><div class="booking-list">' +
          P.rows.slice().sort(byStatus).map(rowHTML).join('') + '</div>' +
          '<p class="enrol-note">To change days or stop an approved program, please contact the studio.</p></div>';
      }
    }
    if (FLO.children && FLO.children.redraw) FLO.children.redraw();   // child cards list their programs
    if (FLO.attendance && FLO.attendance.redraw) FLO.attendance.redraw();   // attendance counts use these programs
    drawChildPicker();
    if (typeof checkKidsSelection === 'function') checkKidsSelection();
  }

  // Short lines for one child's card: "Fusion · Approved".
  P.linesFor = function (childId, withPrice) {
    return P.rows.filter(function (r) { return r.child_id === childId && live(r); }).sort(byStatus).map(function (r) {
      return esc(r.program_name) + ' · ' + esc(trackText(r)) + ' · ' +
        (r.status === 'approved' ? 'Enrolled' : 'Waiting for approval') +
        (withPrice && r.status === 'approved' ? ' · ' + esc(money(r.price_mvr, r.billing_period)) : '') +
        (FLO.payments && FLO.payments.text && FLO.payments.text('program', r) ? ' · ' + esc(FLO.payments.text('program', r)) : '');
    });
  };

  /* ── Administrator: Enrolment Requests ──────────────── */
  // Called by site-payments.js when payments change.
  P.redraw = function () {
    if (isClient() && P.loaded) drawClient();
    if (P.role === 'admin' && !busy && !typing()) adminChanged(true);
  };

  P.pendingCount = function () {
    return P.role === 'admin' ? P.rows.filter(function (r) { return r.status === 'pending'; }).length : 0;
  };

  function moveHTML(r) {
    var others = options(r.program_id).filter(function (o) { return o.key !== r.track_key && !o.full; });
    if (!others.length) return '<p class="admin-queue-date penr-nomove">No other days with space to move to.</p>';
    return '<div class="admin-queue-decline-wrap"><button type="button" class="btn-queue-approve" data-penr-act="move">Move to</button>' +
      '<select class="settings-select penr-move" aria-label="Move to other days">' + others.map(function (o) {
        return '<option value="' + esc(o.key) + '">' + esc(o.title) + '</option>';
      }).join('') + '</select></div>';
  }

  P.adminHTML = function (filter) {
    if (P.role !== 'admin') return '';
    var head = P.error ? '<p class="admin-empty-note">' + esc(P.error) + '</p>' : '';
    var rows = P.rows.filter(function (r) { return filter === 'all' || r.status === filter; });
    if (filter !== 'pending') rows = rows.slice().reverse();     // newest first, except the queue
    return head + rows.map(function (r) {
      var who = r.profiles || {}, kid = r.children || {}, id = esc(r.id);
      var age = kid.date_of_birth && FLO.checks ? FLO.checks.age(kid.date_of_birth) : null;
      var contact = [who.full_name, who.email, who.phone].filter(Boolean).join(' · ');
      return '<div class="admin-queue-card' + (r.status !== 'pending' ? ' admin-queue-card--resolved' : '') + '" data-penr="' + id + '">' +
        '<div class="admin-queue-card-top"><div class="admin-queue-type-icon admin-queue-type--kids">🧒</div>' +
        '<div class="admin-queue-info"><p class="admin-queue-name">' + esc(kid.full_name || 'Child') +
          (age != null ? ' <span class="admin-queue-date">(age ' + age + ')</span>' : '') + ' — ' + esc(r.program_name) + '</p>' +
        '<p class="admin-queue-detail">' + esc(trackText(r)) + '</p>' +
        '<p class="admin-queue-date">Parent: ' + esc(contact || 'Unknown') + '</p>' +
        '<p class="admin-queue-date">' + esc(money(r.price_mvr, r.billing_period)) + ' · Submitted ' + esc(fmtDate(r.requested_at)) + '</p>' +
        (r.decline_reason ? '<p class="admin-queue-decline-reason">Reason: ' + esc(r.decline_reason) + '</p>' : '') + '</div>' +
        '<span class="enr-row-end">' + payTag(r) + badge(r.status) + '</span></div>' +
        (r.status === 'pending' ? '<div class="admin-queue-actions"><button type="button" class="btn-queue-approve" data-penr-act="approved">✓ Approve</button>' +
          '<div class="admin-queue-decline-wrap"><button type="button" class="btn-queue-decline" data-penr-act="declined">✕ Decline</button>' +
          '<input type="text" maxlength="300" class="admin-panel-input admin-queue-decline-input" aria-label="Reason for declining" placeholder="Reason for declining (optional)"></div></div>' : '') +
        (r.status === 'approved' ? '<div class="admin-queue-actions">' + moveHTML(r) +
          '<button type="button" class="btn-queue-decline" data-penr-act="cancelled">Cancel sign-up</button></div>' : '') +
        '<p class="enr-msg enr-msg--err" role="alert"></p></div>';
    }).join('');
  };

  function typing() {
    return Array.prototype.some.call(document.querySelectorAll('[data-penr] .admin-queue-decline-input, [data-enr] .admin-queue-decline-input'),
      function (i) { return i.value; });
  }

  function adminChanged(force) {
    var sig = JSON.stringify(P.rows) + P.error;
    if (!force && sig === lastSig) return;
    lastSig = sig;
    if (typeof buildEnrolmentRequestList !== 'function') return;
    // Do not wipe a reason that is being typed.
    if (!force && typing() && !busy) { lastSig = ''; updateEnrBadges(); }
    else buildEnrolmentRequestList();
    if (typeof buildAdminDashboardStats === 'function') buildAdminDashboardStats();
  }

  async function decide(btn) {
    var card = btn.closest('[data-penr]'), act = btn.getAttribute('data-penr-act');
    if (busy || !card) return;
    var id = card.getAttribute('data-penr'), res;
    if (act === 'cancelled' && !window.confirm('Cancel this sign-up? The place becomes free again.')) return;
    busy = true;
    card.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
    if (act === 'move') {
      var sel = card.querySelector('.penr-move');
      res = await rpc('admin_move_program_enrolment', { p_id: id, p_track: sel ? sel.value : '' });
    } else {
      var input = card.querySelector('.admin-queue-decline-input');
      var reason = act === 'declined' && input ? input.value.replace(/[<>"]/g, '').trim() : '';
      res = await rpc('admin_decide_program_enrolment', { p_id: id, p_status: act, p_reason: reason });
    }
    await P.reload();
    busy = false;
    adminChanged(true);
    if (res.error) {
      var again = document.querySelector('[data-penr="' + CSS.escape(id) + '"] .enr-msg');
      if (again) again.textContent = message(res.error); else toast(message(res.error));
    } else toast(act === 'move' ? 'Moved.' : LABEL[act] + '.');
  }

  /* ── Instructor: children's names under each session ── */
  P.fillRoster = async function () {
    var boxes = document.querySelectorAll('#instrRealMine [data-proster]');
    if (!boxes.length || !FLO.sb) return;
    var res = await rpc('instructor_program_roster', {});
    document.querySelectorAll('#instrRealMine [data-proster]').forEach(function (box) {
      if (res.error) { box.textContent = 'Student list could not be loaded.'; return; }
      var names = (res.data || []).filter(function (x) { return x.slot_id === box.getAttribute('data-proster'); })
        .map(function (x) { return x.student_name || 'Student'; });
      box.innerHTML = names.length ? '<p><strong>Children (' + names.length + ')</strong> ' + esc(names.join(', ')) + '</p>' : 'No children yet.';
    });
  };

  /* ── Start, after sign-in ───────────────────────────── */
  P.start = function (role) {
    P.role = role;
    if (role === 'instructor') P.fillRoster(); else P.reload();
    if (!timer) {
      timer = setInterval(tick, POLL_MS);
      document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });
    }
  };
  function tick() {
    if (busy || document.hidden) return;
    if (P.role === 'instructor') P.fillRoster(); else P.reload();
  }

  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target : null;
    if (!t) return;
    var b = t.closest('[data-kid]');
    if (b && isClient()) {
      P.child = b.getAttribute('data-kid');
      say('');
      drawChildPicker();
      checkKidsSelection();
      if (liveFor(P.child, selectedKidsPackage)) say('This child is already signed up for this program.', 'err');
      return;
    }
    b = t.closest('[data-penr-withdraw]');
    if (b && isClient()) { withdraw(b.getAttribute('data-penr-withdraw'), b); return; }
    b = t.closest('[data-penr-act]');
    if (b && P.role === 'admin') { decide(b); return; }
    if (t.closest('input[name="kidsDayOption"]')) {
      say(isClient() && !previewing() && P.child && liveFor(P.child, selectedKidsPackage)
        ? 'This child is already signed up for this program.' : '', 'err');
    }
    // Any click may switch the example preview on or off: recheck the button.
    if (isClient() && typeof checkKidsSelection === 'function') setTimeout(checkKidsSelection, 0);
    if (P.role === 'admin' && t.closest('[data-aview="enrolment-requests"]')) P.reload();
    if (isClient() && t.closest('#clientPortal [data-view], .enrol-tab[data-enrol="kids"]') && !busy) P.reload();
  });
  // The timetable may arrive after the sign-ups; children may change.
  document.addEventListener('flo:studio', function () {
    if (isClient() && P.loaded) drawClient();
  });
})();

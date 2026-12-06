/* =========================================================
   FLO Studio - site-children.js
   Saved child profiles.

   - A client adds a child (girls aged 5 to 12, up to 3), and may
     edit or remove her while the studio has not yet decided.
   - The administrator approves or declines each child, and can
     later remove an approved child.

   The rules are enforced by the database (flo_stage5_children.sql);
   this file shows the screens. Sample information stays separate.
   ========================================================= */
(function () {
  'use strict';

  var FLO = (window.FLO = window.FLO || {});
  var POLL_MS = 60000;
  var COLS = 'id,client_id,status,full_name,date_of_birth,gender,avatar,contact_phone,address,' +
             'emergency_name,emergency_phone,decline_reason,created_at,decided_at';
  var AVATAR_BG = { '🌸': '#e8f4f1', '⭐': '#fdf8e1', '🦋': '#f0edf8', '🌙': '#edf1f8', '🌺': '#fdeef0', '🤍': '#f5f5f5' };
  var CLIENT_LABEL = { pending: 'Awaiting Approval', approved: 'Approved', declined: 'Declined', removed: 'Removed' };
  var ADMIN_LABEL = { pending: 'Pending', approved: 'Approved', declined: 'Declined', removed: 'Removed' };
  var GIRLS_ONLY = 'Sorry, kids’ classes are for girls only.';

  function $(id) { return document.getElementById(id); }
  function esc(v) { return FLO.esc(v); }

  var C = (FLO.children = { role: '', rows: [], error: '', loaded: false, filter: 'pending' });
  var token = 0, busy = false, timer = null, editing = null, lastSig = '';

  /* ── Helpers ────────────────────────────────────────── */
  function isClient() { return C.role === 'client' && !!FLO.account; }
  function previewing() { return $('clientPortal').classList.contains('sample-on'); }

  // Today in Maldives time (UTC+5 all year), as YYYY-MM-DD.
  function today() { return new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10); }
  function ageOf(dob) {
    var t = today().split('-').map(Number), b = String(dob).split('-').map(Number);
    var age = t[0] - b[0];
    if (t[1] < b[1] || (t[1] === b[1] && t[2] < b[2])) age--;
    return age;
  }
  function fmtDate(iso) {
    try {
      return new Date(String(iso).length === 10 ? iso + 'T12:00:00Z' : iso)
        .toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Indian/Maldives' });
    } catch (e) { return ''; }
  }
  function avatar(c, small) {
    var a = AVATAR_BG[c.avatar] ? c.avatar : '🌸';
    return '<div class="child-avatar' + (small ? ' child-avatar--sm' : '') + '" style="background:' + AVATAR_BG[a] + ';">' + a + '</div>';
  }
  function message(err) {
    if (err && err.code === 'P0001') return String(err.message);      // written by our own rules
    return 'Could not reach the server. Please try again.';
  }
  async function rpc(name, args) {
    try { return await FLO.sb.rpc(name, args); } catch (err) { return { error: err }; }
  }
  function toast(text) { if (FLO.toast) FLO.toast(text); }
  function typingReason() {
    return Array.prototype.some.call(document.querySelectorAll('#childList .admin-queue-decline-input'), function (i) { return i.value; });
  }

  /* ── Loading ────────────────────────────────────────── */
  C.reload = async function () {
    if (!FLO.sb || (C.role !== 'client' && C.role !== 'admin')) return;
    var mine = ++token, res;
    try {
      res = C.role === 'admin'
        ? await FLO.sb.from('children').select(COLS + ',profiles(full_name,email,phone)')
            .order('created_at', { ascending: false }).limit(1000)
        : await FLO.sb.from('children').select(COLS).eq('client_id', FLO.account.id)
            .order('created_at', { ascending: true }).limit(50);
    } catch (err) { res = { error: err }; }
    if (mine !== token) return;                     // a newer load has started
    C.error = res.error ? (C.role === 'admin' ? 'Children could not be loaded.' : 'Your children could not be loaded.') +
      ' Please check your connection.' : '';
    if (!res.error) { C.rows = res.data || []; C.loaded = true; }
    if (C.role === 'admin') drawAdmin(); else drawClient();
  };

  /* ── Client: screens ────────────────────────────────── */
  function cardHTML(c) {
    var s = c.status;
    var actions = s === 'pending'
      ? '<button type="button" class="child-view-btn" data-child-edit="' + esc(c.id) + '">Edit</button>' +
        '<button type="button" class="child-view-btn" data-child-remove="' + esc(c.id) + '">Remove</button>'
      : s === 'declined' ? '<button type="button" class="child-view-btn" data-child-remove="' + esc(c.id) + '">Remove</button>' : '';
    return '<div class="child-card child-card--' + esc(s) + '">' + avatar(c) +
      '<div class="child-card-info"><p class="child-name">' + esc(c.full_name) + '</p>' +
      '<p class="child-meta">Age ' + ageOf(c.date_of_birth) + ' · Born ' + esc(fmtDate(c.date_of_birth)) + '</p>' +
      '<span class="child-status child-status--' + esc(s) + '">' + esc(CLIENT_LABEL[s] || s) + '</span>' +
      (s === 'approved' ? programLines(c.id, false) : '') +
      (c.decline_reason ? '<p class="child-meta">Reason: ' + esc(c.decline_reason) + '</p>' : '') +
      (s === 'removed' && !c.decline_reason ? '<p class="child-meta">Removed by the studio. Please contact the studio with any questions.</p>' : '') +
      '</div>' + (actions ? '<div class="child-card-actions">' + actions + '</div>' : '') + '</div>';
  }

  // The programs a child is in (from site-programs.js), one line each.
  function programLines(id, withPrice) {
    var lines = FLO.programs && FLO.programs.linesFor ? FLO.programs.linesFor(id, withPrice) : [];
    return lines.map(function (l) { return '<p class="child-meta child-program-line">' + l + '</p>'; }).join('');
  }

  C.redraw = function () { if (C.role === 'client' && C.loaded) drawClient(); };

  function drawClient() {
    var box = $('clientRealChildren'), mem = $('clientRealChildrenMem');
    if (!box || !mem) return;
    if (C.error && !C.loaded) {
      box.innerHTML = mem.innerHTML = '<p class="admin-empty-note">' + esc(C.error) + '</p>';
      return;
    }
    box.innerHTML = C.rows.length ? C.rows.map(cardHTML).join('')
      : '<p class="admin-empty-note">No children added yet. Use “+ Add Child” to add a daughter aged 5–12; the studio approves each child.</p>';

    var live = C.rows.filter(function (c) { return c.status === 'approved' || c.status === 'pending'; });
    mem.innerHTML = live.length ? live.map(function (c) {
      return '<div class="child-membership-item">' + avatar(c, true) +
        '<div class="child-membership-info"><p class="child-membership-name">' + esc(c.full_name) + '</p>' +
        (c.status === 'approved'
          ? (programLines(c.id, true) || '<p class="child-membership-status">Approved · Not in a program yet. Choose one in Enrolment → Kids Classes.</p>')
          : '<p class="child-membership-status pending-text">Awaiting admin approval</p>') +
        '</div></div>';
    }).join('') : '<p class="admin-empty-note">No children on your account yet.</p>';
    if (FLO.programs && FLO.programs.childrenChanged) FLO.programs.childrenChanged();
  }

  /* ── Client: the Add / Edit form ────────────────────── */
  var FIELDS = { childName: 'full_name', childDob: 'date_of_birth', childGender: 'gender', childContact: 'contact_phone',
                 childAddress: 'address', childEmergencyName: 'emergency_name', childEmergencyPhone: 'emergency_phone' };

  function pickAvatar(a) {
    document.querySelectorAll('#avatarPicker .avatar-option').forEach(function (b) {
      b.classList.toggle('selected', b.getAttribute('data-avatar') === a);
    });
  }

  // Called when "+ Add Child" is clicked (id null) or "Edit" (a pending child).
  C.openForm = function (id) {
    editing = null;
    FLO.clearChecks($('addChildModal'));
    $('childModalTitle').textContent = 'Add a Child';
    $('btnSubmitChild').textContent = 'Submit for Approval →';
    $('btnSubmitChild').disabled = false;
    $('childFormNote').textContent = '';
    if (!isClient() || previewing()) return;        // the sample form keeps its own behaviour

    var c = id && C.rows.filter(function (x) { return x.id === id && x.status === 'pending'; })[0];
    Object.keys(FIELDS).forEach(function (f) { $(f).value = c ? (c[FIELDS[f]] || '') : ''; });
    $('childDob').max = today();
    if (c) {
      editing = c.id;
      $('childModalTitle').textContent = 'Edit ' + c.full_name;
      $('btnSubmitChild').textContent = 'Save Changes';
      pickAvatar(AVATAR_BG[c.avatar] ? c.avatar : '🌸');
    } else {
      $('childContact').value = FLO.account.phone || '';
      pickAvatar('🌸');
    }
    if (FLO.account.status !== 'approved') {
      $('childFormNote').textContent = 'Your account is waiting for the studio’s approval. You can add children once it is approved.';
    }
  };

  // Returns true when this click was handled here. In the example preview the
  // sample form is used instead and nothing is sent.
  C.submit = function () {
    if (!isClient() || previewing()) return false;
    send();
    return true;
  };

  function v(id) { return $(id).value.trim(); }

  async function send() {
    if (busy) return;
    var note = $('childFormNote');
    function stop(text) { note.textContent = text; }

    if (FLO.account.status !== 'approved') return stop('Your account is waiting for the studio’s approval. You can add children once it is approved.');
    var name = v('childName'), dob = $('childDob').value, gender = $('childGender').value;
    if (name.length < 2) return stop('Please enter the child’s full name.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return stop('Please enter the date of birth.');
    if (!gender) return stop('Please select a gender.');
    if (gender !== 'Female') return stop(GIRLS_ONLY);
    var age = ageOf(dob);
    if (dob > today() || age < 5) return stop('Children must be at least 5 years old to enrol.');
    if (age > 12) return stop('Kids’ classes are for ages 5 to 12. Please contact the studio.');
    if (v('childEmergencyName').length < 2) return stop('Please enter an emergency contact name.');
    if (v('childEmergencyPhone').replace(/\D/g, '').length < 7) return stop('Please enter an emergency contact phone number.');
    var all = Object.keys(FIELDS).map(v).join('');
    if (/[<>"]/.test(all)) return stop('Please do not use the characters < > or ".');
    if (!editing && C.rows.filter(function (c) { return c.status === 'pending' || c.status === 'approved'; }).length >= 3) {
      return stop('You can add up to 3 children. Please contact the studio for help.');
    }
    var sel = document.querySelector('#avatarPicker .avatar-option.selected');

    busy = true;
    $('btnSubmitChild').disabled = true;
    stop('Saving…');
    var wasEditing = editing;
    var res = await rpc('save_child', {
      p_id: editing, p_full_name: name, p_date_of_birth: dob, p_gender: gender,
      p_avatar: sel ? sel.getAttribute('data-avatar') : '🌸',
      p_contact_phone: v('childContact'), p_address: v('childAddress'),
      p_emergency_name: v('childEmergencyName'), p_emergency_phone: v('childEmergencyPhone')
    });
    busy = false;
    $('btnSubmitChild').disabled = false;
    if (res.error) { stop(message(res.error)); await C.reload(); return; }

    stop('');
    $('addChildModal').classList.remove('modal-open');
    Object.keys(FIELDS).forEach(function (f) { $(f).value = ''; });
    editing = null;
    toast(wasEditing ? 'Changes saved.' : name + ' has been sent to the studio for approval.');
    await C.reload();
  }

  async function removeChild(id, btn) {
    var c = C.rows.filter(function (x) { return x.id === id; })[0];
    if (!window.confirm('Remove ' + (c ? c.full_name : 'this child') + ' from your account?')) return;
    btn.disabled = true;
    var res = await rpc('remove_child', { p_id: id });
    await C.reload();
    toast(res.error ? message(res.error) : 'Removed.');
  }

  // Messages under each field as soon as it is filled in (sample form too).
  (function () {
    var K = FLO.checks;
    FLO.check($('childName'), K.name);
    FLO.check($('childDob'), function (v, leaving) {
      if (!K.yearDone(v, leaving)) return '';
      var a = K.age(v);
      if (a === null) return 'Please enter a real date.';
      if (v > today()) return 'The date of birth can’t be in the future.';
      if (a < 5) return 'Children must be at least 5 years old to enrol.';
      if (a > 12) return 'Kids’ classes are for ages 5 to 12. Please contact the studio.';
      return '';
    });
    FLO.check($('childContact'), K.phone);
    FLO.check($('childAddress'), K.plain);
    FLO.check($('childEmergencyName'), K.name);
    FLO.check($('childEmergencyPhone'), K.phone);
  })();

  /* ── Administrator ──────────────────────────────────── */
  function setBadges() {
    var n = C.role === 'admin' ? C.rows.filter(function (c) { return c.status === 'pending'; }).length : 0;
    var b = $('childrenBadge');
    if (b) { b.textContent = String(n); b.hidden = !n; }
    if ($('childPendingCount')) $('childPendingCount').textContent = String(n);
  }

  function adminCard(c) {
    var who = c.profiles || {}, id = esc(c.id), s = c.status;
    var parent = [who.full_name, who.email, who.phone].filter(Boolean).join(' · ');
    return '<div class="admin-queue-card' + (s !== 'pending' ? ' admin-queue-card--resolved' : '') + '" data-child="' + id + '">' +
      '<div class="admin-queue-card-top">' + avatar(c, true) +
      '<div class="admin-queue-info"><p class="admin-queue-name">' + esc(c.full_name) + '</p>' +
      '<p class="admin-queue-detail">Age ' + ageOf(c.date_of_birth) + ' · Born ' + esc(fmtDate(c.date_of_birth)) + ' · ' + esc(c.gender) + '</p>' +
      '<p class="admin-queue-date">Parent: ' + esc(parent || 'Unknown') + '</p>' +
      (c.contact_phone || c.address ? '<p class="admin-queue-date">Contact: ' + esc([c.contact_phone, c.address].filter(Boolean).join(' · ')) + '</p>' : '') +
      '<p class="admin-queue-date">Emergency: ' + esc(c.emergency_name + ' · ' + c.emergency_phone) + '</p>' +
      '<p class="admin-queue-date">Added ' + esc(fmtDate(c.created_at)) + '</p>' +
      (c.decline_reason ? '<p class="admin-queue-decline-reason">Reason: ' + esc(c.decline_reason) + '</p>' : '') + '</div>' +
      '<span class="queue-status-badge enr-status--' + esc(s) + '">' + esc(ADMIN_LABEL[s] || s) + '</span></div>' +
      (s === 'pending' ? '<div class="admin-queue-actions"><button type="button" class="btn-queue-approve" data-child-act="approved">✓ Approve</button>' +
        '<div class="admin-queue-decline-wrap"><button type="button" class="btn-queue-decline" data-child-act="declined">✕ Decline</button>' +
        '<input type="text" maxlength="300" class="admin-panel-input admin-queue-decline-input" aria-label="Reason for declining" placeholder="Reason for declining (optional)"></div></div>' : '') +
      (s === 'approved' ? '<div class="admin-queue-actions"><button type="button" class="btn-queue-decline" data-child-act="removed">Remove child</button></div>' : '') +
      '<p class="enr-msg enr-msg--err" role="alert"></p></div>';
  }

  function drawAdmin(force) {
    setBadges();
    var list = $('childList');
    if (!list) return;
    var sig = JSON.stringify(C.rows) + C.error + C.filter;
    if (!force && sig === lastSig) return;
    if (!force && typingReason()) return;           // do not wipe a reason that is being typed
    lastSig = sig;
    var rows = C.rows.filter(function (c) { return C.filter === 'all' || c.status === C.filter; });
    if (C.filter === 'pending') rows.reverse();      // oldest first, so they are handled in order
    var head = C.error ? '<p class="admin-empty-note">' + esc(C.error) + '</p>' : '';
    list.innerHTML = head + (rows.length ? rows.map(adminCard).join('')
      : '<p class="admin-empty-note">No ' + (C.filter === 'all' ? '' : C.filter + ' ') + 'children.</p>');
  }

  async function decide(btn) {
    var card = btn.closest('[data-child]'), act = btn.getAttribute('data-child-act');
    if (busy || !card) return;
    var id = card.getAttribute('data-child');
    if (act === 'removed' && !window.confirm('Remove this child? The parent will see that the studio removed her.')) return;
    var input = card.querySelector('input');
    var reason = act === 'declined' && input ? input.value.replace(/[<>"]/g, '').trim() : '';
    busy = true;
    card.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
    var res = await rpc('admin_decide_child', { p_id: id, p_status: act, p_reason: reason });
    busy = false;
    if (input && !res.error) input.value = '';
    await C.reload();
    drawAdmin(true);
    if (res.error) {
      var again = document.querySelector('[data-child="' + CSS.escape(id) + '"] .enr-msg');
      if (again) again.textContent = message(res.error); else toast(message(res.error));
    } else toast(ADMIN_LABEL[act] + '.');
  }

  /* ── Start, after sign-in ───────────────────────────── */
  C.start = function (role) {
    C.role = role === 'admin' || role === 'client' ? role : '';
    if (!C.role) return;
    C.reload();
    if (!timer) {
      timer = setInterval(tick, POLL_MS);
      document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });
    }
  };
  function tick() {
    if (busy || document.hidden) return;
    if ($('addChildModal').classList.contains('modal-open')) return;
    C.reload();
  }

  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target : null;
    if (!t) return;
    var b = t.closest('[data-child-edit]');
    if (b && isClient()) {
      C.openForm(b.getAttribute('data-child-edit'));
      if (editing) $('addChildModal').classList.add('modal-open');
      return;
    }
    b = t.closest('[data-child-remove]');
    if (b && isClient()) { removeChild(b.getAttribute('data-child-remove'), b); return; }
    b = t.closest('[data-child-act]');
    if (b && C.role === 'admin') { decide(b); return; }
    b = t.closest('[data-child-status]');
    if (b && C.role === 'admin') {
      document.querySelectorAll('[data-child-status]').forEach(function (x) { x.classList.toggle('active', x === b); });
      C.filter = b.getAttribute('data-child-status');
      drawAdmin(true);
      return;
    }
    if (C.role === 'admin' && t.closest('[data-aview="children"]')) C.reload();
  });
})();

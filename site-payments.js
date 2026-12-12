/* =========================================================
   FLO Studio - site-payments.js
   Payment records. Payments are made outside the website; the
   administrator records them here.

   - Administrator: record a payment (amount, date, how, note) and tick
     what it covers: adult class sign-ups (one month each) and kids'
     programs (paid until a date). See what is not yet paid, and the
     payment history. A payment entered by mistake can be deleted.
   - Client: sees "Paid", "Paid until ..." or "Payment due" next to
     each approved sign-up, and their own payment history.

   The rules are enforced by the database (flo_stage7_payments.sql);
   this file shows the screens. Sample information stays separate.
   ========================================================= */
(function () {
  'use strict';

  var FLO = (window.FLO = window.FLO || {});
  var COLS = 'id,client_id,amount_mvr,paid_on,method,note,recorded_at,' +
             'payment_items(kind,enrolment_id,program_enrolment_id,paid_until,label)';
  var METHOD = { cash: 'Cash', transfer: 'Bank transfer', card: 'Card', other: 'Other' };

  function $(id) { return document.getElementById(id); }
  function esc(v) { return FLO.esc(v); }

  var Y = (FLO.payments = { role: '', rows: [], error: '', loaded: false });
  var token = 0, busy = false, amountTouched = false;
  var paidClass = {}, paidUntil = {};     // enrolment id -> true; program sign-up id -> 'YYYY-MM-DD'

  /* ── Dates, in Maldives time (UTC+5 all year) ───────── */
  function today() { return new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10); }
  function monthKey(offset) {
    var d = new Date(Date.now() + 5 * 3600000);
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1)).toISOString().slice(0, 10);
  }
  function fmtDate(iso, opts) {
    try {
      return new Date(String(iso).slice(0, 10) + 'T12:00:00Z')
        .toLocaleDateString('en-GB', opts || { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    } catch (e) { return ''; }
  }
  function monthName(key) { return fmtDate(key, { month: 'long', year: 'numeric', timeZone: 'UTC' }); }
  // Last day of the month that `iso` is in, moved on by `extra` months.
  function monthEnd(iso, extra) {
    var p = iso.split('-').map(Number);
    return new Date(Date.UTC(p[0], p[1] + (extra || 0), 0)).toISOString().slice(0, 10);
  }
  function dayAfter(iso) {
    return new Date(Date.parse(iso + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
  }

  /* ── Helpers ────────────────────────────────────────── */
  function money(n) { return 'MVR ' + Number(n || 0).toLocaleString('en-US'); }
  function message(err) {
    if (err && err.code === 'P0001') return String(err.message);      // written by our own rules
    return 'Could not reach the server. Please try again.';
  }
  async function rpc(name, args) {
    try { return await FLO.sb.rpc(name, args); } catch (err) { return { error: err }; }
  }
  function toast(text) { if (FLO.toast) FLO.toast(text); }
  function pill(kind, text) { return '<span class="pay-pill pay-pill--' + kind + '">' + esc(text) + '</span>'; }

  function index() {
    paidClass = {};
    paidUntil = {};
    Y.rows.forEach(function (p) {
      (p.payment_items || []).forEach(function (i) {
        if (i.enrolment_id) paidClass[i.enrolment_id] = true;
        if (i.program_enrolment_id && i.paid_until &&
            (!paidUntil[i.program_enrolment_id] || i.paid_until > paidUntil[i.program_enrolment_id])) {
          paidUntil[i.program_enrolment_id] = i.paid_until;
        }
      });
    });
  }

  /* ── For other screens: the payment state of a sign-up ─ */
  // kind 'class': an adult sign-up row (enrolments); 'program': a kids' row.
  // Returns '' until payments have loaded, or for sign-ups that are not approved.
  Y.tag = function (kind, r) {
    if (!Y.loaded || !r || r.status !== 'approved') return '';
    if (kind === 'class') return paidClass[r.id] ? pill('paid', 'Paid') : pill('due', 'Payment due');
    var until = paidUntil[r.id];
    return until && until >= today() ? pill('paid', 'Paid until ' + fmtDate(until)) : pill('due', 'Payment due');
  };
  Y.text = function (kind, r) {
    var t = Y.tag(kind, r);
    return t ? t.replace(/<[^>]+>/g, '') : '';
  };

  /* ── Loading ────────────────────────────────────────── */
  Y.reload = async function () {
    if (!FLO.sb || (Y.role !== 'client' && Y.role !== 'admin')) return;
    var mine = ++token, res;
    try {
      res = Y.role === 'admin'
        ? await FLO.sb.from('payments').select(COLS + ',profiles(full_name,email,phone)')
            .order('paid_on', { ascending: false }).order('recorded_at', { ascending: false }).limit(2000)
        : await FLO.sb.from('payments').select(COLS).eq('client_id', FLO.account.id)
            .order('paid_on', { ascending: false }).limit(500);
    } catch (err) { res = { error: err }; }
    if (mine !== token) return;                     // a newer load has started
    Y.error = res.error ? 'Payments could not be loaded. Please check your connection.' : '';
    if (!res.error) { Y.rows = res.data || []; Y.loaded = true; index(); }
    redrawOthers();
    if (Y.role === 'admin') drawAdminLists(); else drawClient();
  };

  // The sign-up screens show the payment state; draw them again.
  function redrawOthers() {
    if (FLO.enrol && FLO.enrol.redraw) FLO.enrol.redraw();
    if (FLO.programs && FLO.programs.redraw) FLO.programs.redraw();
  }

  /* ── Client: payment history in My Enrolment ───────── */
  function itemsText(p) {
    return (p.payment_items || []).map(function (i) {
      return i.label + (i.kind === 'program' && i.paid_until ? ' · until ' + fmtDate(i.paid_until) : '');
    });
  }

  function drawClient() {
    var box = $('clientRealPayments');
    if (!box) return;
    if (Y.error && !Y.loaded) { box.innerHTML = '<div class="portal-section"><p class="admin-empty-note">' + esc(Y.error) + '</p></div>'; return; }
    box.innerHTML = '<div class="portal-section"><h3 class="portal-section-title">Payments</h3>' +
      (Y.rows.length ? '<div class="pay-list">' + Y.rows.map(function (p) {
        return '<div class="pay-row"><div class="pay-row-main"><p class="pay-row-title">' + esc(money(p.amount_mvr)) +
          ' <span class="pay-row-when">· ' + esc(fmtDate(p.paid_on)) + ' · ' + esc(METHOD[p.method] || p.method) + '</span></p>' +
          itemsText(p).map(function (t) { return '<p class="pay-row-item">' + esc(t) + '</p>'; }).join('') +
          (p.note ? '<p class="pay-row-item">Note: ' + esc(p.note) + '</p>' : '') + '</div></div>';
      }).join('') + '</div>' : '<p class="admin-empty-note">No payments recorded yet.</p>') +
      '<p class="enrol-note">Payments are made at the studio or by bank transfer. The studio records them here. ' +
      'If something looks wrong, please contact the studio.</p></div>';
  }

  /* ── Administrator: what can be paid for ────────────── */
  function adultRows() { return (FLO.enrol && FLO.enrol.rows) || []; }
  function kidsRows() { return (FLO.programs && FLO.programs.rows) || []; }

  // Approved sign-ups still to be paid: adult months up to next month that
  // are not paid, and kids' programs not paid up to today.
  function owing(clientId) {
    var last = monthKey(1), t = today();
    var classes = adultRows().filter(function (r) {
      return r.status === 'approved' && !paidClass[r.id] && r.month <= last && (!clientId || r.client_id === clientId);
    }).sort(function (a, b) { return a.month.localeCompare(b.month) || String(a.class_name).localeCompare(b.class_name); });
    var kids = kidsRows().filter(function (r) {
      return r.status === 'approved' && !(paidUntil[r.id] >= t) && (!clientId || r.client_id === clientId);
    });
    return { classes: classes, kids: kids };
  }

  // Everyone with an approved sign-up, for the client list in the form.
  function clients() {
    var map = {};
    adultRows().concat(kidsRows()).forEach(function (r) {
      if (r.status !== 'approved' || map[r.client_id]) return;
      var who = r.profiles || {};
      map[r.client_id] = { id: r.client_id, name: who.full_name || who.email || 'Client', email: who.email || '' };
    });
    return Object.keys(map).map(function (k) { return map[k]; })
      .sort(function (a, b) { return a.name.localeCompare(b.name); });
  }

  function classLabel(r) {
    return r.class_name + ' · ' + r.day + ' ' + (FLO.studio && FLO.studio.fmt12 ? FLO.studio.fmt12(r.time) : r.time) +
      ' · ' + monthName(r.month);
  }
  function kidLabel(r) { return ((r.children && r.children.full_name) || 'Child') + ' · ' + r.program_name; }
  function priceText(n, period) {
    return n == null ? 'price to be confirmed' : money(n) + (period ? ' / ' + period : '');
  }

  // A suggested "paid until" date: the end of the next period not yet paid.
  function suggestUntil(r) {
    var start = paidUntil[r.id] ? dayAfter(paidUntil[r.id]) : monthKey(0);
    if (r.billing_period === 'year') return monthEnd(start, 11);
    if (r.billing_period === 'term') return '';
    return monthEnd(start);
  }

  /* ── Administrator: the form ────────────────────────── */
  function drawForm(clientId) {
    var box = $('payForm');
    if (!box) return;
    var list = clients();
    if (clientId && !list.some(function (c) { return c.id === clientId; })) clientId = '';
    amountTouched = false;
    box.innerHTML =
      '<div class="wsite-field"><label class="wsite-label" for="payClient">Client</label>' +
      (list.length
        ? '<select id="payClient" class="settings-select pay-client"><option value="">Choose a client…</option>' +
          list.map(function (c) {
            return '<option value="' + esc(c.id) + '"' + (c.id === clientId ? ' selected' : '') + '>' +
              esc(c.name + (c.email && c.email !== c.name ? ' · ' + c.email : '')) + '</option>';
          }).join('') + '</select>'
        : '<p class="admin-empty-note">No clients have approved sign-ups yet.</p>') + '</div>' +
      '<div id="payItems"></div>';
    drawItems();
  }

  function drawItems() {
    var box = $('payItems'), sel = $('payClient');
    if (!box) return;
    var id = sel ? sel.value : '';
    if (!id) { box.innerHTML = ''; return; }
    var o = owing(id);
    // Also offer next payments for kids' programs that are already paid up.
    var kids = kidsRows().filter(function (r) { return r.status === 'approved' && r.client_id === id; });
    var dueIds = o.kids.map(function (r) { return r.id; });
    var html = '<p class="wsite-label">What does this payment cover?</p>';
    if (!o.classes.length && !kids.length) html += '<p class="admin-empty-note">Nothing to pay for: this client has no unpaid approved sign-ups.</p>';
    if (o.classes.length) {
      html += '<p class="pay-group-title">Classes (one month each)</p>' + o.classes.map(function (r) {
        return '<label class="pay-tick"><input type="checkbox" data-pay-class="' + esc(r.id) + '" data-price="' + esc(r.price_mvr == null ? '' : r.price_mvr) + '"' +
          (r.month <= monthKey(0) ? ' checked' : '') + '> <span>' + esc(classLabel(r)) +
          ' <span class="pay-tick-price">· ' + esc(priceText(r.price_mvr)) + '</span></span></label>';
      }).join('');
    }
    if (kids.length) {
      html += '<p class="pay-group-title">Kids’ programs</p>' + kids.map(function (r) {
        var due = dueIds.indexOf(r.id) > -1, until = paidUntil[r.id];
        return '<div class="pay-tick pay-tick--kid"><label><input type="checkbox" data-pay-kid="' + esc(r.id) + '" data-price="' + esc(r.price_mvr == null ? '' : r.price_mvr) + '"' +
          (due ? ' checked' : '') + '> <span>' + esc(kidLabel(r)) +
          ' <span class="pay-tick-price">· ' + esc(priceText(r.price_mvr, r.billing_period)) + ' · ' +
          esc(until ? 'paid until ' + fmtDate(until) : 'not paid yet') + '</span></span></label>' +
          '<label class="pay-until">Now paid until <input type="date" class="admin-panel-input" data-pay-until="' + esc(r.id) + '" value="' + esc(suggestUntil(r)) + '"' +
          (until ? ' min="' + esc(dayAfter(until)) + '"' : '') + '></label></div>';
      }).join('');
    }
    html += '<div class="wsite-two pay-fields">' +
      '<div class="wsite-field"><label class="wsite-label" for="payAmount">Amount paid (MVR)</label>' +
        '<input id="payAmount" type="number" min="1" max="1000000" step="1" inputmode="numeric" class="admin-panel-input"></div>' +
      '<div class="wsite-field"><label class="wsite-label" for="payDate">Date paid</label>' +
        '<input id="payDate" type="date" class="admin-panel-input" max="' + today() + '" value="' + today() + '"></div>' +
      '<div class="wsite-field"><label class="wsite-label" for="payMethod">How it was paid</label>' +
        '<select id="payMethod" class="settings-select">' + Object.keys(METHOD).map(function (k) {
          return '<option value="' + k + '"' + (k === 'transfer' ? ' selected' : '') + '>' + METHOD[k] + '</option>';
        }).join('') + '</select></div>' +
      '<div class="wsite-field"><label class="wsite-label" for="payNote">Note (optional)</label>' +
        '<input id="payNote" type="text" maxlength="300" class="admin-panel-input" placeholder="For example: transfer reference"></div></div>' +
      '<div class="wsite-actions"><button type="button" class="btn-queue-approve" id="paySave">Save payment</button>' +
      '<p class="enr-msg" id="payMsg" role="status"></p></div>';
    box.innerHTML = html;
    amountTouched = false;
    suggestAmount();
  }

  function suggestAmount() {
    var input = $('payAmount');
    if (!input || amountTouched) return;
    var total = 0;
    document.querySelectorAll('#payItems [data-pay-class]:checked, #payItems [data-pay-kid]:checked').forEach(function (c) {
      total += Number(c.getAttribute('data-price')) || 0;
    });
    input.value = total || '';
  }

  function say(text, kind) {
    var el = $('payMsg');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'enr-msg' + (kind ? ' enr-msg--' + kind : '');
  }

  async function save() {
    if (busy) return;
    var client = $('payClient') && $('payClient').value;
    var classes = [], programs = [], missing = false;
    document.querySelectorAll('#payItems [data-pay-class]:checked').forEach(function (c) { classes.push(c.getAttribute('data-pay-class')); });
    document.querySelectorAll('#payItems [data-pay-kid]:checked').forEach(function (c) {
      var id = c.getAttribute('data-pay-kid');
      var until = document.querySelector('#payItems [data-pay-until="' + CSS.escape(id) + '"]').value;
      if (!until) missing = true;
      programs.push({ id: id, paid_until: until });
    });
    var amount = Number($('payAmount').value), date = $('payDate').value;
    var note = $('payNote').value.trim();
    if (!client) return say('Please choose a client.', 'err');
    if (!classes.length && !programs.length) return say('Please tick at least one class or program that this payment covers.', 'err');
    if (missing) return say('Please enter a "paid until" date for each ticked program.', 'err');
    if (!(amount > 0) || Math.floor(amount) !== amount || amount > 1000000) return say('Please enter the amount paid, in whole MVR.', 'err');
    if (!date || date > today()) return say('Please enter the date it was paid (not in the future).', 'err');
    if (/[<>"]/.test(note)) return say('Please do not use the characters < > or " in the note.', 'err');

    busy = true;
    $('paySave').disabled = true;
    say('Saving…');
    var res = await rpc('admin_record_payment', {
      p_client_id: client, p_amount: amount, p_paid_on: date, p_method: $('payMethod').value,
      p_note: note, p_classes: classes, p_programs: programs
    });
    busy = false;
    if (res.error) {
      say(message(res.error), 'err');
      if ($('paySave')) $('paySave').disabled = false;
      return;
    }
    await Y.reload();
    drawForm('');
    toast('Payment saved: ' + money(amount) + '.');
  }

  async function remove(id) {
    var p = Y.rows.filter(function (x) { return x.id === id; })[0];
    if (!p || busy) return;
    var who = (p.profiles && (p.profiles.full_name || p.profiles.email)) || 'this client';
    if (!window.confirm('Delete the payment of ' + money(p.amount_mvr) + ' from ' + who + ' on ' + fmtDate(p.paid_on) +
        '? What it covered will show as unpaid again.')) return;
    busy = true;
    var res = await rpc('admin_delete_payment', { p_id: id });
    busy = false;
    await Y.reload();
    if (!res.error && $('payClient') && $('payClient').value === p.client_id) drawItems();
    toast(res.error ? message(res.error) : 'Payment deleted.');
  }

  /* ── Administrator: not yet paid, and history ───────── */
  function drawAdminLists() {
    var due = $('payOwing'), hist = $('payHistory');
    if (!due || !hist) return;
    var head = Y.error ? '<p class="admin-empty-note">' + esc(Y.error) + '</p>' : '';

    var o = owing(''), people = {};
    o.classes.forEach(function (r) { add(r, classLabel(r), r.price_mvr); });
    o.kids.forEach(function (r) { add(r, kidLabel(r) + (paidUntil[r.id] ? ' · was paid until ' + fmtDate(paidUntil[r.id]) : ''), r.price_mvr); });
    function add(r, label, price) {
      var who = r.profiles || {};
      var p = people[r.client_id] || (people[r.client_id] = { id: r.client_id, name: who.full_name || who.email || 'Client', lines: [], total: 0, unknown: false });
      p.lines.push(label);
      if (price == null) p.unknown = true; else p.total += price;
    }
    var list = Object.keys(people).map(function (k) { return people[k]; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    $('payOwingCount').textContent = list.length;
    due.innerHTML = head + (list.length ? list.map(function (p) {
      return '<div class="pay-row"><div class="pay-row-main"><p class="pay-row-title">' + esc(p.name) +
        ' <span class="pay-row-when">· ' + esc(money(p.total) + (p.unknown ? ' + prices to be confirmed' : '')) + '</span></p>' +
        p.lines.map(function (l) { return '<p class="pay-row-item">' + esc(l) + '</p>'; }).join('') + '</div>' +
        '<button type="button" class="wsite-small" data-pay-for="' + esc(p.id) + '">Record payment</button></div>';
    }).join('') : '<p class="admin-empty-note">Everything approved up to next month is paid.</p>');

    var q = ($('paySearch') && $('paySearch').value || '').trim().toLowerCase();
    var rows = Y.rows.filter(function (p) {
      if (!q) return true;
      var who = p.profiles || {};
      return [who.full_name, who.email, who.phone, p.note].concat(itemsText(p)).join(' ').toLowerCase().indexOf(q) > -1;
    });
    hist.innerHTML = (rows.length ? rows.map(function (p) {
      var who = p.profiles || {};
      return '<div class="pay-row"><div class="pay-row-main"><p class="pay-row-title">' + esc(who.full_name || who.email || 'Client') +
        ' <span class="pay-row-when">· ' + esc(money(p.amount_mvr)) + ' · ' + esc(fmtDate(p.paid_on)) + ' · ' + esc(METHOD[p.method] || p.method) + '</span></p>' +
        itemsText(p).map(function (t) { return '<p class="pay-row-item">' + esc(t) + '</p>'; }).join('') +
        (p.note ? '<p class="pay-row-item">Note: ' + esc(p.note) + '</p>' : '') + '</div>' +
        '<button type="button" class="wsite-link-btn" data-pay-del="' + esc(p.id) + '">Delete</button></div>';
    }).join('') : '<p class="admin-empty-note">' + (q ? 'No payments match.' : 'No payments recorded yet.') + '</p>');
  }

  // Opening the Payments view: fresh sign-ups and payments.
  async function openAdmin() {
    var waits = [];
    if (FLO.enrol && FLO.enrol.reload) waits.push(FLO.enrol.reload());
    if (FLO.programs && FLO.programs.reload) waits.push(FLO.programs.reload());
    await Promise.all(waits);
    await Y.reload();
    var sel = $('payClient');
    if (!sel || !sel.value) drawForm('');
  }

  /* ── Start, after sign-in ───────────────────────────── */
  Y.start = function (role) {
    Y.role = role;
    if (role === 'client' || role === 'admin') Y.reload();
  };

  document.addEventListener('change', function (e) {
    var t = e.target;
    if (Y.role !== 'admin' || !t) return;
    if (t.id === 'payClient') { drawItems(); return; }
    if (t.matches && t.matches('#payItems [data-pay-class], #payItems [data-pay-kid]')) { say(''); suggestAmount(); }
  });
  document.addEventListener('input', function (e) {
    var t = e.target;
    if (Y.role !== 'admin' || !t) return;
    if (t.id === 'payAmount') amountTouched = true;
    if (t.id === 'paySearch') drawAdminLists();
    if (t.closest && t.closest('#payItems')) say('');
  });
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target : null;
    if (!t) return;
    if (Y.role === 'admin') {
      if (t.closest('#paySave')) { save(); return; }
      var b = t.closest('[data-pay-del]');
      if (b) { remove(b.getAttribute('data-pay-del')); return; }
      b = t.closest('[data-pay-for]');
      if (b) {
        drawForm(b.getAttribute('data-pay-for'));
        $('payForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      if (t.closest('[data-aview="payments"]')) openAdmin();
    }
    if (Y.role === 'client' && t.closest('#clientPortal [data-view]') && !busy) Y.reload();
  });
})();

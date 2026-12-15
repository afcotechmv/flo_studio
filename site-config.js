/* =========================================================
   FLO Studio — site-config.js
   Connection to Supabase plus the small helper layer used by
   the public site (read) and the Website admin editor (write).

   The key below is a PUBLISHABLE key. It is designed to sit in
   public browser code. What protects the content is the set of
   Row Level Security policies created by flo_supabase_setup.sql:
   anyone may read, only emails listed in admin_roles may write.

   NEVER put a secret key, a service_role key or the database
   password in this file.
   ========================================================= */
(function () {
  'use strict';

  /* ── Live or test copy ──────────────────────────────────
     The site decides by the address it is opened from. On one of the
     LIVE_HOSTS it is the studio's real website: it uses the live database,
     and the Demo label, sample requests, "preview example information" and
     unfinished screens (waitlists, sub requests) are hidden.
     Anywhere else (the test address, this computer) it is the test copy:
     test database, demo parts shown.
     When the studio's own domain is ready, add it (with and without www). */
  var LIVE_HOSTS = [
    'flo-studio.flostudiomv.workers.dev'   // Cloudflare (studio's account)
  ];
  var LIVE = LIVE_HOSTS.indexOf(String(window.location.hostname).toLowerCase()) > -1;

  var DB = LIVE
    ? { url: 'https://rpheawjooznwfrokgfce.supabase.co', key: 'sb_publishable_e-GF4IOVfE1ipy8smbfgiA_KpKWn1_Y' }   // live (studio's project)
    : { url: 'https://aacquxvvxybjkwjsjqwc.supabase.co', key: 'sb_publishable_yH9gEPwtqjp2H1-AK4CJPA_nkpVtNTV' };  // test
  var SUPABASE_URL = DB.url;
  var SUPABASE_KEY = DB.key;
  var BUCKET = 'site-images';
  var ROLE_KEY = 'flo_last_portal';

  var FLO = (window.FLO = window.FLO || {});
  FLO.LIVE = LIVE;
  if (LIVE) {
    document.documentElement.classList.add('flo-live');
    if (typeof pendingEnrolments !== 'undefined') pendingEnrolments.length = 0;
    if (typeof pendingSubRequests !== 'undefined') pendingSubRequests.length = 0;
  }

  /* ── Arriving from a "reset your password" email ───────
     Read the address before the Supabase client clears it.
     recovering: the link is good, so ask for a new password.
     recoveryError: the link has expired or was already used. */
  (function () {
    var h = String(window.location.hash || '') + '&' + String(window.location.search || '');
    FLO.recovering = /(^|[#&?])type=recovery(&|$)/.test(h);
    FLO.recoveryError = /(^|[#&?])error_code=/.test(h) || /(^|[#&?])error=access_denied/.test(h);
  })();

  /* ── Client ─────────────────────────────────────────── */
  FLO.sb = null;
  try {
    if (window.supabase && window.supabase.createClient) {
      FLO.sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
    } else {
      console.warn('FLO: Supabase library did not load; site will use built-in content.');
    }
  } catch (err) {
    console.warn('FLO: could not start Supabase client.', err);
  }

  /* ── Small utilities ────────────────────────────────── */
  /* ── Pop-ups: a drag that starts inside should not close them ──
     Pop-ups close when their dark background is clicked. If someone selects
     text in a field and lets go of the mouse over the background, the browser
     also reports a click on the background. That click is ignored here when
     the press began inside the pop-up. Backgrounds are full-screen layers
     with position: fixed, so this covers every pop-up on the site. */
  var pressedOn = null;
  window.addEventListener('pointerdown', function (e) { pressedOn = e.target; }, true);
  window.addEventListener('click', function (e) {
    var t = e.target, from = pressedOn;
    pressedOn = null;
    if (!from || from === t || !(t instanceof Element) || !t.contains(from)) return;
    if (getComputedStyle(t).position !== 'fixed') return;
    e.stopImmediatePropagation();
  }, true);

  /* ── Field checks while typing ─────────────────────────
     FLO.check(input, test): test(value, leaving) returns a message, or ''
     when the value is fine. The message appears under the field when the
     person finishes the field (change / leaving it), and disappears as soon
     as they correct it. Empty fields are left to the form's own Submit check.
     "leaving" is true when the person has left the field, so a test can wait
     until then for things that look wrong only half-way through typing
     (such as a date's year). */
  function showFieldError(el, msg) {
    // A password box sits inside a wrapper with its Show button: put the message after both.
    var at = el.parentNode && el.parentNode.classList && el.parentNode.classList.contains('pw-wrap') ? el.parentNode : el;
    var box = at.nextElementSibling;
    if (!box || !box.classList.contains('field-error')) box = null;
    if (!msg) {
      el.classList.remove('is-invalid');
      el.removeAttribute('aria-invalid');
      if (box) box.remove();
      return;
    }
    if (!box) {
      box = document.createElement('p');
      box.className = 'field-error';
      box.setAttribute('role', 'alert');
      at.insertAdjacentElement('afterend', box);
    }
    box.textContent = msg;
    el.classList.add('is-invalid');
    el.setAttribute('aria-invalid', 'true');
  }
  FLO.check = function (el, test) {
    if (!el || el.getAttribute('data-checked')) return;
    el.setAttribute('data-checked', '1');
    function run(leaving) {
      var v = String(el.value || '').trim();
      showFieldError(el, v ? (test(v, leaving) || '') : '');
    }
    el.addEventListener('change', function () { run(false); });
    el.addEventListener('blur', function () { run(true); });
    el.addEventListener('input', function () { if (el.classList.contains('is-invalid')) run(false); });
  };
  // Removes every message in a form, e.g. when it is opened again.
  FLO.clearChecks = function (root) {
    if (!root) return;
    root.querySelectorAll('.is-invalid').forEach(function (el) { showFieldError(el, ''); });
  };
  // Shared tests.
  FLO.checks = {
    // Age in whole years on today's date in the Maldives, or null if not a real date.
    age: function (iso) {
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
      if (!m) return null;
      var t = new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10).split('-').map(Number);
      var age = t[0] - Number(m[1]);
      if (t[1] < Number(m[2]) || (t[1] === Number(m[2]) && t[2] < Number(m[3]))) age--;
      return age;
    },
    // A year still being typed (0002, 0020, 0201) is not judged until the field is left.
    yearDone: function (iso, leaving) { return leaving || Number(String(iso).slice(0, 4)) >= 1900; },
    phone: function (v) {
      if (/[<>"]/.test(v)) return 'Please do not use the characters < > or ".';
      return v.replace(/\D/g, '').length < 7 ? 'Please enter a full phone number, at least 7 digits.' : '';
    },
    name: function (v) {
      if (/[<>"]/.test(v)) return 'Please do not use the characters < > or ".';
      return v.length < 2 ? 'Please enter the full name.' : '';
    },
    plain: function (v) { return /[<>"]/.test(v) ? 'Please do not use the characters < > or ".' : ''; },
    email: function (v) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? '' : 'Please enter a valid email address, like name@example.com.'; }
  };

  FLO.esc = function (value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  };

  // Only allow links that are safe to place in an href.
  FLO.safeHref = function (value) {
    var v = String(value || '').trim();
    if (/^(#|https?:\/\/|mailto:|tel:)/i.test(v)) return v;
    return '#';
  };

  // Only allow image addresses that are safe to place in a src / url().
  FLO.safeImageUrl = function (value) {
    var v = String(value || '').trim();
    if (/^https:\/\/[^\s"'()<>]+$/i.test(v)) return v;
    if (/^images\/[A-Za-z0-9_\-./]+$/.test(v)) return v;
    return '';
  };

  FLO.clone = function (obj) {
    return JSON.parse(JSON.stringify(obj));
  };

  /* ── Settings (key / value table) ───────────────────── */
  FLO.settings = {
    get: async function (key) {
      if (!FLO.sb) return { ok: false, value: null, error: 'offline' };
      try {
        var res = await FLO.sb.from('site_settings').select('value').eq('key', key).maybeSingle();
        if (res.error) return { ok: false, value: null, error: res.error.message };
        return { ok: true, value: res.data ? res.data.value : null };
      } catch (err) {
        return { ok: false, value: null, error: String(err && err.message || err) };
      }
    },
    set: async function (key, value) {
      if (!FLO.sb) return { ok: false, error: 'The service could not be reached. Please reload and try again.' };
      try {
        var res = await FLO.sb
          .from('site_settings')
          .upsert({ key: key, value: value, updated_at: new Date().toISOString() });
        if (res.error) {
          var code = res.error.code || '';
          if (code === '42501' || /row-level security/i.test(res.error.message || '')) {
            return {
              ok: false,
              error: 'Not permitted. Sign out and in again, and make sure this account is listed in admin_roles.'
            };
          }
          return { ok: false, error: res.error.message };
        }
        return { ok: true };
      } catch (err) {
        return { ok: false, error: String(err && err.message || err) };
      }
    }
  };

  /* ── Admin authentication ───────────────────────────── */
  FLO.adminLogin = async function (email, password) {
    if (!FLO.sb) {
      return { ok: false, message: 'The admin service could not be loaded. Check your internet connection and reload the page.' };
    }
    var res;
    try {
      res = await FLO.sb.auth.signInWithPassword({ email: email, password: password });
    } catch (err) {
      return { ok: false, message: 'Could not reach the server. Please try again.' };
    }
    if (res.error) {
      var msg = String(res.error.message || '');
      if (res.error.status === 400 || /invalid login credentials/i.test(msg)) {
        return { ok: false, message: 'Incorrect email or password.' };
      }
      return { ok: false, message: 'Could not reach the server. Please try again.' };
    }
    // The signed-in account must be listed in admin_roles. The policy lets
    // a user read only their own row, so this returns one row or none.
    var role = await FLO.sb.from('admin_roles').select('email').maybeSingle();
    if (role.error || !role.data) {
      try { await FLO.sb.auth.signOut(); } catch (e) { /* ignore */ }
      return { ok: false, message: 'This account is not set up as a FLO administrator.' };
    }
    return { ok: true, email: role.data.email };
  };

  FLO.signOut = async function () {
    if (!FLO.sb) return;
    try { await FLO.sb.auth.signOut(); } catch (e) { /* ignore */ }
    // Forget the stored sign-in even when the server could not be reached,
    // so that a reload never brings a signed-out person back in.
    try {
      window.localStorage.removeItem(ROLE_KEY);
      window.localStorage.removeItem('sb-' + SUPABASE_URL.split('//')[1].split('.')[0] + '-auth-token');
    } catch (e) { /* ignore */ }
  };

  // The portal last opened, so that a refresh returns to it.
  FLO.rememberRole = function (role) {
    try { window.localStorage.setItem(ROLE_KEY, role); } catch (e) { /* ignore */ }
  };

  // After a page load: the portal this signed-in person may return to, or ''.
  // The database is asked again, so a removed account does not get back in.
  FLO.resumeRole = async function () {
    var role = '';
    try { role = window.localStorage.getItem(ROLE_KEY) || ''; } catch (e) { /* ignore */ }
    if (!FLO.sb || !role || FLO.recovering) return '';
    try {
      var s = await FLO.sb.auth.getSession();
      var user = s.data && s.data.session && s.data.session.user;
      if (!user) return '';
      if (role === 'admin') {
        var a = await FLO.sb.from('admin_roles').select('email').maybeSingle();
        return !a.error && a.data ? 'admin' : '';
      }
      var res = await FLO.accountResume(user.id);
      return res.ok && res.role === role ? role : '';
    } catch (err) { return ''; }
  };

  /* ── Image upload (with in-browser compression) ─────── */
  function loadBitmap(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('That file is not a readable image.')); };
      img.src = url;
    });
  }

  // Resize so the longest side is at most maxDim. PNG stays PNG so
  // transparency (class icons) is preserved; everything else becomes JPEG.
  async function compress(file, maxDim, quality, forceJpeg) {
    if (file.type === 'image/gif' && !forceJpeg) return { blob: file, ext: 'gif', type: 'image/gif' };
    var img = await loadBitmap(file);
    var scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    var w = Math.max(1, Math.round(img.width * scale));
    var h = Math.max(1, Math.round(img.height * scale));
    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var ctx2d = canvas.getContext('2d');
    if (forceJpeg) { ctx2d.fillStyle = '#ffffff'; ctx2d.fillRect(0, 0, w, h); }
    ctx2d.drawImage(img, 0, 0, w, h);
    var keepPng = file.type === 'image/png' && !forceJpeg;
    var outType = keepPng ? 'image/png' : 'image/jpeg';
    var blob = await new Promise(function (resolve) {
      canvas.toBlob(resolve, outType, quality);
    });
    if (!blob) throw new Error('Could not process that image.');
    return { blob: blob, ext: keepPng ? 'png' : 'jpg', type: outType };
  }

  /**
   * Upload an image to the site-images bucket.
   * folder: e.g. 'hero', 'classes', 'team', 'events'
   * opts:   { maxDim: 1600, quality: 0.85 }
   * Returns { ok, url, path } or { ok:false, error }.
   */
  FLO.uploadImage = async function (file, folder, opts) {
    opts = opts || {};
    if (!FLO.sb) return { ok: false, error: 'The service could not be reached.' };
    if (!file || !/^image\/(png|jpe?g|webp|gif)$/i.test(file.type || '')) {
      return { ok: false, error: 'Please choose a PNG, JPG, WebP or GIF image.' };
    }
    try {
      var out = await compress(file, opts.maxDim || 1600, opts.quality || 0.85);
      if (out.blob.size > 5 * 1024 * 1024) {
        return { ok: false, error: 'That image is still over 5 MB after compression. Please choose a smaller one.' };
      }
      var path = folder + '/' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.' + out.ext;
      var up = await FLO.sb.storage.from(BUCKET).upload(path, out.blob, {
        cacheControl: '31536000',
        contentType: out.type,
        upsert: false
      });
      if (up.error) {
        if (/row-level security|not allowed|unauthorized/i.test(up.error.message || '')) {
          return { ok: false, error: 'Upload not permitted. Sign out and in again with the admin account.' };
        }
        return { ok: false, error: up.error.message };
      }
      var pub = FLO.sb.storage.from(BUCKET).getPublicUrl(path);
      return { ok: true, url: pub.data.publicUrl, path: path };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  };

  /* ── Public address of a stored file ────────────────── */
  FLO.storageUrl = function (path) {
    return SUPABASE_URL + '/storage/v1/object/public/' + BUCKET + '/' + path;
  };

  // A gallery photo is stored as one path, e.g. "events/abc123.jpg". Its small
  // thumbnail sits beside it with "-t" added: "events/abc123-t.jpg".
  FLO.thumbPath = function (path) {
    return String(path).replace(/(\.[a-z]+)$/i, '-t$1');
  };
  FLO.isGalleryPath = function (path) {
    return /^events\/[A-Za-z0-9_-]+\.(jpg|png|webp|gif)$/.test(String(path || ''));
  };

  /**
   * Upload a gallery photo as a pair: the full image (up to 1600 px) and a small
   * thumbnail (up to 480 px), both JPEG. Returns { ok, path } or { ok:false, error }.
   */
  FLO.uploadImageSet = async function (file, folder) {
    if (!FLO.sb) return { ok: false, error: 'The service could not be reached.' };
    if (!file || !/^image\/(png|jpe?g|webp|gif)$/i.test(file.type || '')) {
      return { ok: false, error: 'Please choose a PNG, JPG, WebP or GIF image.' };
    }
    try {
      var full = await compress(file, 1600, 0.82, true);
      var thumb = await compress(file, 480, 0.75, true);
      if (full.blob.size > 5 * 1024 * 1024) {
        return { ok: false, error: 'That image is still over 5 MB after compression. Please choose a smaller one.' };
      }
      var base = folder + '/' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
      var path = base + '.jpg';
      var opts = { cacheControl: '31536000', contentType: 'image/jpeg', upsert: false };
      var a = await FLO.sb.storage.from(BUCKET).upload(path, full.blob, opts);
      if (a.error) {
        if (/row-level security|not allowed|unauthorized/i.test(a.error.message || '')) {
          return { ok: false, error: 'Upload not permitted. Sign out and in again with the admin account.' };
        }
        return { ok: false, error: a.error.message };
      }
      var b = await FLO.sb.storage.from(BUCKET).upload(base + '-t.jpg', thumb.blob, opts);
      if (b.error) return { ok: false, error: b.error.message };
      return { ok: true, path: path };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  };
})();

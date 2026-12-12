(function () {
  'use strict';

  var UI_KEY = 'diario-ui-v1';
  var CFG_KEY = 'diario-fb-config';
  var FLUSH_MS = 1200;
  var OFFLINE_MSG = 'Sin conexión. Podés seguir escribiendo; se guarda y se sincroniza cuando vuelva internet.';
  var DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
  var MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  var NS = 'http://www.w3.org/2000/svg';
  var PATHS = { plus: '<path d="M12 5v14M5 12h14"/>', right: '<path d="M9.5 6l6 6-6 6"/>' };
  var CFG_KEYS = ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId', 'measurementId'];
  var DEFAULT_SECS = [
    { id: 's1', name: 'Día a día', order: 0 },
    { id: 's2', name: 'Ideas', order: 1 },
    { id: 's3', name: 'Proyectos', order: 2 }
  ];

  var S = { sections: [], pages: [], cur: {}, sec: null, view: 'write', renaming: null };
  var auth = null, fs = null, user = null;
  var ready = false, secGot = false, pageGot = false, secAuth = false, pageAuth = false;
  var errNote = '', acctNote = '', loadNote = '', shown = null, loadTimer = null;
  var unsubs = [], timers = new Map(), installEvt = null, authMode = 'in';

  function $(id) { return document.getElementById(id); }

  function el(tag, props) {
    var n = document.createElement(tag);
    if (props) Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') n.className = v;
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : String(v));
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c === null || c === undefined || c === false) continue;
      n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return n;
  }

  function icon(name, size, sw) {
    var s = document.createElementNS(NS, 'svg');
    s.setAttribute('width', size); s.setAttribute('height', size);
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none');
    s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', sw);
    s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = PATHS[name];
    return s;
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function newId(p) { return p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function sortBy(a) { return a.slice().sort(function (x, y) { return (x.order - y.order) || (x.id < y.id ? -1 : 1); }); }
  function secPages(sid) { return sortBy(S.pages.filter(function (p) { return p.sec === sid; })); }
  function curSection() { return S.sections.find(function (s) { return s.id === S.sec; }) || S.sections[0] || null; }
  function curPage() {
    var s = curSection(); if (!s) return null;
    var list = secPages(s.id); if (!list.length) return null;
    var id = S.cur[s.id];
    return list.find(function (p) { return p.id === id; }) || list[list.length - 1];
  }
  function editable() { return ready; }

  function dateLabel(iso) {
    var d = iso ? new Date(iso) : new Date(), n = new Date();
    var t = DIAS[d.getDay()] + ' ' + d.getDate() + ' de ' + MESES[d.getMonth()];
    if (d.getFullYear() !== n.getFullYear()) t += ' de ' + d.getFullYear();
    return t;
  }
  function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
  function lastLabel(sid) {
    var isos = secPages(sid).map(function (p) { return p.iso; }).filter(Boolean);
    if (!isos.length) return 'todavía sin escribir';
    var last = isos.reduce(function (a, b) { return b > a ? b : a; });
    var d = new Date(last), n = new Date(), y = new Date(n);
    y.setDate(n.getDate() - 1);
    if (sameDay(d, n)) return 'última hoy';
    if (sameDay(d, y)) return 'última ayer';
    return 'última el ' + d.getDate() + ' de ' + MESES[d.getMonth()];
  }
  function plural(n) { return n + ' ' + (n === 1 ? 'página' : 'páginas'); }

  function isIOS() {
    var ua = navigator.userAgent || '';
    return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  }

  /* ---------- estado de este dispositivo (qué sección y página mirás) ---------- */
  function loadUi() {
    try {
      var u = JSON.parse(localStorage.getItem(UI_KEY) || 'null');
      if (u) { S.sec = u.sec || null; S.cur = u.cur && typeof u.cur === 'object' ? u.cur : {}; }
    } catch (e) {}
  }
  function saveUi() {
    try { localStorage.setItem(UI_KEY, JSON.stringify({ sec: S.sec, cur: S.cur })); } catch (e) {}
  }

  /* ---------- configuración de Firebase ---------- */
  function validCfg(c) { return !!(c && typeof c === 'object' && c.apiKey && c.projectId && c.appId); }
  function getConfig() {
    try {
      var c = JSON.parse(localStorage.getItem(CFG_KEY) || 'null');
      if (validCfg(c)) return c;
    } catch (e) {}
    return validCfg(window.DIARIO_FIREBASE) ? window.DIARIO_FIREBASE : null;
  }
  function parseCfg(text) {
    var out = {}, re = /["']?(\w+)["']?\s*:\s*["']([^"']+)["']/g, m;
    while ((m = re.exec(text))) { if (CFG_KEYS.indexOf(m[1]) >= 0) out[m[1]] = m[2].trim(); }
    if (!out.authDomain && out.projectId) out.authDomain = out.projectId + '.firebaseapp.com';
    return validCfg(out) ? out : null;
  }

  /* ---------- pantallas ---------- */
  function screen(name) {
    document.body.setAttribute('data-screen', name);
    var map = { boot: 'gBoot', setup: 'gSetup', auth: 'gAuth' };
    ['gBoot', 'gSetup', 'gAuth'].forEach(function (id) { $(id).hidden = (id !== map[name]); });
  }
  function paintStatus() {
    $('status').textContent = errNote || (!navigator.onLine ? OFFLINE_MSG : '') || loadNote;
  }

  /* ---------- escritura ---------- */
  function onWriteErr(e) {
    var code = e && e.code;
    if (code === 'permission-denied') errNote = 'Firestore no dejó guardar. Revisá que las reglas estén publicadas (paso 4 del LEEME).';
    else if (code === 'invalid-argument' || code === 'resource-exhausted') errNote = 'No se pudo guardar esta página (es demasiado larga). Pasá a una página nueva.';
    paintStatus();
  }
  function writeSection(s) {
    if (!fs || !user) return;
    FB.setDoc(FB.doc(fs, 'users', user.uid, 'sections', s.id), { name: s.name, order: s.order }).catch(onWriteErr);
  }
  function writePage(p) {
    if (!fs || !user) return;
    FB.setDoc(FB.doc(fs, 'users', user.uid, 'pages', p.id), { sec: p.sec, order: p.order, iso: p.iso || null, text: p.text }).catch(onWriteErr);
  }
  function touch(id) {
    clearTimeout(timers.get(id));
    timers.set(id, setTimeout(function () { flushPage(id); }, FLUSH_MS));
  }
  function flushPage(id) {
    clearTimeout(timers.get(id)); timers.delete(id);
    var p = S.pages.find(function (x) { return x.id === id; });
    if (p) writePage(p);
  }
  function flushAll() { Array.from(timers.keys()).forEach(flushPage); }

  /* ---------- secciones y páginas ---------- */
  function addPageRecord(secId, id, iso) {
    var order = secPages(secId).reduce(function (m, p) { return Math.max(m, p.order); }, -1) + 1;
    var p = { id: id, sec: secId, order: order, iso: iso, text: '' };
    S.pages.push(p);
    writePage(p);
    return p;
  }
  function addSection() {
    if (!editable()) return;
    var id = newId('s');
    var order = S.sections.reduce(function (m, s) { return Math.max(m, s.order); }, -1) + 1;
    var s = { id: id, name: 'Sección ' + (S.sections.length + 1), order: order };
    S.sections.push(s);
    writeSection(s);
    addPageRecord(id, 'p-' + id, null);
    S.sec = id; S.view = 'write'; S.renaming = id;
    saveUi();
    renderAll();
  }
  function newPage() {
    if (!editable()) return;
    var s = curSection(); if (!s) return;
    var p = addPageRecord(s.id, newId('p'), new Date().toISOString());
    S.cur[s.id] = p.id;
    saveUi();
    renderAll();
    var ta = $('entry'); if (!ta.readOnly) ta.focus();
  }
  function selectPage(id) { S.cur[S.sec] = id; saveUi(); renderAll(); }
  function go(d) {
    var s = curSection(), p = curPage(); if (!s || !p) return;
    var list = secPages(s.id), i = list.findIndex(function (x) { return x.id === p.id; }) + d;
    if (i < 0 || i >= list.length) return;
    S.cur[s.id] = list[i].id; saveUi(); renderAll();
  }
  function onSectionClick(id) {
    if (id === S.sec) { if (editable()) { S.renaming = id; renderAll(); } return; }
    S.sec = id; S.view = 'write'; saveUi(); renderAll();
  }

  /* ---------- dibujo ---------- */
  function renamer(s, cls) {
    var inp = el('input', { class: cls, type: 'text', value: s.name, maxlength: '40', 'aria-label': 'Nombre de la sección' });
    var done = false;
    function finish(save) {
      if (done) return; done = true;
      var v = inp.value.trim();
      S.renaming = null;
      var cs = S.sections.find(function (x) { return x.id === s.id; });
      if (save && cs && v && v !== cs.name) { cs.name = v; writeSection(cs); }
      renderAll();
    }
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') finish(false);
    });
    inp.addEventListener('blur', function () { finish(true); });
    setTimeout(function () { inp.focus(); inp.select(); }, 0);
    return inp;
  }

  function renderTabs() {
    var box = $('tabs'); box.textContent = '';
    var cs = curSection();
    S.sections.forEach(function (s) {
      var active = !!cs && s.id === cs.id;
      if (S.renaming === s.id) { box.append(renamer(s, 'tab-input')); return; }
      box.append(el('button', {
        class: 'tab' + (active ? ' on' : ''), type: 'button', 'aria-pressed': String(active),
        title: active ? 'Tocá de nuevo para cambiar el nombre' : null,
        onclick: function () { onSectionClick(s.id); }
      }, s.name));
    });
    var on = box.querySelector('.tab.on');
    if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function renderSide() {
    var box = $('sideList'); box.textContent = '';
    var cp = curPage(), cs = curSection();
    S.sections.forEach(function (s) {
      var active = !!cs && s.id === cs.id, pages = secPages(s.id), item = el('div');
      if (S.renaming === s.id) {
        item.append(el('div', { class: 'secrow on' }, renamer(s, 'row-input'), el('span', { class: 'count' }, String(pages.length))));
      } else {
        item.append(el('button', {
          class: 'secrow' + (active ? ' on' : ''), type: 'button',
          title: active ? 'Tocá de nuevo para cambiar el nombre' : null,
          onclick: function () { onSectionClick(s.id); }
        }, el('span', { class: 'nm' }, s.name), el('span', { class: 'count' }, String(pages.length))));
      }
      if (active) {
        var wrap = el('div', { class: 'pages' }), seen = {};
        pages.forEach(function (p) {
          var lab = dateLabel(p.iso);
          seen[lab] = (seen[lab] || 0) + 1;
          if (seen[lab] > 1) lab += ' (' + seen[lab] + ')';
          wrap.append(el('button', {
            class: 'pagerow' + (cp && cp.id === p.id ? ' on' : ''), type: 'button',
            onclick: function () { selectPage(p.id); }
          }, lab));
        });
        wrap.append(el('button', { class: 'addpage', type: 'button', onclick: newPage }, icon('plus', 16, 2), 'Nueva página'));
        item.append(wrap);
      }
      box.append(item);
    });
  }

  function renderSecView() {
    var rows = $('svRows'); rows.textContent = '';
    S.sections.forEach(function (s) {
      var n = secPages(s.id).length;
      rows.append(el('button', {
        class: 'sv-row', type: 'button',
        onclick: function () { S.sec = s.id; S.view = 'write'; saveUi(); renderAll(); }
      }, el('div', { class: 'sv-info' },
        el('span', { class: 'sv-name' }, s.name),
        el('span', { class: 'sv-meta' }, plural(n) + ' · ' + lastLabel(s.id))
      ), icon('right', 20, 1.6)));
    });
    $('svTotal').textContent = plural(S.pages.length) + ' en total';
  }

  function renderMeta() {
    var s = curSection(), p = curPage();
    if (!s || !p) {
      $('dateLabel').textContent = s ? dateLabel(null) : '';
      $('pageNum').textContent = '';
      $('prev').disabled = true; $('prevW').disabled = true;
      $('next').disabled = true; $('nextW').disabled = true;
      $('newPage').disabled = !editable() || !s;
      return;
    }
    var list = secPages(s.id), i = list.findIndex(function (x) { return x.id === p.id; });
    $('dateLabel').textContent = dateLabel(p.iso);
    $('pageNum').textContent = 'Página ' + (i + 1) + ' de ' + list.length;
    var first = i <= 0, last = i >= list.length - 1;
    $('prev').disabled = first; $('prevW').disabled = first;
    $('next').disabled = last; $('nextW').disabled = last;
    $('newPage').disabled = !editable();
  }

  function autosize() {
    var ta = $('entry'), sh = $('sheet');
    var lh = parseFloat(getComputedStyle(ta).lineHeight) || 32;
    var st = sh.scrollTop;
    ta.style.height = 'auto';
    ta.style.height = Math.max(sh.clientHeight, Math.ceil(ta.scrollHeight / lh) * lh) + 'px';
    sh.scrollTop = st;
  }

  function syncEditor() {
    var ta = $('entry'), p = curPage(), ed = editable();
    ta.readOnly = !ed;
    ta.placeholder = ed ? 'Empezá a escribir…' : (errNote ? '' : 'Cargando tu diario…');
    if (!p) { ta.value = ''; shown = null; autosize(); return; }
    if (shown !== p.id) { ta.value = p.text; shown = p.id; $('sheet').scrollTop = 0; }
    else if (ta.value !== p.text && !timers.has(p.id)) {
      var a = ta.selectionStart, b = ta.selectionEnd, foc = document.activeElement === ta;
      ta.value = p.text;
      if (foc) { var n = p.text.length; try { ta.setSelectionRange(Math.min(a, n), Math.min(b, n)); } catch (e) {} }
    }
    autosize();
  }

  function renderAcct() {
    ['sideAcct', 'svAcct'].forEach(function (id) {
      var box = $(id); if (!box) return;
      box.textContent = '';
      if (!user) return;
      box.append(el('span', { class: 'acct-mail' }, user.email || ''));
      var row = el('div', { class: 'acct-row' });
      if (installEvt) row.append(el('button', { class: 'link', type: 'button', onclick: doInstall }, 'Instalar app'));
      row.append(el('button', { class: 'link', type: 'button', onclick: doSignOut }, 'Cerrar sesión'));
      box.append(row);
      if (acctNote) box.append(el('span', { class: 'acct-hint', role: 'alert' }, acctNote));
      if (isIOS() && !isStandalone()) box.append(el('span', { class: 'acct-hint' }, 'Para instalarla: Compartir → Añadir a pantalla de inicio.'));
    });
  }

  function renderAll() {
    $('app').setAttribute('data-view', S.view);
    // la página que estás viendo queda fija: si otro dispositivo agrega una, no te mueve
    var pin = curPage();
    if (pin && S.cur[pin.sec] !== pin.id) { S.cur[pin.sec] = pin.id; saveUi(); }
    paintStatus();
    renderTabs(); renderSide(); renderSecView(); renderMeta(); syncEditor(); renderAcct();
  }

  /* ---------- instalar y cerrar sesión ---------- */
  function doInstall() {
    if (!installEvt) return;
    var e = installEvt;
    e.prompt();
    Promise.resolve(e.userChoice).then(function () { installEvt = null; renderAcct(); }, function () {});
  }
  async function doSignOut() {
    flushAll();
    acctNote = '';
    var ok = false;
    try {
      ok = await Promise.race([FB.waitForPendingWrites(fs).then(function () { return true; }), sleep(4000).then(function () { return false; })]);
    } catch (e) { ok = false; }
    if (!ok) {
      acctNote = 'Hay cambios sin sincronizar. Conectate a internet y probá de nuevo.';
      renderAcct();
      return;
    }
    stopSync();
    try { await FB.signOut(auth); } catch (e) {}
    try { await FB.terminate(fs); await FB.clearIndexedDbPersistence(fs); } catch (e) {}
    location.reload();
  }

  /* ---------- sincronización ---------- */
  function seedDefaults() {
    DEFAULT_SECS.forEach(function (d) {
      var s = { id: d.id, name: d.name, order: d.order };
      var p = { id: 'p-' + d.id, sec: d.id, order: 0, iso: null, text: '' };
      S.sections.push(s); S.pages.push(p);
      writeSection(s); writePage(p);
    });
    S.sec = DEFAULT_SECS[0].id;
  }
  function becomeReady() {
    ready = true; loadNote = ''; clearTimeout(loadTimer);
    if (!S.sections.some(function (s) { return s.id === S.sec; })) S.sec = S.sections[0] ? S.sections[0].id : null;
  }
  function maybeReady() {
    if (ready || !(secGot && pageGot)) return;
    if (S.sections.length) { becomeReady(); return; }
    // cuenta vacía confirmada por el servidor: se crean las 3 secciones iniciales
    if (secAuth && pageAuth) { seedDefaults(); becomeReady(); }
  }
  function afterSnap(changed) {
    var was = ready;
    maybeReady();
    if (changed || ready !== was) { if (!S.renaming) renderAll(); }
    else paintStatus();
  }
  function onSecSnap(snap) {
    secGot = true; if (!snap.metadata.fromCache) secAuth = true;
    S.sections = sortBy(snap.docs.map(function (d) {
      var x = d.data() || {};
      return { id: d.id, name: (typeof x.name === 'string' && x.name) ? x.name : 'Sección', order: Number(x.order) || 0 };
    }));
    afterSnap(snap.docChanges().length > 0);
  }
  function onPageSnap(snap) {
    pageGot = true; if (!snap.metadata.fromCache) pageAuth = true;
    var list = snap.docs.map(function (d) {
      var x = d.data() || {};
      return { id: d.id, sec: String(x.sec || ''), order: Number(x.order) || 0, iso: x.iso || null, text: typeof x.text === 'string' ? x.text : '' };
    });
    // lo que estás escribiendo y todavía no se guardó no se pisa
    list.forEach(function (x) {
      if (timers.has(x.id)) {
        var l = S.pages.find(function (y) { return y.id === x.id; });
        if (l) { x.text = l.text; x.iso = l.iso || x.iso; }
      }
    });
    S.pages = list;
    afterSnap(snap.docChanges().length > 0);
  }
  function onSyncErr(e) {
    var code = e && e.code;
    errNote = code === 'permission-denied'
      ? 'Firestore no dejó leer tu diario. Revisá que la base de datos esté creada y las reglas publicadas (pasos 3 y 4 del LEEME).'
      : 'No se pudo cargar tu diario (' + (code || 'error') + ').';
    renderAll();
  }
  function startSync() {
    ready = false; secGot = pageGot = secAuth = pageAuth = false;
    errNote = ''; acctNote = ''; loadNote = 'Cargando tu diario…'; shown = null;
    S.sections = []; S.pages = [];
    S.view = 'write'; S.renaming = null;
    screen('app');
    renderAll();
    var opts = { includeMetadataChanges: true };
    unsubs.push(FB.onSnapshot(FB.collection(fs, 'users', user.uid, 'sections'), opts, onSecSnap, onSyncErr));
    unsubs.push(FB.onSnapshot(FB.collection(fs, 'users', user.uid, 'pages'), opts, onPageSnap, onSyncErr));
    loadTimer = setTimeout(function () {
      if (ready) return;
      loadNote = 'Todavía no se pudo conectar. Revisá tu internet.';
      paintStatus();
    }, 12000);
  }
  function stopSync() {
    unsubs.forEach(function (f) { try { f(); } catch (e) {} });
    unsubs = [];
    clearTimeout(loadTimer);
    ready = false;
  }

  /* ---------- entrada a la cuenta ---------- */
  function setAuthMode(m) {
    authMode = m;
    var up = m === 'up';
    $('authTitle').textContent = up ? 'Creá tu cuenta' : 'Entrá a tu diario';
    $('authLead').textContent = up
      ? 'Es una sola cuenta para todos tus dispositivos. Elegí una contraseña de al menos 6 caracteres.'
      : 'Con la misma cuenta vas a ver lo mismo en el celular, el iPad y la compu.';
    $('authGo').textContent = up ? 'Crear cuenta' : 'Entrar';
    $('authToggle').textContent = up ? 'Ya tengo cuenta' : 'Crear cuenta nueva';
    $('password').setAttribute('autocomplete', up ? 'new-password' : 'current-password');
    authMsg('', '');
  }
  function authMsg(text, kind) {
    var m = $('authMsg');
    m.textContent = text;
    m.className = 'msg' + (kind ? ' ' + kind : '');
  }
  function authErrText(err) {
    var c = err && err.code;
    switch (c) {
      case 'auth/invalid-credential':
      case 'auth/invalid-login-credentials':
      case 'auth/wrong-password':
      case 'auth/user-not-found': return 'Correo o contraseña incorrectos.';
      case 'auth/invalid-email': return 'Ese correo no parece válido.';
      case 'auth/missing-password': return 'Escribí tu contraseña.';
      case 'auth/email-already-in-use': return 'Ya existe una cuenta con ese correo. Probá entrar.';
      case 'auth/weak-password': return 'La contraseña tiene que tener al menos 6 caracteres.';
      case 'auth/network-request-failed': return 'No hay conexión con internet.';
      case 'auth/too-many-requests': return 'Demasiados intentos. Esperá un rato y probá de nuevo.';
      case 'auth/operation-not-allowed': return 'Falta activar el acceso con correo y contraseña en Firebase (paso 3 del LEEME).';
      case 'auth/unauthorized-domain': return 'Falta autorizar este sitio en Firebase: Authentication, Configuración, Dominios autorizados.';
      case 'auth/invalid-api-key':
      case 'auth/api-key-not-valid.-please-pass-a-valid-api-key.': return 'La configuración de Firebase no es correcta. Tocá "Cambiar la configuración de Firebase".';
      default: return 'No se pudo completar (' + (c || 'error') + ').';
    }
  }
  async function submitAuth(e) {
    e.preventDefault();
    var email = $('email').value.trim(), pw = $('password').value;
    if (!email || !pw) { authMsg('Escribí tu correo y tu contraseña.', 'err'); return; }
    var btn = $('authGo'); btn.disabled = true; authMsg('', '');
    try {
      if (authMode === 'up') await FB.createUserWithEmailAndPassword(auth, email, pw);
      else await FB.signInWithEmailAndPassword(auth, email, pw);
    } catch (err) { authMsg(authErrText(err), 'err'); }
    btn.disabled = false;
  }
  async function forgot() {
    var email = $('email').value.trim();
    if (!email) { authMsg('Escribí tu correo arriba y tocá de nuevo.', 'err'); return; }
    try {
      await FB.sendPasswordResetEmail(auth, email);
      authMsg('Listo. Si ese correo tiene cuenta, te llega un mensaje para cambiar la contraseña.', '');
    } catch (err) { authMsg(authErrText(err), 'err'); }
  }

  /* ---------- eventos ---------- */
  function bindEvents() {
    $('entry').addEventListener('input', function () {
      var s = curSection(); if (!s || !editable()) return;
      var p = curPage();
      if (!p) { p = addPageRecord(s.id, newId('p'), null); S.cur[s.id] = p.id; shown = p.id; saveUi(); }
      var v = $('entry').value;
      p.text = v;
      if (!p.iso && v.trim()) { p.iso = new Date().toISOString(); renderMeta(); }
      touch(p.id);
      autosize();
    });
    $('entry').addEventListener('blur', function () { var p = curPage(); if (p && timers.has(p.id)) flushPage(p.id); });
    $('prev').addEventListener('click', function () { go(-1); });
    $('prevW').addEventListener('click', function () { go(-1); });
    $('next').addEventListener('click', function () { go(1); });
    $('nextW').addEventListener('click', function () { go(1); });
    $('newPage').addEventListener('click', newPage);
    $('tabAdd').addEventListener('click', addSection);
    $('sideAdd').addEventListener('click', addSection);
    $('svAdd').addEventListener('click', addSection);
    $('openSecs').addEventListener('click', function () { S.view = 'sections'; renderAll(); });
    $('svBack').addEventListener('click', function () { S.view = 'write'; renderAll(); });

    $('authForm').addEventListener('submit', submitAuth);
    $('authToggle').addEventListener('click', function () { setAuthMode(authMode === 'in' ? 'up' : 'in'); });
    $('forgot').addEventListener('click', forgot);
    $('resetCfg').addEventListener('click', function () { screen('setup'); });
    $('setupForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var cfg = parseCfg($('cfgText').value);
      if (!cfg) { $('setupErr').textContent = 'No encuentro los datos. Pegá el bloque completo, con apiKey, projectId y appId.'; return; }
      try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch (err) {}
      location.reload();
    });

    document.addEventListener('visibilitychange', function () { if (document.hidden) flushAll(); });
    window.addEventListener('pagehide', flushAll);
    window.addEventListener('online', paintStatus);
    window.addEventListener('offline', paintStatus);
    window.addEventListener('resize', autosize);
    window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvt = e; renderAcct(); });
    window.addEventListener('appinstalled', function () { installEvt = null; renderAcct(); });
    if (window.ResizeObserver) new ResizeObserver(autosize).observe($('sheet'));
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(autosize);
  }

  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });
  }

  function initFirebase(cfg) {
    var fbApp = FB.initializeApp(cfg);
    auth = FB.getAuth(fbApp);
    try {
      fs = FB.initializeFirestore(fbApp, { localCache: FB.persistentLocalCache({ tabManager: FB.persistentMultipleTabManager() }) });
    } catch (e) {
      fs = FB.getFirestore(fbApp);
    }
  }

  function boot() {
    loadUi();
    bindEvents();
    registerSW();
    var cfg = getConfig();
    if (!cfg) { screen('setup'); return; }
    if (!window.FB) { screen('setup'); $('setupErr').textContent = 'No se pudo cargar el módulo de sincronización. Recargá la página.'; return; }
    try { initFirebase(cfg); } catch (e) { screen('setup'); $('setupErr').textContent = 'La configuración de Firebase no es válida. Pegala de nuevo.'; return; }
    screen('boot');
    FB.onAuthStateChanged(auth, function (u) {
      if (u) { if (!user || user.uid !== u.uid) { user = u; startSync(); } }
      else { user = null; stopSync(); S.sections = []; S.pages = []; screen('auth'); }
    }, function () { screen('auth'); });
  }

  boot();
})();

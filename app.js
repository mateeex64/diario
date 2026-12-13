(function () {
  'use strict';

  var UI_KEY = 'diario-ui-v1';
  var S_PFX = 'diario:s:';
  var P_PFX = 'diario:p:';
  var FLUSH_MS = 500;
  var DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
  var MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  var NS = 'http://www.w3.org/2000/svg';
  var PATHS = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    right: '<path d="M9.5 6l6 6-6 6"/>',
    trash: '<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.4L17.5 7M10 11v5M14 11v5"/>'
  };
  var ID_OK = /^[A-Za-z0-9_-]{1,64}$/;
  var SAVE_ERR = 'No se pudo guardar en este dispositivo: no hay más espacio o el navegador lo bloquea. Guardá una copia ahora.';
  var DEFAULT_SECS = [
    { id: 's1', name: 'Día a día', order: 0 },
    { id: 's2', name: 'Ideas', order: 1 },
    { id: 's3', name: 'Proyectos', order: 2 }
  ];

  var S = { sections: [], pages: [], cur: {}, sec: null, view: 'write', renaming: null };
  var errNote = '', acctNote = '', shown = null, installEvt = null, lastBackup = null, pendingImport = null;
  var timers = new Map(), syncT = null, pendingDel = null;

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
  function backupLabel() {
    if (!lastBackup) return 'nunca';
    var d = new Date(lastBackup), n = new Date();
    if (sameDay(d, n)) return 'hoy';
    var t = d.getDate() + ' de ' + MESES[d.getMonth()];
    if (d.getFullYear() !== n.getFullYear()) t += ' de ' + d.getFullYear();
    return t;
  }
  function plural(n) { return n + ' ' + (n === 1 ? 'página' : 'páginas'); }
  function stamp() {
    var d = new Date(), z = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate());
  }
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
      if (u) {
        S.sec = u.sec || null;
        S.cur = u.cur && typeof u.cur === 'object' ? u.cur : {};
        lastBackup = u.lastBackup || null;
      }
    } catch (e) {}
  }
  function saveUi() {
    try { localStorage.setItem(UI_KEY, JSON.stringify({ sec: S.sec, cur: S.cur, lastBackup: lastBackup })); } catch (e) {}
  }

  /* ---------- guardado en el dispositivo: una clave por sección y por página ---------- */
  function paintStatus() { $('status').textContent = errNote; }
  function lsSet(key, value) {
    try {
      localStorage.setItem(key, value);
      if (errNote === SAVE_ERR) { errNote = ''; paintStatus(); }
      return true;
    } catch (e) {
      errNote = SAVE_ERR; paintStatus();
      return false;
    }
  }
  function writeSection(s) { return lsSet(S_PFX + s.id, JSON.stringify({ name: s.name, order: s.order })); }
  function writePage(p) { return lsSet(P_PFX + p.id, JSON.stringify({ sec: p.sec, order: p.order, iso: p.iso || null, text: p.text })); }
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

  function loadAll() {
    var secs = [], pages = [], i, k, x;
    try {
      for (i = 0; i < localStorage.length; i++) {
        k = localStorage.key(i);
        if (!k) continue;
        try {
          if (k.indexOf(S_PFX) === 0) {
            x = JSON.parse(localStorage.getItem(k)) || {};
            secs.push({ id: k.slice(S_PFX.length), name: (typeof x.name === 'string' && x.name) ? x.name : 'Sección', order: Number(x.order) || 0 });
          } else if (k.indexOf(P_PFX) === 0) {
            x = JSON.parse(localStorage.getItem(k)) || {};
            pages.push({ id: k.slice(P_PFX.length), sec: String(x.sec || ''), order: Number(x.order) || 0, iso: x.iso || null, text: typeof x.text === 'string' ? x.text : '' });
          }
        } catch (e) { /* una clave dañada no frena a las demás */ }
      }
    } catch (e) {}
    // lo que estás escribiendo y todavía no se guardó no se pisa
    pages.forEach(function (p) {
      if (timers.has(p.id)) {
        var l = S.pages.find(function (y) { return y.id === p.id; });
        if (l) { p.text = l.text; p.iso = l.iso || p.iso; }
      }
    });
    S.sections = sortBy(secs);
    S.pages = pages;
    return secs.length;
  }
  function seedDefaults() {
    DEFAULT_SECS.forEach(function (d) {
      var s = { id: d.id, name: d.name, order: d.order };
      var p = { id: 'p-' + d.id, sec: d.id, order: 0, iso: null, text: '' };
      S.sections.push(s); S.pages.push(p);
      writeSection(s); writePage(p);
    });
    S.sec = DEFAULT_SECS[0].id;
  }

  /* ---------- secciones y páginas ---------- */
  function addPageRecord(secId, id, iso) {
    var order = secPages(secId).reduce(function (m, p) { return Math.max(m, p.order); }, -1) + 1;
    var p = { id: id, sec: secId, order: order, iso: iso, text: '' };
    S.pages.push(p);
    writePage(p);
    return p;
  }
  function addSection() {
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
    var s = curSection(); if (!s) return;
    var p = addPageRecord(s.id, newId('p'), new Date().toISOString());
    S.cur[s.id] = p.id;
    saveUi();
    renderAll();
    $('entry').focus();
  }
  /* ---------- eliminar secciones ---------- */
  function deleteSection(id) {
    if (S.sections.length < 2) return;
    var idx = S.sections.findIndex(function (x) { return x.id === id; });
    if (idx < 0) return;
    var pages = S.pages.filter(function (p) { return p.sec === id; });
    pages.forEach(function (p) { clearTimeout(timers.get(p.id)); timers.delete(p.id); });
    try {
      pages.forEach(function (p) { localStorage.removeItem(P_PFX + p.id); });
      localStorage.removeItem(S_PFX + id);
    } catch (e) {}
    S.pages = S.pages.filter(function (p) { return p.sec !== id; });
    S.sections = S.sections.filter(function (x) { return x.id !== id; });
    delete S.cur[id];
    if (S.renaming === id) S.renaming = null;
    if (S.sec === id) { var nx = S.sections[Math.min(idx, S.sections.length - 1)]; S.sec = nx ? nx.id : null; }
    shown = null;
    saveUi();
    renderAll();
  }
  function askDelete(id) {
    var s = S.sections.find(function (x) { return x.id === id; }); if (!s) return;
    if (S.sections.length < 2) {
      errNote = 'Tiene que quedar al menos una sección en tu diario.'; paintStatus();
      setTimeout(function () { if (errNote.indexOf('Tiene que quedar') === 0) { errNote = ''; paintStatus(); } }, 4000);
      return;
    }
    var all = secPages(id), n = all.filter(function (p) { return p.text.trim(); }).length;
    pendingDel = id;
    $('cfTitle').textContent = '¿Eliminar “' + s.name + '”?';
    $('cfText').textContent = n
      ? 'Se van a borrar la sección y sus ' + plural(all.length) + ' (' + n + ' con texto). Esto no se puede deshacer. Si dudás, guardá una copia antes.'
      : 'La sección no tiene texto escrito. Se va a borrar junto con sus páginas.';
    var d = $('confirm');
    if (d.showModal) d.showModal(); else d.setAttribute('open', '');
    $('cfNo').focus();
  }
  function closeConfirm() {
    var d = $('confirm');
    if (d.close) d.close(); else d.removeAttribute('open');
    pendingDel = null;
  }
  function trashBtn(id, name, cls) {
    return el('button', {
      class: cls, type: 'button', 'aria-label': 'Eliminar la sección ' + name, title: 'Eliminar sección',
      disabled: S.sections.length < 2,
      onclick: function (e) { e.stopPropagation(); askDelete(id); }
    }, icon('trash', 19, 1.6));
  }

  function selectPage(id) { S.cur[S.sec] = id; saveUi(); renderAll(); }
  function go(d) {
    var s = curSection(), p = curPage(); if (!s || !p) return;
    var list = secPages(s.id), i = list.findIndex(function (x) { return x.id === p.id; }) + d;
    if (i < 0 || i >= list.length) return;
    S.cur[s.id] = list[i].id; saveUi(); renderAll();
  }
  function onSectionClick(id) {
    if (id === S.sec) { S.renaming = id; renderAll(); return; }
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
    $('delCur').disabled = S.sections.length < 2;
  }

  function renderSide() {
    var box = $('sideList'); box.textContent = '';
    var cp = curPage(), cs = curSection();
    S.sections.forEach(function (s) {
      var active = !!cs && s.id === cs.id, pages = secPages(s.id), item = el('div');
      if (S.renaming === s.id) {
        item.append(el('div', { class: 'secrow on' }, renamer(s, 'row-input'), el('span', { class: 'count' }, String(pages.length))));
      } else {
        item.append(el('div', { class: 'secline' + (active ? ' on' : '') },
          el('button', {
            class: 'secrow', type: 'button',
            title: active ? 'Tocá de nuevo para cambiar el nombre' : null,
            onclick: function () { onSectionClick(s.id); }
          }, el('span', { class: 'nm' }, s.name), el('span', { class: 'count' }, String(pages.length))),
          trashBtn(s.id, s.name, 'iconbtn trash')));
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
      rows.append(el('div', { class: 'sv-item' },
        el('button', {
          class: 'sv-row', type: 'button',
          onclick: function () { S.sec = s.id; S.view = 'write'; saveUi(); renderAll(); }
        }, el('div', { class: 'sv-info' },
          el('span', { class: 'sv-name' }, s.name),
          el('span', { class: 'sv-meta' }, plural(n) + ' · ' + lastLabel(s.id))
        ), icon('right', 20, 1.6)),
        trashBtn(s.id, s.name, 'iconbtn trash')));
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
      $('newPage').disabled = !s;
      return;
    }
    var list = secPages(s.id), i = list.findIndex(function (x) { return x.id === p.id; });
    $('dateLabel').textContent = dateLabel(p.iso);
    $('pageNum').textContent = 'Página ' + (i + 1) + ' de ' + list.length;
    var first = i <= 0, last = i >= list.length - 1;
    $('prev').disabled = first; $('prevW').disabled = first;
    $('next').disabled = last; $('nextW').disabled = last;
    $('newPage').disabled = false;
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
    var ta = $('entry'), p = curPage();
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
      box.append(el('span', { class: 'acct-mail' }, 'Última copia: ' + backupLabel()));
      var row = el('div', { class: 'acct-row' });
      row.append(el('button', { class: 'link', type: 'button', onclick: exportBackup }, 'Guardar copia'));
      row.append(el('button', { class: 'link', type: 'button', onclick: pickRestore }, 'Restaurar copia'));
      if (installEvt) row.append(el('button', { class: 'link', type: 'button', onclick: doInstall }, 'Instalar app'));
      box.append(row);
      if (pendingImport) {
        box.append(el('span', { class: 'acct-hint', role: 'alert' },
          'Esta copia tiene ' + plural(pendingImport.pages.length) + ' en ' + pendingImport.sections.length +
          (pendingImport.sections.length === 1 ? ' sección' : ' secciones') + '. Reemplaza todo lo que hay en este dispositivo.'));
        box.append(el('div', { class: 'acct-row' },
          el('button', { class: 'link', type: 'button', onclick: applyImport }, 'Reemplazar'),
          el('button', { class: 'link muted', type: 'button', onclick: cancelImport }, 'Cancelar')));
      }
      if (acctNote) box.append(el('span', { class: 'acct-hint', role: 'status' }, acctNote));
      box.append(el('span', { class: 'acct-hint' }, 'Este diario se guarda solo en este dispositivo. Guardá una copia de vez en cuando.'));
      if (isIOS() && !isStandalone()) box.append(el('span', { class: 'acct-hint' }, 'Para instalarla: Compartir → Añadir a pantalla de inicio.'));
    });
  }

  function renderAll() {
    $('app').setAttribute('data-view', S.view);
    // la página que estás viendo queda fija
    var pin = curPage();
    if (pin && S.cur[pin.sec] !== pin.id) { S.cur[pin.sec] = pin.id; saveUi(); }
    paintStatus();
    renderTabs(); renderSide(); renderSecView(); renderMeta(); syncEditor(); renderAcct();
  }

  /* ---------- copia de seguridad ---------- */
  function exportBackup() {
    flushAll();
    var data = {
      app: 'diario-matias', v: 1, exportedAt: new Date().toISOString(),
      sections: S.sections.map(function (s) { return { id: s.id, name: s.name, order: s.order }; }),
      pages: S.pages.map(function (p) { return { id: p.id, sec: p.sec, order: p.order, iso: p.iso || null, text: p.text }; })
    };
    var url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    var a = el('a', { href: url, download: 'diario-matias-' + stamp() + '.json' });
    document.body.append(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
    lastBackup = new Date().toISOString(); saveUi();
    pendingImport = null;
    acctNote = 'Listo: se descargó el archivo con la copia. Guardalo en un lugar seguro.';
    renderAcct();
  }
  function pickRestore() { var f = $('restoreFile'); f.value = ''; f.click(); }
  function readBackup(d) {
    if (!d || d.app !== 'diario-matias' || !Array.isArray(d.sections) || !Array.isArray(d.pages)) throw new Error('formato');
    var secs = d.sections.map(function (s) {
      return { id: String(s && s.id), name: String((s && s.name) || 'Sección').slice(0, 40), order: Number(s && s.order) || 0 };
    }).filter(function (s) { return ID_OK.test(s.id); });
    if (!secs.length) throw new Error('vacío');
    var ids = {}; secs.forEach(function (s) { ids[s.id] = true; });
    var pages = d.pages.map(function (p) {
      return { id: String(p && p.id), sec: String(p && p.sec), order: Number(p && p.order) || 0, iso: (p && p.iso) || null, text: (p && typeof p.text === 'string') ? p.text : '' };
    }).filter(function (p) { return ID_OK.test(p.id) && ids[p.sec]; });
    return { sections: secs, pages: pages };
  }
  function cancelImport() { pendingImport = null; acctNote = ''; renderAcct(); }
  function applyImport() {
    var imp = pendingImport; if (!imp) return;
    var ok = true;
    // primero se escribe la copia; recién si salió bien se borra lo que sobra
    imp.sections.forEach(function (s) { if (!writeSection(s)) ok = false; });
    imp.pages.forEach(function (p) { if (!writePage(p)) ok = false; });
    if (!ok) { acctNote = 'No se pudo restaurar: no hay espacio en este dispositivo.'; renderAcct(); return; }
    var keep = {};
    imp.sections.forEach(function (s) { keep[S_PFX + s.id] = true; });
    imp.pages.forEach(function (p) { keep[P_PFX + p.id] = true; });
    var drop = [], i, k;
    try {
      for (i = 0; i < localStorage.length; i++) {
        k = localStorage.key(i);
        if (k && (k.indexOf(S_PFX) === 0 || k.indexOf(P_PFX) === 0) && !keep[k]) drop.push(k);
      }
      drop.forEach(function (key) { localStorage.removeItem(key); });
    } catch (e) {}
    timers.forEach(function (t) { clearTimeout(t); }); timers.clear();
    pendingImport = null;
    shown = null; S.cur = {}; S.renaming = null;
    loadAll();
    S.sec = S.sections[0] ? S.sections[0].id : null;
    saveUi();
    acctNote = 'Copia restaurada.';
    renderAll();
  }
  function onRestoreFile() {
    var f = $('restoreFile').files && $('restoreFile').files[0];
    if (!f) return;
    var r = new FileReader();
    r.onload = function () {
      try { pendingImport = readBackup(JSON.parse(String(r.result))); acctNote = ''; }
      catch (e) { pendingImport = null; acctNote = 'Ese archivo no es una copia del diario.'; }
      renderAcct();
    };
    r.onerror = function () { pendingImport = null; acctNote = 'No se pudo leer el archivo.'; renderAcct(); };
    r.readAsText(f);
  }
  function doInstall() {
    if (!installEvt) return;
    var e = installEvt;
    e.prompt();
    Promise.resolve(e.userChoice).then(function () { installEvt = null; renderAcct(); }, function () {});
  }

  /* ---------- eventos ---------- */
  function bindEvents() {
    $('entry').addEventListener('input', function () {
      var s = curSection(); if (!s) return;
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
    $('delCur').addEventListener('click', function () { var s = curSection(); if (s) askDelete(s.id); });
    $('cfNo').addEventListener('click', closeConfirm);
    $('cfYes').addEventListener('click', function () { var id = pendingDel; closeConfirm(); if (id) deleteSection(id); });
    $('confirm').addEventListener('close', function () { pendingDel = null; });
    $('openSecs').addEventListener('click', function () { S.view = 'sections'; renderAll(); });
    $('svBack').addEventListener('click', function () { S.view = 'write'; renderAll(); });
    $('restoreFile').addEventListener('change', onRestoreFile);

    document.addEventListener('visibilitychange', function () { if (document.hidden) flushAll(); });
    window.addEventListener('pagehide', flushAll);
    // si el diario está abierto en dos pestañas o ventanas, se mantienen al día
    window.addEventListener('storage', function (e) {
      if (e.key !== null && e.key.indexOf(S_PFX) !== 0 && e.key.indexOf(P_PFX) !== 0) return;
      clearTimeout(syncT);
      syncT = setTimeout(function () { loadAll(); if (!S.renaming) renderAll(); }, 80);
    });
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

  function boot() {
    loadUi();
    bindEvents();
    registerSW();
    // pide al navegador que no borre el diario si falta espacio
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
    if (!loadAll()) seedDefaults();
    if (!S.sections.some(function (s) { return s.id === S.sec; })) S.sec = S.sections[0] ? S.sections[0].id : null;
    renderAll();
  }

  boot();
})();

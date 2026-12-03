/* Visor de censos — Cardiología.
   Une en una sola búsqueda los estudios completados de las cuatro plataformas y muestra su ficha y su reporte.
   Es solo un visor: no hay ninguna acción que cambie datos de las plataformas.
   Los datos de pacientes se piden al servidor en cada sesión y viven solo en memoria: no se guardan en el
   dispositivo. Lo único que se recuerda es la sesión (12 horas). */
(function () {
  'use strict';

  const CFG = window.APP_CONFIG || {};
  const $app = document.getElementById('app');
  const $capas = document.getElementById('capas');
  const LLAVE_TOKEN = 'visor_censos_cardio_sesion';
  const POR_PAGINA = 100;
  const MINUTOS_REFRESCO = 5; // al volver a la app después de este tiempo, el censo se actualiza solo
  const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const ESTADO_REPORTE = { 'AUTOMÁTICO': 'Vinculado automáticamente', 'CONFIRMADO': 'Confirmado', 'CARGADO': 'Cargado a mano', 'POR REVISAR': 'Por revisar' };
  const PARTICULAS = { de: 1, del: 1, la: 1, las: 1, los: 1, y: 1, vda: 1, viuda: 1 };

  const S = {
    token: '', usuario: null, fuentes: [], filas: [], estadoFuentes: [], generado: '', cargadoEn: 0, cargando: false, errorCarga: '',
    ui: { q: '', plat: '', estudio: '', desde: '', hasta: '', rep: '', medico: '', orden: 'fecha', dir: -1, limite: POR_PAGINA, masFiltros: false },
    archivos: new Map(), usuarios: null, fichaAbierta: null
  };

  /* ============================== utilidades ============================== */
  function h(tag, attrs) {
    const el = document.createElement(tag);
    const a = attrs || {};
    Object.keys(a).forEach(function (k) {
      const v = a[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') el.className = v;
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (let i = 2; i < arguments.length; i++) agregar(el, arguments[i]);
    return el;
  }
  function agregar(el, hijo) {
    if (hijo === null || hijo === undefined || hijo === false) return;
    if (Array.isArray(hijo)) hijo.forEach(function (x) { agregar(el, x); });
    else el.appendChild(typeof hijo === 'object' ? hijo : document.createTextNode(String(hijo)));
  }
  function selector(opciones, valor, attrs) {
    return h('select', attrs, opciones.map(function (o) { return h('option', { value: o[0], selected: String(o[0]) === String(valor) }, o[1]); }));
  }
  function norm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
  function cmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
  function fechaCorta(iso) { const p = String(iso || '').slice(0, 10).split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : ''; }
  function fechaLarga(iso) { const p = String(iso || '').slice(0, 10).split('-'); return p.length === 3 ? Number(p[2]) + ' de ' + MESES[Number(p[1]) - 1] + ' de ' + p[0] : ''; }
  function fechaHora(fh) { return fh ? fechaCorta(fh) + (String(fh).length > 10 ? ' ' + String(fh).slice(11, 16) : '') : ''; }
  function hora12(hhmm) {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || ''));
    if (!m) return hhmm || '';
    const hh = Number(m[1]);
    return (hh % 12 || 12) + ':' + m[2] + (hh < 12 ? ' a. m.' : ' p. m.');
  }
  function aIso(s) {
    s = String(s || '').trim();
    let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
    if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
    return m ? m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2) : '';
  }
  function plural(n, uno, varios) { return n.toLocaleString('es') + ' ' + (n === 1 ? uno : varios); }
  function guardarToken(t) { try { if (t) localStorage.setItem(LLAVE_TOKEN, t); else localStorage.removeItem(LLAVE_TOKEN); } catch (e) { /* sin almacenamiento */ } }
  function leerToken() { try { return localStorage.getItem(LLAVE_TOKEN) || ''; } catch (e) { return ''; } }
  function esAdmin() { return S.usuario && S.usuario.rol === 'admin'; }
  function fuente(codigo) { return S.fuentes.filter(function (x) { return x.codigo === codigo; })[0] || { codigo: codigo, nombre: codigo }; }
  function chipPlat(codigo) { return h('span', { class: 'chip pl c-' + codigo }, fuente(codigo).nombre); }

  async function api(action, datos) {
    if (!CFG.API_URL || /PEGAR_AQUI/.test(CFG.API_URL)) {
      const e0 = new Error('La app aún no está conectada. Falta pegar la dirección de la API en el archivo config.js.');
      e0.code = 'CONFIG';
      throw e0;
    }
    let j;
    try {
      const res = await fetch(CFG.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ action: action, token: S.token }, datos || {})) });
      j = await res.json();
    } catch (e) {
      const e1 = new Error('No hay conexión con el servidor. Revise su internet e intente de nuevo.');
      e1.code = 'RED';
      throw e1;
    }
    if (!j.ok) {
      const e2 = new Error(j.error || 'Ocurrió un error.');
      e2.code = j.code;
      if (j.code === 'SESION' && S.token) cerrarSesion(j.error);
      if (j.code === 'CAMBIAR_CLAVE' && S.usuario) { S.usuario.debe_cambiar = true; pintar(); }
      throw e2;
    }
    return j.data;
  }

  /* ============================== avisos y modales ============================== */
  function tostada(texto, op) {
    document.querySelectorAll('.tostada').forEach(function (t) { t.remove(); });
    const t = h('div', { class: 'tostada' + (op && op.error ? ' error' : ''), role: 'status' }, texto);
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 4500);
  }
  function abrirModal(contenido, op) {
    const o = op || {};
    const velo = h('div', { class: 'velo' });
    let cerrado = false;
    const cerrar = function () {
      if (cerrado) return;
      cerrado = true;
      velo.remove();
      document.removeEventListener('keydown', tecla);
      if (!$capas.children.length) document.body.style.overflow = '';
      if (o.alCerrar) o.alCerrar();
    };
    const pedirCierre = function () { if (o.pedirCierre) o.pedirCierre(cerrar); else cerrar(); };
    const tecla = function (ev) { if (ev.key === 'Escape' && $capas.lastChild === velo && !document.querySelector('.visor')) pedirCierre(); };
    velo.addEventListener('mousedown', function (ev) { if (ev.target === velo) pedirCierre(); });
    document.addEventListener('keydown', tecla);
    velo.appendChild(contenido(pedirCierre));
    $capas.appendChild(velo);
    document.body.style.overflow = 'hidden';
    const foco = velo.querySelector('[data-foco]') || velo.querySelector('input, select, button');
    if (foco) foco.focus();
    return { cerrar: cerrar, velo: velo };
  }
  function modalChico(titulo, cuerpo) {
    return abrirModal(function (cerrar) {
      return h('div', { class: 'modal chico', role: 'dialog', 'aria-modal': 'true', 'aria-label': titulo },
        h('div', { class: 'modal-cab' }, h('h2', null, titulo), h('button', { class: 'btn chico x', onclick: cerrar, 'aria-label': 'Cerrar' }, '✕')),
        h('div', { class: 'modal-cuerpo' }, cuerpo(cerrar)));
    });
  }
  function cajaError() { return h('div', { role: 'alert' }); }
  function mostrarError(caja, e) { caja.textContent = ''; caja.appendChild(h('div', { class: 'aviso error' }, e.message || String(e))); }
  async function conBoton(btn, fn) {
    const antes = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Un momento…'; }
    try { return await fn(); } finally { if (btn) { btn.disabled = false; btn.textContent = antes; } }
  }

  /* ============================== sesión ============================== */
  function cerrarSesion(mensaje) {
    S.token = '';
    S.usuario = null;
    S.filas = [];
    S.archivos.forEach(function (a) { URL.revokeObjectURL(a.url); });
    S.archivos = new Map();
    S.usuarios = null;
    S.cargadoEn = 0;
    guardarToken('');
    $capas.textContent = '';
    document.body.style.overflow = '';
    pintarAcceso(mensaje);
  }

  function pintarAcceso(mensaje) {
    $app.textContent = '';
    const err = cajaError();
    const usuario = h('input', { id: 'in-usuario', type: 'text', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false' });
    const clave = h('input', { id: 'in-clave', type: 'password', autocomplete: 'current-password' });
    const btn = h('button', { class: 'btn primario ancho', type: 'submit' }, 'Ingresar');
    $app.appendChild(h('div', { class: 'acceso' }, h('form', { class: 'caja', onsubmit: async function (ev) {
      ev.preventDefault();
      err.textContent = '';
      try {
        const r = await conBoton(btn, function () { return api('login', { usuario: usuario.value, clave: clave.value }); });
        S.token = r.token;
        S.usuario = r.usuario;
        guardarToken(r.token);
        await iniciar();
      } catch (e) { mostrarError(err, e); }
    } },
      h('img', { src: 'icons/icon-192.png', alt: '' }),
      h('h1', null, 'Visor de censos'),
      h('p', { class: 'sub' }, 'Estudios cardiológicos completados · todas las plataformas'),
      mensaje ? h('div', { class: 'aviso alerta' }, mensaje) : null,
      h('div', { class: 'campo' }, h('label', { for: 'in-usuario' }, 'Usuario'), usuario),
      h('div', { class: 'campo' }, h('label', { for: 'in-clave' }, 'Contraseña'), clave),
      err, btn,
      h('p', { class: 'pie' }, 'Acceso exclusivo del personal autorizado. Cada consulta queda registrada.'))));
    usuario.focus();
  }

  function formularioClave(alTerminar) {
    const err = cajaError();
    const actual = h('input', { id: 'cl-actual', type: 'password', autocomplete: 'current-password' });
    const nueva = h('input', { id: 'cl-nueva', type: 'password', autocomplete: 'new-password' });
    const repite = h('input', { id: 'cl-repite', type: 'password', autocomplete: 'new-password' });
    const btn = h('button', { class: 'btn primario ancho', type: 'submit' }, 'Guardar contraseña');
    return h('form', { onsubmit: async function (ev) {
      ev.preventDefault();
      err.textContent = '';
      if (nueva.value !== repite.value) { mostrarError(err, new Error('Las contraseñas nuevas no coinciden.')); return; }
      try {
        await conBoton(btn, function () { return api('clave.cambiar', { actual: actual.value, nueva: nueva.value }); });
        S.usuario.debe_cambiar = false;
        tostada('Contraseña actualizada.');
        alTerminar();
      } catch (e) { mostrarError(err, e); }
    } },
      h('div', { class: 'campo' }, h('label', { for: 'cl-actual' }, 'Contraseña actual'), actual),
      h('div', { class: 'campo' }, h('label', { for: 'cl-nueva' }, 'Contraseña nueva (mínimo 8 caracteres)'), nueva),
      h('div', { class: 'campo' }, h('label', { for: 'cl-repite' }, 'Repita la contraseña nueva'), repite),
      err, btn);
  }

  function menuCuenta() {
    modalChico(S.usuario.nombre, function (cerrar) {
      return [h('p', { class: 'tenue', style: 'margin:0 0 14px' }, 'Usuario: ' + S.usuario.usuario + ' · ' + (esAdmin() ? 'Administrador' : 'Consulta')),
        h('div', { style: 'display:grid;gap:10px' },
          h('button', { class: 'btn', onclick: function () { cerrar(); modalChico('Cambiar contraseña', function (c2) { return formularioClave(c2); }); } }, 'Cambiar contraseña'),
          h('button', { class: 'btn peligro', onclick: function () { cerrarSesion('Sesión cerrada.'); } }, 'Cerrar sesión'))];
    });
  }

  /* ============================== datos ============================== */
  function claveExpediente(e) {
    const s = norm(e).replace(/[^a-z0-9]/g, '').replace(/^0+/, '');
    return s.length >= 4 && !/^(na|sn|sinexp\w*|ninguno|pendiente|desconocido)$/.test(s) ? s : '';
  }
  function palabrasNombre(n) {
    return norm(n).replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(function (w) { return w.length > 1 && !PARTICULAS[w]; });
  }
  function aObjeto(cols, arr) {
    const o = {};
    cols.forEach(function (c, i) { o[c] = arr[i] === undefined || arr[i] === null ? '' : String(arr[i]); });
    o.fila = o.fila ? Number(o.fila) : '';
    o.estudioN = norm(o.estudio);
    o.expN = claveExpediente(o.exp);
    o.nomP = palabrasNombre(o.nombre);
    o.fnacN = aIso(o.fnac);
    o.busca = norm([o.nombre, o.exp, o.id, o.estudio, o.proc, o.proc2, o.realizado, o.dx, fuente(o.f).nombre, fechaCorta(o.fecha)].join(' '));
    return o;
  }

  async function cargarCenso(fresco, silencioso) {
    if (S.cargando) return;
    S.cargando = true;
    S.errorCarga = '';
    if (!silencioso) pintar();
    try {
      const r = await api('censo', { fresco: !!fresco });
      S.filas = r.filas.map(function (arr) { return aObjeto(r.columnas, arr); });
      S.estadoFuentes = r.fuentes || [];
      S.generado = r.generado || '';
      S.cargadoEn = Date.now();
    } catch (e) {
      S.errorCarga = e.message;
      if (silencioso) tostada(e.message, { error: true });
    } finally {
      S.cargando = false;
      if (S.usuario) pintar();
    }
  }

  async function iniciar() {
    const r = await api('inicio');
    S.usuario = r.usuario;
    S.fuentes = r.fuentes || [];
    pintar();
    if (!S.usuario.debe_cambiar) await cargarCenso(false);
  }

  /* ============================== estructura ============================== */
  function ruta() { return location.hash.replace(/^#\/?/, '').split('/')[0]; }

  function barra() {
    const r = ruta();
    return h('header', { class: 'barra' }, h('div', { class: 'barra-int' },
      h('img', { class: 'logo', src: 'icons/icon-192.png', alt: '' }),
      h('h1', null, 'Visor de censos', h('small', null, 'Cardiología · estudios completados de todas las plataformas')),
      r === 'usuarios' ? h('a', { class: 'btn-barra', href: '#/' }, '‹', h('span', { class: 'txt' }, ' Censo')) : null,
      r !== 'usuarios' ? h('button', { class: 'btn-barra', title: 'Volver a leer las plataformas', disabled: S.cargando, onclick: function () { cargarCenso(true); } },
        '↻', h('span', { class: 'txt' }, S.cargando ? ' Actualizando…' : ' Actualizar')) : null,
      esAdmin() && r !== 'usuarios' ? h('a', { class: 'btn-barra', href: '#/usuarios' }, '👥', h('span', { class: 'txt' }, ' Usuarios')) : null,
      h('button', { class: 'btn-barra', title: 'Cuenta', onclick: menuCuenta }, '👤', h('span', { class: 'txt' }, ' ' + (S.usuario.nombre.split(' ')[0] || 'Cuenta')))));
  }

  function pintar() {
    if (!S.usuario) return;
    const scroll = window.scrollY;
    const activo = document.activeElement && document.activeElement.id;
    const sel = activo && document.activeElement.selectionStart;
    $app.textContent = '';
    if (S.usuario.debe_cambiar) {
      $app.appendChild(h('div', { class: 'acceso' }, h('div', { class: 'caja' },
        h('img', { src: 'icons/icon-192.png', alt: '' }),
        h('h1', null, 'Cree su contraseña'),
        h('p', { class: 'sub' }, 'Antes de continuar, cambie la contraseña temporal por una propia.'),
        formularioClave(function () { iniciar(); }),
        h('button', { class: 'btn ancho', style: 'margin-top:10px', onclick: function () { cerrarSesion(''); } }, 'Salir'))));
      return;
    }
    const main = h('main', { class: 'contenido' });
    $app.appendChild(barra());
    $app.appendChild(main);
    if (ruta() === 'usuarios' && esAdmin()) vistaUsuarios(main); else vistaCenso(main);
    if (activo) {
      const el = document.getElementById(activo);
      if (el) { el.focus(); if (typeof sel === 'number' && el.setSelectionRange) { try { el.setSelectionRange(sel, sel); } catch (e) { /* no aplica */ } } }
    }
    window.scrollTo(0, scroll);
  }

  /* ============================== censo ============================== */
  function filtrar() {
    const u = S.ui;
    const palabras = norm(u.q).split(/\s+/).filter(Boolean);
    let r = S.filas.filter(function (f) {
      return (!u.plat || f.f === u.plat) && (!u.estudio || f.estudioN === u.estudio) && (!u.medico || f.realizado === u.medico) &&
        (!u.desde || f.fecha >= u.desde) && (!u.hasta || f.fecha <= u.hasta) &&
        (!u.rep || (u.rep === 'con' ? f.rep === 'ok' || f.rep === 'revisar' : u.rep === 'revisar' ? f.rep === 'revisar' : f.rep === '' || f.rep === 'otros')) &&
        palabras.every(function (p) { return f.busca.indexOf(p) >= 0; });
    });
    const orden = {
      fecha: function (a, b) { return cmp(a.fecha, b.fecha) || cmp(a.id, b.id); },
      nombre: function (a, b) { return a.nombre.localeCompare(b.nombre, 'es', { sensitivity: 'base' }) || cmp(b.fecha, a.fecha); },
      estudio: function (a, b) { return a.estudio.localeCompare(b.estudio, 'es') || cmp(b.fecha, a.fecha); },
      plataforma: function (a, b) { return fuente(a.f).nombre.localeCompare(fuente(b.f).nombre, 'es') || cmp(b.fecha, a.fecha); }
    }[u.orden] || function () { return 0; };
    r = r.sort(function (a, b) { return u.dir * orden(a, b); });
    return r;
  }

  /** Resalta en el texto las palabras buscadas (sin acentos ni mayúsculas). */
  function resaltar(texto) {
    const t = String(texto || '');
    const palabras = norm(S.ui.q).split(/\s+/).filter(function (p) { return p.length > 1; });
    if (!palabras.length || !t) return t;
    const n = norm(t);
    const marcas = new Array(t.length).fill(false);
    palabras.forEach(function (p) { let i = n.indexOf(p); while (i >= 0) { for (let k = i; k < i + p.length; k++) marcas[k] = true; i = n.indexOf(p, i + 1); } });
    if (n.length !== t.length) return t; // por seguridad, si normalizar cambió el largo
    const out = [];
    let i = 0;
    while (i < t.length) {
      let j = i;
      while (j < t.length && marcas[j] === marcas[i]) j++;
      out.push(marcas[i] ? h('mark', null, t.slice(i, j)) : t.slice(i, j));
      i = j;
    }
    return out;
  }

  function celdaReporte(f) {
    if (f.rep === 'ok') return h('span', { class: 'chip ok' }, '✓ Reporte');
    if (f.rep === 'revisar') return h('span', { class: 'chip alerta', title: 'El reporte se vinculó solo y aún no se confirma que corresponda' }, 'Por revisar');
    if (f.rep === 'otros') return h('span', { class: 'chip gris', title: 'Archivos de la hoja anterior (puede incluir el reporte)' }, 'Archivos anteriores');
    return h('span', { class: 'tenue' }, 'Sin reporte');
  }

  function opcionesEstudio() {
    const c = {};
    S.filas.forEach(function (f) { if (!f.estudio) return; c[f.estudioN] = c[f.estudioN] || { n: 0, nombres: {} }; c[f.estudioN].n++; c[f.estudioN].nombres[f.estudio] = (c[f.estudioN].nombres[f.estudio] || 0) + 1; });
    return Object.keys(c).sort(function (a, b) { return c[b].n - c[a].n; }).map(function (k) {
      const nombres = c[k].nombres;
      const nombre = Object.keys(nombres).sort(function (a, b) { return nombres[b] - nombres[a]; })[0];
      return [k, nombre + ' (' + c[k].n.toLocaleString('es') + ')'];
    });
  }
  function opcionesMedico() {
    const c = {};
    S.filas.forEach(function (f) { if (f.realizado) c[f.realizado] = (c[f.realizado] || 0) + 1; });
    return Object.keys(c).sort(function (a, b) { return a.localeCompare(b, 'es'); }).map(function (k) { return [k, k]; });
  }

  function vistaCenso(main) {
    const u = S.ui;
    if (!S.filas.length && (S.cargando || !S.cargadoEn) && !S.errorCarga) {
      agregar(main, h('div', { class: 'cargando-inicial' }, h('div', { class: 'giro' }), h('p', null, 'Leyendo las plataformas…'),
        h('p', { class: 'tenue', style: 'font-size:13px' }, 'La primera vez puede tardar unos segundos.')));
      return;
    }
    const conteo = {};
    S.filas.forEach(function (f) { conteo[f.f] = (conteo[f.f] || 0) + 1; });
    const fallas = S.estadoFuentes.filter(function (x) { return !x.ok; });
    const total = S.filas.length;
    const visibles = filtrar();
    const activos = [u.estudio, u.desde, u.hasta, u.rep, u.medico].filter(Boolean).length;
    const refiltrar = function () { u.limite = POR_PAGINA; pintar(); };
    const filtro = function (id, etiqueta, control) { return h('div', { class: 'campo chico' }, h('label', { for: id }, etiqueta), control); };
    const buscar = h('input', { type: 'search', id: 'f-buscar', value: u.q, autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search',
      placeholder: 'Nombre, expediente, n.º de solicitud, hospital, diagnóstico…', 'aria-label': 'Buscar en el censo',
      oninput: function (ev) { u.q = ev.target.value; clearTimeout(vistaCenso._t); vistaCenso._t = setTimeout(refiltrar, 200); } });
    const masFiltros = window.matchMedia && window.matchMedia('(max-width: 800px)').matches;
    const verMas = !masFiltros || u.masFiltros || activos > 0;
    const limpiar = function () { Object.assign(u, { q: '', plat: '', estudio: '', desde: '', hasta: '', rep: '', medico: '' }); refiltrar(); };

    agregar(main, [
      h('div', { class: 'cab' }, h('h2', null, 'Censo de estudios completados'),
        h('span', { class: 'estado' }, S.cargando ? 'Actualizando…' : S.generado ? 'Leído a las ' + S.generado.slice(11, 16) + ' del ' + fechaCorta(S.generado) : '')),
      S.errorCarga ? h('div', { class: 'aviso error' }, S.errorCarga, ' ', h('button', { class: 'btn chico', onclick: function () { cargarCenso(true); } }, 'Reintentar')) : null,
      fallas.length ? h('div', { class: 'aviso alerta' }, fallas.map(function (x) { return h('div', null, h('b', null, x.nombre + ': '), x.error); })) : null,
      h('div', { class: 'plataformas', role: 'group', 'aria-label': 'Plataforma' },
        h('button', { class: 'plat', 'aria-pressed': String(!u.plat), onclick: function () { u.plat = ''; refiltrar(); } }, 'Todas', h('span', { class: 'n' }, total.toLocaleString('es'))),
        S.fuentes.map(function (x) {
          const est = S.estadoFuentes.filter(function (e) { return e.codigo === x.codigo; })[0];
          if (x.codigo === 'suelto' && !conteo.suelto) return null;
          return h('button', { class: 'plat c-' + x.codigo + (est && !est.ok ? ' falla' : ''), 'aria-pressed': String(u.plat === x.codigo), title: est && !est.ok ? est.error : '',
            onclick: function () { u.plat = u.plat === x.codigo ? '' : x.codigo; refiltrar(); } },
          h('i'), x.nombre, h('span', { class: 'n' }, est && !est.ok ? '!' : (conteo[x.codigo] || 0).toLocaleString('es')));
        })),
      h('div', { class: 'filtros' },
        h('div', { class: 'campo buscar' }, h('label', { for: 'f-buscar' }, 'Buscar'), buscar),
        masFiltros ? h('button', { class: 'btn', 'aria-expanded': String(verMas), onclick: function () { u.masFiltros = !u.masFiltros; pintar(); } },
          verMas ? 'Menos filtros' : 'Más filtros' + (activos ? ' (' + activos + ')' : '')) : null,
        verMas ? [
          filtroSelectGen('f-estudio', 'Estudio', [['', 'Todos']].concat(opcionesEstudio()), u.estudio, function (v) { u.estudio = v; refiltrar(); }),
          filtro('f-desde', 'Desde', h('input', { type: 'date', id: 'f-desde', value: u.desde, onchange: function (ev) { u.desde = ev.target.value; refiltrar(); } })),
          filtro('f-hasta', 'Hasta', h('input', { type: 'date', id: 'f-hasta', value: u.hasta, onchange: function (ev) { u.hasta = ev.target.value; refiltrar(); } })),
          filtroSelectGen('f-rep', 'Reporte', [['', 'Todos'], ['con', 'Con reporte'], ['sin', 'Sin reporte'], ['revisar', 'Por revisar']], u.rep, function (v) { u.rep = v; refiltrar(); }),
          filtroSelectGen('f-medico', 'Realizado por', [['', 'Todos']].concat(opcionesMedico()), u.medico, function (v) { u.medico = v; refiltrar(); })
        ] : null),
      h('div', { class: 'resumen-filtro' },
        h('span', null, visibles.length === total ? plural(total, 'estudio', 'estudios') : plural(visibles.length, 'estudio', 'estudios') + ' de ' + total.toLocaleString('es')),
        visibles.length !== total ? h('button', { class: 'btn chico', onclick: limpiar }, 'Quitar filtros') : null),
      tablaCenso(visibles)
    ]);
  }
  function filtroSelectGen(id, etiqueta, opciones, valor, alCambiar) {
    return h('div', { class: 'campo chico' }, h('label', { for: id }, etiqueta),
      selector(opciones, valor, { id: id, onchange: function (ev) { alCambiar(ev.target.value); } }));
  }

  function tablaCenso(filas) {
    const u = S.ui;
    if (!filas.length) {
      return h('div', { class: 'tabla-caja' }, h('div', { class: 'vacio' }, S.filas.length ? 'Ningún estudio coincide con la búsqueda.' : 'No hay estudios para mostrar.'));
    }
    const vis = filas.slice(0, u.limite);
    const col = function (titulo, orden) {
      if (!orden) return h('th', null, titulo);
      const flecha = u.orden === orden ? (u.dir > 0 ? ' ↑' : ' ↓') : '';
      return h('th', { 'aria-sort': u.orden === orden ? (u.dir > 0 ? 'ascending' : 'descending') : null },
        h('button', { onclick: function () { if (u.orden === orden) u.dir = -u.dir; else { u.orden = orden; u.dir = orden === 'fecha' ? -1 : 1; } pintar(); } }, titulo + flecha));
    };
    return h('div', { class: 'tabla-caja' }, h('div', { class: 'tabla-scroll' }, h('table', { class: 'censo' },
      h('thead', null, h('tr', null, col('Fecha', 'fecha'), col('Paciente', 'nombre'), col('Estudio', 'estudio'), h('th', null, 'Procedencia'),
        col('Plataforma', 'plataforma'), h('th', null, 'Realizado por'), h('th', null, 'Reporte'))),
      h('tbody', null, vis.map(function (f) {
        const abrir = function () { abrirFicha(f); };
        return h('tr', { tabindex: '0', onclick: abrir, onkeydown: function (ev) { if (ev.key === 'Enter') abrir(); } },
          h('td', { class: 'nowrap', 'data-e': 'Fecha' }, fechaCorta(f.fecha) || '—'),
          h('td', { class: 'c-pac pac' }, h('b', null, resaltar(f.nombre) || '—'),
            h('span', { class: 'tenue' }, [f.exp ? ['Exp. ', resaltar(f.exp)] : 'Sin expediente', f.edad ? ' · ' + f.edad + ' años' : '', f.sexo ? ' · ' + f.sexo.charAt(0) : ''])),
          h('td', { 'data-e': 'Estudio' }, f.estudio || '—', f.marca === 'sin_marcar' ? [' ', h('span', { class: 'chip alerta', title: 'Tiene reporte, pero en la plataforma aún no se marcó como realizado' }, 'Sin marcar')] : null),
          h('td', { class: 'c-proc' }, resaltar(f.proc) || '—', f.proc2 ? h('span', { class: 'tenue', style: 'display:block' }, f.proc2) : null),
          h('td', { class: 'c-plat' }, chipPlat(f.f)),
          h('td', { class: 'c-real' + (f.realizado ? '' : ' sin-dato'), 'data-e': 'Realizó' }, f.realizado || h('span', { class: 'tenue' }, '—')),
          h('td', { class: 'rep' }, celdaReporte(f)));
      })))),
    h('div', { class: 'pie-tabla' }, h('span', null, 'Mostrando ' + vis.length.toLocaleString('es') + ' de ' + filas.length.toLocaleString('es')),
      filas.length > vis.length ? h('button', { class: 'btn chico', onclick: function () { u.limite += POR_PAGINA; pintar(); } }, 'Mostrar más') : null));
  }

  /* ============================== archivos ============================== */
  async function obtenerArchivo(f, cual, n) {
    const llave = f.f + '|' + f.id + '|' + cual + '|' + (n || 0);
    if (S.archivos.has(llave)) return S.archivos.get(llave);
    const d = await api('archivo', { fuente: f.f, id: f.id, fila: f.fila, cual: cual, n: n || 0 });
    const bin = atob(d.b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: d.tipo });
    const a = { url: URL.createObjectURL(blob), tipo: d.tipo, nombre: d.nombre };
    S.archivos.set(llave, a);
    if (S.archivos.size > 20) { const vieja = S.archivos.keys().next().value; URL.revokeObjectURL(S.archivos.get(vieja).url); S.archivos.delete(vieja); }
    return a;
  }
  function visor(url) {
    const img = h('img', { src: url, class: 'ajustar', alt: 'Imagen ampliada' });
    const v = h('div', { class: 'visor' }, h('button', { class: 'btn cerrar' }, '✕ Cerrar'), img);
    const cerrar = function () { v.remove(); document.removeEventListener('keydown', tecla, true); };
    const tecla = function (ev) { if (ev.key === 'Escape') { ev.stopPropagation(); cerrar(); } };
    img.addEventListener('click', function (ev) { ev.stopPropagation(); img.classList.toggle('ajustar'); });
    v.addEventListener('click', cerrar);
    document.addEventListener('keydown', tecla, true);
    document.body.appendChild(v);
  }
  /** Panel con un archivo. El reporte se carga solo; EKG, Rx y laboratorio, al tocar "Mostrar" (ahorra datos). */
  function panelArchivo(f, cual, titulo, op) {
    const o = op || {};
    const lienzo = h('div', { class: 'lienzo' });
    const acciones = h('span', { class: 'acc' });
    const cargar = function () {
      lienzo.textContent = '';
      lienzo.appendChild(h('div', { class: 'msg' }, h('div', { class: 'giro' }), h('div', { style: 'margin-top:8px' }, 'Cargando…')));
      obtenerArchivo(f, cual, o.n).then(function (a) {
        lienzo.textContent = '';
        acciones.textContent = '';
        acciones.appendChild(h('a', { class: 'btn chico', href: a.url, target: '_blank', rel: 'noopener' }, 'Abrir en otra pestaña'));
        acciones.appendChild(h('a', { class: 'btn chico', href: a.url, download: a.nombre || (titulo + (a.tipo === 'application/pdf' ? '.pdf' : '')) }, 'Descargar'));
        if (a.tipo === 'application/pdf') {
          if (navigator.pdfViewerEnabled) lienzo.appendChild(h('iframe', { src: a.url, title: titulo }));
          else lienzo.appendChild(h('div', { class: 'msg' }, 'Documento PDF. ', h('a', { class: 'btn chico', href: a.url, target: '_blank', rel: 'noopener', style: 'margin-top:8px' }, 'Abrir el PDF')));
        } else if (/^image\//.test(a.tipo)) {
          lienzo.appendChild(h('img', { src: a.url, alt: titulo, title: 'Toque para ampliar', onclick: function () { visor(a.url); } }));
        } else {
          lienzo.appendChild(h('div', { class: 'msg' }, 'Archivo ' + (a.nombre || '') + '. Use "Abrir en otra pestaña" o "Descargar".'));
        }
      }).catch(function (e) {
        lienzo.textContent = '';
        lienzo.appendChild(h('div', { class: 'msg' }, 'No se pudo cargar: ' + e.message, h('br'), h('button', { class: 'btn chico', style: 'margin-top:10px', onclick: cargar }, 'Reintentar')));
      });
    };
    if (o.auto) cargar();
    else lienzo.appendChild(h('div', { class: 'msg' }, h('button', { class: 'btn chico', onclick: cargar }, 'Mostrar ' + titulo.toLowerCase())));
    return h('div', { class: 'archivo' + (o.clase ? ' ' + o.clase : '') }, h('div', { class: 'tit' }, h('span', null, titulo, o.chip ? [' ', o.chip] : null), acciones), lienzo);
  }

  /* ============================== ficha ============================== */
  function dato(et, valor, ancho) { return valor ? h('div', { class: ancho ? 'ancho' : null }, h('dt', null, et), h('dd', null, valor)) : null; }
  function texto(et, valor) { return valor ? h('p', { class: 'texto-largo' }, h('b', null, et), valor) : null; }
  function seccion(titulo, hijos, todo) {
    const lista = (Array.isArray(hijos) ? hijos : [hijos]).filter(Boolean);
    if (!lista.length) return null;
    return h('section', { class: 'ficha' + (todo ? ' todo' : '') }, h('h3', null, titulo), lista);
  }
  function edadTexto(d) {
    if (!d.edad) return '';
    return d.edad === '0' ? 'Menos de 1 año' : d.edad + (/^\d+$/.test(d.edad) ? ' años' : '');
  }

  /** Estudios del mismo paciente en cualquier plataforma: mismo expediente, o mismo nombre (y fecha de nacimiento si la hay). */
  function otrosDelPaciente(f) {
    return S.filas.filter(function (x) { return x !== f && !(x.f === f.f && x.id === f.id); }).map(function (x) {
      if (f.expN && x.expN === f.expN) return { x: x, por: 'mismo expediente' };
      if (f.fnacN && x.fnacN && f.fnacN !== x.fnacN) return null;
      const a = f.nomP, b = x.nomP;
      if (a.length < 2 || b.length < 2) return null;
      const corto = a.length <= b.length ? a : b, largo = a.length <= b.length ? b : a;
      const comunes = corto.filter(function (w) { return largo.indexOf(w) >= 0; }).length;
      if (comunes !== corto.length) return null;
      if (f.fnacN && x.fnacN) return { x: x, por: 'mismo nombre y fecha de nacimiento' };
      return comunes >= 3 ? { x: x, por: 'mismo nombre' } : null;
    }).filter(Boolean).sort(function (a, b) { return cmp(b.x.fecha, a.x.fecha); }).slice(0, 40);
  }

  function abrirFicha(f0) {
    const caja = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' });
    let actual = f0;
    let pidioCierre = null;
    const m = abrirModal(function (cerrar) { pidioCierre = cerrar; return caja; }, {
      alCerrar: function () {
        S.fichaAbierta = null;
        if (history.state && history.state.ficha) history.back();
      }
    });
    // El botón "atrás" del teléfono cierra la ficha en lugar de salir de la app.
    try { history.pushState({ ficha: true }, ''); } catch (e) { /* sin historial */ }
    S.fichaAbierta = { cerrar: m.cerrar };
    const pintarFicha = function (f) {
      actual = f;
      caja.textContent = '';
      caja.setAttribute('aria-label', 'Estudio de ' + f.nombre);
      const cab = h('div', { class: 'modal-cab' },
        h('div', { style: 'min-width:0' }, h('h2', null, f.nombre || 'Sin nombre'),
          h('div', { class: 'meta' }, chipPlat(f.f), h('span', null, f.estudio), h('span', null, '·'), h('span', null, fechaLarga(f.fecha) || 'sin fecha'),
            f.f !== 'suelto' ? [h('span', null, '·'), h('span', null, 'Solicitud ' + f.id)] : null)),
        h('button', { class: 'btn chico x', 'data-foco': true, onclick: pidioCierre, 'aria-label': 'Cerrar' }, '✕ Cerrar'));
      const cuerpo = h('div', { class: 'modal-cuerpo' }, h('div', { class: 'cargando-ficha todo' }, h('div', { class: 'giro' }), h('p', null, 'Abriendo el estudio…')));
      agregar(caja, [cab, cuerpo]);
      caja.parentNode && caja.parentNode.scrollTo && caja.parentNode.scrollTo(0, 0);
      api('ficha', { fuente: f.f, id: f.id, fila: f.fila }).then(function (r) {
        if (actual !== f) return;
        cuerpo.textContent = '';
        agregar(cuerpo, contenidoFicha(f, r));
      }).catch(function (e) {
        if (actual !== f) return;
        cuerpo.textContent = '';
        cuerpo.appendChild(h('div', { class: 'aviso error todo' }, e.message));
      });
    };
    S.fichaAbierta.ir = pintarFicha;
    pintarFicha(f0);
  }

  function contenidoFicha(f, r) {
    const d = r.datos || {};
    const tiene = {};
    (r.archivos || []).forEach(function (a) { tiene[a.cual] = a.n; });
    const ref = { f: f.f, id: r.id || f.id, fila: r.fila || f.fila };
    const peso = Number(String(d.peso || '').replace(',', '.')), talla = Number(String(d.talla || '').replace(',', '.'));
    const imc = peso > 0 && talla > 30 ? (peso / Math.pow(talla / 100, 2)).toFixed(1) : '';
    const sc = peso > 0 && talla > 30 ? Math.sqrt(peso * talla / 3600).toFixed(2) + ' m²' : '';

    // Reporte: lo primero, porque es lo que se busca.
    let reporte;
    if (tiene.reporte) {
      const est = String(d.reporte_estado || '').toUpperCase();
      const chip = est ? h('span', { class: 'chip ' + (est === 'POR REVISAR' ? 'alerta' : 'ok') }, ESTADO_REPORTE[est] || est) : null;
      reporte = h('section', { class: 'todo' },
        est === 'POR REVISAR' ? h('div', { class: 'aviso alerta' }, h('b', null, 'Reporte sin confirmar. '),
          'El sistema lo propuso porque coinciden algunos datos, pero nadie ha confirmado que sea de este paciente. Verifique nombre, expediente y fecha de nacimiento en el PDF.') : null,
        panelArchivo(ref, 'reporte', 'Reporte del estudio', { auto: true, clase: 'reporte', chip: chip }),
        d.reporte_info ? h('p', { class: 'tenue', style: 'font-size:13px;margin:6px 2px 0' }, d.reporte_info) : null);
    } else if (tiene.otros) {
      reporte = h('section', { class: 'todo sin-reporte' }, h('b', null, 'Esta solicitud viene de la hoja anterior. '),
        'El reporte puede estar entre sus archivos:',
        h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px' }, Array.from({ length: tiene.otros }, function (x, i) {
          return h('button', { class: 'btn chico', onclick: async function (ev) {
            try {
              const a = await conBoton(ev.currentTarget, function () { return obtenerArchivo(ref, 'otros', i); });
              if (/^image\//.test(a.tipo)) visor(a.url); else window.open(a.url, '_blank', 'noopener');
            } catch (e) { tostada(e.message, { error: true }); }
          } }, 'Archivo ' + (i + 1));
        })));
    } else {
      reporte = h('section', { class: 'todo sin-reporte' }, h('b', null, 'Sin reporte cargado. '),
        'En ' + (r.plataforma || fuente(f.f).nombre) + ' este estudio no tiene reporte vinculado. Puede vincularse desde esa plataforma.');
    }

    const otros = otrosDelPaciente(f);
    const comentario = d.comentario ? h('section', { class: 'ficha todo' }, h('h3', null, 'Comentario'),
      h('p', { class: 'texto-largo' }, d.comentario), d.comentario_por ? h('p', { class: 'tenue', style: 'margin:6px 0 0;font-size:13px' }, 'Guardado por ' + d.comentario_por) : null) : null;

    if (f.f === 'suelto') {
      return [reporte,
        h('div', { class: 'aviso info todo', style: 'margin:0' }, 'Este reporte está en la ', d.carpeta ? d.carpeta.toLowerCase() : 'carpeta de reportes',
          ', pero no está vinculado a ninguna solicitud de las plataformas. Los datos vienen del nombre o del texto del PDF.'),
        seccion('Paciente', h('dl', { class: 'datos' }, dato('ID del paciente', d.expediente), dato('Fecha de nacimiento', d.fnac), dato('Edad', edadTexto(d)))),
        seccion('Estudio', h('dl', { class: 'datos' }, dato('Estudio', d.estudio), dato('Fecha', fechaLarga(d.fecha_estudio)), dato('Equipo', d.equipo))),
        seccionOtros(otros)];
    }

    const cita = d.cita_fecha ? fechaCorta(d.cita_fecha) + (d.cita_hora ? ' · ' + hora12(d.cita_hora) : '') : '';
    return [
      reporte,
      d.completado === 'sin_marcar' ? h('div', { class: 'aviso alerta todo', style: 'margin:0' }, 'En ' + r.plataforma + ' este estudio todavía figura como pendiente: tiene reporte, pero no se ha marcado como realizado.') : null,
      seccion('Paciente', h('dl', { class: 'datos' },
        dato('Expediente', d.expediente), dato('Fecha de nacimiento', d.fnac), dato('Edad', edadTexto(d)), dato('Sexo', d.sexo),
        dato('Peso', d.peso ? d.peso + ' kg' : ''), dato('Talla', d.talla ? d.talla + ' cm' : ''), dato('IMC', imc), dato('Superficie corporal', sc),
        dato('Presión arterial', d.pa), dato('Frec. cardiaca', d.fc ? d.fc + ' lpm' : ''), dato('Frec. respiratoria', d.fr ? d.fr + ' rpm' : ''),
        dato('SatO₂', d.sat ? d.sat + ' %' : ''), dato('Creatinina', d.creatinina ? d.creatinina + ' mg/dL' : ''), dato('Hematocrito', d.hematocrito ? d.hematocrito + ' %' : ''))),
      seccion('Procedencia', h('dl', { class: 'datos' },
        dato('Hospital', d.hospital, true), dato('Proviene de', d.proviene, true), dato('Servicio', d.servicio), dato('Cama', d.cama),
        d.servicio ? null : dato('Área', d.area), dato('Especialidad', d.especialidad), dato('Médico que solicita', d.medico),
        dato('Trabajo Social', d.trabajo_social), dato('Prioridad', d.prioridad))),
      seccion('Estudio', h('dl', { class: 'datos' },
        dato('Estudio', d.estudio, true), dato('Fecha del estudio', fechaCorta(d.fecha_estudio)), dato('Cita', cita), dato('Médico de la cita', d.cita_medico),
        dato('Realizado por', d.realizado_por), dato('Marcado como realizado', fechaHora(d.fecha_cierre)), dato('Marcado por', d.marcado_por),
        dato('Registrado por', d.registrado_por), dato('Solicitud recibida', fechaHora(d.fecha_hora)), dato('Equipo Holter', d.holter_equipo),
        dato('Solicitud vinculada', enlaceVinculada(f, d.vinculada)), dato('Origen', d.origen === 'HISTÓRICO' ? 'Hoja anterior' : d.origen))),
      seccion('Información clínica', [texto('Diagnósticos', d.diagnostico), texto('Motivo del estudio', d.motivo), texto('Datos clínicos', d.datos_clinicos),
        texto('Hallazgos', d.hallazgos), texto('Observaciones', d.observaciones), texto('Otros datos (hoja anterior)', d.notas)]),
      tiene.ekg || tiene.rx ? h('section', { class: 'todo archivos' },
        tiene.ekg ? panelArchivo(ref, 'ekg', 'Electrocardiograma') : null, tiene.rx ? panelArchivo(ref, 'rx', 'Rayos X de tórax') : null) : null,
      tiene.laboratorio ? h('section', { class: 'todo archivos' }, panelArchivo(ref, 'laboratorio', 'Exámenes de laboratorio'),
        tiene.otros && tiene.reporte ? panelArchivo(ref, 'otros', 'Otros estudios pertinentes', { n: 0 }) : null) : null,
      comentario,
      seccionOtros(otros)
    ];
  }

  /** La solicitud vinculada (evaluación de trasplante ↔ su ecocardiograma), con enlace si está en el censo. */
  function enlaceVinculada(f, id) {
    if (!id) return '';
    const otra = S.filas.filter(function (x) { return x.f === f.f && x.id === id; })[0];
    if (!otra) return id + ' (aún no completada)';
    return h('button', { type: 'button', class: 'enlace', onclick: function () { if (S.fichaAbierta && S.fichaAbierta.ir) S.fichaAbierta.ir(otra); } }, id + ' · ' + otra.estudio + ' ›');
  }

  function seccionOtros(otros) {
    return h('section', { class: 'ficha todo' }, h('h3', null, 'Otros estudios de este paciente'),
      otros.length ? h('ul', { class: 'otros-estudios' }, otros.map(function (o) {
        const x = o.x;
        const ir = function () { if (S.fichaAbierta && S.fichaAbierta.ir) S.fichaAbierta.ir(x); };
        return h('li', { tabindex: '0', onclick: ir, onkeydown: function (ev) { if (ev.key === 'Enter') ir(); } },
          h('span', { class: 'f' }, fechaCorta(x.fecha) || '—'),
          h('span', { class: 'crece' }, h('b', null, x.estudio || '—'), ' ', chipPlat(x.f), ' ', celdaReporte(x),
            h('span', { class: 'tenue', style: 'display:block' }, (x.nombre || '') + (x.exp ? ' · Exp. ' + x.exp : '') + ' · ' + o.por)),
          h('span', { class: 'tenue' }, '›'));
      })) : h('p', { class: 'tenue', style: 'margin:0' }, 'No se encontraron otros estudios con el mismo expediente o nombre.'));
  }

  window.addEventListener('popstate', function () {
    if (S.fichaAbierta) { const c = S.fichaAbierta.cerrar; S.fichaAbierta = null; c(); }
  });

  /* ============================== usuarios ============================== */
  async function cargarUsuarios() {
    try { S.usuarios = (await api('usuarios.listar')).usuarios; } catch (e) { S.usuarios = { error: e.message }; }
    if (ruta() === 'usuarios') pintar();
  }
  function vistaUsuarios(main) {
    if (!S.usuarios) { cargarUsuarios(); agregar(main, h('div', { class: 'cargando-inicial' }, h('div', { class: 'giro' }))); return; }
    if (S.usuarios.error) { agregar(main, h('div', { class: 'aviso error' }, S.usuarios.error)); return; }
    const err = cajaError();
    const accion = async function (btn, datos, mensaje) {
      try {
        const r = await conBoton(btn, function () { return api('usuarios.actualizar', datos); });
        S.usuarios = r.usuarios;
        tostada(mensaje);
      } catch (e) { tostada(e.message, { error: true }); }
      pintar();
    };
    const restablecer = function (x) {
      modalChico('Nueva contraseña temporal', function (cerrar) {
        const e2 = cajaError();
        const clave = h('input', { id: 'rs-clave', type: 'text', autocomplete: 'off' });
        const btn = h('button', { class: 'btn primario ancho', type: 'submit' }, 'Guardar');
        return h('form', { onsubmit: async function (ev) {
          ev.preventDefault();
          try {
            const r = await conBoton(btn, function () { return api('usuarios.restablecer', { usuario: x.usuario, clave: clave.value }); });
            S.usuarios = r.usuarios;
            cerrar();
            tostada('Contraseña temporal guardada. ' + x.nombre + ' deberá cambiarla al entrar.');
          } catch (e) { mostrarError(e2, e); }
        } }, h('p', { style: 'margin:0 0 12px' }, 'Para ' + x.nombre + ' (' + x.usuario + '). Se le pedirá cambiarla al entrar.'),
        h('div', { class: 'campo' }, h('label', { for: 'rs-clave' }, 'Contraseña temporal (mínimo 8 caracteres)'), clave), e2, btn);
      });
    };
    const nuevo = { usuario: h('input', { id: 'nu-usuario', type: 'text', autocapitalize: 'none', spellcheck: 'false' }),
      nombre: h('input', { id: 'nu-nombre', type: 'text' }), clave: h('input', { id: 'nu-clave', type: 'text', autocomplete: 'off' }),
      rol: selector([['consulta', 'Consulta'], ['admin', 'Administrador']], 'consulta', { id: 'nu-rol' }) };
    const btnCrear = h('button', { class: 'btn primario', type: 'submit' }, 'Crear usuario');
    agregar(main, [
      h('div', { class: 'cab' }, h('h2', null, 'Usuarios del visor')),
      h('div', { class: 'panel' }, h('h3', null, 'Personas con acceso'),
        h('p', { class: 'sub' }, 'Consulta: busca y ve estudios y reportes. Administrador: además crea usuarios. Nadie puede cambiar datos de las plataformas desde el visor.'),
        h('ul', { class: 'lista-simple' }, S.usuarios.map(function (x) {
          const yo = x.usuario === S.usuario.usuario;
          return h('li', null,
            h('div', { class: 'crece' }, h('b', null, x.nombre), h('div', { class: 'tenue' }, x.usuario + (x.debe_cambiar ? ' · debe cambiar su contraseña' : '') + (yo ? ' · (usted)' : ''))),
            selector([['consulta', 'Consulta'], ['admin', 'Administrador']], x.rol, { 'aria-label': 'Rol de ' + x.nombre, disabled: yo,
              onchange: function (ev) { accion(null, { usuario: x.usuario, rol: ev.target.value }, 'Rol actualizado.'); } }),
            h('label', { class: 'interruptor' }, h('input', { type: 'checkbox', checked: x.activo, disabled: yo,
              onchange: function (ev) { accion(null, { usuario: x.usuario, activo: ev.target.checked }, ev.target.checked ? 'Usuario activado.' : 'Usuario desactivado: ya no podrá entrar.'); } }), 'Activo'),
            h('button', { class: 'btn chico', onclick: function () { restablecer(x); } }, 'Restablecer contraseña'));
        }))),
      h('div', { class: 'panel' }, h('h3', null, 'Agregar usuario'),
        h('p', { class: 'sub' }, 'Entrará con una contraseña temporal y se le pedirá cambiarla. Para traer de una vez a quienes ya usan las plataformas, con la misma contraseña, ejecute "importarUsuarios" en el editor de Apps Script (vea la guía).'),
        h('form', { class: 'fila-form', onsubmit: async function (ev) {
          ev.preventDefault();
          err.textContent = '';
          try {
            const r = await conBoton(btnCrear, function () {
              return api('usuarios.crear', { usuario: nuevo.usuario.value, nombre: nuevo.nombre.value, clave: nuevo.clave.value, rol: nuevo.rol.value });
            });
            S.usuarios = r.usuarios;
            tostada('Usuario creado.');
            pintar();
          } catch (e) { mostrarError(err, e); }
        } },
          h('div', { class: 'campo' }, h('label', { for: 'nu-usuario' }, 'Usuario'), nuevo.usuario),
          h('div', { class: 'campo' }, h('label', { for: 'nu-nombre' }, 'Nombre completo'), nuevo.nombre),
          h('div', { class: 'campo' }, h('label', { for: 'nu-clave' }, 'Contraseña temporal'), nuevo.clave),
          h('div', { class: 'campo' }, h('label', { for: 'nu-rol' }, 'Rol'), nuevo.rol),
          btnCrear),
        err)
    ]);
  }

  /* ============================== arranque ============================== */
  window.addEventListener('hashchange', function () { if (S.usuario) pintar(); });
  window.addEventListener('resize', function () { clearTimeout(window.__r); window.__r = setTimeout(function () { if (S.usuario && !document.activeElement.matches('input')) pintar(); }, 250); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && S.usuario && !S.usuario.debe_cambiar && S.cargadoEn && Date.now() - S.cargadoEn > MINUTOS_REFRESCO * 60000) cargarCenso(false, true);
  });
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () { /* sin modo sin conexión */ }); });
  }

  /* ---- Entrada directa desde SIC (inicio de sesión único) ----
     SIC abre esta app con #pase=…: el pase se borra de la dirección al instante y se canjea por una sesión normal.
     La plataforma decide con su propia hoja si la persona está activa y qué rol tiene. */
  const paseSIC = (function () {
    const m = /^#pase=([A-Za-z0-9_\-.]+)/.exec(location.hash);
    if (!m) return '';
    try { history.replaceState(null, '', location.pathname + location.search + '#/'); } catch (e) { /* navegador antiguo */ }
    return m[1];
  })();
  if (paseSIC) {
    $app.textContent = '';
    $app.appendChild(h('p', { class: 'cargando-inicial' }, 'Entrando desde SIC…'));
    guardarToken('');
    api('sso.canjear', { pase: paseSIC }).then(function (r) {
      S.token = r.token;
      S.usuario = r.usuario;
      guardarToken(r.token);
      return Promise.resolve(iniciar()).catch(function (e) {
        if (e.code === 'SESION') return;
        if (e.code === 'RED') pintarAcceso(e.message); else cerrarSesion(e.message);
      });
    }, function (e) {
      S.token = '';
      S.usuario = null;
      pintarAcceso('No se pudo entrar directamente desde SIC: ' + e.message + ' Ingrese con su usuario y contraseña de esta plataforma.');
    });
  } else {
    S.token = leerToken();
    if (S.token) {
      iniciar().catch(function (e) { if (e.code === 'SESION') return; if (e.code === 'RED') pintarAcceso(e.message); else cerrarSesion(e.message); });
    } else {
      pintarAcceso();
    }
  }
})();

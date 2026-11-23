'use strict';
const C = window.CONFIG;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------------- Autenticación (Cognito, sin librerías) ----------------
async function cognito(accion, cuerpo) {
  const r = await fetch(`https://cognito-idp.${C.region}.amazonaws.com/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-amz-json-1.1',
      'X-Amz-Target': `AWSCognitoIdentityProviderService.${accion}`,
    },
    body: JSON.stringify({ ClientId: C.clientId, ...cuerpo }),
  });
  const json = await r.json();
  if (!r.ok) throw new Error(json.message || 'Error de autenticación');
  return json;
}

let desafio = null;
function guardarSesion(res) {
  sessionStorage.setItem('idToken', res.AuthenticationResult.IdToken);
  mostrarPanel();
}

$('#form-login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  $('#error-login').textContent = '';
  try {
    if (desafio) {
      const res = await cognito('RespondToAuthChallenge', {
        ChallengeName: 'NEW_PASSWORD_REQUIRED',
        Session: desafio,
        ChallengeResponses: { USERNAME: f.get('usuario'), NEW_PASSWORD: f.get('nueva') },
      });
      return guardarSesion(res);
    }
    const res = await cognito('InitiateAuth', {
      AuthFlow: 'USER_PASSWORD_AUTH',
      AuthParameters: { USERNAME: f.get('usuario'), PASSWORD: f.get('clave') },
    });
    if (res.ChallengeName === 'NEW_PASSWORD_REQUIRED') {
      desafio = res.Session;
      $('#campo-nueva').hidden = false;
      $('#campo-nueva input').required = true;
      $('#error-login').textContent = 'Primer acceso: define una nueva contraseña.';
      return;
    }
    guardarSesion(res);
  } catch (e) {
    $('#error-login').textContent = e.message;
  }
});

$('#btn-salir').addEventListener('click', () => {
  sessionStorage.removeItem('idToken');
  location.reload();
});

// ---------------- API ----------------
async function api(metodo, ruta, cuerpo) {
  const r = await fetch(C.apiUrl + ruta, {
    method: metodo,
    headers: { Authorization: `Bearer ${sessionStorage.getItem('idToken')}`, 'Content-Type': 'application/json' },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  if (r.status === 401) {
    sessionStorage.removeItem('idToken');
    location.reload();
  }
  const json = r.status === 204 ? null : await r.json();
  if (!r.ok) {
    const det = json?.errores?.map((e) => `Fila ${e.fila}: ${e.error}`).join('\n');
    throw new Error([json?.error, det].filter(Boolean).join('\n'));
  }
  return json;
}

function aviso(id, texto, ok = true) {
  const el = $(id);
  el.textContent = texto;
  el.className = `aviso ${ok ? 'ok' : 'mal'}`;
}

// ---------------- CSV (acepta , o ; y comillas, como lo exporta Excel) ----------------
function leerCsv(texto) {
  const sep = (texto.split('\n')[0].match(/;/g) || []).length > (texto.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  const filas = [];
  let fila = [], campo = '', comillas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (comillas) {
      if (c === '"' && texto[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') comillas = false;
      else campo += c;
    } else if (c === '"') comillas = true;
    else if (c === sep) { fila.push(campo.trim()); campo = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && texto[i + 1] === '\n') i++;
      fila.push(campo.trim()); campo = '';
      if (fila.some(Boolean)) filas.push(fila);
      fila = [];
    } else campo += c;
  }
  fila.push(campo.trim());
  if (fila.some(Boolean)) filas.push(fila);
  const cab = filas.shift().map((h) => h.toLowerCase().replace(/^﻿/, ''));
  return filas.map((f) => Object.fromEntries(cab.map((h, i) => [h, f[i] ?? ''])));
}

const archivoTexto = (input) => input.files[0].text();

// ---------------- Exámenes ----------------
const fechaIso = (fecha, hora) => `${fecha}T${hora.length === 5 ? hora : hora.padStart(5, '0')}:00${C.offsetUtc}`;
const fmt = new Intl.DateTimeFormat('es-MX', {
  timeZone: C.zona, weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

async function cargarExamenes() {
  const lista = await api('GET', '/admin/examenes');
  const ahora = new Date().toISOString();
  $('#lista-examenes').innerHTML = lista.length
    ? lista.map((e) => `
      <tr class="${e.fecha < ahora ? 'pasado' : ''}">
        <td>${esc(fmt.format(new Date(e.fecha)))}</td>
        <td>${esc(e.materiaNombre)}</td>
        <td>${esc(e.titulo)}</td>
        <td>${esc(e.aula ?? '—')}</td>
        <td><button class="btn-borrar" data-m="${esc(e.materiaId)}" data-e="${esc(e.examenId)}">Eliminar</button></td>
      </tr>`).join('')
    : '<tr><td colspan="5">Aún no hay exámenes publicados.</td></tr>';
}

async function guardarExamenes(lista) {
  const r = await api('PUT', '/admin/examenes', lista);
  aviso('#msg-examenes', `✔ ${r.guardados} publicado(s) y notificado(s); ${r.sinCambios} sin cambios.`);
  await cargarExamenes();
}

$('#form-examen').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = Object.fromEntries(new FormData(ev.target));
  try {
    await guardarExamenes([{ materiaId: f.materiaId, titulo: f.titulo, fecha: fechaIso(f.fecha, f.hora), aula: f.aula }]);
    ev.target.reset();
  } catch (e) { aviso('#msg-examenes', e.message, false); }
});

$('#csv-examenes').addEventListener('change', async (ev) => {
  try {
    const filas = leerCsv(await archivoTexto(ev.target));
    await guardarExamenes(filas.map((r) => ({
      materiaId: r.materia || r.clave, titulo: r.examen, fecha: fechaIso(r.fecha, r.hora), aula: r.aula,
    })));
  } catch (e) { aviso('#msg-examenes', e.message, false); }
  ev.target.value = '';
});

$('#lista-examenes').addEventListener('click', async (ev) => {
  const b = ev.target.closest('.btn-borrar');
  if (!b || !confirm('¿Eliminar este examen? Se avisará a los alumnos inscritos.')) return;
  try {
    await api('DELETE', `/admin/examenes/${encodeURIComponent(b.dataset.m)}/${encodeURIComponent(b.dataset.e)}`);
    await cargarExamenes();
  } catch (e) { aviso('#msg-examenes', e.message, false); }
});

// ---------------- Materias ----------------
async function cargarMaterias() {
  const lista = (await api('GET', '/admin/materias')).sort((a, b) => a.nombre.localeCompare(b.nombre));
  $('#lista-materias').innerHTML = lista.length
    ? lista.map((m) => `
      <tr>
        <td>${esc(m.id)}</td><td>${esc(m.nombre)}</td><td>${esc(m.grupo)}</td>
        <td>${esc(m.profesor)}</td><td>${m.alumnos}</td>
        <td><button class="btn-borrar" data-id="${esc(m.id)}">Eliminar</button></td>
      </tr>`).join('')
    : '<tr><td colspan="6">Da de alta las materias del semestre.</td></tr>';
  $('#form-examen select').innerHTML = lista
    .map((m) => `<option value="${esc(m.id)}">${esc(m.nombre)}${m.grupo ? ` (${esc(m.grupo)})` : ''} · ${esc(m.id)}</option>`)
    .join('');
}

async function guardarMaterias(lista) {
  const r = await api('PUT', '/admin/materias', lista);
  aviso('#msg-materias', `✔ ${r.guardadas} materia(s) guardada(s).`);
  await cargarMaterias();
}

$('#form-materia').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  try {
    await guardarMaterias([Object.fromEntries(new FormData(ev.target))]);
    ev.target.reset();
  } catch (e) { aviso('#msg-materias', e.message, false); }
});

$('#csv-materias').addEventListener('change', async (ev) => {
  try {
    const filas = leerCsv(await archivoTexto(ev.target));
    await guardarMaterias(filas.map((r) => ({ id: r.clave || r.id, nombre: r.nombre, grupo: r.grupo, profesor: r.profesor })));
  } catch (e) { aviso('#msg-materias', e.message, false); }
  ev.target.value = '';
});

$('#lista-materias').addEventListener('click', async (ev) => {
  const b = ev.target.closest('.btn-borrar');
  if (!b || !confirm(`¿Eliminar ${b.dataset.id} con sus exámenes e inscripciones?`)) return;
  try {
    await api('DELETE', `/admin/materias/${encodeURIComponent(b.dataset.id)}`);
    await Promise.all([cargarMaterias(), cargarExamenes()]);
  } catch (e) { aviso('#msg-materias', e.message, false); }
});

// ---------------- Navegación ----------------
document.querySelectorAll('.pestanas button').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('.pestanas button').forEach((x) => x.classList.toggle('activa', x === b));
    $('#tab-examenes').hidden = b.dataset.tab !== 'examenes';
    $('#tab-materias').hidden = b.dataset.tab !== 'materias';
  }),
);

async function mostrarPanel() {
  $('#vista-login').hidden = true;
  $('#vista-panel').hidden = false;
  $('#btn-salir').hidden = false;
  try {
    await Promise.all([cargarMaterias(), cargarExamenes()]);
  } catch (e) { aviso('#msg-examenes', e.message, false); }
}

if (sessionStorage.getItem('idToken')) mostrarPanel();

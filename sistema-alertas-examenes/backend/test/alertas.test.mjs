import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claveEnvio, parseOffsets, recordatoriosVencidos, slug, tiempoRestante } from '../src/lib/alertas.mjs';

const H = 3600_000;
const OFF = parseOffsets('3d,1d,2h'); // [4320, 1440, 120]
const fecha = '2027-03-10T15:00:00.000Z';
const T = Date.parse(fecha);
const publicadoHaceUnMes = new Date(T - 30 * 24 * H).toISOString();
const ex = (extra = {}) => ({ materiaId: 'MAT', examenId: 'parcial-1', fecha, actualizadoEn: publicadoHaceUnMes, ...extra });

test('parseOffsets acepta d/h/m y ordena de mayor a menor', () => {
  assert.deepEqual(parseOffsets('2h,3d,30m,24h'), [4320, 1440, 120, 30]);
  assert.throws(() => parseOffsets('3 semanas'));
});

test('nada vence antes de los 3 días', () => {
  assert.deepEqual(recordatoriosVencidos(ex(), T - 73 * H, OFF), []);
});

test('a los 3 días vence solo el de 3 días', () => {
  assert.deepEqual(recordatoriosVencidos(ex(), T - 72 * H, OFF), [{ offset: 4320, notificar: true }]);
});

test('si se saltaron barridos, solo se notifica el más cercano', () => {
  const r = recordatoriosVencidos(ex(), T - 1 * H, OFF);
  assert.deepEqual(r, [
    { offset: 4320, notificar: false },
    { offset: 1440, notificar: false },
    { offset: 120, notificar: true },
  ]);
});

test('examen publicado con poca anticipación no repite recordatorios ya pasados', () => {
  // Publicado 30 h antes: el de 3 días ya "pasó" (lo cubre la alerta inmediata); quedan 1 día y 2 h.
  const e = ex({ actualizadoEn: new Date(T - 30 * H).toISOString() });
  assert.deepEqual(recordatoriosVencidos(e, T - 25 * H, OFF), []);
  assert.deepEqual(recordatoriosVencidos(e, T - 24 * H, OFF), [{ offset: 1440, notificar: true }]);
  assert.deepEqual(
    recordatoriosVencidos(e, T - 2 * H, OFF).filter((r) => r.notificar),
    [{ offset: 120, notificar: true }],
  );
});

test('examen ya pasado no genera nada', () => {
  assert.deepEqual(recordatoriosVencidos(ex(), T + 1, OFF), []);
});

test('la clave cambia si cambia la fecha (reprogramación vuelve a avisar)', () => {
  assert.notEqual(claveEnvio(ex(), 120), claveEnvio(ex({ fecha: '2027-03-11T15:00:00.000Z' }), 120));
});

test('tiempoRestante en lenguaje natural', () => {
  assert.equal(tiempoRestante(fecha, T - 72 * H), 'en 3 días');
  assert.equal(tiempoRestante(fecha, T - 24 * H), 'mañana');
  assert.equal(tiempoRestante(fecha, T - 2 * H), 'en 2 horas');
  assert.equal(tiempoRestante(fecha, T - 0.5 * H), 'en 30 minutos');
});

test('slug', () => {
  assert.equal(slug('Parcial 1'), 'parcial-1');
  assert.equal(slug('Examen Final – Cálculo'), 'examen-final-calculo');
});

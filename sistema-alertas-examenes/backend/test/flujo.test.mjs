// Prueba de punta a punta con DynamoDB y Expo simulados en memoria.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { marshall } from '@aws-sdk/util-dynamodb';

process.env.TABLA = 'tabla-prueba';
process.env.OFFSETS = '3d,1d,2h';

const { ddb } = await import('../src/lib/db.mjs');
const admin = (await import('../src/api-admin.mjs')).handler;
const alumno = (await import('../src/api-alumno.mjs')).handler;
const notificar = (await import('../src/notificar-cambio.mjs')).handler;
const recordatorios = (await import('../src/recordatorios.mjs')).handler;

// ---------- DynamoDB falsa ----------
const tabla = new Map();
const cambios = []; // simula el stream
const k = (i) => `${i.PK}|${i.SK}`;
const poner = (item) => {
  const viejo = tabla.get(k(item));
  tabla.set(k(item), structuredClone(item));
  cambios.push({ eventName: viejo ? 'MODIFY' : 'INSERT', nuevo: item, viejo });
};
const quitar = (key) => {
  const viejo = tabla.get(k(key));
  if (!viejo) return;
  tabla.delete(k(key));
  cambios.push({ eventName: 'REMOVE', viejo });
};

ddb.send = async (cmd) => {
  const i = cmd.input;
  switch (cmd.constructor.name) {
    case 'PutCommand':
      if (i.ConditionExpression && tabla.has(k(i.Item))) {
        const e = new Error('existe');
        e.name = 'ConditionalCheckFailedException';
        throw e;
      }
      poner(i.Item);
      return {};
    case 'GetCommand':
      return { Item: tabla.get(k(i.Key)) };
    case 'BatchWriteCommand':
      for (const op of i.RequestItems[process.env.TABLA]) {
        if (op.PutRequest) poner(op.PutRequest.Item);
        else quitar(op.DeleteRequest.Key);
      }
      return {};
    case 'QueryCommand': {
      const v = i.ExpressionAttributeValues;
      const gsi = i.IndexName === 'GSI1';
      const [hk, rk] = gsi ? ['GSI1PK', 'GSI1SK'] : ['PK', 'SK'];
      let items = [...tabla.values()].filter((x) => x[hk] === v[':pk']);
      if (i.KeyConditionExpression.includes('begins_with')) items = items.filter((x) => x[rk].startsWith(v[':sk']));
      if (i.KeyConditionExpression.includes('BETWEEN')) items = items.filter((x) => x[rk] >= v[':a'] && x[rk] <= v[':b']);
      items.sort((a, b) => (a[rk] < b[rk] ? -1 : 1));
      return i.Select === 'COUNT' ? { Count: items.length } : { Items: items.map((x) => structuredClone(x)) };
    }
    default:
      throw new Error(`Comando no simulado: ${cmd.constructor.name}`);
  }
};

// ---------- Expo falso ----------
let pushes = [];
globalThis.fetch = async (url, opts) => {
  const lote = JSON.parse(opts.body);
  pushes.push(...lote);
  return { ok: true, json: async () => ({ data: lote.map(() => ({ status: 'ok' })) }) };
};

// Vacía el "stream" hacia la Lambda notificar-cambio, como lo haría AWS.
async function procesarStream() {
  const recs = cambios
    .splice(0)
    .filter((c) => (c.nuevo ?? c.viejo).SK.startsWith('EXAMEN#'))
    .map((c) => ({
      eventName: c.eventName,
      dynamodb: {
        NewImage: c.nuevo && marshall(c.nuevo, { removeUndefinedValues: true }),
        OldImage: c.viejo && marshall(c.viejo, { removeUndefinedValues: true }),
      },
    }));
  if (recs.length) await notificar({ Records: recs });
}

const req = (routeKey, { body, pathParameters } = {}) => ({
  routeKey,
  pathParameters,
  body: body === undefined ? undefined : JSON.stringify(body),
});
const json = (r) => (r.body ? JSON.parse(r.body) : null);

const DEV1 = '11111111-1111-4111-8111-111111111111';
const DEV2 = '22222222-2222-4222-8222-222222222222';
const TOKEN1 = 'ExponentPushToken[uno]';
const TOKEN2 = 'ExponentPushToken[dos]';

test('flujo completo: materias → alumnos → exámenes → alertas', async (t) => {
  await t.test('coordinación da de alta materias', async () => {
    const r = await admin(req('PUT /admin/materias', {
      body: [
        { id: 'MAT101-A', nombre: 'Cálculo I', grupo: 'A', profesor: 'Dra. Ruiz' },
        { id: 'FIS101-A', nombre: 'Física I', grupo: 'A' },
      ],
    }));
    assert.equal(r.statusCode, 200);
    assert.equal((json(await alumno(req('GET /materias')))).length, 2);
  });

  await t.test('alumnos se registran con sus materias', async () => {
    let r = await alumno(req('PUT /alumnos/{deviceId}', {
      pathParameters: { deviceId: DEV1 },
      body: { pushToken: TOKEN1, plataforma: 'android', materias: ['MAT101-A', 'FIS101-A'] },
    }));
    assert.equal(r.statusCode, 200);
    r = await alumno(req('PUT /alumnos/{deviceId}', {
      pathParameters: { deviceId: DEV2 },
      body: { pushToken: TOKEN2, plataforma: 'ios', materias: ['FIS101-A'] },
    }));
    assert.equal(r.statusCode, 200);

    r = await alumno(req('PUT /alumnos/{deviceId}', {
      pathParameters: { deviceId: DEV2 },
      body: { materias: ['NO-EXISTE'] },
    }));
    assert.equal(r.statusCode, 400);

    const conteo = json(await admin(req('GET /admin/materias')));
    assert.deepEqual(Object.fromEntries(conteo.map((m) => [m.id, m.alumnos])), { 'MAT101-A': 1, 'FIS101-A': 2 });
  });

  const en = (horas) => new Date(Date.now() + horas * 3600e3).toISOString();
  const fechaFisica = en(100); // > 3 días

  await t.test('publicar examen → alerta inmediata solo a inscritos', async () => {
    cambios.splice(0);
    pushes = [];
    const r = await admin(req('PUT /admin/examenes', {
      body: [
        { materiaId: 'mat101-a', titulo: 'Parcial 1', fecha: en(10), aula: 'B-204' },
        { materiaId: 'FIS101-A', titulo: 'Parcial 1', fecha: fechaFisica },
      ],
    }));
    assert.equal(r.statusCode, 200, r.body);
    await procesarStream();
    assert.equal(pushes.length, 3); // DEV1×2 materias + DEV2×1
    assert.ok(pushes.every((p) => p.title.startsWith('📅 Nueva fecha')));
    assert.equal(pushes.filter((p) => p.to === TOKEN2).length, 1);
  });

  await t.test('re-subir lo mismo no notifica', async () => {
    pushes = [];
    const r = await admin(req('PUT /admin/examenes', {
      body: [{ materiaId: 'FIS101-A', titulo: 'Parcial 1', fecha: fechaFisica }],
    }));
    assert.equal(json(r).sinCambios, 1);
    await procesarStream();
    assert.equal(pushes.length, 0);
  });

  await t.test('fila inválida rechaza el lote completo', async () => {
    const r = await admin(req('PUT /admin/examenes', {
      body: [{ materiaId: 'FIS101-A', titulo: 'Final', fecha: 'mañana' }],
    }));
    assert.equal(r.statusCode, 400);
    assert.equal(json(r).errores[0].fila, 1);
  });

  await t.test('el alumno ve sus exámenes ordenados', async () => {
    const r = json(await alumno(req('GET /alumnos/{deviceId}/examenes', { pathParameters: { deviceId: DEV1 } })));
    assert.deepEqual(r.map((e) => e.materiaId), ['MAT101-A', 'FIS101-A']);
    const r2 = json(await alumno(req('GET /alumnos/{deviceId}/examenes', { pathParameters: { deviceId: DEV2 } })));
    assert.deepEqual(r2.map((e) => e.materiaId), ['FIS101-A']);
  });

  await t.test('recordatorios: el barrido no duplica y respeta la publicación tardía', async () => {
    pushes = [];
    // Cálculo es en 10 h y se publicó ahora: 3d y 1d ya pasaron → nada todavía.
    await recordatorios();
    assert.equal(pushes.length, 0);

    // Simula que el examen de Física se publicó hace un mes y faltan 70 h → toca el de 3 días.
    const fis = tabla.get('MATERIA#FIS101-A|EXAMEN#parcial-1');
    fis.actualizadoEn = en(-720);
    fis.fecha = fis.GSI1SK = en(70);
    await recordatorios();
    assert.equal(pushes.length, 2);
    assert.ok(pushes[0].title.includes('Parcial 1 en 3 días'), pushes[0].title);

    pushes = [];
    await recordatorios(); // segundo barrido: ya enviado
    assert.equal(pushes.length, 0);
  });

  await t.test('cambio de fecha → aviso de cambio', async () => {
    cambios.splice(0);
    pushes = [];
    await admin(req('PUT /admin/examenes', {
      body: [{ materiaId: 'FIS101-A', titulo: 'Parcial 1', fecha: en(200), aula: 'Lab 3' }],
    }));
    await procesarStream();
    assert.equal(pushes.length, 2);
    assert.ok(pushes[0].title.startsWith('⚠️ Cambio de fecha'));
  });

  await t.test('alumno quita una materia y deja de recibir', async () => {
    await alumno(req('PUT /alumnos/{deviceId}', {
      pathParameters: { deviceId: DEV1 },
      body: { pushToken: TOKEN1, materias: ['MAT101-A'] },
    }));
    cambios.splice(0);
    pushes = [];
    await admin(req('DELETE /admin/examenes/{materiaId}/{examenId}', {
      pathParameters: { materiaId: 'FIS101-A', examenId: 'parcial-1' },
    }));
    await procesarStream();
    assert.deepEqual(pushes.map((p) => p.to), [TOKEN2]);
    assert.ok(pushes[0].title.startsWith('❌'));
  });

  await t.test('borrar materia limpia inscripciones', async () => {
    await admin(req('DELETE /admin/materias/{id}', { pathParameters: { id: 'MAT101-A' } }));
    const perfil = json(await alumno(req('GET /alumnos/{deviceId}', { pathParameters: { deviceId: DEV1 } })));
    assert.deepEqual(perfil.materias, []);
  });
});

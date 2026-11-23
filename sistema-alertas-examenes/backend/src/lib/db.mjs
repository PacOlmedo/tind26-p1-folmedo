// Acceso a DynamoDB (una sola tabla, modo on-demand).
//
// Modelo de datos:
//   PK            SK                 Qué es
//   CATALOGO      MATERIA#<id>       Materia del semestre (nombre, grupo, profesor)
//   MATERIA#<id>  EXAMEN#<examenId>  Examen (fecha UTC, aula). GSI1: EXAMEN / fecha
//   MATERIA#<id>  ALUMNO#<deviceId>  Suscripción (guarda el push token)
//   ALUMNO#<id>   PERFIL             Dispositivo del alumno (token, plataforma)
//   ALUMNO#<id>   MATERIA#<id>       Materias del alumno (índice inverso)
//   ENVIO#...     ENVIO              Recordatorio ya enviado (expira con TTL)

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
} from '@aws-sdk/lib-dynamodb';

export const TABLA = process.env.TABLA;
export const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

export async function queryTodo(params) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const r = await ddb.send(new QueryCommand({ TableName: TABLA, ...params, ExclusiveStartKey }));
    items.push(...(r.Items ?? []));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

export async function escribirLote(puts = [], deletes = []) {
  const ops = [
    ...puts.map((Item) => ({ PutRequest: { Item } })),
    ...deletes.map((Key) => ({ DeleteRequest: { Key } })),
  ];
  for (let i = 0; i < ops.length; i += 25) {
    let pendientes = { [TABLA]: ops.slice(i, i + 25) };
    for (let intento = 0; pendientes && Object.keys(pendientes).length && intento < 5; intento++) {
      const r = await ddb.send(new BatchWriteCommand({ RequestItems: pendientes }));
      pendientes = r.UnprocessedItems;
      if (pendientes && Object.keys(pendientes).length) await new Promise((ok) => setTimeout(ok, 100 * 2 ** intento));
    }
  }
}

// ---------- Catálogo ----------
export const listarMaterias = () =>
  queryTodo({
    KeyConditionExpression: 'PK = :pk',
    ExpressionAttributeValues: { ':pk': 'CATALOGO' },
  }).then((items) => items.map(({ id, nombre, grupo, profesor }) => ({ id, nombre, grupo, profesor })));

export const obtenerMateria = (id) =>
  ddb.send(new GetCommand({ TableName: TABLA, Key: { PK: 'CATALOGO', SK: `MATERIA#${id}` } })).then((r) => r.Item);

// ---------- Exámenes ----------
export const examenesDeMateria = (materiaId) =>
  queryTodo({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `MATERIA#${materiaId}`, ':sk': 'EXAMEN#' },
  });

/** Exámenes con fecha entre desde y hasta (ISO UTC), vía GSI1. */
export const examenesEntre = (desdeIso, hastaIso) =>
  queryTodo({
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :pk AND GSI1SK BETWEEN :a AND :b',
    ExpressionAttributeValues: { ':pk': 'EXAMEN', ':a': desdeIso, ':b': hastaIso },
  });

// ---------- Alumnos ----------
export const suscriptoresDeMateria = (materiaId) =>
  queryTodo({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `MATERIA#${materiaId}`, ':sk': 'ALUMNO#' },
  });

export const materiasDeAlumno = (deviceId) =>
  queryTodo({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': `ALUMNO#${deviceId}`, ':sk': 'MATERIA#' },
  }).then((items) => items.map((i) => i.SK.slice('MATERIA#'.length)));

export async function eliminarAlumno(deviceId) {
  const materias = await materiasDeAlumno(deviceId);
  await escribirLote(
    [],
    [
      { PK: `ALUMNO#${deviceId}`, SK: 'PERFIL' },
      ...materias.flatMap((m) => [
        { PK: `ALUMNO#${deviceId}`, SK: `MATERIA#${m}` },
        { PK: `MATERIA#${m}`, SK: `ALUMNO#${deviceId}` },
      ]),
    ],
  );
}

/** Limpia los dispositivos cuyo token Expo reportó como DeviceNotRegistered. */
export async function limpiarTokens(tokensInvalidos, suscripciones) {
  const set = new Set(tokensInvalidos);
  const ids = new Set(suscripciones.filter((s) => set.has(s.token)).map((s) => s.deviceId));
  for (const id of ids) await eliminarAlumno(id);
}

/** Registra un envío; devuelve false si ya existía (otro barrido ya lo mandó). */
export async function marcarEnvio(clave, expiraEnSeg) {
  try {
    await ddb.send(
      new PutCommand({
        TableName: TABLA,
        Item: { PK: clave, SK: 'ENVIO', ttl: expiraEnSeg },
        ConditionExpression: 'attribute_not_exists(PK)',
      }),
    );
    return true;
  } catch (e) {
    if (e.name === 'ConditionalCheckFailedException') return false;
    throw e;
  }
}

export { DeleteCommand, PutCommand };

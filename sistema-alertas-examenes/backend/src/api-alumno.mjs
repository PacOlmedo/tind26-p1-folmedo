// API pública que usa la app de los alumnos (sin login: cada instalación tiene un deviceId aleatorio).
import {
  escribirLote,
  examenesDeMateria,
  listarMaterias,
  materiasDeAlumno,
  TABLA,
  ddb,
  PutCommand,
} from './lib/db.mjs';
import { crearHandler, ErrorHttp, leerJson, respuesta } from './lib/http.mjs';

const MAX_MATERIAS = 15;
const ID_VALIDO = /^[A-Za-z0-9-]{16,64}$/;

function validarDevice(event) {
  const id = event.pathParameters?.deviceId;
  if (!ID_VALIDO.test(id ?? '')) throw new ErrorHttp(400, 'deviceId inválido');
  return id;
}

const examenPublico = (e) => ({
  materiaId: e.materiaId,
  materia: e.materiaNombre,
  examenId: e.examenId,
  titulo: e.titulo,
  fecha: e.fecha,
  aula: e.aula ?? null,
});

export const handler = crearHandler({
  'GET /materias': async () => respuesta(200, await listarMaterias()),

  // Alta / actualización del alumno: token push + lista completa de materias.
  'PUT /alumnos/{deviceId}': async (event) => {
    const deviceId = validarDevice(event);
    const { pushToken, plataforma, materias } = leerJson(event);

    if (!Array.isArray(materias) || materias.length > MAX_MATERIAS)
      throw new ErrorHttp(400, `materias debe ser una lista de hasta ${MAX_MATERIAS} ids`);
    if (pushToken != null && !/^Expo(nent)?PushToken\[.+\]$/.test(pushToken))
      throw new ErrorHttp(400, 'pushToken inválido');

    const catalogo = new Set((await listarMaterias()).map((m) => m.id));
    const nuevas = [...new Set(materias)];
    const desconocidas = nuevas.filter((m) => !catalogo.has(m));
    if (desconocidas.length) throw new ErrorHttp(400, `Materias inexistentes: ${desconocidas.join(', ')}`);

    const actuales = await materiasDeAlumno(deviceId);
    const quitar = actuales.filter((m) => !nuevas.includes(m));
    const ahora = new Date().toISOString();

    await ddb.send(
      new PutCommand({
        TableName: TABLA,
        Item: { PK: `ALUMNO#${deviceId}`, SK: 'PERFIL', token: pushToken ?? null, plataforma, actualizadoEn: ahora },
      }),
    );
    // Se reescriben todas las suscripciones para propagar un token nuevo.
    await escribirLote(
      nuevas.flatMap((m) => [
        { PK: `ALUMNO#${deviceId}`, SK: `MATERIA#${m}` },
        { PK: `MATERIA#${m}`, SK: `ALUMNO#${deviceId}`, deviceId, token: pushToken ?? null },
      ]),
      quitar.flatMap((m) => [
        { PK: `ALUMNO#${deviceId}`, SK: `MATERIA#${m}` },
        { PK: `MATERIA#${m}`, SK: `ALUMNO#${deviceId}` },
      ]),
    );
    return respuesta(200, { materias: nuevas });
  },

  'GET /alumnos/{deviceId}': async (event) => {
    const deviceId = validarDevice(event);
    return respuesta(200, { materias: await materiasDeAlumno(deviceId) });
  },

  // Exámenes de las materias del alumno (los ya pasados se omiten).
  'GET /alumnos/{deviceId}/examenes': async (event) => {
    const deviceId = validarDevice(event);
    const materias = await materiasDeAlumno(deviceId);
    const ahora = new Date().toISOString();
    const listas = await Promise.all(materias.map(examenesDeMateria));
    const examenes = listas
      .flat()
      .filter((e) => e.fecha >= ahora)
      .sort((a, b) => a.fecha.localeCompare(b.fecha))
      .map(examenPublico);
    return respuesta(200, examenes);
  },
});

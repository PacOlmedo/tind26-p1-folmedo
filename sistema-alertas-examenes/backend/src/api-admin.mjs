// API para la coordinación. Todas las rutas /admin/* van protegidas por Cognito (JWT) en API Gateway.
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { slug } from './lib/alertas.mjs';
import { ddb, escribirLote, examenesDeMateria, listarMaterias, queryTodo, TABLA } from './lib/db.mjs';
import { crearHandler, ErrorHttp, leerJson, respuesta } from './lib/http.mjs';

const MAX_LOTE = 500;

function lista(body) {
  const arr = Array.isArray(body) ? body : [body];
  if (arr.length === 0 || arr.length > MAX_LOTE) throw new ErrorHttp(400, `Envía entre 1 y ${MAX_LOTE} registros`);
  return arr;
}

const texto = (v, campo, max = 120) => {
  const s = String(v ?? '').trim();
  if (!s) throw new ErrorHttp(400, `Falta el campo "${campo}"`);
  if (s.length > max) throw new ErrorHttp(400, `"${campo}" es demasiado largo`);
  return s;
};

async function contarAlumnos(materiaId) {
  const r = await ddb.send(
    new QueryCommand({
      TableName: TABLA,
      Select: 'COUNT',
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: { ':pk': `MATERIA#${materiaId}`, ':sk': 'ALUMNO#' },
    }),
  );
  return r.Count ?? 0;
}

export const handler = crearHandler({
  'GET /admin/materias': async () => {
    const materias = await listarMaterias();
    const conteos = await Promise.all(materias.map((m) => contarAlumnos(m.id)));
    return respuesta(200, materias.map((m, i) => ({ ...m, alumnos: conteos[i] })));
  },

  // Alta/edición masiva. id = clave de la materia (p. ej. "MAT101-A"); si no viene se genera.
  'PUT /admin/materias': async (event) => {
    const items = lista(leerJson(event)).map((m) => {
      const nombre = texto(m.nombre, 'nombre');
      const grupo = String(m.grupo ?? '').trim();
      const id = slug(m.id || `${nombre}-${grupo}`).toUpperCase();
      if (!id) throw new ErrorHttp(400, 'id de materia inválido');
      return { PK: 'CATALOGO', SK: `MATERIA#${id}`, id, nombre, grupo, profesor: String(m.profesor ?? '').trim() };
    });
    await escribirLote(items);
    return respuesta(200, { guardadas: items.length, ids: items.map((i) => i.id) });
  },

  // Borra la materia con sus exámenes y suscripciones (útil al cerrar el semestre).
  'DELETE /admin/materias/{id}': async (event) => {
    const id = event.pathParameters.id;
    const hijos = await queryTodo({
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': `MATERIA#${id}` },
    });
    const inversos = hijos
      .filter((h) => h.SK.startsWith('ALUMNO#'))
      .map((h) => ({ PK: `ALUMNO#${h.SK.slice(7)}`, SK: `MATERIA#${id}` }));
    await escribirLote(
      [],
      [{ PK: 'CATALOGO', SK: `MATERIA#${id}` }, ...hijos.map(({ PK, SK }) => ({ PK, SK })), ...inversos],
    );
    return respuesta(204);
  },

  'GET /admin/examenes': async () => {
    const items = await queryTodo({
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': 'EXAMEN' },
    });
    return respuesta(
      200,
      items.map(({ materiaId, materiaNombre, examenId, titulo, fecha, aula, actualizadoEn }) => ({
        materiaId, materiaNombre, examenId, titulo, fecha, aula, actualizadoEn,
      })),
    );
  },

  // Alta/edición masiva de exámenes. Re-subir el mismo CSV no genera alertas si nada cambió.
  // Cuerpo: [{ materiaId, titulo: "Parcial 1", fecha: "2027-03-10T09:00:00-06:00", aula }]
  'PUT /admin/examenes': async (event) => {
    const materias = new Map((await listarMaterias()).map((m) => [m.id, m]));
    const existentes = new Map();
    const ahora = new Date().toISOString();
    const errores = [];
    const puts = [];
    const entrada = lista(leerJson(event));

    for (const [i, e] of entrada.entries()) {
      try {
        const materia = materias.get(String(e.materiaId ?? '').trim().toUpperCase());
        if (!materia) throw new ErrorHttp(400, `materia "${e.materiaId}" no existe`);
        const titulo = texto(e.titulo, 'titulo', 60);
        const ms = Date.parse(e.fecha);
        if (!Number.isFinite(ms)) throw new ErrorHttp(400, `fecha inválida "${e.fecha}"`);
        const fecha = new Date(ms).toISOString(); // siempre UTC para ordenar en el índice
        const aula = String(e.aula ?? '').trim() || null;
        const examenId = slug(e.examenId || titulo);

        if (!existentes.has(materia.id)) {
          const previos = await examenesDeMateria(materia.id);
          existentes.set(materia.id, new Map(previos.map((p) => [p.examenId, p])));
        }
        const previo = existentes.get(materia.id).get(examenId);
        if (previo && previo.fecha === fecha && (previo.aula ?? null) === aula && previo.titulo === titulo) continue;

        puts.push({
          PK: `MATERIA#${materia.id}`,
          SK: `EXAMEN#${examenId}`,
          GSI1PK: 'EXAMEN',
          GSI1SK: fecha,
          materiaId: materia.id,
          materiaNombre: materia.grupo ? `${materia.nombre} (${materia.grupo})` : materia.nombre,
          examenId,
          titulo,
          fecha,
          aula,
          actualizadoEn: ahora,
        });
      } catch (err) {
        errores.push({ fila: i + 1, error: err.message });
      }
    }

    if (errores.length) return respuesta(400, { error: 'Hay filas con errores; no se guardó nada', errores });
    await escribirLote(puts);
    return respuesta(200, { guardados: puts.length, sinCambios: entrada.length - puts.length });
  },

  'DELETE /admin/examenes/{materiaId}/{examenId}': async (event) => {
    const { materiaId, examenId } = event.pathParameters;
    await escribirLote([], [{ PK: `MATERIA#${materiaId}`, SK: `EXAMEN#${examenId}` }]);
    return respuesta(204);
  },
});

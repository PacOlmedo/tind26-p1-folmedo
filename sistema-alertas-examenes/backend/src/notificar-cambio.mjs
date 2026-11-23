// Se dispara por DynamoDB Streams cuando la coordinación crea, cambia o borra un examen.
// Envía la alerta inmediata ("se sincronizó una fecha") a los alumnos inscritos en esa materia.
import { unmarshall } from '@aws-sdk/util-dynamodb';
import { formatearFecha } from './lib/alertas.mjs';
import { limpiarTokens, suscriptoresDeMateria } from './lib/db.mjs';
import { enviarPush } from './lib/push.mjs';

const ZONA = process.env.ZONA_HORARIA || 'America/Mexico_City';

function describir(evento, nuevo, viejo) {
  const ahora = new Date().toISOString();
  if (evento === 'INSERT') {
    return {
      examen: nuevo,
      title: `📅 Nueva fecha: ${nuevo.materiaNombre}`,
      body: `${nuevo.titulo}: ${formatearFecha(nuevo.fecha, ZONA)}${nuevo.aula ? ` · ${nuevo.aula}` : ''}`,
    };
  }
  if (evento === 'MODIFY') {
    if (nuevo.fecha === viejo.fecha && (nuevo.aula ?? null) === (viejo.aula ?? null)) return null;
    const cambioFecha = nuevo.fecha !== viejo.fecha;
    return {
      examen: nuevo,
      title: `⚠️ ${cambioFecha ? 'Cambio de fecha' : 'Cambio de aula'}: ${nuevo.materiaNombre}`,
      body: `${nuevo.titulo}: ${formatearFecha(nuevo.fecha, ZONA)}${nuevo.aula ? ` · ${nuevo.aula}` : ''}`,
    };
  }
  if (evento === 'REMOVE' && viejo.fecha > ahora) {
    return {
      examen: viejo,
      title: `❌ Examen eliminado: ${viejo.materiaNombre}`,
      body: `${viejo.titulo} (${formatearFecha(viejo.fecha, ZONA)}) fue retirado del calendario.`,
    };
  }
  return null;
}

export const handler = async (event) => {
  const porMateria = new Map();

  for (const r of event.Records) {
    const nuevo = r.dynamodb.NewImage && unmarshall(r.dynamodb.NewImage);
    const viejo = r.dynamodb.OldImage && unmarshall(r.dynamodb.OldImage);
    const aviso = describir(r.eventName, nuevo, viejo);
    if (!aviso) continue;
    const id = aviso.examen.materiaId;
    if (!porMateria.has(id)) porMateria.set(id, []);
    porMateria.get(id).push(aviso);
  }

  for (const [materiaId, avisos] of porMateria) {
    const subs = (await suscriptoresDeMateria(materiaId)).filter((s) => s.token);
    if (!subs.length) continue;
    const mensajes = avisos.flatMap((a) =>
      subs.map((s) => ({
        to: s.token,
        title: a.title,
        body: a.body,
        data: { tipo: 'sync', materiaId, examenId: a.examen.examenId },
      })),
    );
    const invalidos = await enviarPush(mensajes);
    await limpiarTokens(invalidos, subs);
    console.log(`Materia ${materiaId}: ${avisos.length} cambio(s) → ${mensajes.length} push`);
  }
};

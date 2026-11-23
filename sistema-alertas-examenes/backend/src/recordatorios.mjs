// Barrido periódico (EventBridge Scheduler, cada 5 min): envía los recordatorios
// configurados en OFFSETS (por defecto 3 días, 1 día y 2 horas antes de cada examen).
//
// Por qué un barrido y no un "schedule" por examen: cuesta prácticamente lo mismo (~8,600
// invocaciones/mes, dentro de la capa gratuita) y si la coordinación cambia una fecha no
// hay que borrar/reprogramar nada: la deduplicación incluye la fecha.
import { claveEnvio, formatearFecha, parseOffsets, recordatoriosVencidos, tiempoRestante } from './lib/alertas.mjs';
import { examenesEntre, limpiarTokens, marcarEnvio, suscriptoresDeMateria } from './lib/db.mjs';
import { enviarPush } from './lib/push.mjs';

const OFFSETS = parseOffsets(process.env.OFFSETS);
const ZONA = process.env.ZONA_HORARIA || 'America/Mexico_City';

export const handler = async () => {
  const ahora = Date.now();
  const hasta = new Date(ahora + Math.max(...OFFSETS) * 60_000).toISOString();
  const examenes = await examenesEntre(new Date(ahora).toISOString(), hasta);

  const subsCache = new Map();
  let enviados = 0;

  for (const examen of examenes) {
    for (const { offset, notificar } of recordatoriosVencidos(examen, ahora, OFFSETS)) {
      const ttl = Math.floor(Date.parse(examen.fecha) / 1000) + 7 * 86400;
      const primeraVez = await marcarEnvio(claveEnvio(examen, offset), ttl);
      if (!primeraVez || !notificar) continue;

      if (!subsCache.has(examen.materiaId))
        subsCache.set(examen.materiaId, (await suscriptoresDeMateria(examen.materiaId)).filter((s) => s.token));
      const subs = subsCache.get(examen.materiaId);
      if (!subs.length) continue;

      const cuando = tiempoRestante(examen.fecha, ahora);
      const invalidos = await enviarPush(
        subs.map((s) => ({
          to: s.token,
          title: `⏰ ${examen.titulo} ${cuando}`,
          body: `${examen.materiaNombre} · ${formatearFecha(examen.fecha, ZONA)}${examen.aula ? ` · ${examen.aula}` : ''}`,
          data: { tipo: 'recordatorio', materiaId: examen.materiaId, examenId: examen.examenId },
        })),
      );
      await limpiarTokens(invalidos, subs);
      enviados += subs.length;
    }
  }
  console.log(`Barrido: ${examenes.length} examen(es) próximos, ${enviados} push enviados`);
};

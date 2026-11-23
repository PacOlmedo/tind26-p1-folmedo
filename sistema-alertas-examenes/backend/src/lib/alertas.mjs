// Lógica pura (sin AWS) para decidir qué recordatorios enviar.
// Se prueba con `npm test` en backend/.

const MIN = 60 * 1000;

/**
 * Convierte "72h,24h,2h" o "3d,1d,2h,30m" en minutos, ordenados de mayor a menor.
 */
export function parseOffsets(texto = '72h,24h,2h') {
  return texto
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .map((s) => {
      const m = s.match(/^(\d+)\s*([dhm])$/);
      if (!m) throw new Error(`Offset inválido: "${s}" (usa 3d, 24h o 30m)`);
      const n = Number(m[1]);
      return m[2] === 'd' ? n * 1440 : m[2] === 'h' ? n * 60 : n;
    })
    .sort((a, b) => b - a);
}

/**
 * Para un examen y un instante, devuelve los recordatorios que ya "vencieron".
 *
 * - Un recordatorio vence cuando ahora >= fecha - offset.
 * - Se ignoran los que ya estaban vencidos cuando se publicó/cambió el examen
 *   (para eso existe la alerta inmediata de sincronización).
 * - Si varios vencen a la vez (p. ej. el barrido estuvo caído), solo se envía
 *   el más cercano al examen; los demás se marcan como enviados sin notificar.
 *
 * @returns {{offset:number, notificar:boolean}[]}
 */
export function recordatoriosVencidos(examen, ahoraMs, offsetsMin) {
  const fecha = Date.parse(examen.fecha);
  const publicado = Date.parse(examen.actualizadoEn ?? 0) || 0;
  if (!Number.isFinite(fecha) || fecha <= ahoraMs) return [];

  const vencidos = offsetsMin.filter((o) => {
    const disparo = fecha - o * MIN;
    return ahoraMs >= disparo && disparo > publicado;
  });
  if (vencidos.length === 0) return [];

  const masCercano = Math.min(...vencidos);
  return vencidos.map((offset) => ({ offset, notificar: offset === masCercano }));
}

/** Clave de deduplicación: cambia si cambia la fecha, así un examen reprogramado vuelve a avisar. */
export function claveEnvio(examen, offset) {
  return `ENVIO#${examen.materiaId}#${examen.examenId}#${examen.fecha}#${offset}`;
}

/** "en 3 días", "mañana", "en 2 horas", "en 45 minutos". */
export function tiempoRestante(fechaIso, ahoraMs) {
  const min = Math.round((Date.parse(fechaIso) - ahoraMs) / MIN);
  if (min >= 36 * 60) return `en ${Math.round(min / 1440)} días`;
  if (min >= 20 * 60) return 'mañana';
  if (min >= 90) return `en ${Math.round(min / 60)} horas`;
  if (min >= 60) return 'en 1 hora';
  return `en ${Math.max(min, 1)} minutos`;
}

export function formatearFecha(fechaIso, zona = 'America/Mexico_City') {
  return new Intl.DateTimeFormat('es-MX', {
    timeZone: zona,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(fechaIso));
}

/** "Parcial 1" -> "parcial-1". Sirve como id estable al recargar un CSV. */
export function slug(texto) {
  return String(texto)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

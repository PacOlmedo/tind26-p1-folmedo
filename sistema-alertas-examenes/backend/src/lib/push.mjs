// Envío de notificaciones con el servicio gratuito de Expo Push.
// Expo reenvía a FCM (Android) y APNs (iOS); no hay que pagar SNS ni mantener certificados aquí.

const URL_EXPO = 'https://exp.host/--/api/v2/push/send';
const LOTE = 100; // máximo por petición que acepta Expo

/**
 * @param {{to:string, title:string, body:string, data?:object}[]} mensajes
 * @returns {Promise<string[]>} tokens que ya no son válidos (app desinstalada)
 */
export async function enviarPush(mensajes) {
  const invalidos = [];
  const validos = mensajes.filter((m) => typeof m.to === 'string' && m.to.startsWith('ExponentPushToken'));

  for (let i = 0; i < validos.length; i += LOTE) {
    const lote = validos.slice(i, i + LOTE).map((m) => ({ sound: 'default', priority: 'high', ...m }));
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (process.env.EXPO_ACCESS_TOKEN) headers.Authorization = `Bearer ${process.env.EXPO_ACCESS_TOKEN}`;

    const resp = await fetch(URL_EXPO, { method: 'POST', headers, body: JSON.stringify(lote) });
    if (!resp.ok) {
      console.error('Expo push error', resp.status, await resp.text());
      continue;
    }
    const { data = [] } = await resp.json();
    data.forEach((ticket, j) => {
      if (ticket.status === 'error') {
        console.warn('Ticket con error', lote[j].to, ticket.message, ticket.details);
        if (ticket.details?.error === 'DeviceNotRegistered') invalidos.push(lote[j].to);
      }
    });
  }
  return invalidos;
}

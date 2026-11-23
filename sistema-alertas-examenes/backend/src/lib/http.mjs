export const respuesta = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? '' : JSON.stringify(body),
});

export class ErrorHttp extends Error {
  constructor(status, mensaje) {
    super(mensaje);
    this.status = status;
  }
}

export function leerJson(event) {
  if (!event.body) return {};
  const texto = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  try {
    return JSON.parse(texto);
  } catch {
    throw new ErrorHttp(400, 'El cuerpo no es JSON válido');
  }
}

/** Envuelve un enrutador { 'GET /ruta': fn } para HTTP API (payload v2). */
export const crearHandler = (rutas) => async (event) => {
  const fn = rutas[event.routeKey];
  if (!fn) return respuesta(404, { error: 'Ruta no encontrada' });
  try {
    return await fn(event);
  } catch (e) {
    if (e instanceof ErrorHttp) return respuesta(e.status, { error: e.message });
    console.error(e);
    return respuesta(500, { error: 'Error interno' });
  }
};

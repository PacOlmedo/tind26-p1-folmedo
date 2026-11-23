// deploy.sh genera config.js con los valores reales del stack.
window.CONFIG = {
  apiUrl: 'https://XXXXXXXX.execute-api.us-east-1.amazonaws.com',
  region: 'us-east-1',
  clientId: 'XXXXXXXXXXXXXXXXXXXXXXXXXX',
  zona: 'America/Mexico_City',
  // Desplazamiento UTC con que se interpretan las horas capturadas (CDMX no tiene horario de verano).
  offsetUtc: '-06:00',
};

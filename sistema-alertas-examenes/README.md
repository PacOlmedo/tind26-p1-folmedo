# Sistema de alertas de exámenes

La coordinación de carrera publica las fechas de parciales y finales conforme las va definiendo.
Los alumnos instalan una app al inicio del semestre y eligen sus materias. Cuando se publica o cambia
una fecha, la app recibe:

1. **Alerta inmediata** al sincronizarse: "📅 Nueva fecha: Cálculo I (A) · Parcial 1: martes 10 de marzo, 09:00 · B‑204".
2. **Recordatorios programados**: por defecto **3 días, 1 día y 2 horas antes**. Se configuran con el parámetro `Offsets`, p. ej. `7d,3d,1d,2h,30m`.
3. **Avisos de cambio**: si se mueve la fecha o el aula, o se elimina el examen. Los recordatorios se reprograman solos.

```
 Coordinación (navegador)                     Alumnos (app iOS/Android - Expo)
        │  login Cognito                               │ elige materias / ve exámenes
        ▼                                              ▼
 CloudFront + S3 (panel)      ┌──────── API Gateway (HTTP API) ────────┐
        └────── JWT ─────────►│ /admin/*  (Cognito)   /materias, /alumnos/* │
                              └──────┬──────────────────────┬──────────┘
                                     ▼                      ▼
                              Lambda api-admin        Lambda api-alumno
                                     │                      │
                                     ▼                      ▼
                              ┌──────────── DynamoDB (on-demand) ─────────────┐
                              │ materias · exámenes · suscripciones · envíos  │
                              └──────┬───────────────────────────────▲────────┘
                       DynamoDB Stream (solo EXAMEN#)                │ consulta GSI por fecha
                                     ▼                               │
                          Lambda notificar-cambio          Lambda recordatorios ◄── EventBridge
                          (alerta inmediata)               (3d / 1d / 2h)          Scheduler (cada 5 min)
                                     └──────────► Expo Push API ◄────┘
                                                  (gratis) → FCM / APNs → teléfonos
```

## Decisiones para minimizar el costo

| Necesidad | Elección | Alternativa descartada y por qué |
|---|---|---|
| Cómputo | **Lambda arm64** (solo corre cuando hay trabajo) | EC2/ECS/App Runner: cobran 24/7 aunque nadie use el sistema |
| API | **API Gateway HTTP API** | REST API: ~3.5× más cara por millón de peticiones |
| Base de datos | **DynamoDB on‑demand**, una sola tabla | RDS/Aurora: mínimo ~15–30 USD/mes encendido |
| Recordatorios | **Un barrido cada 5 min** con deduplicación | Un schedule por examen y por alumno: más piezas, y hay que reprogramar en cada cambio de fecha |
| Alerta inmediata | **DynamoDB Streams + filtro** (Lambda solo se invoca con exámenes) | SQS/SNS intermedios: innecesarios a esta escala |
| Push | **Expo Push Service** (gratis) | SNS Mobile Push / Pinpoint: costo extra, y además hay que mantener certificados APNs/FCM en AWS |
| Login coordinación | **Cognito** (gratis hasta 10 000 usuarios activos/mes) | Backend de auth propio |
| Alumnos | **Sin cuentas**: id aleatorio por instalación | Cognito para miles de alumnos: más fricción y posible costo |
| Panel web | **S3 privado + CloudFront** (PriceClass_100) | Servidor web |
| Logs | Retención de **14 días** | Retención infinita: CloudWatch crece sin límite |

### Estimación mensual

Supuestos: 3 000 alumnos, 60 materias, 6 materias por alumno, 3 exámenes por materia.
Son ~180 exámenes por semestre, ~300 alumnos por materia y 4 avisos por examen, lo que da **~216 000 push por semestre**.

| Servicio | Uso aprox./mes | Costo |
|---|---|---|
| Lambda | ~15 000 invocaciones | 0 (capa gratuita permanente: 1 M) |
| EventBridge Scheduler | 8 640 invocaciones | 0 (14 M gratis) |
| DynamoDB on‑demand | < 1 M lecturas/escrituras, < 1 GB | ~0.25–1 USD (25 GB gratis) |
| API Gateway HTTP API | ~200 000 peticiones | ~0.20 USD |
| Cognito | < 10 usuarios | 0 |
| CloudFront + S3 | panel de unos pocos KB | 0 (1 TB/mes gratis) |
| Expo Push | ~70 000 push | 0 |
| **Total** | | **≈ 0.5 – 2 USD/mes** |

Fuera del sistema hay dos costos fijos para publicar la app en tiendas: la cuenta de Apple Developer (99 USD/año) y la de Google Play (25 USD, pago único).
Si al principio solo apuntas a Android, puedes distribuir el APK directamente.

## Estructura

```
backend/
  template.yaml          Infraestructura completa (AWS SAM / CloudFormation)
  src/api-alumno.mjs     GET /materias · PUT|GET /alumnos/{id} · GET /alumnos/{id}/examenes
  src/api-admin.mjs      CRUD de materias y exámenes (protegido con Cognito)
  src/notificar-cambio.mjs  Alerta inmediata (DynamoDB Stream)
  src/recordatorios.mjs  Recordatorios 3d/1d/2h (cada 5 min)
  src/lib/alertas.mjs    Lógica de recordatorios (con pruebas en test/)
admin/                   Panel web estático de la coordinación (HTML + JS, sin dependencias)
app/                     App de alumnos (React Native / Expo)
deploy.sh                Despliegue de backend + panel
```

## Despliegue

Requisitos: cuenta de AWS, [AWS CLI](https://docs.aws.amazon.com/cli/) configurada,
[AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html) y Node.js 20 o superior.

```bash
cd sistema-alertas-examenes
./deploy.sh                                   # 1ª vez pregunta región, etc. (México: mx-central-1)
./deploy.sh crear-usuario coordinacion@tu-universidad.mx
```

Al terminar imprime la URL del panel. El primer acceso pide cambiar la contraseña temporal.

### App de alumnos

```bash
npx create-expo-app@latest mis-examenes --template blank
cd mis-examenes
npx expo install expo-notifications expo-device expo-constants expo-crypto \
  @react-native-async-storage/async-storage
cp ../sistema-alertas-examenes/app/{App.js,config.js,app.json} .
npm i -g eas-cli && eas login && eas init     # pega el projectId en app.json
# Edita config.js con el ApiUrl del despliegue
eas build -p android --profile preview        # APK para pruebas
```

- **Android** necesita credenciales de FCM: sube la cuenta de servicio de Firebase con `eas credentials`. Es gratis.
- **iOS** necesita una cuenta Apple Developer. `eas build -p ios` genera el certificado de push automáticamente.
- Las notificaciones push **no funcionan en emuladores** ni en Expo Go. Para probarlas usa un *development build* o el APK.

## Flujo de uso por semestre

1. **Inicio de semestre**: la coordinación carga las materias, con alta manual o con un CSV `clave,nombre,grupo,profesor`.
2. Los alumnos instalan la app y eligen sus materias.
3. Conforme se definen fechas, la coordinación las publica una por una o con un CSV `materia,examen,fecha,hora,aula`.
   Puede volver a subir el mismo archivo actualizado: solo se notifican las filas que cambiaron.
4. **Fin de semestre**: la coordinación borra las materias desde el panel, lo que también elimina sus exámenes e inscripciones.

## Pruebas

```bash
cd backend && npm test
```

## Notas y siguientes pasos posibles

- **Seguridad de alumnos**: el `deviceId` es un UUID aleatorio que solo conoce el teléfono. Solo da acceso a la lista de materias de ese dispositivo y no contiene datos personales.
  Si se requiere ligarlo a la matrícula, se puede añadir un código por materia que la coordinación comparta en clase.
- **Varias carreras**: añade `carreraId` al prefijo de las claves (`CATALOGO#<carrera>`) y un grupo de Cognito por coordinación.
- **Precisión**: los recordatorios salen con un margen de hasta 5 minutos. Para el aviso de 2 horas no importa; si se quiere más precisión, cambia `rate(5 minutes)` por `rate(1 minute)`. Sigue siendo gratis.
- **Dominio propio** para el panel: agrega un certificado ACM y un alias en `CdnPanel`.

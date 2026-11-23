// App de alumnos: elige tus materias una vez al inicio del semestre y recibe
// las fechas de examen + recordatorios automáticamente.
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Platform,
  Pressable,
  RefreshControl,
  SafeAreaView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { API_URL, ZONA } from './config';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

// ---------- utilidades ----------
async function obtenerDeviceId() {
  let id = await AsyncStorage.getItem('deviceId');
  if (!id) {
    id = Crypto.randomUUID();
    await AsyncStorage.setItem('deviceId', id);
  }
  return id;
}

async function obtenerPushToken() {
  if (!Device.isDevice) return null; // los emuladores no reciben push
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('examenes', {
      name: 'Exámenes',
      importance: Notifications.AndroidImportance.HIGH,
    });
  }
  let { status } = await Notifications.getPermissionsAsync();
  if (status !== 'granted') ({ status } = await Notifications.requestPermissionsAsync());
  if (status !== 'granted') return null;
  const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  return (await Notifications.getExpoPushTokenAsync({ projectId })).data;
}

async function api(metodo, ruta, cuerpo) {
  const r = await fetch(API_URL + ruta, {
    method: metodo,
    headers: { 'Content-Type': 'application/json' },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const json = await r.json();
  if (!r.ok) throw new Error(json.error || 'Error de conexión');
  return json;
}

const fmtFecha = new Intl.DateTimeFormat('es-MX', {
  timeZone: ZONA, weekday: 'long', day: 'numeric', month: 'long',
});
const fmtHora = new Intl.DateTimeFormat('es-MX', { timeZone: ZONA, hour: '2-digit', minute: '2-digit' });

function faltan(fechaIso) {
  const h = (Date.parse(fechaIso) - Date.now()) / 3.6e6;
  if (h < 1) return 'en menos de 1 h';
  if (h < 24) return `en ${Math.round(h)} h`;
  const d = Math.round(h / 24);
  return d === 1 ? 'mañana' : `en ${d} días`;
}

// ---------- pantallas ----------
function Examenes({ examenes, cargando, recargar, irAMaterias }) {
  if (!cargando && examenes.length === 0) {
    return (
      <View style={s.vacio}>
        <Text style={s.vacioTitulo}>Sin exámenes por ahora</Text>
        <Text style={s.tenue}>
          Cuando la coordinación publique fechas de tus materias te llegará una notificación y aparecerán aquí.
        </Text>
        <Pressable style={s.btnSec} onPress={irAMaterias}>
          <Text style={s.btnSecTxt}>Revisar mis materias</Text>
        </Pressable>
      </View>
    );
  }
  return (
    <FlatList
      data={examenes}
      keyExtractor={(e) => `${e.materiaId}/${e.examenId}`}
      refreshControl={<RefreshControl refreshing={cargando} onRefresh={recargar} />}
      contentContainerStyle={{ padding: 16, gap: 10 }}
      renderItem={({ item: e }) => (
        <View style={s.tarjeta}>
          <View style={s.filaEntre}>
            <Text style={s.etiqueta}>{e.titulo}</Text>
            <Text style={s.faltan}>{faltan(e.fecha)}</Text>
          </View>
          <Text style={s.materia}>{e.materia}</Text>
          <Text style={s.tenue}>
            {fmtFecha.format(new Date(e.fecha))} · {fmtHora.format(new Date(e.fecha))}
            {e.aula ? ` · ${e.aula}` : ''}
          </Text>
        </View>
      )}
    />
  );
}

function Materias({ catalogo, seleccion, setSeleccion, guardar, guardando }) {
  const [filtro, setFiltro] = useState('');
  const lista = useMemo(() => {
    const f = filtro.trim().toLowerCase();
    return catalogo
      .filter((m) => !f || `${m.nombre} ${m.id} ${m.profesor}`.toLowerCase().includes(f))
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
  }, [catalogo, filtro]);

  const alternar = (id) =>
    setSeleccion((sel) => (sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]));

  return (
    <View style={{ flex: 1 }}>
      <TextInput style={s.buscar} placeholder="Buscar materia, clave o profesor" value={filtro} onChangeText={setFiltro} />
      <FlatList
        data={lista}
        keyExtractor={(m) => m.id}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 100 }}
        renderItem={({ item: m }) => {
          const activa = seleccion.includes(m.id);
          return (
            <Pressable style={[s.opcion, activa && s.opcionActiva]} onPress={() => alternar(m.id)}>
              <Text style={s.check}>{activa ? '☑' : '☐'}</Text>
              <View style={{ flex: 1 }}>
                <Text style={s.materia}>{m.nombre}{m.grupo ? ` · Grupo ${m.grupo}` : ''}</Text>
                <Text style={s.tenue}>{m.id}{m.profesor ? ` · ${m.profesor}` : ''}</Text>
              </View>
            </Pressable>
          );
        }}
      />
      <Pressable style={[s.btn, s.btnFlotante]} onPress={guardar} disabled={guardando}>
        <Text style={s.btnTxt}>{guardando ? 'Guardando…' : `Guardar (${seleccion.length})`}</Text>
      </Pressable>
    </View>
  );
}

export default function App() {
  const [deviceId, setDeviceId] = useState(null);
  const [pestana, setPestana] = useState('examenes');
  const [catalogo, setCatalogo] = useState([]);
  const [seleccion, setSeleccion] = useState([]);
  const [examenes, setExamenes] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);

  const recargar = useCallback(async (id = deviceId) => {
    if (!id) return;
    setCargando(true);
    try {
      setExamenes(await api('GET', `/alumnos/${id}/examenes`));
    } catch (e) {
      Alert.alert('Sin conexión', e.message);
    } finally {
      setCargando(false);
    }
  }, [deviceId]);

  // Arranque: id del dispositivo, catálogo, materias guardadas y token push.
  useEffect(() => {
    (async () => {
      try {
        const id = await obtenerDeviceId();
        setDeviceId(id);
        const [cat, perfil] = await Promise.all([api('GET', '/materias'), api('GET', `/alumnos/${id}`)]);
        setCatalogo(cat);
        setSeleccion(perfil.materias);
        if (perfil.materias.length === 0) setPestana('materias');
        // Refresca el token en cada arranque (puede cambiar al reinstalar/actualizar).
        const token = await obtenerPushToken();
        if (token && perfil.materias.length)
          await api('PUT', `/alumnos/${id}`, { pushToken: token, plataforma: Platform.OS, materias: perfil.materias });
        await recargar(id);
      } catch (e) {
        Alert.alert('Error', e.message);
        setCargando(false);
      }
    })();
  }, []);

  // Al llegar una notificación con la app abierta, o al tocarla, se refresca la lista.
  useEffect(() => {
    const a = Notifications.addNotificationReceivedListener(() => recargar());
    const b = Notifications.addNotificationResponseReceivedListener(() => {
      setPestana('examenes');
      recargar();
    });
    return () => { a.remove(); b.remove(); };
  }, [recargar]);

  const guardar = async () => {
    setGuardando(true);
    try {
      const token = await obtenerPushToken();
      await api('PUT', `/alumnos/${deviceId}`, { pushToken: token, plataforma: Platform.OS, materias: seleccion });
      if (!token) Alert.alert('Notificaciones desactivadas', 'Actívalas en Ajustes para recibir los recordatorios.');
      setPestana('examenes');
      await recargar();
    } catch (e) {
      Alert.alert('No se pudo guardar', e.message);
    } finally {
      setGuardando(false);
    }
  };

  if (!deviceId) return <ActivityIndicator style={{ flex: 1 }} />;

  return (
    <SafeAreaView style={s.raiz}>
      <StatusBar style="auto" />
      <Text style={s.titulo}>Mis exámenes</Text>
      <View style={s.pestanas}>
        {[['examenes', 'Próximos'], ['materias', 'Mis materias']].map(([k, t]) => (
          <Pressable key={k} onPress={() => setPestana(k)} style={[s.pestana, pestana === k && s.pestanaActiva]}>
            <Text style={[s.pestanaTxt, pestana === k && s.pestanaTxtActiva]}>{t}</Text>
          </Pressable>
        ))}
      </View>
      {pestana === 'examenes' ? (
        <Examenes examenes={examenes} cargando={cargando} recargar={recargar} irAMaterias={() => setPestana('materias')} />
      ) : (
        <Materias catalogo={catalogo} seleccion={seleccion} setSeleccion={setSeleccion} guardar={guardar} guardando={guardando} />
      )}
    </SafeAreaView>
  );
}

const AZUL = '#1f5eff';
const s = StyleSheet.create({
  raiz: { flex: 1, backgroundColor: '#f4f6fa', paddingTop: Platform.OS === 'android' ? 32 : 0 },
  titulo: { fontSize: 26, fontWeight: '700', paddingHorizontal: 16, paddingTop: 8 },
  pestanas: { flexDirection: 'row', margin: 16, backgroundColor: '#e3e7ef', borderRadius: 10, padding: 3 },
  pestana: { flex: 1, paddingVertical: 8, borderRadius: 8, alignItems: 'center' },
  pestanaActiva: { backgroundColor: '#fff' },
  pestanaTxt: { color: '#5b6475', fontWeight: '600' },
  pestanaTxtActiva: { color: '#1d2433' },
  tarjeta: { backgroundColor: '#fff', borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#e3e7ef' },
  filaEntre: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 },
  etiqueta: { color: AZUL, fontWeight: '700' },
  faltan: { color: '#c62828', fontWeight: '600' },
  materia: { fontSize: 16, fontWeight: '600', color: '#1d2433' },
  tenue: { color: '#5b6475', marginTop: 2 },
  vacio: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 8 },
  vacioTitulo: { fontSize: 18, fontWeight: '700' },
  buscar: { marginHorizontal: 16, marginBottom: 8, backgroundColor: '#fff', borderRadius: 10, padding: 12, borderWidth: 1, borderColor: '#e3e7ef' },
  opcion: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 10, marginBottom: 6, backgroundColor: '#fff' },
  opcionActiva: { borderWidth: 2, borderColor: AZUL },
  check: { fontSize: 22, color: AZUL },
  btn: { backgroundColor: AZUL, padding: 14, borderRadius: 12, alignItems: 'center' },
  btnTxt: { color: '#fff', fontWeight: '700', fontSize: 16 },
  btnFlotante: { position: 'absolute', left: 16, right: 16, bottom: 24 },
  btnSec: { marginTop: 12, padding: 10 },
  btnSecTxt: { color: AZUL, fontWeight: '600' },
});

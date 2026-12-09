import net from 'net';
import pool from '../config/database.js';
import { crearLector, crearMuestra, createStabilityTracker } from '../utils/balanzaProtocol.js';
import { registrarEstado, iniciarHistorialConexion } from './conexionEventos.js';

// ─── Estado interno ───────────────────────────────────────────────────────────
// Una entrada por balanza (configuracion_dispositivos.id)
// { id, localidadId, ip, puerto, modo ('directo'|'agente'), socket, buffer, agentWs,
//   lastWeight, lastWeightTs, stable, historial, connected, error, reconnectTimer, destroying }
// modo 'directo': el backend abre el TCP a la balanza.
// modo 'agente':  un agente local del sitio lee la balanza y la publica por /agent (agenteGateway.js).
const balanzas = new Map();
let broadcastFn = null;   // inyectado desde server.js

const RECONNECT_MS = 5000;
const SIN_DATOS_MS = 5000;              // conectada pero sin tramas → "la balanza no envía datos"
const SIN_DATOS_RECONECTAR_MS = 15000;  // sin tramas tanto tiempo → conexión muerta: se cierra y reconecta
const CONECTAR_TIMEOUT_MS = 10000;
const KEEPALIVE_TCP_MS = 10000;
const RETRY_CONFIG_MS = 10000;
const HISTORIAL_MS = 5 * 60 * 1000;   // cuánto se recuerdan las lecturas para validar pesadas
const ERROR_FORMATO = 'Llegan datos pero no se entiende el peso: revisar el formato de trama';

// ─── Helpers ──────────────────────────────────────────────────────────────────
const broadcast = (estado, msg) => {
    if (broadcastFn) broadcastFn({ ...msg, dispositivo_id: estado.id, localidad_id: estado.localidadId });
};

const cancelReconnect = (estado) => {
    if (estado.reconnectTimer) {
        clearTimeout(estado.reconnectTimer);
        estado.reconnectTimer = null;
    }
};

const cancelarWatchdog = (estado) => {
    clearTimeout(estado.watchdogTimer);
    clearTimeout(estado.reconectarTimer);
    estado.watchdogTimer = null;
    estado.reconectarTimer = null;
};

const destruirSocket = (estado) => {
    cancelReconnect(estado);
    cancelarWatchdog(estado);
    if (estado.socket) {
        estado.destroying = true;
        estado.socket.destroy();
        estado.socket = null;
        estado.destroying = false;
    }
    estado.buffer = Buffer.alloc(0);
};

const etiqueta = (estado) => `[balanza ${estado.id} · loc ${estado.localidadId}]`;

const enviarAlAgente = (estado, msg) => {
    if (estado.agentWs?.readyState === estado.agentWs?.OPEN) estado.agentWs.send(JSON.stringify(msg));
};

// Tramos de peso leídos: { weight, desde, hasta }. Sirve para verificar que el peso
// de una pesada realmente lo marcó esa balanza (y no otra, ni uno tipeado).
const registrarHistorial = (estado, weight, ts) => {
    const ultimo = estado.historial[estado.historial.length - 1];
    if (ultimo && ultimo.weight === weight) ultimo.hasta = ts;
    else estado.historial.push({ weight, desde: ts, hasta: ts });
    const limite = ts - HISTORIAL_MS;
    while (estado.historial.length && estado.historial[0].hasta < limite) estado.historial.shift();
};

// ─── Punto de entrada único para peso/estado ─────────────────────────────────
// Lo usan el socket TCP local y el agente remoto (agenteGateway.js).
// `stable` lo informa el agente; en modo directo se calcula acá.
export const ingestWeight = (dispositivoId, weight, { stable } = {}) => {
    const estado = balanzas.get(Number(dispositivoId));
    if (!estado || weight === null || !Number.isFinite(weight)) return;
    const ts = Date.now();
    const esEstable = typeof stable === 'boolean' ? stable : estado.stability(weight, ts);
    registrarHistorial(estado, weight, ts);
    estado.lastWeightTs = ts;
    if (weight === estado.lastWeight && esEstable === estado.stable) return;
    estado.lastWeight = weight;
    estado.stable = esEstable;
    broadcast(estado, { type: 'WEIGHT', weight, stable: esEstable, ts });
};

export const setStatus = (dispositivoId, connected, error) => {
    const estado = balanzas.get(Number(dispositivoId));
    if (!estado) return;
    registrarEstado(estado.id, 'balanza', connected, error || 'Balanza desconectada');   // solo guarda cambios
    estado.connected = connected;
    estado.error = connected ? null : (error || null);
    if (!connected) estado.stable = false;
    broadcast(estado, { type: 'STATUS', status: connected ? 'CONNECTED' : 'DISCONNECTED', ...(estado.error && { error: estado.error }) });
};

// ¿La balanza marcó `peso` (± tolerancia) en los últimos `maxEdadMs`?
export const pesoLeidoRecientemente = (dispositivoId, peso, { maxEdadMs = 60000, toleranciaKg = 0 } = {}) => {
    const estado = balanzas.get(Number(dispositivoId));
    if (!estado) return false;
    const desde = Date.now() - maxEdadMs;
    return estado.historial.some(t => t.hasta >= desde && Math.abs(t.weight - peso) <= toleranciaKg);
};

// ─── Agente remoto ────────────────────────────────────────────────────────────
// Asocia la conexión WSS del agente a la balanza. Si ya había otro agente, lo reemplaza.
export const attachAgent = (dispositivoId, ws) => {
    const estado = balanzas.get(Number(dispositivoId));
    if (!estado || estado.modo !== 'agente') return false;
    if (estado.agentWs && estado.agentWs !== ws) {
        console.warn(`⚠️  ${etiqueta(estado)} otro agente tomó la balanza; se cierra la conexión anterior`);
        estado.agentWs.close(4409, 'Reemplazado por otra conexión del agente');
    }
    estado.agentWs = ws;
    registrarEstado(estado.id, 'agente', true);
    console.log(`🛰️  ${etiqueta(estado)} agente conectado`);
    return true;
};

export const detachAgent = (dispositivoId, ws) => {
    const estado = balanzas.get(Number(dispositivoId));
    if (!estado || estado.agentWs !== ws) return;
    estado.agentWs = null;
    registrarEstado(estado.id, 'agente', false, 'Agente desconectado del central');
    console.log(`🛰️  ${etiqueta(estado)} agente desconectado`);
    setStatus(estado.id, false, 'Agente desconectado');
};

// Cierra la conexión del agente actual (p. ej. al regenerar el token): no se conserva al recargar
export const expulsarAgente = (dispositivoId, code, reason) => {
    const estado = balanzas.get(Number(dispositivoId));
    if (!estado?.agentWs) return;
    const ws = estado.agentWs;
    estado.agentWs = null;
    ws.close(code, reason);
};

// La grabadora de una localidad está en la misma LAN que su balanza: si la balanza va por
// agente, las capturas también (camarasController.js). Devuelve 'agente' | 'directo' | null.
export const modoBalanzaDeLocalidad = (localidadId) => {
    const estados = [...balanzas.values()].filter(e => e.localidadId === Number(localidadId));
    if (!estados.length) return null;
    return estados.some(e => e.modo === 'agente') ? 'agente' : 'directo';
};

// Conexión abierta de algún agente de la localidad (o null)
export const getAgenteDeLocalidad = (localidadId) => {
    for (const estado of balanzas.values()) {
        if (estado.localidadId === Number(localidadId) && estado.modo === 'agente'
            && estado.agentWs?.readyState === estado.agentWs?.OPEN) return estado.agentWs;
    }
    return null;
};

export const getConfigBalanza = (dispositivoId) => {
    const estado = balanzas.get(Number(dispositivoId));
    return estado ? configParaAgente(estado) : null;
};

// Lo que el agente necesita de la balanza: destino TCP y cómo leer las tramas (agente ≥ 0.4.0)
const configParaAgente = (estado) => ({ ip: estado.ip, puerto: estado.puerto, formato: estado.lector.formato });

// Últimos bytes crudos que mandó la balanza (modo directo). Modo agente: los pide agenteGateway.
export const getMuestraDirecta = (dispositivoId) => {
    const estado = balanzas.get(Number(dispositivoId));
    return estado?.modo === 'directo' ? estado.muestra.obtener() : null;
};

export const getAgenteWs = (dispositivoId) => balanzas.get(Number(dispositivoId))?.agentWs ?? null;

// ─── Socket TCP por balanza (modo directo) ────────────────────────────────────
const crearSocket = (estado) => {
    const socket = new net.Socket();

    // Tras reconfigurar, el socket viejo puede emitir eventos tarde: ignorarlos
    const vigente = () => balanzas.get(estado.id) === estado;

    // Si la balanza no contesta, connect() puede quedar colgado: cortar y reintentar
    socket.setTimeout(CONECTAR_TIMEOUT_MS, () => {
        if (!vigente() || !socket.connecting) return;
        console.error(`❌ ${etiqueta(estado)} no aceptó la conexión en ${CONECTAR_TIMEOUT_MS / 1000} s`);
        estado.error = 'La balanza no responde (timeout de conexión)';
        socket.destroy();
    });

    socket.on('connect', () => {
        if (!vigente()) return;
        socket.setTimeout(0);
        socket.setKeepAlive(true, KEEPALIVE_TCP_MS);
        console.log(`✅ ${etiqueta(estado)} conectada en ${estado.ip}:${estado.puerto}`);
        setStatus(estado.id, true);
        armarWatchdog(estado, socket);
    });

    socket.on('data', (data) => {
        if (!vigente() || estado.socket !== socket) return;
        estado.muestra.agregar(data);
        estado.ultimoDatoTs = Date.now();
        const { frames, rest } = estado.lector.separar(Buffer.concat([estado.buffer, data]));
        estado.buffer = rest;
        for (const frame of frames) {
            const weight = estado.lector.leer(frame);
            if (weight === null) continue;
            armarWatchdog(estado, socket);
            if (!estado.connected) {
                console.log(`✅ ${etiqueta(estado)} vuelven a llegar datos`);
                setStatus(estado.id, true);
            }
            ingestWeight(estado.id, weight);
        }
    });

    socket.on('error', (err) => {
        if (!vigente()) return;
        console.error(`❌ ${etiqueta(estado)} error de conexión:`, err.message);
        setStatus(estado.id, false, err.message);
    });

    socket.on('close', () => {
        if (!vigente() || estado.socket !== socket) return;
        cancelarWatchdog(estado);
        setStatus(estado.id, false, estado.error);
        if (!estado.destroying) {
            console.log(`⚠️  ${etiqueta(estado)} conexión cerrada. Reintentando en ${RECONNECT_MS / 1000} s...`);
            cancelReconnect(estado);
            estado.reconnectTimer = setTimeout(() => conectar(estado), RECONNECT_MS);
        }
    });

    return socket;
};

// Cada trama rearma el watchdog. Sin tramas: a los SIN_DATOS_MS se marca desconectada; a los
// SIN_DATOS_RECONECTAR_MS se cierra el socket (el 'close' reconecta). Así se recupera sola si
// el conversor se reinició o la red se cortó sin cerrar el TCP (conexión medio abierta).
// Si siguen llegando bytes pero ninguno da un peso, el problema es el formato: no se reconecta.
const llegaronDatos = (estado) => Date.now() - (estado.ultimoDatoTs ?? 0) < SIN_DATOS_MS;

const armarWatchdog = (estado, socket) => {
    cancelarWatchdog(estado);
    estado.watchdogTimer = setTimeout(() => {
        if (estado.socket !== socket) return;
        const formato = llegaronDatos(estado);
        console.warn(`⚠️  ${etiqueta(estado)} ${formato ? 'llegan datos pero ninguna trama da un peso' : `sin tramas hace ${SIN_DATOS_MS / 1000} s`}`);
        setStatus(estado.id, false, formato ? ERROR_FORMATO : 'La balanza no envía datos');
    }, SIN_DATOS_MS);
    estado.reconectarTimer = setTimeout(() => {
        if (estado.socket !== socket) return;
        if (llegaronDatos(estado)) return armarWatchdog(estado, socket);
        console.warn(`🔌 ${etiqueta(estado)} sin tramas hace ${SIN_DATOS_RECONECTAR_MS / 1000} s: se cierra y reconecta`);
        estado.error = 'La balanza no envía datos';
        socket.destroy();
    }, SIN_DATOS_RECONECTAR_MS);
};

const conectar = (estado) => {
    destruirSocket(estado);
    if (!estado.ip || !estado.puerto) {
        console.warn(`⚠️ ${etiqueta(estado)} sin IP/puerto configurado; no se conecta.`);
        setStatus(estado.id, false, 'IP o puerto no configurado');
        return;
    }
    estado.socket = crearSocket(estado);
    console.log(`📡 ${etiqueta(estado)} conectando a ${estado.ip}:${estado.puerto}...`);
    estado.socket.connect(estado.puerto, estado.ip);
};

// ─── Config desde la BD ───────────────────────────────────────────────────────
// LOCALIDAD_ID en .env limita a una localidad (instalación de un solo sitio)
const obtenerConfigBalanzas = async (dispositivoId = null) => {
    const localidadEnv = process.env.LOCALIDAD_ID ? parseInt(process.env.LOCALIDAD_ID, 10) : null;
    const result = await pool.query(`
        SELECT id, ip, puerto, localidad_id, modo_conexion, formato_trama
        FROM configuracion_dispositivos
        WHERE tipo_dispositivo = 'balanza' AND activo = true
          AND ($1::int IS NULL OR localidad_id = $1)
          AND ($2::int IS NULL OR id = $2)
        ORDER BY id
    `, [localidadEnv, dispositivoId]);
    return result.rows;
};

const registrar = (row, agentWsPrevio = null) => {
    const estado = {
        id: row.id,
        localidadId: row.localidad_id,
        ip: row.ip,
        puerto: row.puerto ? parseInt(row.puerto, 10) : null,
        modo: row.modo_conexion === 'agente' ? 'agente' : 'directo',
        socket: null,
        buffer: Buffer.alloc(0),
        lector: crearLector(row.formato_trama),   // formato inválido → auto
        muestra: crearMuestra(),
        ultimoDatoTs: null,
        agentWs: null,
        lastWeight: null,
        lastWeightTs: null,
        stable: false,
        stability: createStabilityTracker(),
        historial: [],
        connected: false,
        error: null,
        reconnectTimer: null,
        watchdogTimer: null,
        reconectarTimer: null,
        destroying: false,
    };
    balanzas.set(row.id, estado);

    if (estado.modo === 'directo') {
        if (agentWsPrevio) agentWsPrevio.close(4410, 'La balanza pasó a modo directo');
        conectar(estado);
        return;
    }
    // Modo agente: no se abre TCP; se espera (o se conserva) la conexión del agente
    if (agentWsPrevio) {
        estado.agentWs = agentWsPrevio;
        enviarAlAgente(estado, { type: 'CONFIG', config: configParaAgente(estado) });
        setStatus(estado.id, false, 'Reconfigurando balanza');
    } else {
        console.log(`🛰️  ${etiqueta(estado)} en modo agente; esperando conexión del agente`);
        setStatus(estado.id, false, 'Agente desconectado');
    }
};

const cargarTodas = async () => {
    try {
        const rows = await obtenerConfigBalanzas();
        if (!rows.length) console.warn('⚠️ No hay balanzas activas configuradas en la base de datos');
        rows.forEach(row => registrar(row));
    } catch (err) {
        console.error('❌ No se pudo obtener la config de balanzas:', err.message);
        setTimeout(cargarTodas, RETRY_CONFIG_MS);
    }
};

// ─── Reconectar (llamado cuando se actualiza la config) ───────────────────────
export const reconectarBalanza = async (dispositivoId) => {
    const id = Number(dispositivoId);
    console.log(`🔄 Recargando balanza ${id} con nueva configuración...`);
    const previo = balanzas.get(id);
    if (previo) {
        balanzas.delete(id);
        destruirSocket(previo);
    }
    const [row] = await obtenerConfigBalanzas(id);
    if (row) {
        registrar(row, previo?.agentWs ?? null);
    } else if (previo) {
        // quedó inactiva o fuera de LOCALIDAD_ID
        previo.agentWs?.close(4403, 'Balanza inactiva');
        broadcast(previo, { type: 'STATUS', status: 'DISCONNECTED', error: 'Balanza inactiva' });
    }
};

// ─── Getters de estado ────────────────────────────────────────────────────────
const resumen = (estado) => ({
    dispositivo_id: estado.id,
    localidad_id: estado.localidadId,
    modo: estado.modo,
    agente_online: Boolean(estado.agentWs),
    connected: estado.connected,
    error: estado.error,
    lastWeight: estado.lastWeight,
    lastWeightTs: estado.lastWeightTs,
    stable: estado.stable,
    config: { ip: estado.ip, port: estado.puerto },
    formato: estado.lector.formato,
});

export const getEstadoBalanza = (dispositivoId) => {
    const estado = balanzas.get(Number(dispositivoId));
    return estado ? resumen(estado) : null;
};

export const getEstadosBalanzas = () => [...balanzas.values()].map(resumen);

// ─── Inicializar el servicio ──────────────────────────────────────────────────
export const inicializarBalanzas = (broadcastCallback) => {
    broadcastFn = broadcastCallback;
    // Primero se cierra el historial de conexión que quedó abierto al apagarse el servidor
    iniciarHistorialConexion().finally(cargarTodas);
};

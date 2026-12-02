import fs from 'fs';
import { fileURLToPath } from 'url';
import pool from '../config/database.js';

// ─── Historial de conexión de las balanzas ───────────────────────────────────
// Guarda en dispositivo_conexion_evento cada CAMBIO de estado de un enlace:
//   'balanza' → hay lecturas (conversor conectado y mandando tramas)
//   'agente'  → el agente local está conectado al central (solo balanzas en modo agente)
// Con eso se calcula cuánto tiempo estuvo conectado cada dispositivo (metricasController).

const RETENCION_DIAS = 180;
const DEPURAR_CADA_MS = 24 * 60 * 60 * 1000;

// Último estado registrado por `${dispositivoId}:${enlace}` → evita filas repetidas
const ultimo = new Map();
let tablaFaltante = false;

const insertar = (dispositivoId, enlace, conectado, detalle, fecha = null) =>
    pool.query(`
        INSERT INTO dispositivo_conexion_evento (dispositivo_id, enlace, conectado, detalle, created_at)
        VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, NOW()))
    `, [dispositivoId, enlace, conectado, detalle ? String(detalle).slice(0, 300) : null, fecha])
        .catch(err => {
            if (err.code === '42P01') {   // tabla inexistente: falta migration_conexion_eventos.sql
                if (!tablaFaltante) console.warn('⚠️  Falta migration_conexion_eventos.sql: no se guarda el historial de conexión');
                tablaFaltante = true;
                return;
            }
            console.error('❌ No se pudo registrar el evento de conexión:', err.message);
        });

// Registra el estado si cambió respecto del último registrado
export const registrarEstado = (dispositivoId, enlace, conectado, detalle) => {
    const clave = `${dispositivoId}:${enlace}`;
    if (ultimo.get(clave) === conectado) return;
    ultimo.set(clave, conectado);
    insertar(dispositivoId, enlace, conectado, conectado ? null : detalle);
};

// Al arrancar el backend: se marca "Servidor detenido" en cada enlace, con la hora del último
// latido (cuándo se apagó). Ese lapso queda como "sin datos" en las métricas: no se cuenta ni
// como conectado ni como corte. Después cada balanza registra su estado real al reconectar.
export const cerrarAbiertosAlIniciar = async () => {
    try {
        const { rows } = await pool.query(`
            SELECT DISTINCT ON (dispositivo_id, enlace) dispositivo_id, enlace, detalle, created_at
            FROM dispositivo_conexion_evento
            ORDER BY dispositivo_id, enlace, created_at DESC, id DESC
        `);
        const latido = await leerLatido();
        for (const r of rows) {
            if (r.detalle === 'Servidor detenido') continue;
            const fecha = latido && latido > r.created_at ? latido : new Date();
            await insertar(r.dispositivo_id, r.enlace, false, 'Servidor detenido', fecha);
        }
    } catch (err) {
        if (err.code === '42P01') {
            tablaFaltante = true;
            console.warn('⚠️  Falta migration_conexion_eventos.sql: no se guarda el historial de conexión');
            return;
        }
        console.error('❌ No se pudo cerrar el historial de conexión:', err.message);
    }
};

// ─── Latido del servidor ─────────────────────────────────────────────────────
// Archivo con la última hora en que el backend estaba vivo (cada minuto). Sirve para saber
// cuándo se apagó si se cayó sin avisar. Queda en Backend/ (no versionado).
const LATIDO_ARCHIVO = fileURLToPath(new URL('../../.latido-conexiones', import.meta.url));
const LATIDO_MS = 60000;

const leerLatido = async () => {
    try {
        const ms = Number((await fs.promises.readFile(LATIDO_ARCHIVO, 'utf8')).trim());
        return Number.isFinite(ms) && ms > 0 ? new Date(ms) : null;
    } catch { return null; }
};

const escribirLatido = () => fs.promises.writeFile(LATIDO_ARCHIVO, String(Date.now())).catch(() => {});

const depurar = () =>
    pool.query(`DELETE FROM dispositivo_conexion_evento WHERE created_at < NOW() - ($1 || ' days')::interval`, [RETENCION_DIAS])
        .catch(err => { if (err.code !== '42P01') console.error('❌ No se pudo depurar el historial de conexión:', err.message); });

export const iniciarHistorialConexion = async () => {
    await cerrarAbiertosAlIniciar();
    escribirLatido();
    setInterval(escribirLatido, LATIDO_MS).unref();
    depurar();
    setInterval(depurar, DEPURAR_CADA_MS).unref();
};

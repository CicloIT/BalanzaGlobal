import pool from "../config/database.js";
import { reconectarBalanza, getEstadoBalanza, expulsarAgente, modoBalanzaDeLocalidad, getAgenteDeLocalidad, getMuestraDirecta, getAgenteWs } from "../services/balanzaService.js";
import { normalizarFormato, FormatoInvalidoError, splitFrames, leerPeso, textoPlano, FORMATO_AUTO } from "../utils/balanzaProtocol.js";
import { invalidarCacheCanales, CANAL_MAX } from "./camarasController.js";
import { moduloCamarasHabilitado, assertModuloCamaras } from "../utils/modulos.js";
import { hashToken, generarTokenAgente, pedirMuestraAgente } from "../services/agenteGateway.js";
import { scopeSql, userForRead, resolveLocalidadForWrite, sendScopeError, ScopeError } from "../utils/scope.js";

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

// "1,2,5-8" | [1,2,5] → [1,2,5,6,7,8] ordenado y sin repetidos; vacío → null (detección automática)
const parsearCanales = (valor) => {
    if (valor === undefined) return undefined;
    if (valor === null || valor === '' || (Array.isArray(valor) && !valor.length)) return null;
    const partes = Array.isArray(valor) ? valor.map(String) : String(valor).split(',');
    const canales = new Set();
    for (const parte of partes.map(p => p.trim()).filter(Boolean)) {
        const m = parte.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
        if (!m) throw new ScopeError(`Canal inválido: "${parte}" (ej: 1,2,5-8)`, 400);
        const desde = Number(m[1]), hasta = Number(m[2] ?? m[1]);
        if (desde < 1 || hasta > CANAL_MAX || desde > hasta) {
            throw new ScopeError(`Canales fuera de rango: "${parte}" (1-${CANAL_MAX})`, 400);
        }
        for (let c = desde; c <= hasta; c++) canales.add(c);
    }
    return canales.size ? [...canales].sort((a, b) => a - b) : null;
};

// undefined = no tocar; null/auto = sin formato (auto); objeto = formato validado
const parsearFormato = (valor) => {
    if (valor === undefined) return undefined;
    try {
        const f = normalizarFormato(valor);
        return f.fin === 'auto' && f.tipo === 'auto' && !f.factor ? null : f;
    } catch (err) {
        if (err instanceof FormatoInvalidoError) throw new ScopeError(err.message, 400);
        throw err;
    }
};

const validarDestino = ({ ip, puerto }) => {
    if (ip !== undefined && ip !== null && !IPV4.test(String(ip).trim())) {
        throw new ScopeError("IP inválida (formato IPv4, ej: 192.168.1.50)", 400);
    }
    if (puerto !== undefined && puerto !== null && !(Number.isInteger(puerto) && puerto >= 1 && puerto <= 65535)) {
        throw new ScopeError("Puerto inválido (1-65535)", 400);
    }
};

export const getConfiguracion = async (req, res) => {
    try {
        // Usuario global: ?localidad_id= elige la localidad a configurar (una fila por tipo y localidad)
        const user = userForRead(req);
        if (!user?.localidad_id) throw new ScopeError("Debe indicar localidad_id", 400);
        const scope = scopeSql('localidad_id', user, 1);
        const result = await pool.query(`
            -- La contraseña (del NVR) nunca sale al navegador: solo si hay una cargada
            SELECT id, tipo_dispositivo, ip, puerto, usuario, COALESCE(contraseña, '') <> '' AS con_password,
                   activo, localidad_id, marca, canales, formato_trama,
                   modo_conexion, agente_ultima_conexion, agente_info,
                   agente_token_hash IS NOT NULL AS con_token
            FROM configuracion_dispositivos
            WHERE activo = true
              AND ${scope.sql}
            ORDER BY localidad_id, id
        `, scope.params);

        const config = {};

        result.rows.forEach(row => {
            config[row.tipo_dispositivo] = row;
        });
        if (config.balanza) {
            config.balanza.agente_online = getEstadoBalanza(config.balanza.id)?.agente_online ?? false;
        }
        // La grabadora sigue el modo de la balanza de su localidad (misma LAN)
        const modoCaptura = modoBalanzaDeLocalidad(user.localidad_id) === 'agente' ? 'agente' : 'directo';
        config.modulos = { camaras: await moduloCamarasHabilitado(user.localidad_id) };
        config.grabadora_estado = {
            modo_captura: modoCaptura,
            agente_online: modoCaptura === 'agente' && Boolean(getAgenteDeLocalidad(user.localidad_id)),
        };

        res.json({
            success: true,
            data: config
        });

    } catch (error) {
        sendScopeError(res, error);
    }
};

export const updateConfiguracion = async (req, res) => {
    const tipo = req.params.tipo.toLowerCase();
    const { ip, puerto, usuario, contraseña, activo, marca, canales: canalesBody, formato_trama, localidad_id: bodyLocalidadId } = req.body;

    try {
        if (!['balanza', 'grabadora'].includes(tipo)) throw new ScopeError("Tipo de dispositivo inválido", 400);
        validarDestino({ ip, puerto });
        const formato = tipo === 'balanza' ? parsearFormato(formato_trama) : undefined;
        // Usuario con localidad fija → usa la suya. Usuario global → localidad_id del body, dentro de su empresa.
        const localidadId = await resolveLocalidadForWrite(req, bodyLocalidadId);

        // La grabadora puede no existir todavía para la localidad: se crea al guardar
        if (tipo === 'grabadora') {
            await assertModuloCamaras(localidadId);
            if (!ip?.trim()) throw new ScopeError("La IP de la grabadora es obligatoria", 400);
            const canales = parsearCanales(canalesBody);
            const { rows } = await pool.query(`
                INSERT INTO configuracion_dispositivos
                    (tipo_dispositivo, ip, puerto, usuario, contraseña, activo, marca, localidad_id, canales)
                VALUES ('grabadora', $1, $2::int, $3::varchar, $4::varchar, COALESCE($5::boolean, true),
                        COALESCE($6::marca_dispositivo_enum, 'hikvision'), $7, $8::int[])
                ON CONFLICT (tipo_dispositivo, localidad_id) DO UPDATE SET
                    ip = EXCLUDED.ip,
                    puerto = EXCLUDED.puerto,
                    usuario = COALESCE($3, configuracion_dispositivos.usuario),
                    contraseña = COALESCE($4, configuracion_dispositivos.contraseña),
                    activo = COALESCE($5, configuracion_dispositivos.activo),
                    marca = COALESCE($6, configuracion_dispositivos.marca),
                    canales = CASE WHEN $9 THEN EXCLUDED.canales ELSE configuracion_dispositivos.canales END,
                    fecha_actualizacion = NOW()
                RETURNING *
            `, [ip.trim(), puerto ?? null, usuario, contraseña || null, activo, marca || null, localidadId,
                canales ?? null, canales !== undefined]);
            invalidarCacheCanales(localidadId);
            const { agente_token_hash, contraseña: _omitida, ...data } = rows[0];
            return res.json({ success: true, data });
        }

        const result = await pool.query(`
            UPDATE configuracion_dispositivos
            SET
                ip = COALESCE($1, ip),
                puerto = COALESCE($2, puerto),
                usuario = COALESCE($3, usuario),
                contraseña = COALESCE($4, contraseña),
                activo = COALESCE($5, activo),
                marca = COALESCE($6, marca),
                formato_trama = CASE WHEN $9 THEN $10::jsonb ELSE formato_trama END,
                fecha_actualizacion = NOW()
            WHERE tipo_dispositivo = $7
              AND localidad_id = $8
            RETURNING *
        `, [ip?.trim() || null, puerto, usuario, contraseña, activo, null, tipo, localidadId,
            formato !== undefined, formato ? JSON.stringify(formato) : null]);

        if (!result.rows.length) {
            return res.status(404).json({
                success: false,
                message: "Configuración no encontrada"
            });
        }

        // Si se actualizó la balanza, reconectar el TCP (modo directo) o avisar al agente (modo agente)
        if (tipo === 'balanza') {
            reconectarBalanza(result.rows[0].id).catch(err =>
                console.error('❌ Error al reconectar balanza:', err.message)
            );
        }

        const { agente_token_hash, contraseña: _omitida, ...data } = result.rows[0];
        res.json({
            success: true,
            data
        });

    } catch (error) {
        sendScopeError(res, error);
    }
};

// POST /api/config/balanza/token — genera (o regenera) el token del agente local y pasa la balanza
// a modo agente. El token se devuelve una sola vez; en la DB queda solo el hash.
export const generarToken = async (req, res) => {
    try {
        const localidadId = await resolveLocalidadForWrite(req, req.body?.localidad_id);
        const token = generarTokenAgente();
        const result = await pool.query(`
            UPDATE configuracion_dispositivos
            SET modo_conexion = 'agente', agente_token_hash = $1, fecha_actualizacion = NOW()
            WHERE tipo_dispositivo = 'balanza' AND localidad_id = $2
            RETURNING id, localidad_id
        `, [hashToken(token), localidadId]);
        if (!result.rows.length) {
            return res.status(404).json({ success: false, message: "La localidad no tiene balanza configurada" });
        }
        const { id } = result.rows[0];
        // El agente con el token viejo queda afuera
        expulsarAgente(id, 4401, 'Token regenerado');
        await reconectarBalanza(id);
        res.json({ success: true, data: { dispositivo_id: id, localidad_id: localidadId, token } });
    } catch (error) {
        sendScopeError(res, error);
    }
};

// DELETE /api/config/balanza/token — revoca el token y vuelve la balanza a modo directo
export const revocarToken = async (req, res) => {
    try {
        const localidadId = await resolveLocalidadForWrite(req, req.body?.localidad_id ?? req.query?.localidad_id);
        const result = await pool.query(`
            UPDATE configuracion_dispositivos
            SET modo_conexion = 'directo', agente_token_hash = NULL, fecha_actualizacion = NOW()
            WHERE tipo_dispositivo = 'balanza' AND localidad_id = $1
            RETURNING id
        `, [localidadId]);
        if (!result.rows.length) {
            return res.status(404).json({ success: false, message: "La localidad no tiene balanza configurada" });
        }
        await reconectarBalanza(result.rows[0].id);   // cierra el agente (4410) y abre el TCP directo
        res.json({ success: true, data: { dispositivo_id: result.rows[0].id, modo_conexion: 'directo' } });
    } catch (error) {
        sendScopeError(res, error);
    }
};

// GET /api/config/balanzas — balanzas activas dentro del alcance, con estado de conexión
export const getBalanzas = async (req, res) => {
    try {
        const scope = scopeSql('cd.localidad_id', req.user, 1);
        const result = await pool.query(`
            SELECT cd.id, cd.localidad_id, l.nombre AS localidad_nombre,
                   cd.modo_conexion, cd.agente_ultima_conexion, cd.formato_trama
            FROM configuracion_dispositivos cd
            JOIN localidad l ON l.id = cd.localidad_id
            WHERE cd.tipo_dispositivo = 'balanza' AND cd.activo = true
              AND ${scope.sql}
            ORDER BY l.nombre
        `, scope.params);
        const data = result.rows.map(row => {
            const estado = getEstadoBalanza(row.id);
            return {
                ...row,
                connected: estado?.connected ?? false,
                lastWeight: estado?.lastWeight ?? null,
                stable: estado?.stable ?? false,
                error: estado?.error ?? null,
                agente_online: estado?.agente_online ?? false,
            };
        });
        res.json({ success: true, data });
    } catch (error) {
        sendScopeError(res, error);
    }
};

// ─── Formato de trama ─────────────────────────────────────────────────────────
const MUESTRA_MAX_BYTES = 8192;
const TRAMAS_MAX = 20;
const NOMBRES_CONTROL = { 0x02: 'STX', 0x03: 'ETX', 0x0a: 'LF', 0x0d: 'CR', 0x09: 'TAB', 0x00: 'NUL' };

// Bytes → texto legible: los de control y los no imprimibles van entre ⟨ ⟩ (⟨STX⟩, ⟨D0⟩)
const visible = (buf) => [...buf].map(b => {
    if (b >= 0x20 && b <= 0x7e) return String.fromCharCode(b);
    return `⟨${NOMBRES_CONTROL[b] ?? b.toString(16).toUpperCase().padStart(2, '0')}⟩`;
}).join('');

// GET /api/config/balanza/muestra?localidad_id= — últimos bytes crudos que mandó la balanza
// (directo: los guarda el backend; agente: se le piden al agente, v0.4.0+)
export const getMuestraBalanza = async (req, res) => {
    try {
        const localidadId = await resolveLocalidadForWrite(req, req.query?.localidad_id);
        const { rows } = await pool.query(`
            SELECT id, modo_conexion FROM configuracion_dispositivos
            WHERE tipo_dispositivo = 'balanza' AND localidad_id = $1 AND activo = true
        `, [localidadId]);
        if (!rows.length) return res.status(404).json({ success: false, message: "La localidad no tiene balanza configurada" });
        const { id, modo_conexion } = rows[0];
        let muestra;
        if (modo_conexion === 'agente') {
            try {
                muestra = await pedirMuestraAgente(getAgenteWs(id));
            } catch (err) {
                throw new ScopeError(err.message, 409);
            }
        } else {
            muestra = getMuestraDirecta(id);
            if (!muestra) throw new ScopeError("La balanza no está cargada en este servidor", 409);
        }
        res.json({
            success: true,
            data: {
                origen: modo_conexion,
                bytes: muestra.datos.length,
                ts: muestra.ts,
                muestra: muestra.datos.toString('base64'),
                visible: visible(muestra.datos),
            },
        });
    } catch (error) {
        sendScopeError(res, error);
    }
};

// POST /api/config/balanza/probar-formato { muestra (base64), formato } — aplica el formato a la
// muestra y devuelve cada trama con el peso leído. No guarda nada.
export const probarFormato = async (req, res) => {
    try {
        const datos = Buffer.from(String(req.body?.muestra || ''), 'base64');
        if (!datos.length) throw new ScopeError("No hay datos de la balanza para probar", 400);
        if (datos.length > MUESTRA_MAX_BYTES) throw new ScopeError("Muestra demasiado grande", 400);
        const formato = parsearFormato(req.body?.formato ?? null) ?? FORMATO_AUTO;
        const { frames, rest } = splitFrames(datos, formato);
        // La primera trama suele venir cortada (la muestra empieza en cualquier byte): se avisa
        const tramas = frames.slice(-TRAMAS_MAX).map(frame => ({
            visible: visible(frame),
            texto: textoPlano(frame),
            peso: leerPeso(frame, formato),
        }));
        res.json({
            success: true,
            data: {
                formato,
                total_tramas: frames.length,
                tramas,
                leidas: tramas.filter(t => t.peso !== null).length,
                resto: visible(rest),
            },
        });
    } catch (error) {
        sendScopeError(res, error);
    }
};

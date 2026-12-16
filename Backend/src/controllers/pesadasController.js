import pool from '../config/database.js';
import { hasPermission, PERMISSIONS } from '../config/rolesConfig.js';
import { scopeSql, userForRead, ScopeError, sendScopeError } from '../utils/scope.js';
import { pesoLeidoRecientemente } from '../services/balanzaService.js';
import { normalizarPatente, normalizarTolva } from '../utils/normalizar.js';
import { patenteLike, patronPatente } from '../utils/busqueda.js';

// Una pesada no manual debe tener un peso que esa misma balanza haya marcado hace poco
const VALIDAR_PESO_BALANZA = process.env.VALIDAR_PESO_BALANZA !== 'false';
const PESO_MAX_EDAD_MS = parseInt(process.env.PESO_MAX_EDAD_MS, 10) || 60000;
const PESO_TOLERANCIA_KG = parseFloat(process.env.PESO_TOLERANCIA_KG) || 0;

// Operaciones con un pedido de borrado pendiente: quien las pide (balancero) no las ve ni las
// modifica hasta que el superadmin resuelva. Superadmin y logística (solo lectura) las siguen viendo.
// Devuelve un fragmento para AND.
const filtroOcultas = (user) =>
  hasPermission(user?.rol, PERMISSIONS.PESAJE_SOLICITAR_BORRADO) && !hasPermission(user?.rol, PERMISSIONS.PESAJE_DELETE)
    ? 'op.borrado_solicitud_id IS NULL'
    : 'TRUE';

// Operación cerrada con neto negativo: casi siempre el balancero eligió el sentido al revés
// (INGRESO → 1ª pesada BRUTO; SALIDA → 1ª pesada TARA), así que el camión vacío quedó como bruto.
const OP_NETO_NEGATIVO = 'op.abierta = false AND op.id IN (SELECT operacion_id FROM pesada WHERE neto < 0)';

// Tipos de vehículo que se pueden elegir como acoplado de una operación
const TIPOS_ACOPLADO = ['ACOPLADO', 'SEMI_REMOLQUE'];

/**
 * Copia en la operación los datos de las fichas que van en el ticket, así una edición posterior
 * no cambia lo impreso. Se toma de la última pesada (la que abre y, después, la que cierra).
 */
const guardarDatosTicket = (client, operacionId, pesadaId) => client.query(
  `UPDATE operacion_pesaje op SET datos_ticket = jsonb_build_object(
     'chofer',                c.apellido_nombre,
     'chofer_tipo_documento', c.tipo_documento,
     'chofer_nro_documento',  c.nro_documento,
     'chofer_cuit',           c.cuit,
     'tipo_vehiculo',         v.tipo_vehiculo,
     'transporte',            tr.nombre,
     'productor',             ptr.nombre,
     'producto',              prod.nombre,
     'membrete',              loc.membrete
   )
   FROM pesada p
   JOIN operacion_pesaje o ON o.id = p.operacion_id
   JOIN localidad loc      ON loc.id = o.localidad_id
   JOIN vehiculo v         ON v.patente = o.vehiculo_patente AND v.localidad_id = o.localidad_id
   LEFT JOIN chofer c      ON c.id = p.chofer_id
   LEFT JOIN transporte tr ON tr.id = p.transporte_id
   LEFT JOIN productor ptr ON ptr.id = p.productor_id
   LEFT JOIN producto prod ON prod.id = p.producto_id
   WHERE op.id = $1 AND p.id = $2 AND p.operacion_id = op.id`,
  [operacionId, pesadaId]
);

// Subconsulta: operaciones dentro del alcance del usuario → `columna ${sql}`
const operacionesEnScope = (user, startIdx) => {
  const scope = scopeSql('op.localidad_id', user, startIdx);
  return {
    sql: `IN (SELECT op.id FROM operacion_pesaje op WHERE ${scope.sql} AND ${filtroOcultas(user)})`,
    params: scope.params,
  };
};

export const getPesadas = async (req, res) => {
  try {
    const scope = scopeSql('op.localidad_id', userForRead(req), 1);
    const result = await pool.query(`
      SELECT
        p.*,
        op.vehiculo_patente,
        op.abierta as operacion_abierta,
        c.apellido_nombre  AS chofer,
        prod.nombre        AS producto,
        ptr.nombre         AS productor,
        tr.nombre          AS transporte
      FROM pesada p
      JOIN operacion_pesaje op ON p.operacion_id = op.id
      LEFT JOIN chofer    c   ON p.chofer_id    = c.id
      LEFT JOIN producto  prod ON p.producto_id  = prod.id
      LEFT JOIN productor ptr  ON p.productor_id = ptr.id
      LEFT JOIN transporte tr  ON p.transporte_id = tr.id
      WHERE ${scope.sql} AND ${filtroOcultas(req.user)}
      ORDER BY p.fecha_hora DESC
      LIMIT 200
    `, scope.params);
    res.json({ success: true, data: result.rows, count: result.rows.length });
  } catch (error) {
    sendScopeError(res, error);
  }
};

export const createPesada = async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const {
      sentido, peso, chofer_id, productor_id,
      transporte_id, producto_id, balancero, nro_remito, es_manual, fotos,
      es_contenedor, nro_contenedor, peso_vgm, tara_contenedor,
      cantidad_bultos, nro_proforma, nro_permiso_embarque, dispositivo_id,
      con_acoplado, acoplado_patente
    } = req.body;

    // Una tolva no lleva patente: viaja su nombre en el mismo campo
    const esTolva = req.body.es_tolva === 'true' || req.body.es_tolva === true;
    const vehiculo_patente = esTolva ? normalizarTolva(req.body.vehiculo_patente) : normalizarPatente(req.body.vehiculo_patente);

    // Validaciones
    if (!vehiculo_patente || !sentido || !peso) {
      throw new ScopeError(`Faltan campos requeridos (${esTolva ? 'tolva' : 'patente'}, sentido, peso)`, 400);
    }
    if (!dispositivo_id) {
      throw new ScopeError('dispositivo_id es requerido (balanza de la localidad)', 400);
    }

    const esContenedor = es_contenedor === 'true' || es_contenedor === true;
    const nroContenedorFinal = esContenedor ? (nro_contenedor || '0') : null;

    if (!['INGRESO', 'SALIDA'].includes(sentido)) {
      throw new ScopeError('Sentido debe ser INGRESO o SALIDA', 400);
    }

    if (peso <= 0) {
      throw new ScopeError('El peso debe ser positivo', 400);
    }

    // Validación de permiso para carga manual
    const esManual = es_manual === 'true' || es_manual === true;
    if (esManual) {
      const userRol = req.user?.rol;
      if (!hasPermission(userRol, PERMISSIONS.PESAJE_MANUAL)) {
        await client.query('ROLLBACK');
        return res.status(403).json({
          success: false,
          error: 'No tiene permiso para cargar peso manualmente.',
          code: 'MANUAL_WEIGHT_FORBIDDEN',
          requiredPermission: PERMISSIONS.PESAJE_MANUAL,
          currentRole: userRol
        });
      }
    }

    // La localidad de la operación es la de la balanza (validada contra el alcance del usuario)
    const scopeDisp = scopeSql('localidad_id', req.user, 2);
    const dispResult = await client.query(
      `SELECT id, localidad_id FROM configuracion_dispositivos
       WHERE id = $1 AND tipo_dispositivo = 'balanza' AND ${scopeDisp.sql}`,
      [dispositivo_id, ...scopeDisp.params]
    );
    if (dispResult.rows.length === 0) {
      throw new ScopeError('La balanza indicada no pertenece a su localidad');
    }
    const localidadId = dispResult.rows[0].localidad_id;

    // Los catálogos referenciados deben ser de la misma localidad
    const referencias = [
      ['chofer', chofer_id], ['productor', productor_id],
      ['transporte', transporte_id], ['producto', producto_id],
    ];
    for (const [tabla, refId] of referencias) {
      if (!refId) continue;
      const ref = await client.query(`SELECT 1 FROM ${tabla} WHERE id = $1 AND localidad_id = $2`, [refId, localidadId]);
      if (ref.rows.length === 0) throw new ScopeError(`El ${tabla} no pertenece a la localidad de la balanza`, 400);
    }

    // Chofer y transporte solo son opcionales en una tolva (la base los acepta vacíos)
    const obligatorios = [
      ['un productor', productor_id], ['un producto', producto_id],
      ...(esTolva ? [] : [['un chofer', chofer_id], ['un transporte', transporte_id]]),
    ];
    for (const [nombre, valor] of obligatorios) {
      if (!valor) throw new ScopeError(`Debe seleccionar ${nombre}`, 400);
    }

    const vehiculo = await client.query(
      'SELECT tipo_vehiculo::text AS tipo FROM vehiculo WHERE patente = $1 AND localidad_id = $2',
      [vehiculo_patente, localidadId]
    );
    if (vehiculo.rows.length === 0) {
      throw new ScopeError(`"${vehiculo_patente}" no está cargado en esta localidad`, 400);
    }
    if ((vehiculo.rows[0].tipo === 'TOLVA') !== esTolva) {
      throw new ScopeError(
        esTolva ? `"${vehiculo_patente}" no está cargado como tolva` : `"${vehiculo_patente}" es una tolva: marque "¿Es tolva?"`,
        400
      );
    }

    // Acoplado de esta operación (opcional). Sin con_acoplado en el pedido no se toca el que tenga.
    const informaAcoplado = con_acoplado !== undefined;
    const acoplado = con_acoplado === 'true' || con_acoplado === true ? normalizarPatente(acoplado_patente) : null;
    if (acoplado !== null) {
      if (esTolva) throw new ScopeError('Una tolva no lleva acoplado', 400);
      if (!acoplado) throw new ScopeError('Debe seleccionar el acoplado', 400);
      if (acoplado === vehiculo_patente) throw new ScopeError('El acoplado no puede ser el mismo vehículo', 400);
      const ref = await client.query(
        `SELECT 1 FROM vehiculo
         WHERE patente = $1 AND localidad_id = $2 AND activo = true AND tipo_vehiculo::text = ANY($3)`,
        [acoplado, localidadId, TIPOS_ACOPLADO]
      );
      if (ref.rows.length === 0) {
        throw new ScopeError(`"${acoplado}" no está cargado como acoplado en esta localidad`, 400);
      }
    }

    if (!esManual && VALIDAR_PESO_BALANZA &&
        !pesoLeidoRecientemente(dispositivo_id, Number(peso), { maxEdadMs: PESO_MAX_EDAD_MS, toleranciaKg: PESO_TOLERANCIA_KG })) {
      throw new ScopeError(
        `La balanza no marcó ${peso} kg en los últimos ${Math.round(PESO_MAX_EDAD_MS / 1000)} s. Vuelva a capturar el peso o cárguelo como manual.`,
        409
      );
    }

    // Buscar operación abierta
    let operacionResult = await client.query(
      'SELECT id, sentido FROM operacion_pesaje WHERE vehiculo_patente = $1 AND abierta = true AND localidad_id = $2',
      [vehiculo_patente, localidadId]
    );

    let operacion_id;
    let tipo;

    if (operacionResult.rows.length === 0) {
      // Nueva operación: tipo determinado por sentido
      tipo = sentido === 'INGRESO' ? 'BRUTO' : 'TARA';
      const newOp= await client.query(
        'INSERT INTO operacion_pesaje (vehiculo_patente, sentido, localidad_id) VALUES ($1, $2, $3) RETURNING id',
        [vehiculo_patente, sentido, localidadId]
      );
      operacion_id = newOp.rows[0].id;
    } else {
      operacion_id = operacionResult.rows[0].id;

      // Determinar tipo faltante (opuesto al que ya existe)
      const pesadaExist = await client.query(
        'SELECT tipo FROM pesada WHERE operacion_id = $1',
        [operacion_id]
      );
      if (pesadaExist.rows.length === 0) {
        tipo = sentido === 'INGRESO' ? 'BRUTO' : 'TARA';
      } else {
        const tiposExistentes = pesadaExist.rows.map(r => r.tipo);
        if (tiposExistentes.includes('BRUTO') && tiposExistentes.includes('TARA')) {
          throw new Error('Esta operación ya tiene ambas pesadas registradas');
        }
        tipo = tiposExistentes.includes('BRUTO') ? 'TARA' : 'BRUTO';
      }
    }

    const result = await client.query(
      `INSERT INTO pesada (
        operacion_id, tipo, peso, chofer_id, productor_id,
        transporte_id, producto_id, vehiculo_patente, balancero, nro_remito, ruta, fotos,
        es_contenedor, nro_contenedor, peso_vgm, tara_contenedor,
        cantidad_bultos, nro_proforma, nro_permiso_embarque, dispositivo_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
       RETURNING *`,
      [
        operacion_id, tipo, peso,
        chofer_id || null, productor_id || null,
        transporte_id || null, producto_id || null,
        vehiculo_patente, balancero || null,
        nro_remito || null,
        req.file ? `documentos/${req.file.filename}` : null,
        fotos ? (typeof fotos === 'string' ? fotos : JSON.stringify(fotos)) : null,
        esContenedor,
        nroContenedorFinal,
        esContenedor ? (peso_vgm || null) : null,
        esContenedor ? (tara_contenedor || null) : null,
        esContenedor ? (cantidad_bultos || null) : null,
        esContenedor ? (nro_proforma || null) : null,
        esContenedor ? (nro_permiso_embarque || null) : null,
        dispositivo_id
      ]
    );

    if (informaAcoplado) {
      await client.query('UPDATE operacion_pesaje SET acoplado_patente = $1 WHERE id = $2', [acoplado, operacion_id]);
    }
    await guardarDatosTicket(client, operacion_id, result.rows[0].id);

    await client.query('COMMIT');

    res.status(201).json({
      success: true,
      message: 'Pesada registrada exitosamente',
      data: result.rows[0],
    });
  } catch (error) {
    await client.query('ROLLBACK');
    sendScopeError(res, error);
  } finally {
    client.release();
  }
};

export const getPesadaById= async (req, res) => {
  try {
    const scope = operacionesEnScope(req.user, 2);
    const result = await pool.query(
      `SELECT * FROM pesada WHERE id = $1 AND operacion_id ${scope.sql}`,
      [req.params.id, ...scope.params]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Pesada no encontrada' });
    }
    res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    sendScopeError(res, error);
  }
};

export const updatePesada = async (req, res) => {
  try {
    const { id } = req.params;
    const { peso, balancero } = req.body;

    if (peso && peso <= 0) {
      return res.status(400).json({ success: false, error: 'El peso debe ser positivo' });
    }

    // Corregir el peso de una pesada ya registrada es distinto de cargar peso manual al pesar:
    // solo el superadmin (pesaje:editar_peso)
    if (peso !== undefined && peso !== null) {
      const userRol = req.user?.rol;
      if (!hasPermission(userRol, PERMISSIONS.PESAJE_EDITAR_PESO)) {
        return res.status(403).json({
          success: false,
          error: 'No tiene permiso para modificar el peso de una pesada registrada.',
          code: 'MANUAL_WEIGHT_FORBIDDEN',
          requiredPermission: PERMISSIONS.PESAJE_EDITAR_PESO,
          currentRole: userRol
        });
      }
    }

    const scope = operacionesEnScope(req.user, 5);
    const result = await pool.query(
      `UPDATE pesada SET
       peso = COALESCE($1, peso),
       balancero = COALESCE($2, balancero),
       ruta = COALESCE($3, ruta)
       WHERE id = $4 AND operacion_id ${scope.sql} RETURNING *`,
      [peso, balancero, req.file ? `documentos/${req.file.filename}` : null, id, ...scope.params]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Pesada no encontrada' });
    }

    res.json({
      success: true,
      message: 'Pesada actualizada exitosamente',
      data: result.rows[0],
    });
  } catch (error) {
    sendScopeError(res, error);
  }
};

export const updatePdfByOperacion = async (req, res) => {
  try {
    const { operacionId } = req.params;
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No se envió ningún archivo PDF' });
    }

    const scope = operacionesEnScope(req.user, 3);
    const result = await pool.query(
      `UPDATE pesada SET
       ruta = $1
       WHERE operacion_id = $2 AND operacion_id ${scope.sql} RETURNING *`,
      [`documentos/${req.file.filename}`, operacionId, ...scope.params]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'No se encontraron pesadas para esta operación' });
    }

    res.json({
      success: true,
      message: 'PDF asociado a la operación exitosamente',
      data: result.rows,
    });
  } catch (error) {
    sendScopeError(res, error);
  }
};

export const deletePesada = async (req, res) => {
   try {
    const { operacionId: id } = req.params;

    const scope = scopeSql('op.localidad_id', req.user, 2);
    const result = await pool.query(
      `DELETE FROM operacion_pesaje op WHERE op.id = $1 AND ${scope.sql} RETURNING *`,
      [id, ...scope.params]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Operación no encontrada'
      });
    }

    res.json({
      success: true,
      message: 'Operación eliminada correctamente'
    });

  } catch (error) {
    sendScopeError(res, error);
  }
};

export const deleteOperacionesMasivo = async (req, res) => {
  try {
    const { ids } = req.body; // array

    const scope = scopeSql('op.localidad_id', req.user, 2);
    const result = await pool.query(
      `DELETE FROM operacion_pesaje op WHERE op.id = ANY($1) AND ${scope.sql}`,
      [ids, ...scope.params]
    );

    res.json({
      success: true,
      message: 'Operaciones eliminadas',
      eliminadas: result.rowCount
    });

  } catch (error) {
    sendScopeError(res, error);
  }
};

/**
 * El balancero pide borrar operaciones cerradas. No se borra nada: quedan marcadas con la
 * solicitud (ocultas para él) hasta que el superadmin la apruebe o rechace.
 * Body: { ids: number[], motivo: string }. Una solicitud por localidad.
 */
export const solicitarBorrado = async (req, res) => {
  const client = await pool.connect();
  try {
    const motivo = typeof req.body?.motivo === 'string' ? req.body.motivo.trim() : '';
    const ids = Array.isArray(req.body?.ids)
      ? [...new Set(req.body.ids.map(n => parseInt(n, 10)).filter(n => Number.isInteger(n) && n > 0))]
      : [];
    if (!ids.length) throw new ScopeError('Seleccione al menos una operación', 400);
    if (!motivo) throw new ScopeError('Indique el motivo del borrado', 400);
    if (motivo.length > 1000) throw new ScopeError('El motivo es demasiado largo (máximo 1000 caracteres)', 400);

    await client.query('BEGIN');
    const scope = scopeSql('op.localidad_id', req.user, 2);
    const ops = await client.query(
      `SELECT op.id, op.vehiculo_patente, op.abierta, op.localidad_id, op.borrado_solicitud_id
       FROM operacion_pesaje op
       WHERE op.id = ANY($1) AND ${scope.sql}
       ORDER BY op.id
       FOR UPDATE`,
      [ids, ...scope.params]
    );
    if (ops.rows.length !== ids.length) {
      throw new ScopeError('Alguna de las operaciones no existe o no pertenece a su localidad', 404);
    }
    const abiertas = ops.rows.filter(o => o.abierta);
    if (abiertas.length) {
      throw new ScopeError(
        `No se puede pedir el borrado de operaciones en proceso (${abiertas.map(o => o.vehiculo_patente).join(', ')}). Complete la pesada primero.`,
        409
      );
    }
    if (ops.rows.some(o => o.borrado_solicitud_id)) {
      throw new ScopeError('Alguna de las operaciones ya tiene un pedido de borrado pendiente', 409);
    }

    const porLocalidad = new Map();
    for (const o of ops.rows) {
      if (!porLocalidad.has(o.localidad_id)) porLocalidad.set(o.localidad_id, []);
      porLocalidad.get(o.localidad_id).push(o.id);
    }

    const solicitudes = [];
    for (const [localidadId, opIds] of porLocalidad) {
      const sol = await client.query(
        `INSERT INTO solicitud_borrado (localidad_id, solicitado_por, motivo)
         VALUES ($1, $2, $3) RETURNING id`,
        [localidadId, req.user.id, motivo]
      );
      const solicitudId = sol.rows[0].id;

      // Snapshot de cada operación: queda como registro aunque después se borre
      await client.query(
        `INSERT INTO solicitud_borrado_operacion (solicitud_id, operacion_id, datos)
         SELECT $1, op.id, jsonb_build_object(
           'vehiculo_patente', op.vehiculo_patente,
           'acoplado_patente', op.acoplado_patente,
           'sentido',          op.sentido,
           'created_at',       op.created_at,
           'bruto',            MAX(CASE WHEN p.tipo::text = 'BRUTO' THEN p.peso END),
           'tara',             MAX(CASE WHEN p.tipo::text = 'TARA'  THEN p.peso END),
           'neto',             MAX(p.neto),
           'fecha_entrada',    MIN(p.fecha_hora),
           'fecha_salida',     MAX(p.fecha_hora),
           'chofer',           MAX(c.apellido_nombre),
           'producto',         MAX(prod.nombre),
           'productor',        MAX(ptr.nombre),
           'transporte',       MAX(tr.nombre),
           'balancero',        MAX(p.balancero),
           'nro_remito',       MAX(p.nro_remito),
           'nro_contenedor',   MAX(p.nro_contenedor)
         )
         FROM operacion_pesaje op
         LEFT JOIN pesada     p    ON op.id = p.operacion_id
         LEFT JOIN chofer     c    ON p.chofer_id    = c.id
         LEFT JOIN producto   prod ON p.producto_id  = prod.id
         LEFT JOIN productor  ptr  ON p.productor_id = ptr.id
         LEFT JOIN transporte tr   ON p.transporte_id = tr.id
         WHERE op.id = ANY($2)
         GROUP BY op.id`,
        [solicitudId, opIds]
      );

      await client.query(
        'UPDATE operacion_pesaje SET borrado_solicitud_id = $1 WHERE id = ANY($2)',
        [solicitudId, opIds]
      );
      solicitudes.push(solicitudId);
    }

    await client.query('COMMIT');
    res.status(201).json({
      success: true,
      message: 'Pedido de borrado enviado al administrador',
      solicitudes,
      operaciones: ids.length,
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    sendScopeError(res, error);
  } finally {
    client.release();
  }
};

export const getPesadasAgrupadas = async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit ?? 20, 10), 100);
    const page = Math.max(parseInt(req.query.page ?? 1, 10), 1);
    const offset = (page - 1) * limit;
    const sentidoFilter = req.query.sentido;
    const fechaFilter = req.query.fecha;
    const soloNegativas = req.query.negativas === '1';
    const mesParam = parseInt(req.query.mes, 10);
    const anioParam = parseInt(req.query.anio, 10);

    // Alcance empresa/localidad (por la localidad de la operación)
    const scope = scopeSql('op.localidad_id', userForRead(req), 1);
    const conditions = [scope.sql, filtroOcultas(req.user)];
    const filterParams = [...scope.params];

    if (sentidoFilter && ['INGRESO', 'SALIDA'].includes(sentidoFilter)) {
      filterParams.push(sentidoFilter);
      conditions.push(`op.sentido = $${filterParams.length}`);
    }

    // Operaciones con neto negativo (sentido cargado al revés)
    if (soloNegativas) conditions.push(OP_NETO_NEGATIVO);

    // Patente o tolva: coincidencia parcial, sin distinguir mayúsculas, espacios ni guiones
    const patente = normalizarPatente(req.query.patente);
    if (patente) {
      filterParams.push(patronPatente(patente));
      conditions.push(patenteLike('op.vehiculo_patente', `$${filterParams.length}`));
    }

    // Rango de fechas (YYYY-MM-DD, ambos inclusive): tiene prioridad sobre mes/año y fecha rápida
    const esFecha = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v));
    const desde = esFecha(req.query.desde) ? req.query.desde : null;
    const hasta = esFecha(req.query.hasta) ? req.query.hasta : null;
    if (desde || hasta) {
      if (desde) {
        filterParams.push(desde);
        conditions.push(`op.created_at >= $${filterParams.length}::date`);
      }
      if (hasta) {
        filterParams.push(hasta);
        conditions.push(`op.created_at < $${filterParams.length}::date + INTERVAL '1 day'`);
      }
    // Filtro específico mes+año tiene prioridad sobre fecha rápida
    } else if (!isNaN(anioParam) && !isNaN(mesParam)) {
      filterParams.push(anioParam);
      conditions.push(`EXTRACT(YEAR FROM op.created_at) = $${filterParams.length}`);
      filterParams.push(mesParam);
      conditions.push(`EXTRACT(MONTH FROM op.created_at) = $${filterParams.length}`);
    } else if (!isNaN(anioParam)) {
      filterParams.push(anioParam);
      conditions.push(`EXTRACT(YEAR FROM op.created_at) = $${filterParams.length}`);
    } else if (!isNaN(mesParam)) {
      filterParams.push(mesParam);
      conditions.push(`EXTRACT(MONTH FROM op.created_at) = $${filterParams.length}`);
    } else if (fechaFilter === 'hoy') {
      conditions.push(`DATE(op.created_at) = CURRENT_DATE`);
    } else if (fechaFilter === 'mes') {
      conditions.push(`DATE_TRUNC('month', op.created_at) = DATE_TRUNC('month', CURRENT_DATE)`);
    } else if (fechaFilter === 'anio') {
      conditions.push(`EXTRACT(YEAR FROM op.created_at) = EXTRACT(YEAR FROM CURRENT_DATE)`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countResult = await pool.query(
      `SELECT COUNT(DISTINCT op.id) FROM operacion_pesaje op ${whereClause}`,
      filterParams
    );
    const total = parseInt(countResult.rows[0].count, 10);


    const mainParams = [...filterParams, limit, offset];
    const limitIdx = mainParams.length - 1;
    const offsetIdx = mainParams.length;

    const result = await pool.query(`
      SELECT op.id as id, op.id as operacion_id, op.vehiculo_patente,
             op.sentido, op.localidad_id, MAX(loc.nombre) as localidad_nombre,
             MAX(CASE WHEN p.tipo::text = 'BRUTO' THEN p.peso END) as bruto,
             MAX(CASE WHEN p.tipo::text = 'TARA'  THEN p.peso END) as tara,
             MAX(p.neto) as neto,
             MIN(p.fecha_hora) as fecha_entrada,
             MAX(p.fecha_hora) as fecha_salida,
             op.abierta,
             op.borrado_solicitud_id IS NOT NULL as borrado_pendiente,
             op.acoplado_patente,
             -- Datos copiados al pesar; en operaciones sin copia (anteriores), los de las fichas
             COALESCE(op.datos_ticket->>'chofer',     MAX(c.apellido_nombre)) as chofer,
             COALESCE(op.datos_ticket->>'producto',   MAX(prod.nombre))       as producto,
             COALESCE(op.datos_ticket->>'productor',  MAX(ptr.nombre))        as productor,
             COALESCE(op.datos_ticket->>'transporte', MAX(tr.nombre))         as transporte,
             CASE WHEN op.datos_ticket IS NULL THEN MAX(c.tipo_documento::text) ELSE op.datos_ticket->>'chofer_tipo_documento' END as chofer_tipo_documento,
             CASE WHEN op.datos_ticket IS NULL THEN MAX(c.nro_documento)        ELSE op.datos_ticket->>'chofer_nro_documento'  END as chofer_nro_documento,
             CASE WHEN op.datos_ticket IS NULL THEN MAX(c.cuit)                 ELSE op.datos_ticket->>'chofer_cuit'           END as chofer_cuit,
             CASE WHEN op.datos_ticket IS NULL THEN MAX(v.tipo_vehiculo::text)  ELSE op.datos_ticket->>'tipo_vehiculo'         END as tipo_vehiculo,
             CASE WHEN op.datos_ticket IS NULL THEN MAX(loc.membrete)           ELSE op.datos_ticket->>'membrete'              END as membrete,
             MAX(p.balancero)       as balancero,
             -- Balancero de la primera pesada y de la que cerró la operación
             (ARRAY_AGG(p.balancero ORDER BY p.fecha_hora, p.id))[1] as balancero_inicio,
             CASE WHEN NOT op.abierta THEN (ARRAY_AGG(p.balancero ORDER BY p.fecha_hora DESC, p.id DESC))[1] END as balancero_fin,
             MAX(p.nro_remito)      as nro_remito,
             MAX(p.ruta)            as ruta,
             jsonb_agg(p.fotos) filter (where p.fotos is not null) as todas_fotos,
             BOOL_OR(p.es_contenedor)           as es_contenedor,
             MAX(p.nro_contenedor)              as nro_contenedor,
             MAX(p.peso_vgm)                    as peso_vgm,
             MAX(p.tara_contenedor)             as tara_contenedor,
             MAX(p.cantidad_bultos)             as cantidad_bultos,
             MAX(p.nro_proforma)                as nro_proforma,
             MAX(p.nro_permiso_embarque)        as nro_permiso_embarque
      FROM operacion_pesaje op
      LEFT JOIN pesada    p    ON op.id = p.operacion_id
      LEFT JOIN localidad loc  ON op.localidad_id = loc.id
      LEFT JOIN chofer    c    ON p.chofer_id    = c.id
      LEFT JOIN producto  prod ON p.producto_id  = prod.id
      LEFT JOIN productor ptr  ON p.productor_id = ptr.id
      LEFT JOIN transporte tr  ON p.transporte_id = tr.id
      LEFT JOIN vehiculo  v    ON v.patente = op.vehiculo_patente AND v.localidad_id = op.localidad_id
      ${whereClause}
      GROUP BY op.id, op.vehiculo_patente, op.abierta, op.sentido, op.localidad_id, op.borrado_solicitud_id
      ORDER BY op.id DESC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}
    `, mainParams);

    const hasMore = (result.rows.length === limit) && (offset + result.rows.length < total);


    res.json({
      success: true,
      data: result.rows,
      count: result.rows.length,
      total,
      page,
      limit,
      hasMore,
    });
  } catch (error) {
    sendScopeError(res, error);
  }
};

export const updateContenedorByOperacion = async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { operacionId } = req.params;
    const { nro_contenedor, peso_vgm, tara_contenedor, cantidad_bultos, nro_proforma, nro_permiso_embarque } = req.body;

    if (!nro_contenedor) {
      throw new ScopeError('Nro de contenedor es obligatorio', 400);
    }

    const scope = scopeSql('op.localidad_id', req.user, 2);
    const opResult = await client.query(
      `SELECT 1 FROM operacion_pesaje op WHERE op.id = $1 AND ${scope.sql} AND ${filtroOcultas(req.user)}`,
      [operacionId, ...scope.params]
    );
    if (opResult.rows.length === 0) {
      throw new ScopeError('Operación no encontrada', 404);
    }

    // Traer bruto y tara actuales para recalcular
    const pesadasResult = await client.query(
      `SELECT tipo, peso FROM pesada WHERE operacion_id = $1`,
      [operacionId]
    );

    const brutoRec = pesadasResult.rows.find(r => r.tipo === 'BRUTO');
    const taraRec  = pesadasResult.rows.find(r => r.tipo === 'TARA');

    // Actualizar campos contenedor en todas las pesadas de la operación
    await client.query(
      `UPDATE pesada SET
        nro_contenedor       = $1,
        peso_vgm             = $2,
        tara_contenedor      = $3,
        cantidad_bultos      = $4,
        nro_proforma         = $5,
        nro_permiso_embarque = $6,
        es_contenedor        = true
       WHERE operacion_id = $7`,
      [
        nro_contenedor,
        peso_vgm          || null,
        tara_contenedor   || null,
        cantidad_bultos   || null,
        nro_proforma      || null,
        nro_permiso_embarque || null,
        operacionId
      ]
    );

    // Recalcular bruto/tara solo si operación cerrada y tara_contenedor válida
    const taraCont = parseFloat(tara_contenedor) || 0;
    if (brutoRec && taraRec && taraCont > 0) {
      const netoOriginal = parseFloat(brutoRec.peso) - parseFloat(taraRec.peso);
      const newBruto = netoOriginal + taraCont;
      const newTara  = taraCont;

      await client.query(
        `UPDATE pesada SET peso = $1 WHERE operacion_id = $2 AND tipo = 'BRUTO'`,
        [newBruto, operacionId]
      );
      await client.query(
        `UPDATE pesada SET peso = $1 WHERE operacion_id = $2 AND tipo = 'TARA'`,
        [newTara, operacionId]
      );
    }

    await client.query('COMMIT');
    res.json({ success: true, message: 'Datos de contenedor actualizados exitosamente' });
  } catch (error) {
    await client.query('ROLLBACK');
    sendScopeError(res, error);
  } finally {
    client.release();
  }
};

export const getPesadaActivaByPatente = async (req, res) => {
  try {
    const patente = req.query.tolva === '1' ? normalizarTolva(req.params.patente) : normalizarPatente(req.params.patente);
    const scope = scopeSql('op.localidad_id', userForRead(req), 2);
    const result = await pool.query(`
      SELECT
        p.*,
        op.sentido,
        op.acoplado_patente,
        c.apellido_nombre  AS chofer_nombre,
        prod.nombre        AS producto_nombre,
        ptr.nombre         AS productor_nombre,
        tr.nombre          AS transporte_nombre
      FROM pesada p
      JOIN operacion_pesaje op ON p.operacion_id = op.id
      LEFT JOIN chofer    c   ON p.chofer_id    = c.id
      LEFT JOIN producto  prod ON p.producto_id  = prod.id
      LEFT JOIN productor ptr  ON p.productor_id = ptr.id
      LEFT JOIN transporte tr  ON p.transporte_id = tr.id
      WHERE op.vehiculo_patente = $1
        AND op.abierta = true
        AND ${scope.sql}
        AND ${filtroOcultas(req.user)}
      ORDER BY p.fecha_hora DESC
      LIMIT 1
    `, [patente, ...scope.params]);

    if (result.rows.length === 0) {
      return res.json({ success: true, data: null });
    }

    res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    sendScopeError(res, error);
  }
};

/**
 * GET /api/pesadas/negativas/count — operaciones cerradas con neto negativo (aviso al superadmin).
 */
export const contarNegativas = async (req, res) => {
  try {
    const scope = scopeSql('op.localidad_id', req.user, 1);
    const result = await pool.query(
      `SELECT COUNT(*)::int AS count FROM operacion_pesaje op
       WHERE ${OP_NETO_NEGATIVO} AND ${scope.sql} AND ${filtroOcultas(req.user)}`,
      scope.params
    );
    res.json({ success: true, count: result.rows[0].count });
  } catch (error) {
    sendScopeError(res, error);
  }
};

/**
 * POST /api/pesadas/operacion/:operacionId/invertir
 * Corrige una operación cargada con el sentido equivocado: cambia INGRESO <-> SALIDA,
 * intercambia BRUTO <-> TARA entre sus dos pesadas (cada pesada conserva su peso, fecha y fotos)
 * y recalcula el neto. Solo operaciones cerradas con neto negativo.
 */
export const invertirOperacion = async (req, res) => {
  const client = await pool.connect();
  try {
    const operacionId = parseInt(req.params.operacionId, 10);
    if (!operacionId) throw new ScopeError('Operación inválida', 400);

    await client.query('BEGIN');
    const scope = scopeSql('op.localidad_id', req.user, 2);
    const opResult = await client.query(
      `SELECT op.id, op.sentido, op.abierta FROM operacion_pesaje op
       WHERE op.id = $1 AND ${scope.sql} FOR UPDATE`,
      [operacionId, ...scope.params]
    );
    if (opResult.rows.length === 0) throw new ScopeError('Operación no encontrada', 404);
    const op = opResult.rows[0];

    const pesadas = await client.query(
      'SELECT tipo::text AS tipo, peso, neto FROM pesada WHERE operacion_id = $1',
      [operacionId]
    );
    const bruto = pesadas.rows.find(p => p.tipo === 'BRUTO');
    const tara = pesadas.rows.find(p => p.tipo === 'TARA');
    if (op.abierta || !bruto || !tara) {
      throw new ScopeError('Solo se invierten operaciones cerradas (con bruto y tara)', 409);
    }
    if (!(Number(bruto.neto) < 0)) {
      throw new ScopeError('La operación no tiene neto negativo: no hace falta invertirla', 409);
    }

    const nuevoSentido = op.sentido === 'INGRESO' ? 'SALIDA' : 'INGRESO';
    // El intercambio BRUTO <-> TARA viola UNIQUE (operacion_id, tipo) a mitad de la sentencia:
    // se difiere la validación hasta el COMMIT (migration_invertir_operacion.sql)
    await client.query('SET CONSTRAINTS unica_pesada_por_tipo DEFERRED');
    await client.query(
      `UPDATE pesada SET tipo = CASE WHEN tipo = 'BRUTO' THEN 'TARA'::tipo_pesada_enum ELSE 'BRUTO'::tipo_pesada_enum END
       WHERE operacion_id = $1`,
      [operacionId]
    );
    const neto = await client.query(
      `UPDATE pesada SET neto = (SELECT peso FROM pesada WHERE operacion_id = $1 AND tipo = 'BRUTO')
                              - (SELECT peso FROM pesada WHERE operacion_id = $1 AND tipo = 'TARA')
       WHERE operacion_id = $1 RETURNING neto`,
      [operacionId]
    );
    await client.query('UPDATE operacion_pesaje SET sentido = $1 WHERE id = $2', [nuevoSentido, operacionId]);
    await client.query('COMMIT');

    console.log(`[pesadas] Operación ${operacionId} invertida por ${req.user?.username ?? req.user?.id}: ${op.sentido} → ${nuevoSentido}`);
    res.json({
      success: true,
      message: 'Operación invertida',
      data: { operacion_id: operacionId, sentido: nuevoSentido, neto: Number(neto.rows[0].neto) },
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    sendScopeError(res, error);
  } finally {
    client.release();
  }
};

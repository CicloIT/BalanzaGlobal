import pool from '../config/database.js';
import { scopeSql, userForRead, resolveLocalidadForWrite, sendScopeError, ScopeError } from '../utils/scope.js';
import { crearOReactivar, darDeBaja } from '../utils/catalogos.js';
import { normalizarPatente, normalizarTolva } from '../utils/normalizar.js';
import { patenteLike, patronPatente } from '../utils/busqueda.js';
import { hasPermission, PERMISSIONS } from '../config/rolesConfig.js';

// Patente (o nombre, si es tolva) tal como se guarda
const dominioParaGuardar = (patente, tipo) => {
  const esTolva = tipo === 'TOLVA';
  const dominio = esTolva ? normalizarTolva(patente) : normalizarPatente(patente);
  if (!dominio) throw new ScopeError(esTolva ? 'El nombre de la tolva es requerido' : 'La patente no es válida', 400);
  if (!esTolva && dominio.includes('TOLVA')) {
    throw new ScopeError('Una tolva no lleva patente: marque "¿Es tolva?" en la pesada o elija el tipo TOLVA', 400);
  }
  return dominio;
};

export const getVehiculos = async (req, res) => {
  try {
    const limit  = Math.min(parseInt(req.query.limit  ?? 50, 10), 9999);
    const page   = Math.max(parseInt(req.query.page   ?? 1,  10), 1);
    const offset = (page - 1) * limit;
    const search = req.query.search?.trim() || null;

    const scope = scopeSql('v.localidad_id', userForRead(req), 1);
    const localidadClause = scope.sql;
    const busqueda = [patronPatente(search), `%${search}%`];
    const searchClause = search
      ? `AND (${patenteLike('v.patente', '$3')} OR v.tipo_vehiculo::text ILIKE $4)`
      : '';

    const countResult = await pool.query(
      `SELECT COUNT(*) FROM vehiculo v WHERE v.activo = true AND ${localidadClause} ${searchClause}`,
      search ? [...scope.params, ...busqueda] : scope.params
    );
    const total = parseInt(countResult.rows[0].count, 10);

    const result = await pool.query(`
      SELECT v.id, v.patente, v.patente_acoplado, v.tipo_vehiculo, v.activo, v.observaciones, v.created_at,
             v.localidad_id, (SELECT nombre FROM localidad l WHERE l.id = v.localidad_id) AS localidad_nombre
      FROM vehiculo v
      WHERE v.activo = true AND ${localidadClause} ${searchClause}
      ORDER BY v.patente ASC
      LIMIT ${search ? '$5' : '$3'} OFFSET ${search ? '$6' : '$4'}
    `, search ? [...scope.params, ...busqueda, limit, offset] : [...scope.params, limit, offset]);

    const hasMore = (result.rows.length === limit) && (offset + result.rows.length < total);
    res.json({ success: true, data: result.rows, count: result.rows.length, total, page, limit, hasMore });
  } catch (error) {
    sendScopeError(res, error);
  }
};

export const getVehiculoById = async (req, res) => {
  try {
    const scope = scopeSql('localidad_id', userForRead(req), 2);
    const result = await pool.query(
      `SELECT * FROM vehiculo WHERE id = $1 AND ${scope.sql}`,
      [req.params.id, ...scope.params]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Vehículo no encontrado' });
    }
    res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    sendScopeError(res, error);
  }
};

export const createVehiculo = async (req, res) => {
  try {
    const { patente, patente_acoplado, tipo_vehiculo, observaciones } = req.body;
    if (!patente || !tipo_vehiculo) {
      return res.status(400).json({ success: false, error: 'Patente y tipo_vehiculo son requeridos' });
    }
    const localidadId = await resolveLocalidadForWrite(req);
    const { row, reactivado } = await crearOReactivar('vehiculo', {
      patente: dominioParaGuardar(patente, tipo_vehiculo), patente_acoplado: normalizarPatente(patente_acoplado) || null, tipo_vehiculo, observaciones: observaciones || null,
    }, ['patente'], localidadId);
    res.status(201).json({ success: true, message: reactivado ? 'Vehículo reactivado' : 'Vehículo creado', data: row });
  } catch (error) {
    sendScopeError(res, error);
  }
};

export const updateVehiculo = async (req, res) => {
  try {
    const { id } = req.params;
    const { patente, patente_acoplado, tipo_vehiculo, observaciones, activo } = req.body;
    // Desactivar equivale a una baja: quien solo edita no cambia `activo`
    const activoNuevo = hasPermission(req.user.rol, PERMISSIONS.VEHICULOS_DELETE) ? activo : undefined;
    const scopeFicha = scopeSql('localidad_id', req.user, 2);
    const ficha = await pool.query(
      `SELECT patente, tipo_vehiculo FROM vehiculo WHERE id = $1 AND ${scopeFicha.sql}`, [id, ...scopeFicha.params]
    );
    if (ficha.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Vehículo no encontrado' });
    }
    const actual = ficha.rows[0];
    const tipo = tipo_vehiculo || actual.tipo_vehiculo;
    const cambia = (patente && patente !== actual.patente) || tipo !== actual.tipo_vehiculo;
    const patenteNueva = cambia ? dominioParaGuardar(patente || actual.patente, tipo) : null;

    const scope = scopeSql('localidad_id', req.user, 7);
    const result = await pool.query(`
      UPDATE vehiculo
      SET patente = COALESCE($1, patente), patente_acoplado = COALESCE($2, patente_acoplado),
          tipo_vehiculo = COALESCE($3, tipo_vehiculo), observaciones = COALESCE($4, observaciones),
          activo = COALESCE($5, activo), updated_at = CURRENT_TIMESTAMP
      WHERE id = $6
        AND ${scope.sql}
      RETURNING *
    `, [patenteNueva, patente_acoplado && normalizarPatente(patente_acoplado), tipo_vehiculo || null, observaciones, activoNuevo, id, ...scope.params]);
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Vehículo no encontrado' });
    }
    res.json({ success: true, message: 'Vehículo actualizado', data: result.rows[0] });
  } catch (error) {
    sendScopeError(res, error);
  }
};

export const deleteVehiculo = async (req, res) => {
  try {
    const scope = scopeSql('localidad_id', req.user, 2);
    const eliminado = await darDeBaja('vehiculo', req.params.id, scope);
    if (!eliminado) {
      return res.status(404).json({ success: false, error: 'Vehículo no encontrado' });
    }
    res.json({ success: true, message: 'Vehículo eliminado', data: eliminado });
  } catch (error) {
    sendScopeError(res, error);
  }
};

export const getVehiculosParaSelect = async (req, res) => {
  try {
    const scope = scopeSql('localidad_id', userForRead(req), 1);
    const result = await pool.query(`
      SELECT id, patente, tipo_vehiculo
      FROM vehiculo
      WHERE activo = true
        AND ${scope.sql}
      ORDER BY patente ASC
    `, [...scope.params]);
    res.json({ success: true, data: result.rows, count: result.rows.length });
  } catch (error) {
    sendScopeError(res, error);
  }
};

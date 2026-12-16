import pool from '../config/database.js';
import { scopeSql, userForRead, resolveLocalidadForWrite, sendScopeError } from '../utils/scope.js';
import { crearOReactivar, darDeBaja } from '../utils/catalogos.js';
import { normalizarNombre } from '../utils/normalizar.js';

export const getProductos = async (req, res) => {
  try {
    const scope = scopeSql('localidad_id', userForRead(req), 1);
    const result = await pool.query(`
      SELECT id, codigo, nombre, activo, created_at,
             localidad_id, (SELECT nombre FROM localidad l WHERE l.id = producto.localidad_id) AS localidad_nombre
      FROM producto
      WHERE activo = true
        AND ${scope.sql}
      ORDER BY nombre ASC
    `, [...scope.params]);
    res.json({ success: true, data: result.rows, count: result.rows.length });
  } catch (error) {
    sendScopeError(res, error);
  }
};

export const getProductoById = async (req, res) => {
  try {
    const scope = scopeSql('localidad_id', userForRead(req), 2);
    const result = await pool.query(
      `SELECT * FROM producto WHERE id = $1 AND ${scope.sql}`,
      [req.params.id, ...scope.params]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Producto no encontrado' });
    }
    res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    sendScopeError(res, error);
  }
};

export const createProducto = async (req, res) => {
  try {
    const { codigo } = req.body;
    const nombre = normalizarNombre(req.body.nombre);
    if (!nombre) {
      return res.status(400).json({ success: false, error: 'El nombre es requerido' });
    }
    const localidadId = await resolveLocalidadForWrite(req);
    const { row, reactivado } = await crearOReactivar('producto', { codigo: codigo || null, nombre }, ['codigo', 'nombre'], localidadId);
    res.status(201).json({ success: true, message: reactivado ? 'Producto reactivado' : 'Producto creado', data: row });
  } catch (error) {
    sendScopeError(res, error);
  }
};

export const updateProducto = async (req, res) => {
  try {
    const { id } = req.params;
    const { codigo, activo } = req.body;
    const nombre = normalizarNombre(req.body.nombre);
    const scope = scopeSql('localidad_id', req.user, 5);
    const result = await pool.query(`
      UPDATE producto
      SET codigo = COALESCE($1, codigo), nombre = COALESCE($2, nombre),
          activo = COALESCE($3, activo), updated_at = CURRENT_TIMESTAMP
      WHERE id = $4
        AND ${scope.sql}
      RETURNING *
    `, [codigo, nombre || null, activo, id, ...scope.params]);
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Producto no encontrado' });
    }
    res.json({ success: true, message: 'Producto actualizado', data: result.rows[0] });
  } catch (error) {
    sendScopeError(res, error);
  }
};

export const deleteProducto = async (req, res) => {
  try {
    const scope = scopeSql('localidad_id', req.user, 2);
    const eliminado = await darDeBaja('producto', req.params.id, scope);
    if (!eliminado) {
      return res.status(404).json({ success: false, error: 'Producto no encontrado' });
    }
    res.json({ success: true, message: 'Producto eliminado', data: eliminado });
  } catch (error) {
    sendScopeError(res, error);
  }
};

import { normalizarPatente } from '../utils/normalizar.js';
import { patenteLike, patronPatente } from '../utils/busqueda.js';
import pool from '../config/database.js';
import { scopeSql, userForRead, resolveLocalidadForWrite, sendScopeError } from '../utils/scope.js';

// ─── POST /api/reportes ──────────────────────────────────────────────────────
// Body: { pesadas: [...], observaciones?: string }
// Recibe el array completo de pesadas ya resueltas desde el frontend
export const createReporte = async (req, res) => {
    try {
        const { pesadas, observaciones } = req.body;

        if (!pesadas || !Array.isArray(pesadas) || pesadas.length === 0) {
            return res.status(400).json({
                success: false,
                error: 'pesadas es requerido y debe ser un array no vacío'
            });
        }

        const totalBruto = pesadas.reduce((acc, p) => acc + (Number(p.bruto) || 0), 0);
        const totalTara = pesadas.reduce((acc, p) => acc + (Number(p.tara) || 0), 0);
        const totalNeto = pesadas.reduce((acc, p) => acc + (Number(p.neto) || 0), 0);

        // Usuario global sin localidad explícita: la de las pesadas, si son todas de una misma localidad
        const localidadesPesadas = [...new Set(pesadas.map(p => p.localidad_id).filter(Boolean))];
        const localidadId = await resolveLocalidadForWrite(
            req,
            req.body.localidad_id ?? (localidadesPesadas.length === 1 ? localidadesPesadas[0] : undefined)
        );
        const result = await pool.query(
            `INSERT INTO reporte (
        cantidad_pesadas, total_bruto, total_tara, total_neto,
        pesadas_data, observaciones, localidad_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *`,
            [
                pesadas.length,
                totalBruto,
                totalTara,
                totalNeto,
                JSON.stringify(pesadas),
                observaciones || null,
                localidadId
            ]
        );

        res.status(201).json({
            success: true,
            message: 'Reporte guardado exitosamente',
            data: result.rows[0]
        });
    } catch (error) {
        sendScopeError(res, error);
    }
};

// ─── GET /api/reportes ───────────────────────────────────────────────────────
export const getReportes = async (req, res) => {
    try {
        const scope = scopeSql('localidad_id', userForRead(req), 1);
        const conditions = [scope.sql];
        const params = [...scope.params];

        // Patente: reportes que incluyan alguna pesada con esa patente (parcial, sin mayúsculas, espacios ni guiones)
        const patente = normalizarPatente(req.query.patente);
        if (patente) {
            params.push(patronPatente(patente));
            conditions.push(`EXISTS (
          SELECT 1 FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(pesadas_data) = 'array' THEN pesadas_data ELSE '[]'::jsonb END) e
          WHERE ${patenteLike("e->>'vehiculo_patente'", `$${params.length}`)})`);
        }

        // Rango de fechas (YYYY-MM-DD, ambos inclusive)
        const esFecha = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v));
        if (esFecha(req.query.desde)) {
            params.push(req.query.desde);
            conditions.push(`created_at >= $${params.length}::date`);
        }
        if (esFecha(req.query.hasta)) {
            params.push(req.query.hasta);
            conditions.push(`created_at < $${params.length}::date + INTERVAL '1 day'`);
        }

        const result = await pool.query(`
      SELECT id, numero_reporte, cantidad_pesadas,
             total_bruto, total_tara, total_neto,
             observaciones, created_at
      FROM reporte
      WHERE ${conditions.join(' AND ')}
      ORDER BY created_at DESC
      LIMIT 200
    `, params);
        res.json({ success: true, data: result.rows, count: result.rows.length });
    } catch (error) {
        sendScopeError(res, error);
    }
};

// ─── GET /api/reportes/:id ───────────────────────────────────────────────────
// Devuelve el reporte completo con el snapshot de pesadas
export const getReporteById = async (req, res) => {
    try {
        const { id } = req.params;
        const scope = scopeSql('localidad_id', req.user, 2);
        const result = await pool.query(
            `SELECT * FROM reporte WHERE id = $1 AND ${scope.sql}`, [id, ...scope.params]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Reporte no encontrado' });
        }
        res.json({ success: true, data: result.rows[0] });
    } catch (error) {
        sendScopeError(res, error);
    }
};

export const deleteReporte = async (req, res) => {
  try {
    let ids = [];

    // 👉 Caso 1: viene por params (uno solo)
    if (req.params.id) {
      ids = [parseInt(req.params.id)];
    }

    // 👉 Caso 2: vienen varios en el body
    if (Array.isArray(req.body.ids) && req.body.ids.length > 0) {
      ids = req.body.ids.map(id => parseInt(id));
    }

    if (ids.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No se proporcionaron IDs'
      });
    }

    const scope = scopeSql('localidad_id', req.user, 2);
    const result = await pool.query(
      `DELETE FROM reporte
       WHERE id = ANY($1::int[]) AND ${scope.sql}
       RETURNING id`,
      [ids, ...scope.params]
    );

    res.json({
      success: true,
      eliminados: result.rowCount,
      ids: result.rows.map(r => r.id)
    });

  } catch (error) {
    sendScopeError(res, error);
  }
};
// Acomoda los datos ya guardados al formato de src/utils/normalizar.js y unifica los repetidos:
// patentes, tolvas, choferes, transportes, productores, productos y los nombres del ticket.
// Requiere migration_tolva.sql. Se puede correr varias veces.
//
// Uso (desde Backend, con su .env):
//   node scripts/normalizar_datos.mjs             muestra qué haría, sin guardar nada
//   node scripts/normalizar_datos.mjs --aplicar   guarda los cambios (hacer un respaldo antes)
//
// No toca los reportes emitidos ni el registro de borrados: son copias de lo que se emitió.
import pool from '../src/config/database.js';
import { normalizarPatente, normalizarTolva, normalizarNombre, normalizarRazonSocial } from '../src/utils/normalizar.js';

const APLICAR = process.argv.includes('--aplicar');
const FORMATO_HABITUAL = /^([A-Z]{3}\d{3}|[A-Z]{2}\d{3}[A-Z]{2})$/;

const client = await pool.connect();
const q = async (sql, params) => (await client.query(sql, params)).rows;

const cambios = [];
const pendientes = [];
const avisos = [];

const agrupar = (filas, clave) => {
  const grupos = new Map();
  for (const f of filas) {
    const k = clave(f);
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(f);
  }
  return grupos;
};
const comillas = (lista) => lista.map((v) => `"${v}"`).join(', ');

const totales = async () => JSON.stringify(await q(`
  SELECT (SELECT COUNT(*) FROM operacion_pesaje) AS operaciones,
         (SELECT COUNT(*) FROM operacion_pesaje WHERE abierta) AS abiertas,
         COUNT(*) AS pesadas, SUM(peso) AS peso, SUM(neto) AS neto,
         COUNT(chofer_id) AS con_chofer, COUNT(transporte_id) AS con_transporte
  FROM pesada`));

const normalizarVehiculos = async () => {
  const filas = await q(`
    SELECT v.*, v.tipo_vehiculo::text AS tipo, l.nombre AS localidad,
           (SELECT COUNT(*)::int FROM operacion_pesaje o
             WHERE o.localidad_id = v.localidad_id AND v.patente IN (o.vehiculo_patente, o.acoplado_patente)) AS usos,
           (SELECT COUNT(*)::int FROM operacion_pesaje o
             WHERE o.localidad_id = v.localidad_id AND o.vehiculo_patente = v.patente AND o.abierta) AS abiertas
    FROM vehiculo v JOIN localidad l ON l.id = v.localidad_id
    ORDER BY v.localidad_id, v.id`);
  const esTolva = (v) => v.tipo === 'TOLVA' || normalizarPatente(v.patente).includes('TOLVA');
  const destino = (v) => (esTolva(v) ? normalizarTolva(v.patente) : normalizarPatente(v.patente));

  for (const grupo of agrupar(filas, (v) => `${v.localidad_id}|${destino(v)}`).values()) {
    const patente = destino(grupo[0]);
    const tolva = grupo.some(esTolva);
    const { localidad, localidad_id } = grupo[0];
    if (!patente) {
      pendientes.push(`[${localidad}] vehículo #${grupo.map((v) => v.id).join(', #')}: patente sin letras ni números (${comillas(grupo.map((v) => v.patente))})`);
      continue;
    }
    if (!tolva && !FORMATO_HABITUAL.test(patente)) avisos.push(`[${localidad}] ${patente} (${grupo[0].tipo}, ${grupo.reduce((a, v) => a + v.usos, 0)} operaciones)`);

    const porUso = [...grupo].sort((a, b) => b.usos - a.usos || a.id - b.id);
    const tipos = [...new Set(porUso.map((v) => v.tipo).filter((t) => t !== 'OTRO'))];
    const tipo = tolva ? 'TOLVA' : tipos[0] ?? 'OTRO';
    if (grupo.length === 1 && grupo[0].patente === patente && grupo[0].tipo === tipo) continue;

    if (grupo.length > 1 && grupo.reduce((a, v) => a + v.abiertas, 0) > 1) {
      pendientes.push(`[${localidad}] ${patente}: ${comillas(grupo.map((v) => v.patente))} tienen más de una operación abierta. Cerrarlas y volver a correr`);
      continue;
    }

    const observaciones = [...new Set(porUso.map((v) => v.observaciones?.trim()).filter(Boolean))].join(' / ') || null;
    const activo = grupo.some((v) => v.activo);
    let final = grupo.find((v) => v.patente === patente);
    if (!final) {
      // Las operaciones referencian la patente: primero existe la nueva, después se pasan y se borra la vieja
      [final] = await q(
        `INSERT INTO vehiculo (patente, tipo_vehiculo, localidad_id, created_at)
         VALUES ($1, $2::tipo_vehiculo_enum, $3, $4) RETURNING id`,
        [patente, tipo, localidad_id, porUso[0].created_at]
      );
    }
    const viejas = grupo.filter((v) => v.id !== final.id);
    const nombresViejos = viejas.map((v) => v.patente);
    for (const col of ['vehiculo_patente', 'acoplado_patente']) {
      await q(`UPDATE operacion_pesaje SET ${col} = $1 WHERE localidad_id = $2 AND ${col} = ANY($3)`, [patente, localidad_id, nombresViejos]);
    }
    await q('DELETE FROM vehiculo WHERE id = ANY($1)', [viejas.map((v) => v.id)]);
    await q(
      `UPDATE vehiculo SET tipo_vehiculo = $2::tipo_vehiculo_enum, observaciones = $3, activo = $4, patente_acoplado = $5,
              updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
      [final.id, tipo, observaciones, activo, normalizarPatente(porUso.find((v) => v.patente_acoplado)?.patente_acoplado) || null]
    );
    cambios.push(`[${localidad}] vehículo ${comillas(grupo.map((v) => v.patente))} → ${patente} (${tipo})`
      + (!tolva && tipos.length > 1 ? `  ⚠ tenían tipos distintos: ${tipos.join(', ')}` : ''));
  }

  await q(`UPDATE pesada p SET vehiculo_patente = o.vehiculo_patente
           FROM operacion_pesaje o WHERE o.id = p.operacion_id AND p.vehiculo_patente <> o.vehiculo_patente`);
};

// Sin valor o solo ceros ("0" es el CUIT que carga la pesada al crear un transporte) = sin dato
const digitos = (v) => String(v ?? '').replace(/[^\p{L}\p{N}]/gu, '').toUpperCase().replace(/^0+$/, '');

const normalizarCatalogo = async ({ tabla, col, normalizar, identidad = [], datos }) => {
  const filas = await q(`
    SELECT t.*, l.nombre AS localidad, (SELECT COUNT(*)::int FROM pesada p WHERE p.${tabla}_id = t.id) AS usos
    FROM ${tabla} t JOIN localidad l ON l.id = t.localidad_id ORDER BY t.localidad_id, t.id`);

  for (const grupo of agrupar(filas, (f) => `${f.localidad_id}|${normalizar(f[col])}`).values()) {
    const nombre = normalizar(grupo[0][col]);
    const { localidad } = grupo[0];
    if (!nombre) {
      pendientes.push(`[${localidad}] ${tabla} #${grupo.map((f) => f.id).join(', #')}: nombre vacío`);
      continue;
    }
    if (grupo.length === 1 && grupo[0][col] === nombre) continue;

    const distintos = identidad.filter((c) => new Set(grupo.map((f) => digitos(f[c])).filter(Boolean)).size > 1);
    if (distintos.length) {
      const detalle = grupo.map((f) => `#${f.id} "${f[col]}" ${distintos.map((c) => `${c}=${f[c] ?? '-'}`).join(' ')}`).join(' | ');
      pendientes.push(`[${localidad}] ${tabla} "${nombre}": mismo nombre con datos distintos, ¿son dos? ${detalle}`);
      continue;
    }

    const [final, ...resto] = [...grupo].sort((a, b) => b.usos - a.usos || a.id - b.id);
    const ids = resto.map((f) => f.id);
    if (ids.length) {
      await q(`UPDATE pesada SET ${tabla}_id = $1 WHERE ${tabla}_id = ANY($2)`, [final.id, ids]);
      await q(`DELETE FROM ${tabla} WHERE id = ANY($1)`, [ids]);
    }
    // Se completa lo que le falte con lo de los repetidos
    const completos = datos.map((c) => {
      const conDato = [final, ...resto].find((f) => digitos(f[c]));
      return conDato ? conDato[c] : final[c];
    });
    await q(
      `UPDATE ${tabla} SET ${col} = $2, activo = $3, updated_at = CURRENT_TIMESTAMP${datos.map((c, i) => `, ${c} = $${i + 4}`).join('')} WHERE id = $1`,
      [final.id, nombre, grupo.some((f) => f.activo), ...completos]
    );
    const codigos = [...new Set(grupo.map((f) => f.codigo).filter(Boolean))];
    cambios.push(`[${localidad}] ${tabla} ${comillas(grupo.map((f) => f[col]))} → ${nombre}`
      + (codigos.length > 1 ? `  ⚠ códigos ${codigos.join(', ')}: queda ${completos[datos.indexOf('codigo')]}` : ''));
  }
};

const normalizarTickets = async () => {
  const filas = await q(`
    SELECT op.id, op.datos_ticket AS datos, v.tipo_vehiculo::text AS tipo
    FROM operacion_pesaje op JOIN vehiculo v ON v.patente = op.vehiculo_patente AND v.localidad_id = op.localidad_id
    WHERE op.datos_ticket IS NOT NULL`);
  const formato = { chofer: normalizarNombre, producto: normalizarNombre, transporte: normalizarRazonSocial, productor: normalizarRazonSocial };
  let n = 0;
  for (const { id, datos, tipo } of filas) {
    const nuevos = {};
    for (const [campo, fn] of Object.entries(formato)) {
      if (datos[campo] && fn(datos[campo]) !== datos[campo]) nuevos[campo] = fn(datos[campo]);
    }
    if (tipo === 'TOLVA' && datos.tipo_vehiculo !== 'TOLVA') nuevos.tipo_vehiculo = 'TOLVA';
    if (!Object.keys(nuevos).length) continue;
    await q('UPDATE operacion_pesaje SET datos_ticket = datos_ticket || $2::jsonb WHERE id = $1', [id, JSON.stringify(nuevos)]);
    n++;
  }
  if (n) cambios.push(`datos de ticket de ${n} operación(es)`);
};

const listar = (titulo, lista) => {
  if (lista.length) console.log(`\n${titulo} (${lista.length})\n${lista.map((l) => `  - ${l}`).join('\n')}`);
};

try {
  await client.query('BEGIN');
  // Nadie registra pesadas mientras se unifica
  await client.query('LOCK TABLE vehiculo, chofer, transporte, productor, producto, operacion_pesaje, pesada IN SHARE ROW EXCLUSIVE MODE');
  const antes = await totales();

  await normalizarVehiculos();
  await normalizarCatalogo({
    tabla: 'chofer', col: 'apellido_nombre', normalizar: normalizarNombre,
    identidad: ['nro_documento', 'cuit'], datos: ['codigo', 'tipo_documento', 'nro_documento', 'cuit', 'nacionalidad'],
  });
  await normalizarCatalogo({ tabla: 'transporte', col: 'nombre', normalizar: normalizarRazonSocial, identidad: ['cuit'], datos: ['codigo', 'cuit'] });
  await normalizarCatalogo({ tabla: 'productor', col: 'nombre', normalizar: normalizarRazonSocial, datos: ['codigo'] });
  await normalizarCatalogo({ tabla: 'producto', col: 'nombre', normalizar: normalizarNombre, datos: ['codigo'] });
  await normalizarTickets();

  const despues = await totales();
  if (antes !== despues) throw new Error(`Los totales no coinciden, no se guarda nada.\n  antes:   ${antes}\n  después: ${despues}`);

  listar(APLICAR ? 'Cambios' : 'Cambios que se harían', cambios);
  listar('Sin unificar: resolver a mano y volver a correr', pendientes);
  listar('Patentes con formato no habitual (revisar si alguna es una tolva)', avisos);

  await client.query(APLICAR ? 'COMMIT' : 'ROLLBACK');
  if (!cambios.length) console.log('\nNo hay nada para cambiar.');
  else if (APLICAR) console.log('\nOK: cambios guardados.');
  else console.log('\nNo se guardó nada. Para guardar: node scripts/normalizar_datos.mjs --aplicar');
} catch (error) {
  await client.query('ROLLBACK').catch(() => {});
  console.error(`\nERROR, no se guardó nada: ${error.message}`);
  if (error.code === '22P02') console.error('¿Falta aplicar migration_tolva.sql?');
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}

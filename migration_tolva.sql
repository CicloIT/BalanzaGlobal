-- Pesadas de tolva (sin patente) y base para la normalización de datos.
-- Una tolva es un vehículo de tipo TOLVA: en las columnas de patente lleva su nombre (TOLVA AMARILLA).
-- Idempotente: se puede correr varias veces. Correr con psql SIN --single-transaction.
-- Después: node scripts/normalizar_datos.mjs (desde Backend) para acomodar los datos ya guardados.

ALTER TYPE tipo_vehiculo_enum ADD VALUE IF NOT EXISTS 'TOLVA';

-- Una tolva se puede pesar sin chofer ni transporte (en el resto los exige el backend)
ALTER TABLE pesada ALTER COLUMN chofer_id DROP NOT NULL;
ALTER TABLE pesada ALTER COLUMN transporte_id DROP NOT NULL;

-- Los nombres de tolva no entran en 15 caracteres
ALTER TABLE vehiculo         ALTER COLUMN patente          TYPE character varying(40);
ALTER TABLE operacion_pesaje ALTER COLUMN vehiculo_patente TYPE character varying(40);
ALTER TABLE operacion_pesaje ALTER COLUMN acoplado_patente TYPE character varying(40);
ALTER TABLE pesada           ALTER COLUMN vehiculo_patente TYPE character varying(40);

-- Una operación abierta por vehículo en cada localidad: TOLVA CHICA puede existir en varias
BEGIN;
DROP INDEX IF EXISTS unica_operacion_abierta_por_camion;
CREATE UNIQUE INDEX unica_operacion_abierta_por_camion
    ON operacion_pesaje (vehiculo_patente, localidad_id) WHERE abierta = true;
COMMIT;

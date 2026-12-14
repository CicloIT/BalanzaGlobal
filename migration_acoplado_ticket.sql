-- Acoplado por operación y datos del ticket.
-- El acoplado es un vehículo más y se elige en cada operación (no es un atributo fijo del chasis).
-- Idempotente: se puede correr varias veces. Correr con psql SIN --single-transaction.

-- Tipo de vehículo para el acoplado suelto
ALTER TYPE tipo_vehiculo_enum ADD VALUE IF NOT EXISTS 'ACOPLADO';

-- Membrete del ticket (establecimiento emisor), uno por localidad. Se edita en Localidades.
ALTER TABLE localidad ADD COLUMN IF NOT EXISTS membrete text;
UPDATE localidad SET membrete = 'Est San Miguel - Ruta 79 Km 11 - Quines-SL'
WHERE nombre = 'Quines' AND membrete IS NULL;

-- NULL = sin acoplado (o anterior a esta migración)
ALTER TABLE operacion_pesaje ADD COLUMN IF NOT EXISTS acoplado_patente character varying(15);
-- Copia de los datos de las fichas al pesar (chofer, tipo de vehículo, transporte, membrete...):
-- el ticket no cambia aunque después se editen. NULL en operaciones anteriores.
ALTER TABLE operacion_pesaje ADD COLUMN IF NOT EXISTS datos_ticket jsonb;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_operacion_acoplado_loc') THEN
        ALTER TABLE operacion_pesaje ADD CONSTRAINT fk_operacion_acoplado_loc
            FOREIGN KEY (acoplado_patente, localidad_id) REFERENCES vehiculo (patente, localidad_id);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_operacion_acoplado
    ON operacion_pesaje (acoplado_patente) WHERE acoplado_patente IS NOT NULL;

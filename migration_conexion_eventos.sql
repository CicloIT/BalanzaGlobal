-- Historial de conexión de las balanzas (métricas de disponibilidad del conversor y del agente).
-- Una fila por CAMBIO de estado de un enlace:
--   enlace 'balanza' → hay lecturas de la balanza (conversor conectado y mandando tramas)
--   enlace 'agente'  → el agente local del sitio está conectado al central (solo modo agente)
-- El backend inserta las filas (services/conexionEventos.js) y las depura a los 180 días.
-- Idempotente.
BEGIN;

CREATE TABLE IF NOT EXISTS dispositivo_conexion_evento (
    id             bigserial PRIMARY KEY,
    dispositivo_id integer NOT NULL REFERENCES configuracion_dispositivos(id) ON DELETE CASCADE,
    enlace         varchar(10) NOT NULL CHECK (enlace IN ('balanza', 'agente')),
    conectado      boolean NOT NULL,
    detalle        text,
    created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_conexion_evento_disp_fecha
    ON dispositivo_conexion_evento (dispositivo_id, enlace, created_at);

COMMIT;

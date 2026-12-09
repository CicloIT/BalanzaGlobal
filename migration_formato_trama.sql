-- Formato de trama configurable por balanza (2026-12-09)
-- Cada cabezal manda el peso distinto: el formato se elige desde Dispositivos → Balanza
-- y llega al agente por WELCOME/CONFIG. NULL = automático (formatos A/B/C/D de siempre).
-- Ver Backend/src/utils/balanzaProtocol.js para los campos.
ALTER TABLE public.configuracion_dispositivos
    ADD COLUMN IF NOT EXISTS formato_trama jsonb;

COMMENT ON COLUMN public.configuracion_dispositivos.formato_trama IS
    'Formato de trama de la balanza (fin, tipo, separador/campo/renglon/desde/largo/regex, invertir, factor). NULL = automatico';

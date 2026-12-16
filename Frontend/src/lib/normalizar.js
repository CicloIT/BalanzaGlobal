// Formato con que se guardan patentes, tolvas y nombres.
// Este archivo existe igual en Backend/src/utils y Frontend/src/lib: el backend es quien decide,
// el frontend lo usa para mostrar lo que se va a guardar. Cambiar los dos (los compara test_normalizar.mjs).

// Siglas societarias que quedan en mayúscula en transportes y productores (con o sin puntos)
const SIGLAS = new Set(['SA', 'SRL', 'SAS', 'SH', 'SCA', 'SCS', 'SAU', 'SACI']);

const limpiar = (texto) => String(texto ?? '').normalize('NFC').trim().replace(/\s+/g, ' ');

/** "ab 123-cd" → "AB123CD" */
export const normalizarPatente = (texto) => limpiar(texto).toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');

/** "tolva  amarilla" → "TOLVA AMARILLA" */
export const normalizarTolva = (texto) => limpiar(texto).toUpperCase();

/** "MATIAS manccini" → "Matias Manccini"; con { siglas: true }, "giaroli srl" → "Giaroli SRL" */
export const normalizarNombre = (texto, { siglas = false } = {}) =>
  limpiar(texto).toLowerCase()
    .replace(/(^|[^\p{L}\p{N}'’]|['’](?=\p{L}{2}))(\p{L})/gu, (_, antes, letra) => antes + letra.toUpperCase())
    .split(' ')
    .map((palabra) => (siglas && SIGLAS.has(palabra.replace(/[.,()]/g, '').toUpperCase()) ? palabra.toUpperCase() : palabra))
    .join(' ');

/** Transportes y productores */
export const normalizarRazonSocial = (texto) => normalizarNombre(texto, { siglas: true });

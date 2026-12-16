// Pruebas de las reglas de formato (sin base de datos). Uso: node scripts/test_normalizar.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizarPatente, normalizarTolva, normalizarNombre, normalizarRazonSocial } from '../src/utils/normalizar.js';

const casos = [
  [normalizarPatente, [['ab 123-cd', 'AB123CD'], [' abc.123 ', 'ABC123'], ['ñu 1', 'ÑU1'], ['-', ''], [null, ''], [undefined, '']]],
  [normalizarTolva, [[' tolva   amarilla ', 'TOLVA AMARILLA'], ['2tolvas', '2TOLVAS']]],
  [normalizarNombre, [['matias manccini', 'Matias Manccini'], ['MATIAS  MANCCINI ', 'Matias Manccini'], ['ÑANDÚ ángel', 'Ñandú Ángel'],
    ["d'angelo garcía-lópez", "D'Angelo García-López"], ['JUAN DE LA CRUZ', 'Juan De La Cruz'], ['maiz 2DA', 'Maiz 2da'], ['sa', 'Sa'], ['', '']]],
  [normalizarRazonSocial, [['TRANSPORTE GIAROLI srl', 'Transporte Giaroli SRL'], ['agro s.r.l.', 'Agro S.R.L.'], ['sabores sa', 'Sabores SA'], ['campo (sas)', 'Campo (SAS)']]],
];
let n = 0;
for (const [fn, pares] of casos) {
  for (const [entrada, esperado] of pares) {
    assert.equal(fn(entrada), esperado, `${fn.name}(${JSON.stringify(entrada)})`);
    assert.equal(fn(esperado), esperado, `${fn.name} debe ser estable con ${JSON.stringify(esperado)}`);
    n++;
  }
}
const leer = (ruta) => readFileSync(new URL(ruta, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
assert.equal(leer('../../Frontend/src/lib/normalizar.js'), leer('../src/utils/normalizar.js'), 'normalizar.js difiere entre Frontend y Backend');
console.log(`OK: ${n} casos y mismas reglas en Frontend y Backend`);

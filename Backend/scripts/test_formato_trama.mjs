// Pruebas del parser de tramas: node scripts/test_formato_trama.mjs
import assert from 'assert/strict';
import { crearLector, normalizarFormato, FormatoInvalidoError } from '../src/utils/balanzaProtocol.js';

const B = (s) => Buffer.from(s, 'latin1');
const leerTodo = (formato, ...chunks) => {
    const lector = crearLector(formato);
    let buf = Buffer.alloc(0);
    const pesos = [];
    for (const c of chunks) {
        const { frames, rest } = lector.separar(Buffer.concat([buf, B(c)]));
        buf = rest;
        for (const fr of frames) pesos.push(lector.leer(fr));
    }
    return pesos;
};

let ok = 0;
const caso = (nombre, fn) => { fn(); ok++; console.log('OK', nombre); };

// Formatos que ya existían (auto)
caso('A pipes', () => assert.deepEqual(leerTodo(null, ':00|6893|001500|000000|001500|12\r\n:00|68', '93|-00060|0|0|1\r\n'), [1500, -60]));
caso('B bloque 3 renglones', () => assert.deepEqual(leerTodo(null, '\x02         1\r\n     49420\r\n         0\r\n\x03'), [49420]));
caso('C un renglón', () => assert.deepEqual(leerTodo(null, '\x02      -180\r\n\x03'), [-180]));
caso('D byte de estado', () => assert.deepEqual(leerTodo(null, '\x02\x20\xD0       0\r\n\x03\x02\x20\xD0    1520\r\n\x03'), [0, 1520]));
caso('simulador', () => assert.deepEqual(leerTodo(undefined, '\x02:00|6893|001000|000000|001000|12\r\n\x03'), [1000]));

// Nuevos
caso('fin CR + regex ST,GS', () => assert.deepEqual(
    leerTodo({ fin: 'cr', tipo: 'regex', regex: 'GS,\\s*([-+]?\\s*\\d+)' }, 'ST,GS,+  12340kg\rUS,GS,-   20kg\r'), [12340, -20]));
caso('campo con separador coma', () => assert.deepEqual(
    leerTodo({ fin: 'lf', tipo: 'campo', separador: ',', campo: 3 }, 'ST,GS,  4560,kg\n'), [4560]));
caso('posición', () => assert.deepEqual(
    leerTodo({ fin: 'etx', tipo: 'posicion', desde: 4, largo: 6 }, '\x02AB 012345 XX\x03'), [12345]));
caso('renglón 1', () => assert.deepEqual(
    leerTodo({ fin: 'auto', tipo: 'renglon', renglon: 1 }, '\x02     49420\r\n         1\r\n\x03'), [49420]));
caso('invertido con "=" (toneladas)', () => assert.deepEqual(
    leerTodo({ fin: 'caracter', caracter: '=', tipo: 'regex', regex: '[\\d.]+', invertir: true, factor: 1000 }, '081.000=081.000='), [180, 180]));
caso('factor en auto', () => assert.deepEqual(leerTodo({ factor: 10 }, '\x02      -18\r\n\x03'), [-180]));
caso('no junta números distintos', () => assert.deepEqual(
    leerTodo({ fin: 'lf', tipo: 'renglon', renglon: 1 }, '1   49420\n'), [49420]));
caso('trama ilegible → null', () => assert.deepEqual(leerTodo({ fin: 'lf', tipo: 'campo', separador: '|', campo: 9 }, 'a|b\n'), [null]));
caso('validación', () => {
    assert.throws(() => normalizarFormato({ tipo: 'regex', regex: '(' }), FormatoInvalidoError);
    assert.throws(() => normalizarFormato({ tipo: 'campo', separador: '|', campo: 0 }), FormatoInvalidoError);
    assert.throws(() => normalizarFormato({ fin: 'caracter', caracter: 'ab' }), FormatoInvalidoError);
    assert.deepEqual(normalizarFormato({ tipo: 'campo', separador: '|', campo: '3', regex: 'x', factor: 1 }),
        { fin: 'auto', tipo: 'campo', separador: '|', campo: 3 });
    // formato roto en la DB → auto
    assert.deepEqual(crearLector({ tipo: 'regex', regex: '(' }).formato, { fin: 'auto', tipo: 'auto' });
});
console.log(`\n${ok} casos OK`);
assert.equal(normalizarFormato({ factor: '0,1' }).factor, 0.1);
assert.equal(normalizarFormato({ factor: ' 1000 ' }).factor, 1000);
assert.equal(normalizarFormato({ factor: '1,0' }).factor, undefined);
assert.throws(() => normalizarFormato({ factor: 'abc' }), FormatoInvalidoError);
console.log('factor con coma OK');

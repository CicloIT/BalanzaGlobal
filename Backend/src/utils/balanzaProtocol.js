// Protocolo de la balanza (conversor RS232→TCP). Lo usan el backend (modo directo)
// y el agente local (Agente/src/balanzaProtocol.js es una copia: mantenerlas iguales).
//
// Cada cabezal manda el peso a su manera. El "formato de trama" de cada balanza se configura
// desde la app (configuracion_dispositivos.formato_trama, jsonb) y llega al agente por
// WELCOME/CONFIG. Sin formato (null) se usa 'auto', que reconoce estos casos:
//  A) Una línea con '|' terminada en LF:  ":00|6893|000060|000000|000060|12\r\n"
//     Índices: [0] status  [1] ID  [2] PESO  [3] TARA  [4] NETO  [5] checksum
//  B) Bloque STX ... ETX con un campo por renglón (campos alineados a la derecha):
//     02 "         1\r\n" "     49420\r\n" "         0\r\n" 03
//     Renglones: [0] estado  [1] PESO  [2] estado
//  C) Bloque STX ... ETX con un solo renglón, que es el peso:
//     02 "      -180\r\n" 03
//  D) Como C pero con byte(s) de estado antes del peso:
//     02 20 D0 "       0\r\n" 03   → peso = número al final del renglón
//
// formato_trama = {
//   fin:       'auto' | 'lf' | 'cr' | 'etx' | 'caracter'   dónde termina cada trama
//   caracter:  '='                    (fin 'caracter') separador de tramas, ej. cabezales "invertidos"
//   tipo:      'auto' | 'campo' | 'renglon' | 'posicion' | 'regex'   cómo sacar el peso de la trama
//   separador: '|',  campo: 3         (tipo 'campo')    campo N (desde 1) al partir por el separador
//   renglon:   2                      (tipo 'renglon')  renglón N (desde 1) dentro del bloque
//   desde: 7, largo: 6                (tipo 'posicion') caracteres desde la posición N (desde 1)
//   regex:     'GS,([-+]?\\d+)'       (tipo 'regex')    grupo 1 (o todo el match)
//   invertir:  false                  dar vuelta el texto antes de leer el número (ej. "=08100.0" → "0.00180")
//   factor:    1                      multiplica el número leído (ej. 1000 si viene en toneladas)
// }

const STX = 0x02;
const ETX = 0x03;
const LF = 0x0a;
const CR = 0x0d;
const MAX_BUFFER = 4096;   // si nunca llega el fin de una trama, no acumular sin límite
const MAX_REGEX = 200;

export const FINES = ['auto', 'lf', 'cr', 'etx', 'caracter'];
export const TIPOS = ['auto', 'campo', 'renglon', 'posicion', 'regex'];
export const FORMATO_AUTO = Object.freeze({ fin: 'auto', tipo: 'auto' });

const aEntero = (raw) => (raw !== undefined && /^-?\d+$/.test(raw) ? parseInt(raw, 10) : null);

// ─── Formato ──────────────────────────────────────────────────────────────────
export class FormatoInvalidoError extends Error {}

const entero = (valor, nombre, min, max) => {
    const n = Number(valor);
    if (!Number.isInteger(n) || n < min || n > max) {
        throw new FormatoInvalidoError(`${nombre}: número entero entre ${min} y ${max}`);
    }
    return n;
};

// Valida y deja solo los campos que usa el tipo elegido. null/undefined → FORMATO_AUTO.
// Lanza FormatoInvalidoError con un mensaje para mostrar al usuario.
export const normalizarFormato = (formato) => {
    if (formato === null || formato === undefined) return FORMATO_AUTO;
    if (typeof formato !== 'object' || Array.isArray(formato)) throw new FormatoInvalidoError('Formato de trama inválido');
    const fin = formato.fin ?? 'auto';
    const tipo = formato.tipo ?? 'auto';
    if (!FINES.includes(fin)) throw new FormatoInvalidoError(`Fin de trama inválido: ${fin}`);
    if (!TIPOS.includes(tipo)) throw new FormatoInvalidoError(`Tipo de lectura inválido: ${tipo}`);
    const f = { fin, tipo };

    if (fin === 'caracter') {
        const c = String(formato.caracter ?? '');
        if (c.length !== 1) throw new FormatoInvalidoError('Fin de trama: indicar un solo carácter');
        f.caracter = c;
    }
    if (tipo === 'campo') {
        const sep = String(formato.separador ?? '');
        if (!sep.length || sep.length > 5) throw new FormatoInvalidoError('Separador: entre 1 y 5 caracteres');
        f.separador = sep;
        f.campo = entero(formato.campo, 'Número de campo', 1, 50);
    } else if (tipo === 'renglon') {
        f.renglon = entero(formato.renglon, 'Número de renglón', 1, 50);
    } else if (tipo === 'posicion') {
        f.desde = entero(formato.desde, 'Posición inicial', 1, 500);
        f.largo = entero(formato.largo, 'Cantidad de caracteres', 1, 50);
    } else if (tipo === 'regex') {
        const re = String(formato.regex ?? '');
        if (!re || re.length > MAX_REGEX) throw new FormatoInvalidoError(`Expresión regular: entre 1 y ${MAX_REGEX} caracteres`);
        try { new RegExp(re); } catch (err) { throw new FormatoInvalidoError(`Expresión regular inválida: ${err.message}`); }
        f.regex = re;
    }
    if (formato.invertir) f.invertir = true;
    // Acepta coma decimal ("0,1"), que es como se escribe acá
    const factor = Number(String(formato.factor ?? '').trim().replace(',', '.'));
    if (formato.factor !== undefined && formato.factor !== null && formato.factor !== '' && factor !== 1) {
        if (!Number.isFinite(factor) || factor <= 0 || factor > 1e6) throw new FormatoInvalidoError('Factor: número mayor que 0');
        f.factor = factor;
    }
    return f;
};

// Igual que normalizarFormato pero nunca lanza: un formato roto en la DB no debe tirar la lectura
export const formatoSeguro = (formato) => {
    try { return normalizarFormato(formato); } catch { return FORMATO_AUTO; }
};

// ─── Separar tramas ───────────────────────────────────────────────────────────
// Auto: si aparece un STX antes del próximo LF, la trama va hasta el ETX (formato B);
// si no, la trama termina en LF (formato A).
const separarAuto = (buffer, frames) => {
    for (;;) {
        const stx = buffer.indexOf(STX);
        const lf = buffer.indexOf(LF);
        if (stx !== -1 && (lf === -1 || stx < lf)) {
            const etx = buffer.indexOf(ETX, stx + 1);
            if (etx === -1) return buffer.subarray(stx);   // esperar el resto del bloque
            frames.push(buffer.subarray(stx, etx + 1));
            buffer = buffer.subarray(etx + 1);
            continue;
        }
        if (lf === -1) return buffer;
        frames.push(buffer.subarray(0, lf + 1));
        buffer = buffer.subarray(lf + 1);
    }
};

// Corta después de cada aparición del byte `fin`
const separarPorByte = (buffer, fin, frames) => {
    let i;
    while ((i = buffer.indexOf(fin)) !== -1) {
        frames.push(buffer.subarray(0, i + 1));
        buffer = buffer.subarray(i + 1);
    }
    return buffer;
};

// Separa un buffer acumulado en tramas. Devuelve { frames, rest }.
export const splitFrames = (buffer, formato = FORMATO_AUTO) => {
    const frames = [];
    let rest;
    switch (formato.fin) {
        case 'lf': rest = separarPorByte(buffer, LF, frames); break;
        case 'cr': rest = separarPorByte(buffer, CR, frames); break;
        case 'etx': rest = separarPorByte(buffer, ETX, frames); break;
        case 'caracter': rest = separarPorByte(buffer, Buffer.from(formato.caracter, 'latin1')[0], frames); break;
        default: rest = separarAuto(buffer, frames);
    }
    if (rest.length > MAX_BUFFER) rest = rest.subarray(rest.length - MAX_BUFFER);
    return { frames, rest };
};

// ─── Leer el peso de una trama ────────────────────────────────────────────────
// latin1 (no ascii): 'ascii' le quita el bit alto a los bytes de estado y 0xB0..0xB9 se volverían dígitos.
// Limpia una trama cruda: saca STX/ETX/CR. Deja los LF (separan renglones del formato B).
export const cleanFrame = (frame) => frame.toString('latin1').replace(/[\x02\x03\r]/g, '').trim();

// Texto de la trama sin STX/ETX/CR/LF ni recortar espacios: sobre este se cuentan las posiciones
export const textoPlano = (frame) => frame.toString('latin1').replace(/[\x02\x03\r\n]/g, '');

// Formato 'auto': recibe la trama ya limpia (cleanFrame) y devuelve el peso en kg o null.
export const parseFrame = (clean) => {
    if (clean.includes('|')) {
        const parts = clean.split('|').map(p => p.replace(/^:/, '').trim());
        return aEntero(parts[2]);
    }
    const renglones = clean.split('\n').map(l => l.trim()).filter(Boolean);
    const raw = renglones.length === 1 ? renglones[0] : renglones[1];   // C/D: único renglón; B: el segundo
    if (raw === undefined) return null;
    // D: puede venir un byte de estado antes del peso (ej. 0xD0): tomar el número final del renglón.
    const m = raw.replace(/\s+/g, '').match(/-?\d+$/);
    return m ? aEntero(m[0]) : null;
};

// Último número del texto ("ST,GS,+  00180kg" → 180). Se pega el signo separado por espacios
// ("-   180"), pero no se juntan números distintos ("1   49420" → 49420).
const leerNumero = (texto, f) => {
    if (texto === undefined || texto === null) return null;
    let t = String(texto);
    if (f.invertir) t = [...t].reverse().join('');
    t = t.replace(/([-+])\s+(?=\d)/g, '$1');
    const numeros = t.match(/[-+]?\d+(?:[.,]\d+)?/g);
    if (!numeros) return null;
    const n = Number(numeros[numeros.length - 1].replace(',', '.')) * (f.factor ?? 1);
    return Number.isFinite(n) ? Math.round(n) : null;
};

const regexCache = new Map();
const compilar = (fuente) => {
    if (!regexCache.has(fuente)) {
        if (regexCache.size > 50) regexCache.clear();
        regexCache.set(fuente, new RegExp(fuente));
    }
    return regexCache.get(fuente);
};

// Peso en kg (entero) de una trama cruda (Buffer) según el formato, o null si no se pudo leer
export const leerPeso = (frame, formato = FORMATO_AUTO) => {
    const f = formato;
    const limpia = cleanFrame(frame);
    switch (f.tipo) {
        case 'campo': return leerNumero(limpia.split(f.separador)[f.campo - 1], f);
        case 'renglon': return leerNumero(limpia.split('\n').map(l => l.trim()).filter(Boolean)[f.renglon - 1], f);
        case 'posicion': {
            const texto = textoPlano(frame).slice(f.desde - 1, f.desde - 1 + f.largo);
            return texto ? leerNumero(texto, f) : null;
        }
        case 'regex': {
            const m = compilar(f.regex).exec(limpia);
            return m ? leerNumero(m[1] ?? m[0], f) : null;
        }
        default: {   // auto ('invertir' no aplica; 'factor' sí)
            const base = parseFrame(limpia);
            return base === null || !f.factor ? base : Math.round(base * f.factor);
        }
    }
};

// Lector armado para una balanza: { formato, separar(buffer) → {frames, rest}, leer(frame) → kg|null }
export const crearLector = (formato) => {
    const f = formatoSeguro(formato);
    return {
        formato: f,
        separar: (buffer) => splitFrames(buffer, f),
        leer: (frame) => leerPeso(frame, f),
    };
};

// Últimos bytes crudos recibidos de la balanza, para ver desde la app qué manda el cabezal
// (sirve aunque el formato configurado no logre separar ni una trama).
export const crearMuestra = (maxBytes = 2048) => {
    let datos = Buffer.alloc(0);
    let ts = null;
    return {
        agregar(chunk) {
            datos = Buffer.concat([datos, chunk]);
            if (datos.length > maxBytes) datos = datos.subarray(datos.length - maxBytes);
            ts = Date.now();
        },
        obtener: () => ({ datos: Buffer.from(datos), ts }),
    };
};

// ─── Estabilidad ──────────────────────────────────────────────────────────────
// Estable = el peso no varió más de `toleranciaKg` durante al menos `ventanaMs`
// y con al menos `minLecturas` lecturas en ese lapso.
export const createStabilityTracker = ({ ventanaMs = 1500, minLecturas = 3, toleranciaKg = 0 } = {}) => {
    let lecturas = [];   // { weight, ts }
    return (weight, ts = Date.now()) => {
        if (weight === null) return false;
        const base = lecturas[0];
        if (base && Math.abs(base.weight - weight) > toleranciaKg) lecturas = [];
        lecturas.push({ weight, ts });
        if (lecturas.length > 50) lecturas = lecturas.slice(-50);
        return lecturas.length >= minLecturas && ts - lecturas[0].ts >= ventanaMs;
    };
};

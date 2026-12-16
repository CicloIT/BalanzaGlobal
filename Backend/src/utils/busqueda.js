// Búsqueda de patentes y tolvas sin distinguir mayúsculas, espacios ni separadores.
// La columna también se compacta: los reportes guardados conservan patentes con el formato viejo.
import { normalizarPatente } from './normalizar.js';

/** `expresion` y `placeholder` vienen siempre del código, nunca del request */
export const patenteLike = (expresion, placeholder) => `translate(UPPER(${expresion}), ' -./_', '') LIKE ${placeholder}`;

/** Valor para el placeholder; un texto sin letras ni números no coincide con nada */
export const patronPatente = (texto) => {
  const patente = normalizarPatente(texto);
  return patente ? `%${patente}%` : null;
};

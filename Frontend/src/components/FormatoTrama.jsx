import React, { useEffect, useState } from "react";
import { Radio, CheckCircle2, AlertTriangle } from "lucide-react";
import { API_BASE_URL, getAuthHeaders } from "../lib/api";
import Button from "./ui/Button";
import Alert from "./ui/Alert";
import Badge from "./ui/Badge";
import { Field, Input, Select } from "./ui/Field";

// Formato de trama de la balanza: cómo separar las tramas que manda el cabezal y de dónde
// sacar el peso. Lo interpreta Backend/src/utils/balanzaProtocol.js (y el agente ≥ 0.4.0).

const FORMATO_AUTO = { fin: "auto", tipo: "auto" };

// Automático reconoce los formatos de los cabezales que ya están instalados (ver balanzaProtocol.js).
// Los ejemplos son puntos de partida para un cabezal que el automático no entiende.
const EJEMPLOS = [
    { id: "auto", nombre: "Automático (reconoce los cabezales que ya usamos)", formato: FORMATO_AUTO },
    { id: "kg", nombre: "Ejemplo: texto con kg al final (ST,GS,+001234kg)", formato: { fin: "cr", tipo: "regex", regex: "([-+]?\\s*\\d+(?:\\.\\d+)?)\\s*kg" } },
    { id: "invertido", nombre: "Ejemplo: número al revés separado por = (=081.000)", formato: { fin: "caracter", caracter: "=", tipo: "regex", regex: "[\\d.]+", invertir: true } },
];

// Forma comparable de un formato: null = automático, sin importar orden de claves ni "3" vs 3
const canonico = (f) => {
    const x = { ...FORMATO_AUTO, ...(f || {}) };
    if (!x.invertir) delete x.invertir;
    if (x.factor === undefined || x.factor === "" || Number(String(x.factor).replace(",", ".")) === 1) delete x.factor;
    return JSON.stringify(Object.keys(x).sort().map(k => [k, String(x[k])]));
};

const FIN_CORTO = { auto: "", lf: "fin LF", cr: "fin CR", etx: "fin ETX" };

// Descripción en palabras: "Automático", "campo 3 separado por | · fin LF · ×1000"
const resumirFormato = (f) => {
    const x = { ...FORMATO_AUTO, ...(f || {}) };
    const partes = [];
    if (x.tipo === "auto") partes.push("Automático");
    else if (x.tipo === "campo") partes.push(`campo ${x.campo} separado por ${x.separador}`);
    else if (x.tipo === "renglon") partes.push(`renglón ${x.renglon}`);
    else if (x.tipo === "posicion") partes.push(`posición ${x.desde} (${x.largo} caracteres)`);
    else if (x.tipo === "regex") partes.push("expresión regular");
    partes.push(x.fin === "caracter" ? `fin "${x.caracter}"` : FIN_CORTO[x.fin]);
    if (x.invertir) partes.push("al revés");
    if (x.factor && Number(x.factor) !== 1) partes.push(`×${x.factor}`);
    return partes.filter(Boolean).join(" · ");
};

const FINES = [
    ["auto", "Automático (LF o bloque STX…ETX)"],
    ["lf", "Salto de línea (LF)"],
    ["cr", "Retorno de carro (CR)"],
    ["etx", "Fin de bloque (ETX)"],
    ["caracter", "Otro carácter"],
];

const TIPOS = [
    ["auto", "Automático"],
    ["campo", "Campo separado por un carácter"],
    ["renglon", "Renglón del bloque"],
    ["posicion", "Posición fija (desde / cantidad)"],
    ["regex", "Expresión regular (avanzado)"],
];

const VERSION_MIN = [0, 4, 0];
const versionMenor = (v) => {
    const p = String(v || "0").split(".").map(n => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) if ((p[i] ?? 0) !== VERSION_MIN[i]) return (p[i] ?? 0) < VERSION_MIN[i];
    return false;
};

const fmtPeso = (p) => (p === null ? "—" : `${p.toLocaleString("es-AR")} kg`);

export default function FormatoTrama({ value, onChange, localidadId, isGlobal, esAgente, agenteVersion, otrasLocalidades = [] }) {
    const f = value || FORMATO_AUTO;
    const [muestra, setMuestra] = useState(null);   // { muestra(base64), visible, bytes, origen, ts }
    const [leyendo, setLeyendo] = useState(false);
    const [errorMuestra, setErrorMuestra] = useState(null);
    const [prueba, setPrueba] = useState(null);     // { tramas, leidas, total_tramas, resto } | { error }

    const set = (campo, valor) => onChange({ ...f, [campo]: valor });
    const copiarDe = (valor) => {
        if (valor.startsWith("loc:")) {
            const loc = otrasLocalidades.find(l => String(l.id) === valor.slice(4));
            if (loc) onChange({ ...FORMATO_AUTO, ...(loc.formato || {}) });
            return;
        }
        const ej = EJEMPLOS.find(x => x.id === valor);
        if (ej) onChange({ ...ej.formato });
    };

    const leerMuestra = async () => {
        try {
            setLeyendo(true);
            setErrorMuestra(null);
            const qs = isGlobal && localidadId ? `?localidad_id=${localidadId}` : "";
            const res = await fetch(`${API_BASE_URL}/api/config/balanza/muestra${qs}`, { headers: getAuthHeaders(null) });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.success) throw new Error(data.message || data.error || "No se pudieron leer los datos");
            if (!data.data.bytes) throw new Error("La balanza todavía no mandó ningún dato (¿conversor conectado?)");
            setMuestra(data.data);
        } catch (err) {
            setMuestra(null);
            setErrorMuestra(err.message);
        } finally {
            setLeyendo(false);
        }
    };

    // Cada cambio del formato se prueba contra la muestra (en el servidor, con el mismo código que lee la balanza)
    const clave = JSON.stringify(f);
    useEffect(() => {
        if (!muestra) return;
        const ctrl = new AbortController();
        const t = setTimeout(async () => {
            try {
                const res = await fetch(`${API_BASE_URL}/api/config/balanza/probar-formato`, {
                    method: "POST",
                    headers: getAuthHeaders(),
                    body: JSON.stringify({ muestra: muestra.muestra, formato: f }),
                    signal: ctrl.signal,
                });
                const data = await res.json().catch(() => ({}));
                setPrueba(res.ok && data.success ? data.data : { error: data.message || data.error || "Formato inválido" });
            } catch (err) {
                if (err.name !== "AbortError") setPrueba({ error: err.message });
            }
        }, 300);
        return () => { clearTimeout(t); ctrl.abort(); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [clave, muestra]);

    const agenteViejo = esAgente && agenteVersion && versionMenor(agenteVersion);
    const actual = canonico(f);
    const iguales = otrasLocalidades.filter(l => canonico(l.formato) === actual).map(l => l.nombre);

    return (
        <div className="space-y-4">
            <div>
                <p className="text-sm font-medium text-fg">Formato de los datos</p>
                <p className="text-xs text-fg-subtle">
                    Cómo manda el peso el cabezal. Leé los datos de la balanza, elegí el formato hasta que la columna
                    Peso muestre lo que marca el visor, y guardá.
                </p>
            </div>

            {agenteViejo && (
                <Alert tone="warning" icon={AlertTriangle}>
                    El agente del sitio es v{agenteVersion}: hasta actualizarlo a v{VERSION_MIN.join(".")} o superior
                    sigue leyendo en automático y no puede mostrar los datos crudos.
                </Alert>
            )}

            <Field label="Copiar configuración de" hint="Si el cabezal es igual al de otra localidad, copiá la suya.">
                <Select value="" onChange={(e) => copiarDe(e.target.value)}>
                    <option value="" disabled>Elegir…</option>
                    {otrasLocalidades.length > 0 && (
                        <optgroup label="Otra localidad">
                            {otrasLocalidades.map(l => (
                                <option key={l.id} value={`loc:${l.id}`}>{l.nombre} — {resumirFormato(l.formato)}</option>
                            ))}
                        </optgroup>
                    )}
                    <optgroup label="Para un cabezal nuevo">
                        {EJEMPLOS.map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}
                    </optgroup>
                </Select>
            </Field>

            <p className="-mt-2 text-sm text-fg">
                Configuración actual: <span className="font-medium">{resumirFormato(f)}</span>
                {iguales.length > 0 && <span className="text-fg-subtle"> · igual que {iguales.join(", ")}</span>}
            </p>

            <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Fin de cada trama">
                    <Select value={f.fin} onChange={(e) => set("fin", e.target.value)}>
                        {FINES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                    </Select>
                </Field>
                {f.fin === "caracter" && (
                    <Field label="Carácter de fin">
                        <Input value={f.caracter ?? ""} maxLength={1} onChange={(e) => set("caracter", e.target.value)} className="font-mono" placeholder="=" />
                    </Field>
                )}
                <Field label="Dónde está el peso">
                    <Select value={f.tipo} onChange={(e) => set("tipo", e.target.value)}>
                        {TIPOS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                    </Select>
                </Field>
            </div>

            {f.tipo === "campo" && (
                <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Separador" hint="Ej: |  ,  ;">
                        <Input value={f.separador ?? ""} maxLength={5} onChange={(e) => set("separador", e.target.value)} className="font-mono" />
                    </Field>
                    <Field label="Número de campo" hint="Contando desde 1">
                        <Input value={f.campo ?? ""} onChange={(e) => set("campo", e.target.value)} inputMode="numeric" className="font-mono" />
                    </Field>
                </div>
            )}
            {f.tipo === "renglon" && (
                <Field label="Número de renglón" hint="Contando desde 1, sin renglones vacíos">
                    <Input value={f.renglon ?? ""} onChange={(e) => set("renglon", e.target.value)} inputMode="numeric" className="font-mono sm:w-40" />
                </Field>
            )}
            {f.tipo === "posicion" && (
                <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Desde la posición" hint="Contando desde 1, sin STX/ETX/CR/LF">
                        <Input value={f.desde ?? ""} onChange={(e) => set("desde", e.target.value)} inputMode="numeric" className="font-mono" />
                    </Field>
                    <Field label="Cantidad de caracteres">
                        <Input value={f.largo ?? ""} onChange={(e) => set("largo", e.target.value)} inputMode="numeric" className="font-mono" />
                    </Field>
                </div>
            )}
            {f.tipo === "regex" && (
                <Field label="Expresión regular" hint="Se toma el grupo 1 (entre paréntesis) o todo lo que coincida.">
                    <Input value={f.regex ?? ""} onChange={(e) => set("regex", e.target.value)} className="font-mono" placeholder="GS,([-+]?\d+)" />
                </Field>
            )}

            <div className="grid gap-4 sm:grid-cols-2 items-end">
                <Field label="Multiplicar por" hint="1 = kg. 1000 si el cabezal manda toneladas.">
                    <Input value={f.factor ?? 1} onChange={(e) => set("factor", e.target.value)} inputMode="decimal" className="font-mono" />
                </Field>
                {f.tipo !== "auto" && (
                    <label className="flex items-center gap-2 pb-2.5 text-sm text-fg cursor-pointer">
                        <input type="checkbox" checked={Boolean(f.invertir)} onChange={(e) => set("invertir", e.target.checked)} />
                        Número al revés (cabezales que lo mandan invertido)
                    </label>
                )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="soft" icon={Radio} onClick={leerMuestra} loading={leyendo} disabled={leyendo || agenteViejo}>
                    {muestra ? "Volver a leer" : "Leer datos de la balanza"}
                </Button>
                {muestra && (
                    <span className="text-xs text-fg-subtle">
                        {muestra.bytes} bytes · {muestra.origen === "agente" ? "vía agente" : "directo"}
                        {muestra.ts && ` · último dato ${new Date(muestra.ts).toLocaleTimeString("es-AR")}`}
                    </span>
                )}
            </div>

            {errorMuestra && <Alert tone="danger" icon={AlertTriangle} onClose={() => setErrorMuestra(null)}>{errorMuestra}</Alert>}

            {muestra && (
                <div className="space-y-3">
                    <div>
                        <p className="mb-1 text-xs font-medium text-fg">Lo que manda el cabezal (⟨CR⟩, ⟨LF⟩, ⟨STX⟩… son caracteres de control)</p>
                        <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-md border border-line bg-surface px-2 py-1.5 font-mono text-xs text-fg">{muestra.visible}</pre>
                    </div>

                    {prueba?.error && <Alert tone="danger" icon={AlertTriangle}>{prueba.error}</Alert>}
                    {prueba && !prueba.error && (
                        <div className="space-y-2">
                            <div className="flex flex-wrap items-center gap-2">
                                <Badge tone={prueba.leidas > 0 ? "success" : "danger"} icon={prueba.leidas > 0 ? CheckCircle2 : AlertTriangle}>
                                    {prueba.leidas} de {prueba.tramas.length} tramas con peso
                                </Badge>
                                {prueba.total_tramas > prueba.tramas.length && (
                                    <span className="text-xs text-fg-subtle">(se muestran las últimas {prueba.tramas.length} de {prueba.total_tramas})</span>
                                )}
                            </div>
                            {prueba.tramas.length === 0 ? (
                                <p className="text-xs text-fg-subtle">
                                    Con este fin de trama no se separó ninguna trama. Probá otro &quot;Fin de cada trama&quot;.
                                </p>
                            ) : (
                                <div className="max-h-64 overflow-auto rounded-md border border-line">
                                    <table className="w-full text-xs">
                                        <thead className="sticky top-0 bg-surface text-fg-subtle">
                                            <tr>
                                                <th className="px-2 py-1 text-left font-medium">Trama</th>
                                                <th className="px-2 py-1 text-right font-medium">Peso</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {f.tipo === "posicion" && (
                                                <tr className="border-t border-line text-fg-subtle">
                                                    <td className="px-2 py-1 font-mono whitespace-pre" colSpan={2}>
                                                        {"1234567890".repeat(1 + Math.floor(Math.max(...prueba.tramas.map(t => t.texto.length)) / 10))}
                                                    </td>
                                                </tr>
                                            )}
                                            {prueba.tramas.map((t, i) => (
                                                <tr key={i} className="border-t border-line">
                                                    <td className={`px-2 py-1 font-mono text-fg ${f.tipo === "posicion" ? "whitespace-pre" : "break-all whitespace-pre-wrap"}`}>
                                                        {f.tipo === "posicion" ? t.texto : t.visible}
                                                    </td>
                                                    <td className={`px-2 py-1 text-right tabular whitespace-nowrap ${t.peso === null ? "text-danger" : "text-fg font-medium"}`}>
                                                        {fmtPeso(t.peso)}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                            <p className="text-xs text-fg-subtle">La primera trama puede venir cortada: es normal que no tenga peso.</p>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Activity, Wifi, WifiOff, ChevronDown } from 'lucide-react';
import { API_BASE_URL, getAuthHeaders } from '../lib/api';
import { Card, CardHeader, CardBody } from './ui/Card';
import Badge from './ui/Badge';
import Segmented from './ui/Segmented';
import { LocalidadTag } from './EnVivo';
import { cx } from '../lib/cx';

// Historial de conexión de cada balanza: cuánto tiempo estuvo conectado el conversor
// (y, en modo agente, el agente con el central), cortes y línea de tiempo.
const REFRESCO_MS = 60000;
const RANGOS = [
  { value: 1, label: '24 h' },
  { value: 7, label: '7 días' },
  { value: 30, label: '30 días' },
];

export const duracion = (ms) => {
  if (ms == null) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ${min % 60} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
};

const fechaHora = (f) => new Date(f).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

const tonoPorcentaje = (p) => (p == null ? 'text-fg-subtle' : p >= 99 ? 'text-success' : p >= 95 ? 'text-warning' : 'text-danger');

const COLOR_TRAMO = {
  true: 'bg-success-solid',
  false: 'bg-danger-solid',
  null: 'bg-surface-3',
};

function LineaTiempo({ enlace, desde, hasta, etiqueta }) {
  const total = new Date(hasta) - new Date(desde);
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
        <span className="text-fg-muted">{etiqueta}</span>
        <span className={cx('font-semibold tabular', tonoPorcentaje(enlace.porcentaje))}>
          {enlace.porcentaje == null ? 'sin datos' : `${enlace.porcentaje.toLocaleString('es-AR')} % conectado`}
        </span>
      </div>
      <div className="flex h-3 w-full overflow-hidden rounded bg-surface-3" role="img"
        aria-label={`${etiqueta}: ${enlace.porcentaje ?? 'sin datos'} % conectado, ${enlace.cortes} corte(s)`}>
        {enlace.tramos.map((t, i) => {
          const ancho = ((new Date(t.fin) - new Date(t.ini)) / total) * 100;
          if (ancho <= 0) return null;
          const estado = t.conectado === true ? 'Conectado' : t.conectado === false ? 'Desconectado' : 'Sin datos';
          return (
            <span
              key={i}
              className={COLOR_TRAMO[String(t.conectado)]}
              style={{ width: `${ancho}%`, minWidth: t.conectado === false ? 2 : 0 }}
              title={`${estado} · ${fechaHora(t.ini)} → ${fechaHora(t.fin)} (${duracion(new Date(t.fin) - new Date(t.ini))})${t.detalle ? `\n${t.detalle}` : ''}`}
            />
          );
        })}
      </div>
    </div>
  );
}

function EstadoActual({ enlace, nombre }) {
  const a = enlace?.actual;
  if (!a || a.conectado === null) return <Badge tone="neutral">{nombre}: sin datos</Badge>;
  const hace = duracion(Date.now() - new Date(a.desde));
  return a.conectado
    ? <Badge tone="success" icon={Wifi}>{nombre} conectado hace {hace}</Badge>
    : <Badge tone="danger" icon={WifiOff}>{nombre} sin conexión hace {hace}</Badge>;
}

function FilaBalanza({ b, desde, hasta }) {
  const [abierto, setAbierto] = useState(false);
  const cortes = [
    ...b.balanza.ultimos_cortes.map(c => ({ ...c, enlace: 'Balanza' })),
    ...(b.enlace_agente?.ultimos_cortes || []).map(c => ({ ...c, enlace: 'Agente' })),
  ].sort((x, y) => new Date(y.ini) - new Date(x.ini)).slice(0, 20);

  return (
    <li className="space-y-3 py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 text-sm">
          <span className="font-semibold text-fg"><LocalidadTag id={b.localidad_id} nombre={b.localidad} /></span>
          <span className="ml-2 text-xs text-fg-subtle">
            Balanza {b.dispositivo_id}
            {b.destino && ` · conversor ${b.destino}`}
            {b.modo === 'agente'
              ? ` · por agente${b.agente?.version ? ` v${b.agente.version}` : ''}${b.agente?.hostname ? ` (${b.agente.hostname})` : ''}`
              : ' · conexión directa'}
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {b.modo === 'agente' && <EstadoActual enlace={b.enlace_agente} nombre="Agente" />}
          <EstadoActual enlace={b.balanza} nombre="Conversor" />
        </div>
      </div>

      <LineaTiempo enlace={b.balanza} desde={desde} hasta={hasta} etiqueta="Conversor (lecturas de la balanza)" />
      {b.enlace_agente && (
        <LineaTiempo enlace={b.enlace_agente} desde={desde} hasta={hasta} etiqueta="Agente ↔ servidor central" />
      )}

      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-fg-muted">
        <span>Conectado: <strong className="text-fg tabular">{duracion(b.balanza.conectado_ms)}</strong></span>
        <span>Cortes: <strong className="text-fg tabular">{b.balanza.cortes}</strong>
          {b.enlace_agente && <> (agente: <strong className="text-fg tabular">{b.enlace_agente.cortes}</strong>)</>}
        </span>
        <span>Corte más largo: <strong className="text-fg tabular">{b.balanza.cortes ? duracion(b.balanza.corte_mas_largo_ms) : '—'}</strong></span>
        {!b.ahora.connected && b.ahora.error && <span className="text-danger">Ahora: {b.ahora.error}</span>}
        {cortes.length > 0 && (
          <button type="button" onClick={() => setAbierto(v => !v)} aria-expanded={abierto}
            className="ml-auto inline-flex items-center gap-1 font-medium text-brand hover:underline">
            Últimos cortes <ChevronDown size={14} aria-hidden="true" className={cx('transition-transform', abierto && 'rotate-180')} />
          </button>
        )}
      </div>

      {abierto && (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-xs">
            <thead className="bg-surface-2 text-left text-fg-subtle">
              <tr>
                <th className="px-3 py-1.5 font-medium">Enlace</th>
                <th className="px-3 py-1.5 font-medium">Desde</th>
                <th className="px-3 py-1.5 font-medium">Hasta</th>
                <th className="px-3 py-1.5 font-medium">Duración</th>
                <th className="px-3 py-1.5 font-medium">Motivo</th>
              </tr>
            </thead>
            <tbody>
              {cortes.map((c, i) => (
                <tr key={i} className="border-t border-line">
                  <td className="px-3 py-1.5">{c.enlace}</td>
                  <td className="px-3 py-1.5 tabular">{fechaHora(c.ini)}</td>
                  <td className="px-3 py-1.5 tabular">{c.fin ? fechaHora(c.fin) : <Badge tone="danger" size="sm">sigue</Badge>}</td>
                  <td className="px-3 py-1.5 tabular">{duracion(c.duracion_ms)}</td>
                  <td className="px-3 py-1.5 text-fg-muted">{c.detalle || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </li>
  );
}

export default function Conectividad({ localidadFiltro }) {
  const [dias, setDias] = useState(1);
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState(null);
  const pedido = useRef(0);

  const cargar = useCallback(async () => {
    const id = ++pedido.current;
    try {
      const params = new URLSearchParams({ dias: String(dias) });
      if (localidadFiltro) params.set('localidad_id', localidadFiltro);
      const res = await fetch(`${API_BASE_URL}/api/metricas/conectividad?${params}`, { headers: getAuthHeaders(null) });
      const json = await res.json();
      if (id !== pedido.current) return;
      if (json.success) { setDatos(json.data); setError(null); }
      else setError(json.message || 'No se pudo cargar la conectividad');
    } catch {
      if (id === pedido.current) setError('No se pudo conectar con el servidor');
    }
  }, [dias, localidadFiltro]);

  useEffect(() => {
    cargar();
    const t = setInterval(cargar, REFRESCO_MS);
    return () => clearInterval(t);
  }, [cargar]);

  if (datos && !datos.balanzas.length && !error) return null;

  return (
    <Card>
      <CardHeader
        icon={Activity}
        title="Conectividad de balanzas"
        description="Tiempo conectado del conversor y del agente, y cortes del período"
        actions={<Segmented label="Período" options={RANGOS} value={dias} onChange={setDias} />}
      />
      <CardBody>
        {error && <p role="alert" className="text-sm text-warning">{error}</p>}
        {!datos && !error && <p className="text-sm text-fg-subtle">Cargando…</p>}
        {datos && (
          <>
            <ul className="divide-y divide-line">
              {datos.balanzas.map(b => <FilaBalanza key={b.dispositivo_id} b={b} desde={datos.desde} hasta={datos.hasta} />)}
            </ul>
            <p className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-subtle">
              <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-success-solid" aria-hidden="true" /> Conectado</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-danger-solid" aria-hidden="true" /> Desconectado</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm border border-line bg-surface-3" aria-hidden="true" /> Sin datos (servidor apagado o antes del registro)</span>
              <span>Pasá el mouse por la barra para ver horarios y motivo.</span>
            </p>
          </>
        )}
      </CardBody>
    </Card>
  );
}

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { FileBarChart, Printer, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { ReportePreview } from './ReportePesadas';
import { API_BASE_URL, getAuthHeaders } from '../lib/api';
import { formatFecha } from '../lib/format';
import { useConfirm, useToast } from '../context/feedback';
import Guard from './Guard';
import { usePermissions } from '../hooks/usePermissions';
import PageHeader from './ui/PageHeader';
import { Card } from './ui/Card';
import Button from './ui/Button';
import Alert from './ui/Alert';
import Badge from './ui/Badge';
import Segmented from './ui/Segmented';
import EmptyState from './ui/EmptyState';
import { LoadingState } from './ui/Spinner';
import { controlClass } from './ui/controlClass';
import { cx } from '../lib/cx';

const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

export default function ReportesHistorial() {
    const confirm = useConfirm();
    const toast = useToast();
    const { hasPermissions } = usePermissions();
    // Los checkboxes solo sirven para borrar: el balancero ve y reimprime, no borra.
    const puedeBorrar = hasPermissions(['reportes:delete']);

    const [reportes, setReportes] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [reporteAbierto, setReporteAbierto] = useState(null);
    const [abriendo, setAbriendo] = useState(null);
    const [fechaFiltro, setFechaFiltro] = useState(null);
    const [mesFiltro, setMesFiltro] = useState(null);
    const [anioFiltro, setAnioFiltro] = useState(null);
    const [seleccionados, setSeleccionados] = useState(new Set());
    // Patente y rango de fechas se filtran en el backend (el listado trae como máximo 200 reportes)
    const [patenteFiltro, setPatenteFiltro] = useState('');
    const [patenteBuscada, setPatenteBuscada] = useState('');
    const [desdeFiltro, setDesdeFiltro] = useState('');
    const [hastaFiltro, setHastaFiltro] = useState('');
    const rangoActivo = Boolean(desdeFiltro || hastaFiltro);
    const rangoInvertido = Boolean(desdeFiltro && hastaFiltro && desdeFiltro > hastaFiltro);
    const desdeConsulta = rangoInvertido ? '' : desdeFiltro;
    const hastaConsulta = rangoInvertido ? '' : hastaFiltro;
    const anioActual = new Date().getFullYear();
    const aniosDisponibles = Array.from({ length: anioActual - 2019 }, (_, i) => anioActual - i);
    // Descarta respuestas viejas si los filtros cambian con una carga en curso
    const requestIdRef = useRef(0);

    useEffect(() => {
        const t = setTimeout(() => setPatenteBuscada(patenteFiltro.trim()), 400);
        return () => clearTimeout(t);
    }, [patenteFiltro]);

    const cargarReportes = useCallback(async () => {
        const requestId = ++requestIdRef.current;
        try {
            setLoading(true);
            setError(null);
            const qs = new URLSearchParams();
            if (patenteBuscada) qs.set('patente', patenteBuscada);
            if (desdeConsulta) qs.set('desde', desdeConsulta);
            if (hastaConsulta) qs.set('hasta', hastaConsulta);
            const query = qs.toString();
            const res = await fetch(`${API_BASE_URL}/api/reportes${query ? `?${query}` : ''}`, {
                headers: getAuthHeaders(null)
            });
            const data = await res.json();
            if (requestId !== requestIdRef.current) return;
            if (!data.success) throw new Error(data.error);
            setReportes(data.data);
            setSeleccionados(new Set());
        } catch (e) {
            if (requestId === requestIdRef.current) setError(e.message);
        } finally {
            if (requestId === requestIdRef.current) setLoading(false);
        }
    }, [patenteBuscada, desdeConsulta, hastaConsulta]);

    useEffect(() => {
        cargarReportes();
    }, [cargarReportes]);

    const limpiarRango = () => { setDesdeFiltro(''); setHastaFiltro(''); };

    const abrirReporte = async (id) => {
        try {
            setAbriendo(id);
            const res = await fetch(`${API_BASE_URL}/api/reportes/${id}`, {
                headers: getAuthHeaders(null)
            });
            const data = await res.json();
            if (!data.success) throw new Error(data.error);
            setReporteAbierto(data.data);
        } catch (e) {
            setError(e.message);
        } finally {
            setAbriendo(null);
        }
    };

    const toggleSeleccion = (id) => {
        setSeleccionados(prev => {
            const next = new Set(prev);
            next.has(id) ? next.delete(id) : next.add(id);
            return next;
        });
    };

    const eliminarReportes = async (ids) => {
        if (!ids.length) return;

        const ok = await confirm({
            title: 'Eliminar reportes',
            message: `Se eliminan ${ids.length} reporte${ids.length !== 1 ? 's' : ''} del historial. Las pesadas no se modifican.`,
            confirmLabel: 'Eliminar',
            tone: 'danger',
        });
        if (!ok) return;

        try {
            const res = await fetch(`${API_BASE_URL}/api/reportes/delete-masivo`, {
                method: 'POST',
                headers: getAuthHeaders(),
                body: JSON.stringify({ ids })
            });

            const data = await res.json();
            if (!data.success) throw new Error(data.error);

            // Actualizar la UI sin recargar
            setReportes(prev => prev.filter(r => !ids.includes(r.id)));
            setSeleccionados(new Set());
            toast.success(`${ids.length} reporte${ids.length !== 1 ? 's' : ''} eliminado${ids.length !== 1 ? 's' : ''}`);
        } catch (e) {
            setError(e.message);
        }
    };

    const formatKg = (v) => v != null
        ? Number(v).toLocaleString('es-AR', { minimumFractionDigits: 0 }) + ' kg'
        : '—';

    const now = new Date();
    const reportesFiltrados = reportes.filter(r => {
        // Con rango de fechas ya filtró el backend: no se combinan con los filtros rápidos
        if (rangoActivo) return true;
        const d = new Date(r.created_at);
        // Filtro específico mes/año tiene prioridad
        if (anioFiltro && mesFiltro) return d.getFullYear() === anioFiltro && (d.getMonth() + 1) === mesFiltro;
        if (anioFiltro) return d.getFullYear() === anioFiltro;
        if (!fechaFiltro) return true;
        if (fechaFiltro === 'hoy') return d.toDateString() === now.toDateString();
        if (fechaFiltro === 'mes') return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
        if (fechaFiltro === 'anio') return d.getFullYear() === now.getFullYear();
        return true;
    });

    const visiblesIds = reportesFiltrados.map(r => r.id);
    const todosVisibles = visiblesIds.length > 0 && visiblesIds.every(id => seleccionados.has(id));
    const toggleTodos = () => setSeleccionados(todosVisibles ? new Set() : new Set(visiblesIds));
    const hayFiltros = Boolean(fechaFiltro || mesFiltro || anioFiltro || patenteBuscada || rangoActivo);

    return (
        <div>
            <PageHeader
                title="Reportes"
                description="Reportes de pesadas generados desde el historial. Se pueden reimprimir."
                meta={!loading && (
                    <Badge>
                        {reportesFiltrados.length}{reportesFiltrados.length !== reportes.length ? ` de ${reportes.length}` : ''} reporte{reportesFiltrados.length !== 1 ? 's' : ''}
                    </Badge>
                )}
                actions={(
                    <Button icon={RefreshCw} onClick={cargarReportes} loading={loading}>Actualizar</Button>
                )}
            />

            {error && <Alert tone="danger" className="mb-4" onClose={() => setError(null)}>{error}</Alert>}

            <Card className="overflow-hidden">
                <div className="flex flex-wrap items-center gap-x-5 gap-y-3 px-4 py-3 border-b border-line">
                    <div className="relative w-full sm:w-56">
                        <Search size={16} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-subtle" />
                        <input
                            type="search"
                            value={patenteFiltro}
                            onChange={e => setPatenteFiltro(e.target.value.toUpperCase())}
                            placeholder="Buscar patente o tolva..."
                            aria-label="Buscar reportes por patente"
                            className={cx(controlClass, 'h-8 text-xs pl-9 pr-8', patenteFiltro && 'border-brand-solid')}
                        />
                        {patenteFiltro && (
                            <button
                                type="button"
                                onClick={() => setPatenteFiltro('')}
                                aria-label="Limpiar patente"
                                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-fg-subtle hover:text-fg"
                            >
                                <X size={14} />
                            </button>
                        )}
                    </div>
                    <Segmented
                        label="Fecha"
                        value={rangoActivo || anioFiltro ? '__especifico' : fechaFiltro}
                        onChange={(v) => { setFechaFiltro(v); setMesFiltro(null); setAnioFiltro(null); limpiarRango(); }}
                        options={[
                            { value: null, label: 'Todos' },
                            { value: 'hoy', label: 'Hoy' },
                            { value: 'mes', label: 'Este mes' },
                            { value: 'anio', label: 'Este año' },
                        ]}
                    />
                    <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-fg-subtle">Período</span>
                        <select value={mesFiltro ?? ''} aria-label="Mes"
                            onChange={e => { setMesFiltro(e.target.value ? parseInt(e.target.value) : null); setFechaFiltro(null); limpiarRango(); }}
                            className={cx(controlClass, 'h-8 w-auto text-xs', mesFiltro && 'border-brand-solid')}>
                            <option value="">Mes</option>
                            {MESES.map((m, i) => <option key={i + 1} value={i + 1}>{m}</option>)}
                        </select>
                        <select value={anioFiltro ?? ''} aria-label="Año"
                            onChange={e => { setAnioFiltro(e.target.value ? parseInt(e.target.value) : null); setFechaFiltro(null); limpiarRango(); }}
                            className={cx(controlClass, 'h-8 w-auto text-xs', anioFiltro && 'border-brand-solid')}>
                            <option value="">Año</option>
                            {aniosDisponibles.map(a => <option key={a} value={a}>{a}</option>)}
                        </select>
                        {(mesFiltro || anioFiltro) && (
                            <Button size="sm" variant="ghost" icon={X} onClick={() => { setMesFiltro(null); setAnioFiltro(null); }}>Quitar</Button>
                        )}
                    </div>
                    <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-fg-subtle">Desde</span>
                        <input type="date" value={desdeFiltro} max={hastaFiltro || undefined} aria-label="Fecha desde"
                            onChange={e => { setDesdeFiltro(e.target.value); setFechaFiltro(null); setMesFiltro(null); setAnioFiltro(null); }}
                            className={cx(controlClass, 'h-8 w-auto text-xs', desdeFiltro && 'border-brand-solid')} />
                        <span className="text-xs font-medium text-fg-subtle">Hasta</span>
                        <input type="date" value={hastaFiltro} min={desdeFiltro || undefined} aria-label="Fecha hasta"
                            onChange={e => { setHastaFiltro(e.target.value); setFechaFiltro(null); setMesFiltro(null); setAnioFiltro(null); }}
                            className={cx(controlClass, 'h-8 w-auto text-xs', hastaFiltro && 'border-brand-solid')} />
                        {rangoActivo && (
                            <Button size="sm" variant="ghost" icon={X} onClick={limpiarRango}>Quitar</Button>
                        )}
                    </div>
                    {mesFiltro && !anioFiltro && (
                        <p className="w-full text-xs text-fg-subtle">Elegí también el año para filtrar por mes.</p>
                    )}
                    {rangoInvertido && (
                        <p className="w-full text-xs text-danger">La fecha "desde" es posterior a "hasta": corregí el rango para filtrar.</p>
                    )}
                    {seleccionados.size > 0 && (
                        <Guard permissions="reportes:delete">
                            <Button size="sm" variant="danger-soft" icon={Trash2} className="ml-auto" onClick={() => eliminarReportes(Array.from(seleccionados))}>
                                Eliminar ({seleccionados.size})
                            </Button>
                        </Guard>
                    )}
                </div>

                {loading ? (
                    <LoadingState texto="Cargando reportes..." />
                ) : reportesFiltrados.length === 0 ? (
                    <EmptyState
                        icon={FileBarChart}
                        title={hayFiltros ? 'No hay reportes con estos filtros' : 'Todavía no hay reportes'}
                        description={hayFiltros
                            ? 'Cambiá la patente o el período para ver otros reportes.'
                            : 'Se generan desde el historial de pesadas: seleccioná operaciones y tocá "Generar reporte".'}
                    />
                ) : (
                    <>
                        {/* Móvil */}
                        <ul className="md:hidden divide-y divide-line">
                            {reportesFiltrados.map(r => (
                                <li key={r.id} className="flex items-start gap-3 px-4 py-3">
                                    {puedeBorrar && (
                                        <input type="checkbox" checked={seleccionados.has(r.id)} onChange={() => toggleSeleccion(r.id)}
                                            aria-label={`Seleccionar reporte ${r.numero_reporte}`} className="mt-1 h-5 w-5 accent-[var(--brand-solid)]" />
                                    )}
                                    <div className="flex-1 min-w-0">
                                        <p className="font-mono text-sm font-semibold text-fg">N° {String(r.numero_reporte).padStart(6, '0')}</p>
                                        <p className="text-xs text-fg-subtle tabular">{formatFecha(r.created_at)} · {r.cantidad_pesadas} pesadas</p>
                                        <p className="mt-1 text-sm text-fg tabular">Neto <strong>{formatKg(r.total_neto)}</strong></p>
                                    </div>
                                    <Button size="sm" icon={Printer} onClick={() => abrirReporte(r.id)} loading={abriendo === r.id}>Ver</Button>
                                </li>
                            ))}
                        </ul>

                        {/* Escritorio */}
                        <div className="hidden md:block relative overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead className="bg-surface-2">
                                    <tr className="border-b border-line">
                                        {puedeBorrar && (
                                            <th className="w-10 pl-4 pr-1">
                                                <input type="checkbox" checked={todosVisibles} onChange={toggleTodos}
                                                    aria-label="Seleccionar todos los reportes visibles" className="h-4 w-4 accent-[var(--brand-solid)]" />
                                            </th>
                                        )}
                                        {[['N° reporte'], ['Fecha'], ['Pesadas', true], ['Total bruto', true], ['Total tara', true], ['Total neto', true], ['Acciones', true]].map(([h, der]) => (
                                            <th key={h} scope="col" className={cx('px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-fg-subtle whitespace-nowrap', der ? 'text-right' : 'text-left')}>{h}</th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {reportesFiltrados.map(r => (
                                        <tr key={r.id} className={cx('border-b border-line last:border-b-0', seleccionados.has(r.id) ? 'bg-brand-soft/60' : 'hover:bg-surface-2')}>
                                            {puedeBorrar && (
                                                <td className="pl-4 pr-1 py-2.5">
                                                    <input type="checkbox" checked={seleccionados.has(r.id)} onChange={() => toggleSeleccion(r.id)}
                                                        aria-label={`Seleccionar reporte ${r.numero_reporte}`} className="h-4 w-4 accent-[var(--brand-solid)]" />
                                                </td>
                                            )}
                                            <td className="px-4 py-2.5 font-mono font-semibold text-fg">{String(r.numero_reporte).padStart(6, '0')}</td>
                                            <td className="px-4 py-2.5 text-xs text-fg-muted tabular whitespace-nowrap">{formatFecha(r.created_at)}</td>
                                            <td className="px-4 py-2.5 text-right tabular text-fg">{r.cantidad_pesadas}</td>
                                            <td className="px-4 py-2.5 text-right tabular text-fg">{formatKg(r.total_bruto)}</td>
                                            <td className="px-4 py-2.5 text-right tabular text-fg-muted">{formatKg(r.total_tara)}</td>
                                            <td className="px-4 py-2.5 text-right tabular font-semibold text-fg">{formatKg(r.total_neto)}</td>
                                            <td className="px-4 py-2 text-right">
                                                <Button size="sm" variant="ghost" icon={Printer} onClick={() => abrirReporte(r.id)} loading={abriendo === r.id}>
                                                    Ver / reimprimir
                                                </Button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}
            </Card>

            {/* Vista previa al reimprimir */}
            {reporteAbierto && (
                <ReportePreview
                    pesadas={reporteAbierto.pesadas_data}
                    numeroReporte={reporteAbierto.numero_reporte}
                    fechaEmision={new Date(reporteAbierto.created_at).toLocaleString('es-AR')}
                    guardando={false}
                    errorGuardar={null}
                    onClose={() => setReporteAbierto(null)}
                />
            )}
        </div>
    );
}

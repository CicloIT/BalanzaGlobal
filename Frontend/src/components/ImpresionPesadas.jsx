import React from 'react';
import { Printer } from 'lucide-react';
import Modal from './ui/Modal';
import Button from './ui/Button';
import Badge from './ui/Badge';
import { cx } from '../lib/cx';

// Impresión de pesadas seleccionadas SIN guardar reporte (logística).
// No llama a la API: arma la hoja con lo que ya está cargado en el historial.

const formatKg = (v) => v != null ? Number(v).toLocaleString('es-AR') + ' kg' : '—';
const formatF = (v) => v
    ? new Date(v).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })
    : '—';
const esSalida = (p) => p.sentido === 'SALIDA';
const textoSentido = (p) => esSalida(p) ? 'Salida' : 'Ingreso';
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const COLUMNAS = [
    { label: 'Patente', valor: p => p.vehiculo_patente || '—', mono: true },
    { label: 'Sentido', valor: textoSentido },
    { label: 'Bruto', valor: p => formatKg(p.bruto), num: true },
    { label: 'Tara', valor: p => formatKg(p.tara), num: true },
    { label: 'Neto', valor: p => formatKg(p.neto), num: true, fuerte: true },
    { label: 'Entrada', valor: p => formatF(p.fecha_entrada) },
    { label: 'Salida', valor: p => formatF(p.fecha_salida) },
    { label: 'Localidad', valor: p => p.localidad_nombre || '—' },
];

export default function ImpresionPesadas({ pesadas, onClose }) {
    const fechaEmision = new Date().toLocaleString('es-AR');
    const total = (campo) => pesadas.reduce((acc, p) => acc + (Number(p[campo]) || 0), 0);
    const totales = { bruto: total('bruto'), tara: total('tara'), neto: total('neto') };

    const handlePrint = () => {
        const filas = pesadas.map((p, i) => `
          <tr style="background:${i % 2 === 0 ? '#fff' : '#f8fafc'}">
            <td class="c">${i + 1}</td>
            ${COLUMNAS.map(c => `<td class="${c.num ? 'r' : ''}${c.mono ? ' mono' : ''}${c.fuerte ? ' b' : ''}">${escapeHtml(c.valor(p))}</td>`).join('')}
          </tr>`).join('');

        const w = window.open('', '_blank', 'width=900,height=700');
        if (!w) return;
        w.document.write(`<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8"/><title>Pesadas</title>
<style>
  * { box-sizing:border-box; margin:0; padding:0; }
  body { font-family:Arial, sans-serif; font-size:10px; color:#111; padding:10mm; }
  .header { display:flex; justify-content:space-between; align-items:flex-end; border-bottom:2px solid #1e293b; padding-bottom:6px; margin-bottom:8px; }
  h1 { font-size:14px; font-weight:900; }
  .meta { text-align:right; font-size:9px; color:#475569; }
  table { width:100%; border-collapse:collapse; }
  thead { background:#1e293b; color:#fff; }
  th, td { padding:4px 5px; border-bottom:1px solid #ddd; text-align:left; white-space:nowrap; }
  th.r, td.r { text-align:right; }
  td.c { text-align:center; color:#94a3b8; }
  td.mono { font-family:monospace; font-weight:700; }
  td.b { font-weight:800; }
  tfoot td { background:#f1f5f9; font-weight:bold; }
  @page { size:A4 landscape; margin:0; }
</style></head><body>
  <div class="header">
    <h1>Listado de pesadas</h1>
    <div class="meta">Emisión: ${escapeHtml(fechaEmision)}<br/>${pesadas.length} pesada${pesadas.length !== 1 ? 's' : ''}</div>
  </div>
  <table>
    <thead><tr><th>#</th>${COLUMNAS.map(c => `<th class="${c.num ? 'r' : ''}">${c.label}</th>`).join('')}</tr></thead>
    <tbody>${filas}</tbody>
    <tfoot><tr>
      <td colspan="3" class="r">Totales</td>
      <td class="r">${formatKg(totales.bruto)}</td>
      <td class="r">${formatKg(totales.tara)}</td>
      <td class="r">${formatKg(totales.neto)}</td>
      <td colspan="3"></td>
    </tr></tfoot>
  </table>
</body></html>`);
        w.document.close();
        w.focus();
        setTimeout(() => { w.print(); w.close(); }, 500);
    };

    return (
        <Modal
            size="2xl"
            onClose={onClose}
            icon={Printer}
            title="Imprimir pesadas"
            subtitle={`${pesadas.length} pesada${pesadas.length !== 1 ? 's' : ''} · ${fechaEmision}`}
            footer={(
                <>
                    <Button onClick={onClose}>Cerrar</Button>
                    <Button variant="primary" icon={Printer} onClick={handlePrint}>Imprimir</Button>
                </>
            )}
        >
            <div className="mb-4">
                <Badge tone="info">Solo impresión: no se guarda como reporte</Badge>
            </div>
            <div className="relative overflow-x-auto rounded-lg border border-line">
                <table className="w-full text-xs">
                    <thead className="bg-surface-2">
                        <tr className="border-b border-line">
                            {['#', ...COLUMNAS.map(c => c.label)].map((h, i) => (
                                <th key={h} scope="col" className={cx('px-3 py-2.5 font-semibold uppercase tracking-wide text-[11px] text-fg-subtle whitespace-nowrap', COLUMNAS[i - 1]?.num ? 'text-right' : 'text-left')}>{h}</th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {pesadas.map((p, i) => (
                            <tr key={p.id ?? i} className="border-b border-line last:border-b-0">
                                <td className="px-3 py-2 text-fg-subtle tabular">{i + 1}</td>
                                {COLUMNAS.map(c => (
                                    <td key={c.label} className={cx('px-3 py-2 whitespace-nowrap text-fg', c.num && 'text-right tabular', c.mono && 'font-mono font-semibold', c.fuerte && 'font-bold')}>
                                        {c.label === 'Sentido'
                                            ? <Badge tone={esSalida(p) ? 'salida' : 'ingreso'}>{textoSentido(p)}</Badge>
                                            : c.valor(p)}
                                    </td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                    <tfoot className="bg-surface-2 font-semibold">
                        <tr>
                            <td colSpan={3} className="px-3 py-2 text-right text-fg-subtle">Totales</td>
                            <td className="px-3 py-2 text-right tabular">{formatKg(totales.bruto)}</td>
                            <td className="px-3 py-2 text-right tabular">{formatKg(totales.tara)}</td>
                            <td className="px-3 py-2 text-right tabular font-bold">{formatKg(totales.neto)}</td>
                            <td colSpan={3} />
                        </tr>
                    </tfoot>
                </table>
            </div>
        </Modal>
    );
}

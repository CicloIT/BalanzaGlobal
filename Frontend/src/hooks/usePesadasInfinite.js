/**
 * usePesadasInfinite
 *
 * Hook para cargar pesadas agrupadas con paginación progresiva (infinite scroll).
 * Carga PAGE_SIZE registros inicialmente y agrega más cuando el usuario llega
 * al final de la lista.
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { API_BASE_URL, getAuthHeaders } from '../lib/api';

const PAGE_SIZE    = 50; // Aumentamos a 50 para que llene mejor la pantalla inicialmente

/**
 * filtros: { sentido, fecha, mes, anio, localidad, negativas, patente, desde, hasta }
 * desde/hasta (YYYY-MM-DD) tienen prioridad sobre mes/año y fecha rápida.
 */
export function usePesadasInfinite(enabled = true, refreshTrigger = 0, filtros = {}) {
  const {
    sentido: sentidoFilter = null, fecha: fechaFilter = null, mes: mesFilter = null,
    anio: anioFilter = null, localidad: localidadFilter = null, negativas: soloNegativas = false,
    patente: patenteFilter = '', desde: desdeFilter = '', hasta: hastaFilter = '',
  } = filtros;
  const [items,   setItems]   = useState([]);
  const [page,    setPage]    = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error,   setError]   = useState(null);
  const [total,   setTotal]   = useState(0);

  // Prevent duplicate fetches
  const fetchingRef = useRef(false);
  // Id de la última petición: al cambiar filtros se descartan las respuestas viejas
  const requestIdRef = useRef(0);

  const fetchPage = useCallback(async (pageNum, append = false) => {
    // Paginar no pisa una carga en curso; una recarga (filtros nuevos) sí la reemplaza
    if (append && fetchingRef.current) return;
    fetchingRef.current = true;
    const requestId = ++requestIdRef.current;

    if (append) setLoadingMore(true);
    else        setLoading(true);

    setError(null);

    try {
      let url = `${API_BASE_URL}/api/pesadas/agrupadas?page=${pageNum}&limit=${PAGE_SIZE}`;
      if (sentidoFilter) url += `&sentido=${encodeURIComponent(sentidoFilter)}`;
      if (patenteFilter) url += `&patente=${encodeURIComponent(patenteFilter)}`;
      if (desdeFilter || hastaFilter) {
        if (desdeFilter) url += `&desde=${encodeURIComponent(desdeFilter)}`;
        if (hastaFilter) url += `&hasta=${encodeURIComponent(hastaFilter)}`;
      } else {
        if (anioFilter) url += `&anio=${encodeURIComponent(anioFilter)}`;
        if (mesFilter) url += `&mes=${encodeURIComponent(mesFilter)}`;
        if (!anioFilter && fechaFilter) url += `&fecha=${encodeURIComponent(fechaFilter)}`;
      }
      // Usuarios globales: acotar a una localidad (el backend lo ignora para usuarios locales)
      if (localidadFilter) url += `&localidad_id=${encodeURIComponent(localidadFilter)}`;
      if (soloNegativas) url += '&negativas=1';
      const res = await fetch(url, { headers: getAuthHeaders(null) });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: res.statusText }));
        throw new Error(err.error || res.statusText);
      }

      const json = await res.json();
      if (requestId !== requestIdRef.current) return;
      const newItems = json.data ?? [];
      

      const totalCalculado = json.total ?? 0;
      const hasMoreServer  = json.hasMore ?? false;

      setItems(prev => {
        if (!append) return newItems;
        const existingIds = new Set(prev.map(i => i.id));
        const filteredNew = newItems.filter(i => !existingIds.has(i.id));
        return [...prev, ...filteredNew];
      });
      
      setTotal(totalCalculado);
      setHasMore(hasMoreServer);
      setPage(pageNum);
    } catch (e) {
      if (requestId !== requestIdRef.current) return;
      setError(e.message);
      setHasMore(false); 
      console.error('[usePesadasInfinite] Error:', e);
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
        setLoadingMore(false);
        fetchingRef.current = false;
      }
    }
  }, [sentidoFilter, fechaFilter, mesFilter, anioFilter, localidadFilter, soloNegativas, patenteFilter, desdeFilter, hastaFilter]);

  // Control de tiempo y duplicados
  const lastFetchRef   = useRef(0);
  const loadedPagesRef = useRef(new Set());

  // Initial load
  useEffect(() => {
    if (enabled && items.length === 0 && !loading && !fetchingRef.current && hasMore) {
      loadedPagesRef.current.clear();
      loadedPagesRef.current.add(1);
      fetchPage(1, false);
    }
  }, [enabled, fetchPage, items.length, loading, hasMore]);

  // Refresh when trigger or sentidoFilter changes
  useEffect(() => {
    if (enabled && refreshTrigger > 0) {
      setItems([]);
      setPage(1);
      setHasMore(true);
      setError(null);
      loadedPagesRef.current.clear();
      loadedPagesRef.current.add(1);
      fetchPage(1, false);
    }
  }, [enabled, refreshTrigger, fetchPage]);

  // Reset when any filter changes
  const filtrosKey = JSON.stringify([sentidoFilter, fechaFilter, mesFilter, anioFilter, localidadFilter, soloNegativas, patenteFilter, desdeFilter, hastaFilter]);
  const prevFiltrosKeyRef = useRef(filtrosKey);
  useEffect(() => {
    if (prevFiltrosKeyRef.current !== filtrosKey) {
      prevFiltrosKeyRef.current = filtrosKey;
      setItems([]);
      setPage(1);
      setHasMore(true);
      setError(null);
      loadedPagesRef.current.clear();
      loadedPagesRef.current.add(1);
      if (enabled) fetchPage(1, false);
    }
  }, [enabled, filtrosKey, fetchPage]);

  // Load next page
  const loadMore = useCallback(() => {
    const now = Date.now();
    const nextPage = page + 1;

    // Throttle y redundancia
    if (now - lastFetchRef.current < 500) return;
    if (loadedPagesRef.current.has(nextPage)) return;
    if (!hasMore || fetchingRef.current || loadingMore || loading) return;
    
    // Safety caps
    if (items.length > 3000) {
      setHasMore(false);
      return;
    }

    if (total > 0 && items.length >= total) {
      setHasMore(false);
      return;
    }
    
    lastFetchRef.current = now;
    loadedPagesRef.current.add(nextPage);
    fetchPage(nextPage, true);
  }, [hasMore, loadingMore, loading, page, fetchPage, total, items.length]);

  return {
    items,
    loading,
    loadingMore,
    hasMore,
    total,
    error,
    loadMore,
    // Compatibility shims so GestionApp doesn't need major changes
    modal: { abierto: false, item: null },
    formData: {},
    success: null,
    abrirModal: () => {},
    cerrarModal: () => {},
    guardarItem: async () => {},
    toggleEstado: async () => {},
    handleFormChange: () => {},
  };
}

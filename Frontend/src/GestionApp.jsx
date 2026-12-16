import React, { useState, useMemo, useEffect, Suspense, lazy } from 'react';
import { Search, X, Plus, Inbox, SearchX, ChevronsDown, AlertTriangle } from 'lucide-react';
import AppShell from './components/layout/AppShell';
import TablaItems from './components/TablaItems';
import ModalForm from './components/ModalForm';
import PesadaForm from './components/PesadaForm';
import { useGestionAPI } from './hooks/useGestionAPI';
import { usePesadasInfinite } from './hooks/usePesadasInfinite';
import { useVehiculosInfinite } from './hooks/useVehiculosInfinite';
import { usePermissions } from './hooks/usePermissions';
import { choferesConfig } from './config/choferesConfig';
import { productoresConfig } from './config/productoresConfig';
import { productosConfig } from './config/productosConfig';
import { transportesConfig } from './config/transportesConfig';
import { provinciasConfig } from './config/provinciasConfig';
import { localidadesConfig } from './config/localidadesConfig';
import { vehiculosConfig } from './config/vehiculosConfig';
import { pesadasConfig } from './config/pesadasConfig';
import { empresasConfig } from './config/empresasConfig';
import { NAV_ITEMS } from './config/navigation';
import { useAuth } from './context/AuthContext';
import { useToast, useConfirm } from './context/feedback';
import ReportePesadas from './components/ReportePesadas';
import ReportesHistorial from './components/ReportesHistorial';
import ImpresionPesadas from './components/ImpresionPesadas';
import ProtectedRoute from './components/ProtectedRoute';
import DetallePesadaModal from './components/DetallePesadaModal';
import ContenedorModal from './components/ContenedorModal';
import Configuracion from './components/Configuracion';
import UsuariosAdmin from './components/UsuariosAdmin';
import SolicitudesBorrado from './components/SolicitudesBorrado';
import SolicitarBorradoModal from './components/SolicitarBorradoModal';
import { useSolicitudesPendientes, useOperacionesNegativas, avisarCambioNegativas } from './hooks/useSolicitudesPendientes';
import Guard from './components/Guard';
import PageHeader from './components/ui/PageHeader';
import Button from './components/ui/Button';
import Alert from './components/ui/Alert';
import Badge from './components/ui/Badge';
import EmptyState from './components/ui/EmptyState';
import Segmented from './components/ui/Segmented';
import { Card } from './components/ui/Card';
import { LoadingState } from './components/ui/Spinner';
import { controlClass } from './components/ui/controlClass';
import { cx } from './lib/cx';
import { API_BASE_URL, getAuthHeaders } from './lib/api';

// El Dashboard trae recharts: se descarga solo si el usuario lo abre
const Dashboard = lazy(() => import('./components/Dashboard'));

const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

export default function GestionApp() {
  const { hasModuleAccess, canEditModule, hasPermission, PERMISSIONS, MODULES } = usePermissions();
  const { isGlobal, isSuperadmin } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();

  const configs = {
    choferes: choferesConfig,
    productores: productoresConfig,
    productos: productosConfig,
    transportes: transportesConfig,
    provincias: provinciasConfig,
    localidades: localidadesConfig,
    vehiculos: vehiculosConfig,
    pesadas: pesadasConfig,
    empresas: empresasConfig,
  };

  // Determinar el tab inicial según los permisos del usuario
  const getInitialTab = () => {
    if (hasModuleAccess(MODULES.DASHBOARD)) return MODULES.DASHBOARD;
    if (hasModuleAccess(MODULES.PESADA)) return MODULES.PESADA;
    if (hasModuleAccess(MODULES.PESADAS)) return MODULES.PESADAS;
    // Buscar el primer módulo disponible
    const availableModules = [
      MODULES.CHOFERES,
      MODULES.PRODUCTORES,
      MODULES.PRODUCTOS,
      MODULES.TRANSPORTES,
      MODULES.VEHICULOS,
      MODULES.PROVINCIAS,
      MODULES.LOCALIDADES
    ];
    for (const module of availableModules) {
      if (hasModuleAccess(module)) return module;
    }
    return MODULES.DASHBOARD;
  };

  const [activeTab, setActiveTab] = useState(getInitialTab);
  const choferes = useGestionAPI(choferesConfig, hasModuleAccess(MODULES.CHOFERES));
  const productores = useGestionAPI(productoresConfig, hasModuleAccess(MODULES.PRODUCTORES));
  const productos = useGestionAPI(productosConfig, hasModuleAccess(MODULES.PRODUCTOS));
  const transportes = useGestionAPI(transportesConfig, hasModuleAccess(MODULES.TRANSPORTES));
  const provincias = useGestionAPI(provinciasConfig, canEditModule(MODULES.PROVINCIAS));
  // Usuarios globales necesitan las localidades para elegir dónde crear cada catálogo
  const localidades = useGestionAPI(localidadesConfig, canEditModule(MODULES.LOCALIDADES) || isGlobal);
  const empresas = useGestionAPI(empresasConfig, isSuperadmin);
  const [searchTerm, setSearchTerm] = useState('');
  const vehiculos = useVehiculosInfinite(vehiculosConfig, hasModuleAccess(MODULES.VEHICULOS) && activeTab === MODULES.VEHICULOS, activeTab === MODULES.VEHICULOS ? searchTerm : '');

  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [sentidoFiltro, setSentidoFiltro] = useState(null);
  const [fechaFiltro, setFechaFiltro] = useState(null);
  const [mesFiltro, setMesFiltro] = useState(null);
  const [anioFiltro, setAnioFiltro] = useState(null);
  // Usuarios globales: '' = todas las localidades de su alcance
  const [localidadFiltro, setLocalidadFiltro] = useState('');
  // Superadmin: ver solo operaciones con neto negativo (sentido cargado al revés) para invertirlas
  const [soloNegativas, setSoloNegativas] = useState(false);

  // Búsqueda por patente (se consulta al backend con un pequeño retardo mientras se escribe)
  const [patenteFiltro, setPatenteFiltro] = useState('');
  const [patenteBuscada, setPatenteBuscada] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setPatenteBuscada(patenteFiltro.trim()), 400);
    return () => clearTimeout(t);
  }, [patenteFiltro]);
  // Rango de fechas (YYYY-MM-DD, ambos inclusive): reemplaza a los filtros de fecha rápida y período
  const [desdeFiltro, setDesdeFiltro] = useState('');
  const [hastaFiltro, setHastaFiltro] = useState('');
  const rangoActivo = Boolean(desdeFiltro || hastaFiltro);
  const rangoInvertido = Boolean(desdeFiltro && hastaFiltro && desdeFiltro > hastaFiltro);

  const pesadas = usePesadasInfinite(activeTab === MODULES.PESADAS, refreshTrigger, {
    sentido: sentidoFiltro,
    fecha: fechaFiltro,
    mes: mesFiltro,
    anio: anioFiltro,
    localidad: isGlobal ? localidadFiltro : '',
    negativas: soloNegativas,
    patente: patenteBuscada,
    // Con el rango al revés no se filtra hasta que se corrija
    desde: rangoInvertido ? '' : desdeFiltro,
    hasta: rangoInvertido ? '' : hastaFiltro,
  });

  const anioActual = new Date().getFullYear();
  const aniosDisponibles = Array.from({ length: anioActual - 2019 }, (_, i) => anioActual - i);

  const [pesadaDetalle, setPesadaDetalle] = useState(null);
  const [pesadasReporte, setPesadasReporte] = useState(null);
  const [pesadasImpresion, setPesadasImpresion] = useState(null);
  const [contenedorModal, setContenedorModal] = useState(null);
  const [solicitudBorrado, setSolicitudBorrado] = useState(null);

  // Pedidos de borrado de los balanceros: contador en el menú y aviso al entrar
  const puedeBorrarPesadas = hasPermission(PERMISSIONS.PESAJE_DELETE);
  const borradosPendientes = useSolicitudesPendientes(puedeBorrarPesadas);
  const [avisoPendientesMostrado, setAvisoPendientesMostrado] = useState(false);
  useEffect(() => {
    if (avisoPendientesMostrado || borradosPendientes <= 0) return;
    setAvisoPendientesMostrado(true);
    toast.info(`Hay ${borradosPendientes} pedido${borradosPendientes !== 1 ? 's' : ''} de borrado de operaciones para revisar (Administración → Solicitudes de borrado).`, 8000);
  }, [borradosPendientes, avisoPendientesMostrado, toast]);

  // Operaciones con neto negativo (sentido al revés): contador en "Historial de pesadas" y aviso al entrar
  const puedeInvertir = hasPermission(PERMISSIONS.PESAJE_INVERTIR);
  const operacionesNegativas = useOperacionesNegativas(puedeInvertir);
  const [avisoNegativasMostrado, setAvisoNegativasMostrado] = useState(false);
  useEffect(() => {
    if (avisoNegativasMostrado || operacionesNegativas <= 0) return;
    setAvisoNegativasMostrado(true);
    toast.info(`Hay ${operacionesNegativas} operaci${operacionesNegativas !== 1 ? 'ones' : 'ón'} con neto negativo: probablemente se cargó el sentido al revés. Revisalas en Historial de pesadas → "Neto negativo" e invertilas.`, 10000);
  }, [operacionesNegativas, avisoNegativasMostrado, toast]);

  const kgTexto = (v) => `${Number(v).toLocaleString('es-AR', { maximumFractionDigits: 0 })} kg`;
  const handleInvertir = async (item) => {
    const nuevoSentido = item.sentido === 'INGRESO' ? 'SALIDA' : 'INGRESO';
    const ok = await confirm({
      title: `Invertir operación #${item.operacion_id ?? item.id}`,
      message: `Patente ${item.vehiculo_patente}: pasa de ${item.sentido} a ${nuevoSentido}. `
        + `Bruto ${kgTexto(item.tara)} y tara ${kgTexto(item.bruto)} (se intercambian), neto ${kgTexto(Number(item.tara) - Number(item.bruto))}. `
        + 'Los reportes ya generados con esta operación no se modifican.',
      confirmLabel: 'Invertir',
    });
    if (!ok) return;
    try {
      const res = await fetch(`${API_BASE_URL}/api/pesadas/operacion/${item.id}/invertir`, {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'No se pudo invertir la operación');
      setRefreshTrigger(Date.now());
      avisarCambioNegativas();
      toast.success(`Operación #${item.id} invertida: ${data.data.sentido}, neto ${kgTexto(data.data.neto)}`);
    } catch (err) {
      console.error(err);
      toast.error(err.message);
    }
  };

  // Balancero: abre el modal del motivo. Resuelve true cuando el pedido se envió.
  const handleSolicitarBorrado = (operaciones) => new Promise(resolve => {
    setSolicitudBorrado({ operaciones, resolve });
  });

  useEffect(() => { setSearchTerm(''); }, [activeTab]);

  const handleEliminarIndividual = async (id) => {
    const ok = await confirm({
      title: 'Eliminar registro',
      message: activeTab === 'pesadas'
        ? 'Se elimina la operación de pesaje y sus pesadas. Esta acción no se puede deshacer.'
        : `Se elimina este ${currentConfig.singular}. Esta acción no se puede deshacer.`,
      confirmLabel: 'Eliminar',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      const endpoint = activeTab === 'pesadas'
        ? `/api/pesadas/operacion/${id}`
        : `${currentConfig.endpoint}/${id}`;

      const response = await fetch(`${API_BASE_URL}${endpoint}`, { method: 'DELETE', headers: getAuthHeaders(null) });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || 'No se pudo eliminar el registro');
      }

      if (activeTab === 'pesadas') {
        setRefreshTrigger(Date.now());
      } else {
        currentGestion.fetchItems?.();
      }
      toast.success('Registro eliminado');
    } catch (err) {
      console.error(err);
      toast.error(err.message);
    }
  };

  const handleEliminarMultiples = async (ids) => {
    const ok = await confirm({
      title: 'Eliminar operaciones',
      message: `Se eliminan ${ids.length} operaciones de pesaje. Esta acción no se puede deshacer.`,
      confirmLabel: `Eliminar ${ids.length}`,
      tone: 'danger',
    });
    if (!ok) return false;
    try {
      const response = await fetch(`${API_BASE_URL}/api/pesadas/operaciones/delete-masivo`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ ids })
      });

      if (!response.ok) throw new Error('Error eliminando');

      // Refrescar la lista sin recargar la página
      setRefreshTrigger(Date.now());
      toast.success(`${ids.length} operaciones eliminadas`);
      return true;
    } catch (err) {
      console.error(err);
      toast.error('No se pudieron eliminar las operaciones');
      return false;
    }
  };

  const handleSubirPDF = async (e, id) => {
    const input = e.target;
    const file = input.files[0];
    if (!file) return;

    const ok = await confirm({
      title: 'Subir carta de porte',
      message: `Se adjunta "${file.name}" a la operación de pesaje.`,
      confirmLabel: 'Subir PDF',
    });
    if (!ok) {
      input.value = '';
      return;
    }

    try {
      const formData = new FormData();
      formData.append('archivo', file);

      const response = await fetch(`${API_BASE_URL}/api/pesadas/operacion/${id}`, {
        method: 'PUT',
        headers: getAuthHeaders(null),
        body: formData
      });

      if (!response.ok) throw new Error('Error al subir el archivo');

      setRefreshTrigger(Date.now());
      toast.success('Carta de porte adjuntada');
    } catch (err) {
      console.error(err);
      toast.error('No se pudo subir el PDF');
    } finally {
      input.value = '';
    }
  };

  const gestionMap = {
    choferes, productores, productos, transportes,
    provincias, localidades, vehiculos, pesadas, empresas,
  };

  const currentGestion = gestionMap[activeTab];
  const currentConfig = configs[activeTab];

  // Catálogos por localidad: un usuario global ve la columna y elige la localidad al crear
  const TABS_POR_LOCALIDAD = [MODULES.CHOFERES, MODULES.PRODUCTORES, MODULES.PRODUCTOS, MODULES.TRANSPORTES, MODULES.VEHICULOS];
  const muestraLocalidad = isGlobal && TABS_POR_LOCALIDAD.includes(activeTab);
  // Historial de pesadas: un usuario global ve de qué localidad es cada operación
  const columnaLocalidad = muestraLocalidad || (isGlobal && activeTab === MODULES.PESADAS);
  const columnasKeys = columnaLocalidad ? [...currentConfig.columnasKeys, 'localidad_nombre'] : currentConfig?.columnasKeys;
  const columnasLabels = columnaLocalidad ? [...currentConfig.columnasLabels, 'Localidad'] : currentConfig?.columnasLabels;
  const opcionesLocalidad = localidades.items.map(l => ({ value: l.id, label: l.nombre }));
  const camposFormulario = (() => {
    if (!currentConfig?.campos) return currentConfig?.campos;
    if (muestraLocalidad && !currentGestion?.modal?.item) {
      return [...currentConfig.campos, { name: 'localidad_id', label: 'Localidad', type: 'select', options: opcionesLocalidad }];
    }
    if (activeTab === MODULES.LOCALIDADES && isSuperadmin && !currentGestion?.modal?.item) {
      const opcionesEmpresa = empresas.items.map(e => ({ value: e.id, label: e.nombre }));
      return [...currentConfig.campos, { name: 'empresa_id', label: 'Empresa', type: 'select', options: opcionesEmpresa }];
    }
    return currentConfig.campos;
  })();

  const SEARCHABLE_TABS = [MODULES.CHOFERES, MODULES.PRODUCTORES, MODULES.PRODUCTOS, MODULES.TRANSPORTES, MODULES.VEHICULOS];
  // Vehículos se busca en el backend (que ignora espacios y guiones): no se vuelve a filtrar acá
  const CLIENT_FILTER_TABS = SEARCHABLE_TABS.filter(t => t !== MODULES.VEHICULOS);

  const filteredItems = useMemo(() => {
    const items = currentGestion?.items || [];
    if (!searchTerm || !CLIENT_FILTER_TABS.includes(activeTab)) return items;
    const term = searchTerm.toLowerCase();
    return items.filter(item =>
      currentConfig?.columnasKeys?.some(key =>
        String(item[key] ?? '').toLowerCase().includes(term)
      )
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentGestion?.items, searchTerm, currentConfig?.columnasKeys, activeTab]);

  // Secciones visibles según permisos: los módulos especiales por acceso, los maestros solo
  // si el usuario puede editarlos (el balancero crea catálogos desde la pesada, sin pantalla propia)
  const visibles = useMemo(() => {
    const especiales = [MODULES.DASHBOARD, MODULES.PESADA, MODULES.PESADAS, MODULES.REPORTES, MODULES.CONFIGURACION, MODULES.USUARIOS, MODULES.SOLICITUDES_BORRADO];
    const maestros = [MODULES.CHOFERES, MODULES.PRODUCTORES, MODULES.PRODUCTOS, MODULES.TRANSPORTES,
      MODULES.PROVINCIAS, MODULES.LOCALIDADES, MODULES.EMPRESAS, MODULES.VEHICULOS];
    return new Set([
      ...especiales.filter(id => hasModuleAccess(id)),
      ...maestros.filter(id => hasPermission(`${id}:update`)),
    ]);
  }, [hasModuleAccess, hasPermission, MODULES]);

  // Tabs que no usan el layout genérico de tabla
  const tabsEspeciales = [MODULES.PESADA, MODULES.DASHBOARD, MODULES.REPORTES, MODULES.CONFIGURACION, MODULES.USUARIOS, MODULES.SOLICITUDES_BORRADO];
  const esLista = !tabsEspeciales.includes(activeTab) && currentConfig;
  const esPesadas = activeTab === 'pesadas';
  const nav = NAV_ITEMS[activeTab];
  const recurso = esPesadas ? 'pesaje' : activeTab;

  // Pesadas y vehículos se cargan por páginas: el total real viene del backend
  const totalRegistros = (esPesadas || activeTab === MODULES.VEHICULOS) && currentGestion?.total
    ? currentGestion.total
    : currentGestion?.items.length ?? 0;
  const filtrosFechaActivos = Boolean(fechaFiltro || mesFiltro || anioFiltro || sentidoFiltro || (isGlobal && localidadFiltro) || soloNegativas || patenteBuscada || rangoActivo);
  const limpiarRango = () => { setDesdeFiltro(''); setHastaFiltro(''); };

  return (
    <AppShell
      visibles={visibles}
      activo={activeTab}
      onSelect={setActiveTab}
      contadores={{ [MODULES.SOLICITUDES_BORRADO]: borradosPendientes, [MODULES.PESADAS]: operacionesNegativas }}
    >
      {/* Tabs especiales */}
      {activeTab === MODULES.PESADA && (
        <ProtectedRoute permissions={PERMISSIONS.PESAJE_CREATE}>
          <PesadaForm
            transportes={transportes.items}
            choferes={choferes.items}
            productos={productos.items}
            productores={productores.items}
            onPesadaCreated={() => setRefreshTrigger(Date.now())}
          />
        </ProtectedRoute>
      )}

      {activeTab === MODULES.DASHBOARD && (
        <ProtectedRoute permissions={PERMISSIONS.DASHBOARD_VIEW}>
          <Suspense fallback={<LoadingState texto="Cargando dashboard..." />}>
            <Dashboard />
          </Suspense>
        </ProtectedRoute>
      )}

      {activeTab === MODULES.REPORTES && (
        <ProtectedRoute permissions={PERMISSIONS.REPORTES_VIEW}>
          <ReportesHistorial />
        </ProtectedRoute>
      )}

      {activeTab === MODULES.USUARIOS && (
        <ProtectedRoute permissions={PERMISSIONS.USUARIOS_VIEW}>
          <UsuariosAdmin />
        </ProtectedRoute>
      )}

      {activeTab === MODULES.SOLICITUDES_BORRADO && (
        <ProtectedRoute permissions={PERMISSIONS.PESAJE_DELETE}>
          <SolicitudesBorrado />
        </ProtectedRoute>
      )}

      {activeTab === MODULES.CONFIGURACION && (
        <ProtectedRoute permissions={[PERMISSIONS.BACKUP_MANAGE, PERMISSIONS.DISPOSITIVOS_MANAGE]}>
          <Configuracion />
        </ProtectedRoute>
      )}

      {/* Listados con tabla genérica */}
      {esLista && (
        <ProtectedRoute permissions={`${recurso}:view`}>
          <PageHeader
            title={nav?.label ?? currentConfig.plural}
            description={nav?.description}
            meta={!currentGestion.loading && (
              <Badge tone="neutral">
                {totalRegistros.toLocaleString('es-AR')} {totalRegistros === 1 ? currentConfig.singular : currentConfig.plural}
                {esPesadas && filtrosFechaActivos ? ' con los filtros' : ''}
              </Badge>
            )}
            actions={!esPesadas && (
              <Guard permissions={`${recurso}:create`}>
                <Button variant="primary" icon={Plus} onClick={() => currentGestion.abrirModal()} disabled={currentGestion.loading}>
                  Agregar {currentConfig.singular}
                </Button>
              </Guard>
            )}
          />

          {currentGestion?.error && <Alert tone="danger" className="mb-4">{currentGestion.error}</Alert>}
          {currentGestion?.success && <Alert tone="success" className="mb-4">{currentGestion.success}</Alert>}

          <Card className="overflow-hidden">
            {SEARCHABLE_TABS.includes(activeTab) && (
              <div className="flex flex-wrap items-center gap-3 px-4 py-3 border-b border-line">
                <div className="relative flex-1 min-w-[200px]">
                  <Search size={16} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-subtle" />
                  <input
                    type="search"
                    value={searchTerm}
                    onChange={e => setSearchTerm(e.target.value)}
                    placeholder={`Buscar ${currentConfig?.plural?.toLowerCase() ?? ''}...`}
                    aria-label={`Buscar ${currentConfig?.plural?.toLowerCase() ?? ''}`}
                    className={cx(controlClass, 'pl-9 pr-9')}
                  />
                  {searchTerm && (
                    <button
                      type="button"
                      onClick={() => setSearchTerm('')}
                      aria-label="Limpiar búsqueda"
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-fg-subtle hover:text-fg"
                    >
                      <X size={16} />
                    </button>
                  )}
                </div>
                {activeTab === MODULES.VEHICULOS && currentGestion.hasMore && (
                  <Button size="md" icon={ChevronsDown} onClick={() => currentGestion.loadAll?.()} disabled={currentGestion.loading}>
                    Cargar todos
                  </Button>
                )}
              </div>
            )}

            {esPesadas && (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-3 px-4 py-3 border-b border-line">
                <div className="relative w-full sm:w-56">
                  <Search size={16} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-subtle" />
                  <input
                    type="search"
                    value={patenteFiltro}
                    onChange={e => setPatenteFiltro(e.target.value.toUpperCase())}
                    placeholder="Buscar patente o tolva..."
                    aria-label="Buscar por patente"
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
                {isGlobal && localidades.items.length > 0 && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-fg-subtle">Localidad</span>
                    <select
                      value={localidadFiltro}
                      onChange={e => setLocalidadFiltro(e.target.value)}
                      aria-label="Localidad"
                      className={cx(controlClass, 'h-8 w-auto text-xs', localidadFiltro && 'border-brand-solid')}
                    >
                      <option value="">Todas las localidades</option>
                      {localidades.items.map(l => <option key={l.id} value={l.id}>{l.nombre}</option>)}
                    </select>
                  </div>
                )}
                <Segmented
                  label="Sentido"
                  value={sentidoFiltro}
                  onChange={setSentidoFiltro}
                  options={[
                    { value: null, label: 'Todos' },
                    { value: 'INGRESO', label: '↓ Ingreso', activeClass: 'text-ingreso' },
                    { value: 'SALIDA', label: '↑ Salida', activeClass: 'text-salida' },
                  ]}
                />
                <Segmented
                  label="Fecha"
                  value={rangoActivo || anioFiltro ? '__especifico' : fechaFiltro}
                  onChange={(v) => { setFechaFiltro(v); setMesFiltro(null); setAnioFiltro(null); limpiarRango(); }}
                  options={[
                    { value: null, label: 'Todas' },
                    { value: 'hoy', label: 'Hoy' },
                    { value: 'mes', label: 'Este mes' },
                    { value: 'anio', label: 'Este año' },
                  ]}
                />
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-fg-subtle">Período</span>
                  <select
                    value={mesFiltro ?? ''}
                    onChange={e => { setMesFiltro(e.target.value ? parseInt(e.target.value) : null); setFechaFiltro(null); limpiarRango(); }}
                    aria-label="Mes"
                    className={cx(controlClass, 'h-8 w-auto text-xs', mesFiltro && 'border-brand-solid')}
                  >
                    <option value="">Mes</option>
                    {MESES.map((m, i) => <option key={i + 1} value={i + 1}>{m}</option>)}
                  </select>
                  <select
                    value={anioFiltro ?? ''}
                    onChange={e => { setAnioFiltro(e.target.value ? parseInt(e.target.value) : null); setFechaFiltro(null); limpiarRango(); }}
                    aria-label="Año"
                    className={cx(controlClass, 'h-8 w-auto text-xs', anioFiltro && 'border-brand-solid')}
                  >
                    <option value="">Año</option>
                    {aniosDisponibles.map(a => <option key={a} value={a}>{a}</option>)}
                  </select>
                  {(mesFiltro || anioFiltro) && (
                    <Button size="sm" variant="ghost" icon={X} onClick={() => { setMesFiltro(null); setAnioFiltro(null); }}>
                      Quitar
                    </Button>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-fg-subtle">Desde</span>
                  <input
                    type="date"
                    value={desdeFiltro}
                    max={hastaFiltro || undefined}
                    onChange={e => { setDesdeFiltro(e.target.value); setFechaFiltro(null); setMesFiltro(null); setAnioFiltro(null); }}
                    aria-label="Fecha desde"
                    className={cx(controlClass, 'h-8 w-auto text-xs', desdeFiltro && 'border-brand-solid')}
                  />
                  <span className="text-xs font-medium text-fg-subtle">Hasta</span>
                  <input
                    type="date"
                    value={hastaFiltro}
                    min={desdeFiltro || undefined}
                    onChange={e => { setHastaFiltro(e.target.value); setFechaFiltro(null); setMesFiltro(null); setAnioFiltro(null); }}
                    aria-label="Fecha hasta"
                    className={cx(controlClass, 'h-8 w-auto text-xs', hastaFiltro && 'border-brand-solid')}
                  />
                  {rangoActivo && (
                    <Button size="sm" variant="ghost" icon={X} onClick={limpiarRango}>
                      Quitar
                    </Button>
                  )}
                </div>
                {puedeInvertir && (soloNegativas || operacionesNegativas > 0) && (
                  <Button
                    size="sm"
                    variant={soloNegativas ? 'danger-soft' : 'secondary'}
                    icon={AlertTriangle}
                    onClick={() => setSoloNegativas(v => !v)}
                    aria-pressed={soloNegativas}
                    title="Operaciones con neto negativo: probablemente el sentido se cargó al revés"
                  >
                    Neto negativo ({operacionesNegativas})
                  </Button>
                )}
                {mesFiltro && !anioFiltro && (
                  <p className="w-full text-xs text-fg-subtle">Elegí también el año para filtrar por mes.</p>
                )}
                {rangoInvertido && (
                  <p className="w-full text-xs text-danger">La fecha "desde" es posterior a "hasta": corregí el rango para filtrar.</p>
                )}
              </div>
            )}

            {currentGestion.loading ? (
              <LoadingState texto={`Cargando ${currentConfig.plural}...`} />
            ) : filteredItems.length > 0 ? (
              <TablaItems
                items={filteredItems}
                tipo={activeTab}
                columnasKeys={columnasKeys}
                columnasLabels={columnasLabels}
                onEditar={currentGestion.abrirModal}
                onEliminar={handleEliminarIndividual}
                onToggleEstado={currentGestion.toggleEstado}
                onSubirPDF={handleSubirPDF}
                onEliminarMultiples={handleEliminarMultiples}
                onSolicitarBorrado={handleSolicitarBorrado}
                onGenerarReporte={setPesadasReporte}
                onImprimirSeleccion={setPesadasImpresion}
                onVerDetalles={setPesadaDetalle}
                onContenedor={setContenedorModal}
                onInvertir={handleInvertir}
                soloLectura={esPesadas}
                hasMore={currentGestion.hasMore}
                loadMore={currentGestion.loadMore}
                loadingMore={currentGestion.loadingMore}
              />
            ) : searchTerm ? (
              <EmptyState
                icon={SearchX}
                title={`Sin resultados para "${searchTerm}"`}
                description="Probá con otra patente, nombre o código."
                action={<Button size="sm" onClick={() => setSearchTerm('')}>Limpiar búsqueda</Button>}
              />
            ) : (
              <EmptyState
                icon={Inbox}
                title={esPesadas && filtrosFechaActivos ? 'No hay pesadas con estos filtros' : `Todavía no hay ${currentConfig.plural}`}
                description={esPesadas
                  ? (filtrosFechaActivos ? 'Cambiá la localidad, el sentido o el período para ver otras operaciones.' : 'Las operaciones aparecen acá al registrar una pesada.')
                  : `Los ${currentConfig.plural} que cargues se listan acá.`}
              />
            )}
          </Card>
        </ProtectedRoute>
      )}

      {/* Modal formulario */}
      {esLista && !esPesadas && currentGestion && (
        <ModalForm
          abierto={currentGestion.modal.abierto}
          titulo={
            currentGestion.modal.item
              ? `Editar ${currentConfig.singular}`
              : `Nuevo ${currentConfig.singular}`
          }
          formData={currentGestion.formData}
          onFormChange={currentGestion.handleFormChange}
          onGuardar={currentGestion.guardarItem}
          onCancelar={currentGestion.cerrarModal}
          campos={camposFormulario}
          loading={currentGestion.loading}
          error={currentGestion.error}
        />
      )}

      {/* Reporte de múltiples pesadas — se guarda automáticamente */}
      {pesadasReporte && (
        <ReportePesadas
          pesadas={pesadasReporte}
          onClose={() => setPesadasReporte(null)}
        />
      )}

      {/* Impresión de pesadas sin guardar reporte (logística) */}
      {pesadasImpresion && (
        <ImpresionPesadas
          pesadas={pesadasImpresion}
          onClose={() => setPesadasImpresion(null)}
        />
      )}

      {/* Detalle de pesada individual */}
      {pesadaDetalle && (
        <DetallePesadaModal
          abierto={!!pesadaDetalle}
          item={pesadaDetalle}
          onClose={() => setPesadaDetalle(null)}
        />
      )}

      {/* Modal datos de contenedor */}
      {contenedorModal && (
        <ContenedorModal
          abierto={!!contenedorModal}
          item={contenedorModal}
          onClose={() => setContenedorModal(null)}
          onSaved={() => setRefreshTrigger(Date.now())}
        />
      )}

      {/* Balancero: pedido de borrado con motivo */}
      {solicitudBorrado && (
        <SolicitarBorradoModal
          operaciones={solicitudBorrado.operaciones}
          onClose={() => { solicitudBorrado.resolve(false); setSolicitudBorrado(null); }}
          onEnviada={(data) => {
            solicitudBorrado.resolve(true);
            setSolicitudBorrado(null);
            setRefreshTrigger(Date.now());
            toast.success(`Pedido enviado (${data.operaciones} ${data.operaciones !== 1 ? 'operaciones' : 'operación'}). Quedan ocultas hasta que el administrador decida.`);
          }}
        />
      )}
    </AppShell>
  );
}

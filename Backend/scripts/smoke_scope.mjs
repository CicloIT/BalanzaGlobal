// Smoke test de roles, alcance por localidad y WebSocket por balanza.
// Uso: node scripts/smoke_scope.mjs [baseUrl]   (default http://localhost:3000)
// Requiere migration_empresa_scope.sql, migration_roles_simplificados.sql y los usuarios de
// seed_usuarios.sql (superadmin, logistica, balancero_elmirador, balancero_quines; clave 123456).
// Lo que crea (vehículos y un chofer de prueba) lo da de baja al final (DELETE de la API es baja lógica).
import WebSocket from 'ws';

const BASE = process.argv[2] || 'http://localhost:3000';
let fallos = 0;

const check = (cond, msg) => {
  console.log(`${cond ? '✅' : '❌'} ${msg}`);
  if (!cond) fallos++;
};

const login = async (username, password = '123456') => {
  const r = await fetch(`${BASE}/api/usuarios/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const d = await r.json();
  if (!d.success) return null;
  // La sesión viene en la cookie httpOnly: se guarda para mandarla en cada request
  const cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  return { ...d.user, cookie };
};

const api = async (user, method, path, body) => {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

// Abre el WS, junta mensajes durante `ms` y cierra
const wsMensajes = (user, dispositivoId, ms = 2500) => new Promise((resolve) => {
  const wsBase = BASE.replace(/^http/, 'ws');
  const qs = dispositivoId ? `?dispositivoId=${dispositivoId}` : '';
  const ws = new WebSocket(`${wsBase}/ws${qs}`, { headers: user?.cookie ? { Cookie: user.cookie } : {} });
  const msgs = [];
  ws.on('message', (m) => msgs.push(JSON.parse(m)));
  ws.on('close', (code) => msgs.push({ type: 'CLOSE', code }));
  setTimeout(() => { ws.close(); resolve(msgs); }, ms);
});

const main = async () => {
  const bal1 = await login('balancero_elmirador');
  const bal2 = await login('balancero_quines');
  const logistica = await login('logistica');
  const superadmin = await login('superadmin');
  if (!bal1 || !bal2 || !logistica || !superadmin) throw new Error('Faltan usuarios del seed (ver encabezado)');
  check(!superadmin.empresa_id && !superadmin.localidad_id, 'superadmin es de plataforma (sin empresa ni localidad)');
  check(logistica.empresa_id && !logistica.localidad_id, 'logística es global de su empresa');

  // ── Roles eliminados: no entran ──
  for (const u of ['admin', 'admin_elmirador', 'gerente_elmirador']) {
    check(!(await login(u)), `${u} (rol eliminado) no puede iniciar sesión`);
  }

  // ── Catálogos por localidad (el balancero crea; edita solo vehículos y choferes; no desactiva ni borra) ──
  const patente = `TST${Date.now() % 100000}`;
  const v1 = await api(bal1, 'POST', '/api/vehiculos', { patente, tipo_vehiculo: 'CHASIS' });
  const v2 = await api(bal2, 'POST', '/api/vehiculos', { patente, tipo_vehiculo: 'CHASIS' });
  check(v1.status === 201 && v2.status === 201, 'misma patente creada en 2 localidades');
  check(v1.data.data?.localidad_id === bal1.localidad_id, 'vehículo estampado con la localidad del balancero');

  const lista1 = await api(bal1, 'GET', `/api/vehiculos?search=${patente}`);
  check(lista1.data.data?.length === 1 && lista1.data.data[0].id === v1.data.data.id, 'balancero L1 solo ve su vehículo');
  const editado = await api(bal1, 'PUT', `/api/vehiculos/${v1.data.data.id}`, { tipo_vehiculo: 'BATEA', activo: false });
  check(editado.status === 200 && editado.data.data.tipo_vehiculo === 'BATEA', 'balancero completa los datos de un vehículo');
  check(editado.data.data?.activo === true, 'balancero no desactiva un vehículo');
  check((await api(bal1, 'PUT', `/api/vehiculos/${v2.data.data.id}`, { observaciones: 'x' })).status === 404, 'balancero no edita vehículos de otra localidad');
  check((await api(bal1, 'PUT', '/api/productos/1', { nombre: 'x' })).status === 403, 'balancero no edita productos');
  check((await api(bal1, 'PUT', '/api/localidades/1', { membrete: 'x' })).status === 403, 'balancero no edita localidades');
  check((await api(bal1, 'DELETE', `/api/vehiculos/${v1.data.data.id}`)).status === 403, 'balancero no borra catálogos');

  const globalSinLoc = await api(superadmin, 'POST', '/api/choferes', { apellido_nombre: `Chofer ${patente}` });
  check(globalSinLoc.status === 400, 'superadmin debe indicar localidad_id al crear catálogo');
  const globalConLoc = await api(superadmin, 'POST', '/api/choferes', { apellido_nombre: `Chofer ${patente}`, localidad_id: 2 });
  check(globalConLoc.status === 201 && globalConLoc.data.data.localidad_id === 2, 'superadmin crea chofer en la localidad elegida');

  const listaSuper = await api(superadmin, 'GET', `/api/vehiculos?search=${patente}`);
  check(listaSuper.data.data?.length === 2, 'superadmin ve ambas localidades');
  const listaSuperL2 = await api(superadmin, 'GET', `/api/vehiculos?search=${patente}&localidad_id=2`);
  check(listaSuperL2.data.data?.length === 1, 'superadmin puede acotar con ?localidad_id=');

  // ── Logística: dashboard + historial de pesadas (solo lectura) ──
  check((await api(logistica, 'GET', '/api/metricas/dashboard')).status === 200, 'logística ve el dashboard (todas las localidades)');
  check((await api(logistica, 'GET', '/api/metricas/dashboard?localidad_id=2')).status === 200, 'logística filtra el dashboard por localidad');
  for (const path of ['/api/vehiculos', '/api/usuarios', '/api/backup/list']) {
    check((await api(logistica, 'GET', path)).status === 403, `logística no accede a ${path}`);
  }
  // Con pesaje:view lista las balanzas (estado/peso, como En vivo), pero sin datos de conexión
  const balLog = await api(logistica, 'GET', '/api/config/balanzas');
  check(balLog.status === 200 && balLog.data.data.every(b => !('ip' in b) && !('puerto' in b) && !('token' in b)), 'logística ve estado de balanzas sin ip/puerto/token');
  check((await api(logistica, 'GET', '/api/config')).status === 403, 'logística no ve la configuración de dispositivos');
  const histLog = await api(logistica, 'GET', '/api/pesadas/agrupadas?limit=100');
  check(histLog.status === 200, 'logística ve el historial de pesadas');
  const histLogL2 = await api(logistica, 'GET', '/api/pesadas/agrupadas?limit=100&localidad_id=2');
  check(histLogL2.status === 200 && histLogL2.data.data.every(o => o.localidad_id === 2), 'logística filtra el historial por localidad');
  const histBalOtra = await api(bal1, 'GET', `/api/pesadas/agrupadas?limit=100&localidad_id=${bal2.localidad_id}`);
  check(histBalOtra.status === 200 && histBalOtra.data.data.every(o => o.localidad_id === bal1.localidad_id), 'balancero no puede ver otra localidad con ?localidad_id=');
  check((await api(logistica, 'GET', '/api/reportes')).status === 200, 'logística ve los reportes de su empresa');
  check((await api(logistica, 'POST', '/api/reportes', { pesadas: [] })).status === 403, 'logística no genera reportes');
  check((await api(logistica, 'POST', '/api/reportes/delete-masivo', { ids: [0] })).status === 403, 'logística no borra reportes');
  check((await api(logistica, 'POST', '/api/pesadas', {})).status === 403, 'logística no registra pesadas');

  // ── Usuarios: solo superadmin ──
  check((await api(bal1, 'GET', '/api/usuarios')).status === 403, 'balancero no gestiona usuarios');
  const usuariosSuper = await api(superadmin, 'GET', '/api/usuarios');
  check(usuariosSuper.data.data?.some(u => u.rol === 'superadmin'), 'superadmin ve usuarios de plataforma');
  const rolViejo = await api(superadmin, 'POST', '/api/usuarios', { username: `g_${patente}`, password: 'clave123', rol: 'gerente', localidad_id: 1 });
  check(rolViejo.status === 400, 'no se pueden crear usuarios con roles eliminados');

  // ── Balanzas / WebSocket ──
  const balanzas1 = await api(bal1, 'GET', '/api/config/balanzas');
  const balanzas2 = await api(bal2, 'GET', '/api/config/balanzas');
  const balanzasSuper = await api(superadmin, 'GET', '/api/config/balanzas');
  check(balanzas1.data.data?.length === 1 && balanzas2.data.data?.length === 1, 'cada localidad ve una sola balanza');
  check(balanzasSuper.data.data?.length >= 2, 'superadmin ve todas las balanzas');

  const [m1, m2, mSuper2, mIntruso] = await Promise.all([
    wsMensajes(bal1),
    wsMensajes(bal2),
    wsMensajes(superadmin, balanzas2.data.data[0].id),
    wsMensajes(bal1, balanzas2.data.data[0].id),   // pide balanza ajena → recibe la suya
  ]);
  const disp = (msgs) => new Set(msgs.filter(m => m.dispositivo_id).map(m => m.dispositivo_id));
  const pesos = (msgs) => msgs.filter(m => m.type === 'WEIGHT').map(m => m.weight);
  console.log('   pesos L1:', pesos(m1).join(','), '| pesos L2:', pesos(m2).join(','));
  check([...disp(m1)].every(d => d === balanzas1.data.data[0].id), 'WS L1 solo recibe su balanza');
  check([...disp(m2)].every(d => d === balanzas2.data.data[0].id), 'WS L2 solo recibe su balanza');
  check([...disp(mSuper2)].every(d => d === balanzas2.data.data[0].id), 'superadmin suscripto a balanza L2');
  check([...disp(mIntruso)].every(d => d === balanzas1.data.data[0].id), 'usuario local no puede suscribirse a balanza ajena');
  const anon = await wsMensajes({ id: 999999 });
  check(anon.some(m => m.type === 'CLOSE' && m.code === 4401), 'WS sin usuario válido se rechaza (4401)');

  // ── Pesada ──
  const pesada = await api(bal1, 'POST', '/api/pesadas', {
    vehiculo_patente: patente, sentido: 'INGRESO', peso: 1000, dispositivo_id: balanzas2.data.data[0].id,
  });
  check(pesada.status === 403, 'balancero L1 no puede pesar con balanza de L2');
  const pesadaOk = await api(bal1, 'POST', '/api/pesadas', {
    vehiculo_patente: patente, sentido: 'INGRESO', peso: 1000, dispositivo_id: balanzas1.data.data[0].id,
    chofer_id: globalConLoc.data.data.id,
  });
  check(pesadaOk.status === 400, 'pesada rechaza chofer de otra localidad');
  check((await api(bal1, 'PUT', '/api/pesadas/1', { peso: 1 })).status === 403, 'balancero no corrige el peso de una pesada registrada');

  // ── Sesión y contraseñas ──
  const falso = await fetch(`${BASE}/api/choferes`, { headers: { 'x-user-id': String(superadmin.id) } });
  check(falso.status === 401, 'header x-user-id ya no autentica (401)');
  const cookieTrucha = await fetch(`${BASE}/api/choferes`, { headers: { Cookie: 'balanza_sesion=eyJ1aWQiOjF9.firma' } });
  check(cookieTrucha.status === 401, 'cookie de sesión con firma inválida → 401');
  check(!(await login('superadmin', 'incorrecta')), 'login con contraseña incorrecta se rechaza');
  const me = await api(superadmin, 'GET', '/api/usuarios/me');
  check(me.status === 200 && me.data.user?.id === superadmin.id && !('password_hash' in me.data.user), '/me devuelve la sesión sin password');
  check((await fetch(`${BASE}/documentos/no-existe.pdf`)).status === 401, '/documentos sin sesión → 401');
  check((await fetch(`${BASE}/capturas/x.jpg`)).status === 401, '/capturas sin sesión → 401');

  // ── Respaldos: solo superadmin ──
  check((await api(bal1, 'GET', '/api/backup/list')).status === 403, 'balancero no accede a respaldos');
  check((await api(superadmin, 'GET', '/api/backup/list')).status === 200, 'superadmin lista respaldos');

  // ── Reportes: el balancero ve y reimprime los de su localidad, no borra ──
  const pesadaRep = { bruto: 1000, tara: 400, neto: 600, vehiculo_patente: patente };
  const rep1 = await api(bal1, 'POST', '/api/reportes', { pesadas: [pesadaRep], observaciones: `smoke ${patente}` });
  const rep2 = await api(bal2, 'POST', '/api/reportes', { pesadas: [pesadaRep], observaciones: `smoke ${patente}` });
  check(rep1.status === 201 && rep2.status === 201, 'balancero genera reporte');
  const reps1 = await api(bal1, 'GET', '/api/reportes');
  check(reps1.status === 200 && reps1.data.data?.some(r => r.id === rep1.data.data?.id), 'balancero lista sus reportes');
  check(!reps1.data.data?.some(r => r.id === rep2.data.data?.id), 'balancero no ve reportes de otra localidad');
  check((await api(bal1, 'GET', `/api/reportes/${rep1.data.data?.id}`)).status === 200, 'balancero abre su reporte para reimprimir');
  check((await api(bal1, 'GET', `/api/reportes/${rep2.data.data?.id}`)).status === 404, 'balancero no abre reporte de otra localidad');
  check((await api(bal1, 'POST', '/api/reportes/delete-masivo', { ids: [rep1.data.data?.id] })).status === 403, 'balancero no borra reportes');
  const repIds = [rep1.data.data?.id, rep2.data.data?.id].filter(Boolean);
  if (repIds.length) await api(superadmin, 'POST', '/api/reportes/delete-masivo', { ids: repIds });

  // ── Pedido de borrado: el balancero pide, las operaciones se le ocultan, el superadmin decide ──
  {
    const cat = async (path, body) => (await api(bal1, 'POST', path, body)).data.data?.id;
    const refs = {
      chofer_id: await cat('/api/choferes', { apellido_nombre: `Chofer borrado ${patente}` }),
      productor_id: await cat('/api/productores', { nombre: `Productor ${patente}` }),
      transporte_id: await cat('/api/transportes', { nombre: `Transporte ${patente}` }),
      producto_id: await cat('/api/productos', { codigo: `BR${patente}`, nombre: `Prod borrado ${patente}` }),
    };
    const pesar = (peso, sentido) => api(bal1, 'POST', '/api/pesadas', {
      vehiculo_patente: patente, sentido, peso, es_manual: true, dispositivo_id: balanzas1.data.data[0].id, ...refs,
    });
    const p1 = await pesar(1000, 'INGRESO');
    check(p1.status === 201, 'balancero registra bruto (manual) para probar el borrado');
    const opId = p1.data.data?.operacion_id;
    const solicitar = (user, body) => api(user, 'POST', '/api/pesadas/operaciones/solicitar-borrado', body);
    check((await solicitar(bal1, { ids: [opId], motivo: 'prueba' })).status === 409, 'no se pide borrar una operación en proceso');
    const p2 = await pesar(400, 'INGRESO');
    check(p2.status === 201 && p2.data.data?.operacion_id === opId, 'tara cierra la operación');

    const ve = async (user, id = opId) => (await api(user, 'GET', '/api/pesadas/agrupadas?limit=100')).data.data?.find(o => o.id === id);
    check((await api(bal1, 'POST', '/api/pesadas/operaciones/delete-masivo', { ids: [opId] })).status === 403, 'balancero sigue sin poder borrar directo');
    check((await solicitar(bal1, { ids: [opId], motivo: '   ' })).status === 400, 'pedido de borrado sin motivo → 400');
    check((await solicitar(bal2, { ids: [opId], motivo: 'ajena' })).status === 404, 'balancero no pide borrar operaciones de otra localidad');
    check((await solicitar(logistica, { ids: [opId], motivo: 'x' })).status === 403, 'logística no pide borrados');

    const s1 = await solicitar(bal1, { ids: [opId], motivo: 'Pesada duplicada' });
    check(s1.status === 201 && s1.data.solicitudes?.length === 1, 'balancero pide el borrado con motivo');
    const sol1 = s1.data.solicitudes?.[0];
    check(!(await ve(bal1)), 'la operación se le oculta al balancero');
    check((await api(bal1, 'PUT', `/api/pesadas/operacion/${opId}/contenedor`, { nro_contenedor: 'X' })).status === 404, 'balancero no modifica una operación oculta');
    check((await solicitar(bal1, { ids: [opId], motivo: 'otra vez' })).status === 409, 'no se repite el pedido sobre una operación ya pedida');
    const opSuper = await ve(superadmin);
    check(opSuper?.borrado_pendiente === true, 'superadmin la sigue viendo, marcada como borrado pendiente');
    check((await ve(logistica))?.borrado_pendiente === true, 'logística también la ve, marcada como borrado pendiente');
    check((await solicitar(superadmin, { ids: [opId], motivo: 'x' })).status === 409, 'no se duplica un pedido pendiente');
    check((await api(bal1, 'GET', '/api/solicitudes-borrado')).status === 403, 'balancero no ve la bandeja de pedidos');
    check((await api(bal1, 'POST', `/api/solicitudes-borrado/${sol1}/aprobar`)).status === 403, 'balancero no aprueba pedidos');
    check((await api(superadmin, 'GET', '/api/solicitudes-borrado/pendientes/count')).data.count >= 1, 'superadmin ve el contador de pendientes');
    const bandeja = await api(superadmin, 'GET', '/api/solicitudes-borrado');
    const enBandeja = bandeja.data.data?.find(s => s.id === sol1);
    check(enBandeja?.motivo === 'Pesada duplicada' && Number(enBandeja?.operaciones?.[0]?.bruto) === 1000, 'la bandeja trae motivo y datos de la operación');

    const rech = await api(superadmin, 'POST', `/api/solicitudes-borrado/${sol1}/rechazar`, { comentario: 'No es duplicada' });
    check(rech.status === 200, 'superadmin rechaza el pedido');
    check(Boolean(await ve(bal1)), 'al rechazar, la operación vuelve a verse para el balancero');
    check((await api(superadmin, 'POST', `/api/solicitudes-borrado/${sol1}/aprobar`)).status === 409, 'un pedido ya resuelto no se puede aprobar');

    const s2 = await solicitar(bal1, { ids: [opId], motivo: 'Ahora sí, duplicada' });
    const sol2 = s2.data.solicitudes?.[0];
    check(s2.status === 201, 'se puede volver a pedir después de un rechazo');
    check((await api(superadmin, 'POST', `/api/solicitudes-borrado/${sol2}/aprobar`)).status === 200, 'superadmin aprueba el pedido');
    check(!(await ve(superadmin)), 'al aprobar, la operación se borra');
    const aprobadas = await api(superadmin, 'GET', '/api/solicitudes-borrado?estado=aprobada');
    const reg = aprobadas.data.data?.find(s => s.id === sol2);
    check(reg?.resuelto_por === superadmin.id && reg?.operaciones?.[0]?.vehiculo_patente === patente, 'queda registro de lo borrado (quién pidió, quién aprobó, datos)');

    // ── Invertir: el balancero eligió SALIDA pero el camión entró cargado → neto negativo ──
    const q1 = await pesar(1000, 'SALIDA');
    const q2 = await pesar(400, 'SALIDA');
    const invId = q1.data.data?.operacion_id;
    check(q2.status === 201 && q2.data.data?.operacion_id === invId, 'operación con sentido al revés registrada');
    const opNeg = await ve(superadmin, invId);
    check(Number(opNeg?.neto) === -600 && opNeg?.sentido === 'SALIDA', 'sentido al revés → neto negativo (-600)');
    check((await api(superadmin, 'GET', '/api/pesadas/negativas/count')).data.count >= 1, 'superadmin ve el contador de netos negativos');
    const negList = await api(superadmin, 'GET', '/api/pesadas/agrupadas?limit=100&negativas=1');
    check(negList.data.data?.some(o => o.id === invId) && negList.data.data.every(o => Number(o.neto) < 0), 'filtro negativas=1 trae solo netos negativos');
    const invertir = (user) => api(user, 'POST', `/api/pesadas/operacion/${invId}/invertir`);
    check((await api(bal1, 'GET', '/api/pesadas/negativas/count')).status === 403, 'balancero no ve el contador de negativas');
    check((await invertir(bal1)).status === 403, 'balancero no invierte operaciones');
    check((await invertir(logistica)).status === 403, 'logística no invierte operaciones');
    const inv = await invertir(superadmin);
    check(inv.status === 200 && inv.data.data?.sentido === 'INGRESO' && inv.data.data?.neto === 600, 'superadmin invierte: INGRESO, neto 600');
    const opInv = await ve(superadmin, invId);
    check(Number(opInv?.bruto) === 1000 && Number(opInv?.tara) === 400 && Number(opInv?.neto) === 600 && opInv?.sentido === 'INGRESO', 'queda bruto 1000, tara 400, neto 600');
    check((await invertir(superadmin)).status === 409, 'una operación con neto positivo no se invierte');
    await api(superadmin, 'POST', '/api/pesadas/operaciones/delete-masivo', { ids: [invId] });

    // ── Formato de los datos y tolvas ──
    check((await api(superadmin, 'GET', `/api/choferes/${refs.chofer_id}`)).data.data?.apellido_nombre === `Chofer Borrado ${patente[0]}${patente.slice(1).toLowerCase()}`, 'el nombre del chofer se guarda con iniciales en mayúscula');
    const conGuion = `${patente.slice(0, 3).toLowerCase()} ${patente.slice(3, 5)}-${patente.slice(5)}`;
    const n1 = await pesar(1000, 'INGRESO');
    const n2 = await api(bal1, 'POST', '/api/pesadas', {
      vehiculo_patente: conGuion, sentido: 'INGRESO', peso: 400, es_manual: true, dispositivo_id: balanzas1.data.data[0].id, ...refs,
    });
    check(n2.status === 201 && n2.data.data?.operacion_id === n1.data.data?.operacion_id, `"${conGuion}" completa la operación de ${patente}`);
    const busq = await api(bal1, 'GET', `/api/pesadas/agrupadas?patente=${encodeURIComponent(conGuion)}`);
    check(busq.data.data?.some(o => o.id === n1.data.data?.operacion_id), 'el historial encuentra la patente en minúscula y con guion');

    const tolva = `TOLVA ${patente}`;
    check((await api(bal1, 'POST', '/api/vehiculos', { patente: tolva, tipo_vehiculo: 'OTRO' })).status === 400, 'no se da de alta una tolva como si fuera patente');
    const vt = await api(bal1, 'POST', '/api/vehiculos', { patente: ` ${tolva.toLowerCase()} `, tipo_vehiculo: 'TOLVA' });
    check(vt.status === 201 && vt.data.data?.patente === tolva, 'tolva creada con el nombre en mayúsculas');
    const { productor_id, producto_id } = refs;
    const pesarTolva = (peso, extra) => api(bal1, 'POST', '/api/pesadas', {
      vehiculo_patente: tolva, es_tolva: true, sentido: 'INGRESO', peso, es_manual: true, dispositivo_id: balanzas1.data.data[0].id, productor_id, producto_id, ...extra,
    });
    check((await pesarTolva(1000, { es_tolva: false, ...refs })).status === 400, 'una tolva no se pesa como camión');
    check((await pesarTolva(1000, { con_acoplado: true, acoplado_patente: patente })).status === 400, 'tolva con acoplado → 400');
    check((await pesarTolva(1000, { producto_id: null })).status === 400, 'tolva sin producto → 400');
    const sinChofer = await api(bal1, 'POST', '/api/pesadas', {
      vehiculo_patente: patente, sentido: 'INGRESO', peso: 1000, es_manual: true, dispositivo_id: balanzas1.data.data[0].id, productor_id, producto_id,
    });
    check(sinChofer.status === 400, 'camión sin chofer → 400');
    const t1 = await pesarTolva(1000);
    check(t1.status === 201, 'tolva sin chofer ni transporte se registra');
    const activa = await api(bal1, 'GET', `/api/pesadas/activa/${encodeURIComponent(tolva.toLowerCase())}?tolva=1`);
    check(activa.data.data?.operacion_id === t1.data.data?.operacion_id, 'la tolva abierta se encuentra por nombre');
    const t2 = await pesarTolva(400);
    const opTolva = await ve(superadmin, t1.data.data?.operacion_id);
    check(t2.data.data?.operacion_id === t1.data.data?.operacion_id && Number(opTolva?.neto) === 600 && opTolva?.tipo_vehiculo === 'TOLVA', 'la segunda pesada cierra la tolva (neto 600)');
    await api(superadmin, 'POST', '/api/pesadas/operaciones/delete-masivo', { ids: [n1, t1].map(r => r.data.data?.operacion_id).filter(Boolean) });
    if (vt.data.data?.id) await api(superadmin, 'DELETE', `/api/vehiculos/${vt.data.data.id}`);

    for (const [path, id] of [['/api/choferes', refs.chofer_id], ['/api/productores', refs.productor_id], ['/api/transportes', refs.transporte_id], ['/api/productos', refs.producto_id]]) {
      if (id) await api(superadmin, 'DELETE', `${path}/${id}`);
    }
  }

  // ── Catálogos: duplicados con mensaje claro y baja que no bloquea volver a cargar ──
  const codigo = `ZZ${patente}`;
  const prod1 = await api(bal1, 'POST', '/api/productos', { codigo, nombre: `Producto ${patente}` });
  check(prod1.status === 201, 'balancero crea producto');
  const prodDup = await api(bal1, 'POST', '/api/productos', { codigo, nombre: `Otro ${patente}` });
  check(prodDup.status === 409 && prodDup.data.error === `Ya existe un producto con el código "${codigo}" en esta localidad`,
    'código duplicado → 409 con mensaje legible');
  check((await api(superadmin, 'DELETE', `/api/productos/${prod1.data.data?.id}`)).status === 200, 'baja de producto sin uso');
  const prod2 = await api(bal1, 'POST', '/api/productos', { codigo, nombre: `Producto ${patente}` });
  check(prod2.status === 201, 'se puede volver a cargar el mismo código después de la baja');
  if (prod2.data.data?.id) await api(superadmin, 'DELETE', `/api/productos/${prod2.data.data.id}`);

  // ── Limpieza ──
  for (const id of [v1.data.data?.id, v2.data.data?.id].filter(Boolean)) {
    await api(superadmin, 'DELETE', `/api/vehiculos/${id}`);
  }
  if (globalConLoc.data.data?.id) await api(superadmin, 'DELETE', `/api/choferes/${globalConLoc.data.data.id}`);

  console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo OK');
  process.exit(fallos ? 1 : 0);
};

main().catch((e) => { console.error(e); process.exit(1); });

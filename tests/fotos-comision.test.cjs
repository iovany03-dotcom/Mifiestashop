// Fotos de tienda para la comisión (lib/fotos-comision.js + api/fotos-comision.js).
const test = require('node:test'), assert = require('node:assert/strict');
process.env.SUPABASE_SERVICE_ROLE_KEY = 'sr';
const cal = require('../lib/fotos-comision.js');

test('diario: la entrega abierta siempre es la de hoy, y dice a qué quincena pertenece', () => {
  assert.deepEqual(cal.ventanaAbierta('2027-01-05'), { periodo: '2027-01-05', quincena: '2027-01-15', pago: '2027-01-15' });
  assert.deepEqual(cal.ventanaAbierta('2027-01-16'), { periodo: '2027-01-16', quincena: '2027-01-31', pago: '2027-01-30' }); // domingo 31 -> sábado
  assert.equal(cal.quincenaDe('2027-02-20').hasta, '2027-02-28');
  assert.equal(cal.calendarioDe('2026-11-15').pago, '2026-11-14');
  assert.equal(cal.proxima('2027-01-01').periodo, '2027-01-15');
});

test('días esperados: lunes a sábado, hasta hoy, y nada antes de empezar el registro diario', () => {
  assert.deepEqual(cal.diasEsperados('2026-12-31', '2026-12-31'), ['2026-12-31']);
  assert.deepEqual(cal.diasEsperados('2027-01-15', '2027-01-04'), ['2027-01-02', '2027-01-04']); // 1 = Año Nuevo, 3 = domingo
  assert.deepEqual(cal.diasEsperados('2026-12-15', '2026-12-31'), []);
});

test('hora de CDMX: a las 11 pm del 13 en CDMX (5 am UTC del 14) sigue siendo 13', () => {
  assert.equal(cal.hoyMx(new Date('2026-12-14T05:00:00Z')), '2026-12-13');
  assert.equal(cal.hoyMx(new Date('2026-12-14T07:00:00Z')), '2026-12-14');
});

test('sucursal ligada en Personal / Equipo', () => {
  assert.equal(cal.sucursalDeBodega('CDMX Rumania'), 'rumania');
  assert.equal(cal.sucursalDeBodega('Querétaro'), 'queretaro');
  assert.equal(cal.sucursalDeBodega('Puebla'), 'puebla');
  assert.equal(cal.sucursalDeBodega('Todas'), null);
});

function mock({ hoy, empleado, registros = [] }) {
  const llamadas = [];
  const sesion = require('../lib/sesion-panel.js');
  sesion.sesionPanel = async () => ({ nombre: empleado ? empleado.nombre : 'Administrador', es_admin: !empleado, permisos: [] });
  cal.hoyMx = () => hoy;
  global.fetch = async (url, opts = {}) => {
    const u = String(url); llamadas.push({ u, opts });
    const ok = d => ({ ok: true, status: 200, text: async () => JSON.stringify(d) });
    if (u.includes('/personal_equipo')) return ok(empleado ? [empleado] : []);
    if (u.includes('/fotos_comision') && (!opts.method || opts.method === 'GET')) return ok(registros);
    if (u.includes('/storage/v1/object/sign/')) return ok([]);
    return ok(null);
  };
  return llamadas;
}
const res = () => { const r = { code: 0, data: null, setHeader() {}, status(c) { r.code = c; return r; }, json(d) { r.data = d; return r; } }; return r; };
const handler = () => { delete require.cache[require.resolve('../api/fotos-comision.js')]; return require('../api/fotos-comision.js'); };
const creds = { p_staff_email: 'ana@x.mx', p_staff_pin: '1234' };
const FOTO = { media_type: 'image/jpeg', data: Buffer.from('jpg').toString('base64') };

test('subir: con la ventana abierta se guarda con la sucursal ligada a la persona', async () => {
  const ll = mock({ hoy: '2026-12-14', empleado: { id: 7, nombre: 'Ana', bodega_asignada: 'Puebla' } });
  const r = res();
  await handler()({ method: 'POST', body: { accion: 'subir', creds, sucursal: 'rumania', archivo: FOTO } }, r);
  assert.equal(r.code, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data, { ok: true, periodo: '2026-12-14', sucursal: 'puebla' }, 'la sucursal ligada manda sobre la elegida');
  assert.ok(ll.some(c => c.u.includes('/storage/v1/object/fotos-comision/2026-12-14/puebla/7-')));
  const alta = ll.find(c => c.u.endsWith('/rest/v1/fotos_comision') && c.opts.method === 'POST');
  assert.equal(JSON.parse(alta.opts.body).sucursal, 'puebla');
});

test('subir: cualquier día deja; con "Todas" pide elegir sucursal; el admin no sube', async () => {
  mock({ hoy: '2027-01-06', empleado: { id: 7, nombre: 'Ana', bodega_asignada: 'Puebla' } });
  let r = res(); await handler()({ method: 'POST', body: { accion: 'subir', creds, archivo: FOTO } }, r);
  assert.equal(r.code, 200); assert.equal(r.data.periodo, '2027-01-06');
  mock({ hoy: '2026-12-14', empleado: { id: 8, nombre: 'Lu', bodega_asignada: 'Todas' } });
  r = res(); await handler()({ method: 'POST', body: { accion: 'subir', creds, archivo: FOTO } }, r);
  assert.equal(r.code, 400); assert.match(r.data.error, /Elige la sucursal/);
  mock({ hoy: '2026-12-14', empleado: null });
  r = res(); await handler()({ method: 'POST', body: { accion: 'subir', creds: { p_admin_password: 'x' }, archivo: FOTO } }, r);
  assert.equal(r.code, 403);
});

test('historial: solo admin o quien tiene el permiso fotos-comision', async () => {
  mock({ hoy: '2026-12-14', empleado: { id: 7, nombre: 'Ana', bodega_asignada: 'Puebla' } });
  let r = res(); await handler()({ method: 'POST', body: { accion: 'historial', creds } }, r);
  assert.equal(r.code, 403);
  mock({ hoy: '2026-12-14', empleado: null, registros: [{ id: 1, periodo: '2026-12-15', empleado: 'Ana', sucursal: 'puebla', archivos: [{ path: 'a.jpg' }], estado: 'enviado' }] });
  r = res(); await handler()({ method: 'POST', body: { accion: 'historial', creds: { p_admin_password: 'x' } } }, r);
  assert.equal(r.code, 200); assert.equal(r.data.filas.length, 1);
});

test('historial por quincena y aprobar varios días de una vez', async () => {
  const ll = mock({ hoy: '2027-01-06', empleado: null, registros: [{ id: 1, periodo: '2027-01-05', empleado_id: 7, empleado: 'Ana', sucursal: 'puebla', archivos: [{ path: 'a.jpg' }], estado: 'enviado' }] });
  let r = res(); await handler()({ method: 'POST', body: { accion: 'historial', creds: {} } }, r);
  assert.equal(r.data.quincena, '2027-01-15'); assert.equal(r.data.dias.length, 4);
  assert.ok(ll.some(c => c.u.includes('periodo=gte.2027-01-01&periodo=lte.2027-01-15')));
  r = res(); await handler()({ method: 'POST', body: { accion: 'revisar', creds: {}, ids: [1, 2], estado: 'aprobado' } }, r);
  assert.equal(r.code, 200); assert.ok(ll.some(c => c.u.endsWith('id=in.(1,2)')));
  for (const mal of [{ ids: [] }, { ids: ['1)or(1'] }, {}]) { r = res(); await handler()({ method: 'POST', body: { accion: 'revisar', creds: {}, estado: 'aprobado', ...mal } }, r); assert.equal(r.code, 400); }
});

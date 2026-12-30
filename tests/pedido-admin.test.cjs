const test = require('node:test'), assert = require('node:assert/strict');
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
const handler = require('../api/pedido-admin.js');

function call(body) {
  const res = { code: 0, data: null, setHeader() {}, status(c) { this.code = c; return this; }, json(d) { this.data = d; return this; } };
  return handler({ method: 'POST', body }, res).then(() => res);
}
const ok = (data) => ({ ok: true, json: async () => data, text: async () => JSON.stringify(data) });

// Supabase falso: sesión de admin ("buena") o personal ("staff"), un pedido
// y su ledger de stock en memoria.
function fakeSupabase({ ledger = [], pedido = { folio: 'MAN-1', status: 'Pendiente' } } = {}) {
  const state = { ledger: [...ledger], pedido: { ...pedido }, deleted: false, urls: [] };
  global.fetch = async (url, opts = {}) => {
    const u = String(url); state.urls.push(`${opts.method || 'GET'} ${u}`);
    const body = opts.body ? JSON.parse(opts.body) : {};
    if (u.includes('rpc_check_session')) return ok(['buena', null].includes(body.p_admin_password) && (body.p_admin_password || body.p_staff_pin === '1234'));
    if (u.includes('rpc_check_admin')) return ok(body.p_password === 'buena');
    if (u.includes('pos_stock_moves')) {
      if (opts.method === 'POST') { state.ledger.push(...body); return ok(null); }
      return ok(state.ledger.filter(m => u.includes(`folio=eq.${m.folio}`)));
    }
    if (u.includes('pedidos_online') || u.includes('pos_tickets')) {
      if (state.deleted || !u.includes(`folio=eq.${state.pedido.folio}`)) return ok([]);
      if (opts.method === 'PATCH') { Object.assign(state.pedido, body); return ok([state.pedido]); }
      if (!opts.method || opts.method === 'GET') return ok([state.pedido]);
      if (opts.method === 'DELETE') { state.deleted = true; return ok([state.pedido]); }
    }
    return { ok: false, json: async () => ({}), text: async () => '' };
  };
  return state;
}

test('pedido-admin: sin sesión no toca nada', async () => {
  const st = fakeSupabase();
  const r = await call({ p_admin_password: 'mala', accion: 'estado', origen: 'online', folio: 'MAN-1', estado: 'Enviado' });
  assert.equal(r.code, 401);
  assert.ok(st.urls.every(u => !u.includes('pedidos_online')));
});

test('pedido-admin: los pedidos de PrestaShop se cambian en PrestaShop', async () => {
  fakeSupabase();
  const r = await call({ p_admin_password: 'buena', accion: 'estado', origen: 'prestashop', folio: '123', estado: 'Enviado' });
  assert.equal(r.code, 409);
});

test('pedido-admin: cambiar estado se guarda y valida el estado', async () => {
  const st = fakeSupabase();
  let r = await call({ p_admin_password: 'buena', accion: 'estado', origen: 'online', folio: 'MAN-1', estado: 'Inventado' });
  assert.equal(r.code, 400);
  r = await call({ p_admin_password: 'buena', accion: 'estado', origen: 'online', folio: 'MAN-1', estado: 'En preparación' });
  assert.equal(r.code, 200); assert.equal(st.pedido.status, 'En preparación'); assert.equal(r.data.piezasRegresadas, 0);
  r = await call({ p_admin_password: 'buena', accion: 'estado', origen: 'online', folio: 'NO-EXISTE', estado: 'Enviado' });
  assert.equal(r.code, 404);
});

test('pedido-admin: cancelar regresa el stock una sola vez', async () => {
  const st = fakeSupabase({
    pedido: { folio: 'T-9', estado: null },
    ledger: [
      { id_product: 10, almacen: 'puebla', qty: -3, folio: 'T-9' },
      { id_product: 11, almacen: 'puebla', qty: -2, folio: 'T-9' },
      { id_product: 10, almacen: 'rumania', qty: -5, folio: 'OTRO' }
    ]
  });
  let r = await call({ p_staff_email: 'caja@x.mx', p_staff_pin: '1234', accion: 'cancelar', origen: 'pos', folio: 'T-9', registradoPor: 'Caja' });
  assert.equal(r.code, 200); assert.equal(r.data.piezasRegresadas, 5); assert.equal(st.pedido.estado, 'Cancelado');
  const rev = st.ledger.filter(m => m.motivo === 'cancelacion');
  assert.deepEqual(rev.map(m => [m.id_product, m.almacen, m.qty]).sort(), [[10, 'puebla', 3], [11, 'puebla', 2]]);
  r = await call({ p_staff_email: 'caja@x.mx', p_staff_pin: '1234', accion: 'cancelar', origen: 'pos', folio: 'T-9' });
  assert.equal(r.code, 200); assert.equal(r.data.piezasRegresadas, 0);
  assert.equal(st.ledger.filter(m => m.motivo === 'cancelacion').length, 2);
});

test('pedido-admin: borrar solo lo hace el super administrador', async () => {
  const st = fakeSupabase({ ledger: [{ id_product: 7, almacen: 'rumania', qty: -4, folio: 'MAN-1' }] });
  let r = await call({ p_staff_email: 'caja@x.mx', p_staff_pin: '1234', accion: 'eliminar', origen: 'online', folio: 'MAN-1' });
  assert.equal(r.code, 403); assert.equal(st.deleted, false);
  r = await call({ p_admin_password: 'buena', accion: 'eliminar', origen: 'online', folio: 'MAN-1' });
  assert.equal(r.code, 200); assert.equal(st.deleted, true); assert.equal(r.data.piezasRegresadas, 4);
});

test('pedido-admin: guarda nota, fecha de entrega y guía de pedidos en línea', async () => {
  const st = fakeSupabase();
  let r = await call({ p_admin_password: 'buena', accion: 'datos', origen: 'online', folio: 'MAN-1', nota: 'Entregar en recepción', deliveryDate: '2026-10-01', trackingNumber: 'FDX123' });
  assert.equal(r.code, 200);
  assert.equal(st.pedido.nota, 'Entregar en recepción'); assert.equal(st.pedido.delivery_date, '2026-10-01'); assert.equal(st.pedido.tracking_number, 'FDX123');
  r = await call({ p_admin_password: 'buena', accion: 'datos', origen: 'online', folio: 'MAN-1', deliveryDate: '1/10/2026' });
  assert.equal(r.code, 400);
  r = await call({ p_admin_password: 'buena', accion: 'datos', origen: 'pos', folio: 'MAN-1', nota: 'x' });
  assert.equal(r.code, 400);
});

const FOTO = 'https://iuoirslxjcyarvmrqyjd.supabase.co/storage/v1/object/public/assets/entregas/MAN-1-abc.jpg';

test('pedido-admin: Enviado/Entregado exige guía, baucher de Uber/Lala o ticket firmado con identificación', async () => {
  const st = fakeSupabase();
  const pedir = estado => call({ p_admin_password: 'buena', accion: 'estado', origen: 'online', folio: 'MAN-1', estado });
  let r = await pedir('Enviado');
  assert.equal(r.code, 409); assert.equal(st.pedido.status, 'Pendiente');
  r = await pedir('Entregado'); assert.equal(r.code, 409);
  // ticket firmado sin identificación no basta
  r = await call({ p_admin_password: 'buena', accion: 'evidencia', origen: 'online', folio: 'MAN-1', tipo: 'ticket_firmado', url: FOTO });
  assert.equal(r.code, 400);
  // una liga que no es de nuestro almacenamiento tampoco
  r = await call({ p_admin_password: 'buena', accion: 'evidencia', origen: 'online', folio: 'MAN-1', tipo: 'uber_lala', url: 'https://x.com/a.jpg' });
  assert.equal(r.code, 400);
  r = await call({ p_admin_password: 'buena', accion: 'evidencia', origen: 'online', folio: 'MAN-1', tipo: 'ticket_firmado', url: FOTO, idUrl: FOTO.replace('abc', 'id') });
  assert.equal(r.code, 200);
  r = await pedir('Enviado'); assert.equal(r.code, 200); assert.equal(st.pedido.status, 'Enviado');
});

test('pedido-admin: la guía de rastreo o el baucher de Uber/Lala también bastan', async () => {
  let st = fakeSupabase({ pedido: { folio: 'MAN-1', status: 'Pago aceptado', tracking_number: 'ABC123' } });
  let r = await call({ p_admin_password: 'buena', accion: 'estado', origen: 'online', folio: 'MAN-1', estado: 'Enviado' });
  assert.equal(r.code, 200);
  st = fakeSupabase({ pedido: { folio: 'MAN-1', status: 'Pago aceptado', evidencia_tipo: 'uber_lala', evidencia_url: FOTO } });
  r = await call({ p_admin_password: 'buena', accion: 'estado', origen: 'online', folio: 'MAN-1', estado: 'Entregado' });
  assert.equal(r.code, 200);
});

// Editar productos de un pedido: quitar, agregar y cambiar cantidades; recalcula total y ajusta stock.
function conCatalogo(st) {
  const base = global.fetch;
  global.fetch = async (url, opts = {}) => {
    if (String(url).includes('catalogo_productos')) return ok([{ id: 30, name: 'Globo', sku: 'G-30', price: 25 }]);
    return base(url, opts);
  };
  return st;
}
test('pedido-admin: editar productos recalcula el total y ajusta el stock descontado', async () => {
  const st = conCatalogo(fakeSupabase({
    pedido: { folio: 'MAN-1', status: 'Pago aceptado', source: 'manual', subtotal: 200, discount_amount: null, iva: 0, shipping_cost: 50, total: 282,
      items: [{ id: 10, name: 'Antifaz', sku: 'A', price: 20, qty: 5 }, { id: 11, name: 'Lente', sku: 'L', price: 50, qty: 2 }] },
    ledger: [{ id_product: 10, almacen: 'puebla', qty: -5, folio: 'MAN-1' }, { id_product: 11, almacen: 'puebla', qty: -2, folio: 'MAN-1' }]
  }));
  // total 282 = 200 × 1.16 + 50 → pedido manual con IVA en el total
  const r = await call({ p_admin_password: 'buena', accion: 'productos', origen: 'online', folio: 'MAN-1',
    lineas: [{ linea: 0, qty: 3 }, { id: 30, qty: 4 }] });
  assert.equal(r.code, 200, JSON.stringify(r.data));
  assert.equal(st.pedido.subtotal, 160);                      // 3×20 + 4×25 (quitó el lente)
  assert.equal(st.pedido.total, 235.6);                       // 160 × 1.16 + 50
  assert.deepEqual(st.pedido.items.map(i => [i.id, i.qty, i.price]), [[10, 3, 20], [30, 4, 25]]);
  const aj = st.ledger.filter(m => m.motivo === 'edicion_pedido').map(m => [m.id_product, m.almacen, m.qty]).sort();
  assert.deepEqual(aj, [[10, 'puebla', 2], [11, 'puebla', 2], [30, 'puebla', -4]]);
  assert.equal(r.data.piezasAjustadas, 8);
});
test('pedido-admin: no se editan productos de pedidos enviados ni sin productos', async () => {
  conCatalogo(fakeSupabase({ pedido: { folio: 'MAN-1', status: 'Enviado', items: [{ id: 10, name: 'A', price: 20, qty: 1 }], subtotal: 20, total: 20 } }));
  let r = await call({ p_admin_password: 'buena', accion: 'productos', origen: 'online', folio: 'MAN-1', lineas: [{ linea: 0, qty: 2 }] });
  assert.equal(r.code, 409);
  conCatalogo(fakeSupabase({ pedido: { folio: 'MAN-1', status: 'Pendiente', items: [{ id: 10, name: 'A', price: 20, qty: 1 }], subtotal: 20, total: 20 } }));
  r = await call({ p_admin_password: 'buena', accion: 'productos', origen: 'online', folio: 'MAN-1', lineas: [] });
  assert.equal(r.code, 400);
  r = await call({ p_admin_password: 'buena', accion: 'productos', origen: 'pos', folio: 'MAN-1', lineas: [{ linea: 0, qty: 1 }] });
  assert.equal(r.code, 400);
});
test('pedido-admin: pedido con "Requiero factura" recalcula el IVA y sin stock descontado no mueve inventario', async () => {
  const st = conCatalogo(fakeSupabase({ pedido: { folio: 'MAN-1', status: 'Pendiente', source: 'checkout', subtotal: 100, iva: 16, shipping_cost: 0, total: 116,
    items: [{ id: 10, name: 'A', price: 50, qty: 2 }] } }));
  const r = await call({ p_admin_password: 'buena', accion: 'productos', origen: 'online', folio: 'MAN-1', lineas: [{ linea: 0, qty: 3 }] });
  assert.equal(r.code, 200);
  assert.equal(st.pedido.iva, 24); assert.equal(st.pedido.total, 174);
  assert.equal(st.ledger.length, 0);
});

test('pedido-admin: con folio de ticket repetido no cancela, borra ni edita ninguna venta', async () => {
  const st = fakeSupabase({ pedido: { folio: 'T-9', estado: null }, ledger: [{ folio: 'T-9', id_product: 1, almacen: 'rumania', qty: -2, motivo: 'venta_pos' }] });
  const previo = global.fetch;
  global.fetch = async (u, o = {}) => String(u).includes('pos_tickets') && (!o.method || o.method === 'GET')
    ? ok([{ id: 2, created_at: '2026-11-30T16:00:00Z', total: 4368 }, { id: 1, created_at: '2026-11-21T16:00:00Z', total: 264 }]) : previo(u, o);
  for (const accion of ['cancelar', 'eliminar', 'resena_regalo']) {
    const r = await call({ p_admin_password: 'buena', accion, origen: 'pos', folio: 'T-9', linea: 0 });
    assert.equal(r.code, 409); assert.match(r.data.error, /264\.00/);
  }
  assert.equal(st.pedido.estado, null); assert.equal(st.deleted, false); assert.equal(st.ledger.length, 1);
});

const test = require('node:test');
const assert = require('node:assert/strict');

function response() { return { code: 200, data: null, setHeader() {}, status(c) { this.code = c; return this; }, json(d) { this.data = d; return this; }, end() { return this; } }; }
const ok = d => ({ ok: true, status: 200, json: async () => d, text: async () => JSON.stringify(d) });
async function con(fetchFalso, fn) {
  const prev = global.fetch, env = { ...process.env };
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'sr'; process.env.MP_ACCESS_TOKEN = 'mp';
  global.fetch = fetchFalso;
  try { await fn(); } finally { global.fetch = prev; for (const k of ['SUPABASE_SERVICE_ROLE_KEY', 'MP_ACCESS_TOKEN']) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; } }
}
const base = { items: [{ id: 101, qty: 3 }], customer_name: 'Ana', customer_email: 'ana@test.mx', customer_phone: '5555', address: 'Calle 1', colonia: 'Centro', municipio: 'BJ', estado: 'CDMX', cp: '03100' };
const crear = async (body, estados = []) => {
  const guardados = []; const res = response();
  await con(async (u, o = {}) => {
    if (String(u).includes('catalogo_productos')) return ok([{ id: 101, name: 'Globo', sku: 'G', price: 10, active: true }]);
    if (String(u).includes('pedidos_online')) { guardados.push({ ...JSON.parse(o.body), auth: o.headers.Authorization }); const s = estados.shift() || 201; return { ok: s < 300, status: s, json: async () => null, text: async () => '' }; }
    return ok([]);
  }, () => require('../api/crear-pedido.js')({ method: 'POST', body }, res));
  return { res, guardados };
};

test('envío: $0 o una tarifa sin firma, alterada o de otro CP se rechaza', async () => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'sr';
  const { firmarTarifa } = require('../lib/envio-firma.js');
  const firma = firmarTarifa({ cp: '03100', carrier: 'dhl', service: 'Express', price: 180 });
  const bien = { shipping_carrier: 'dhl - Express', shipping_price: 180, shipping_signature: firma };
  assert.equal((await crear({ ...base, ...bien })).res.data.total, 210);
  for (const mal of [{ shipping_cost: 0, shipping_carrier: 'dhl - Express' }, { ...bien, shipping_price: 1 }, { ...bien, shipping_carrier: 'otra' }, { ...bien, cp: '97000' }, { ...bien, shipping_signature: firma.slice(0, -1) + (firma.endsWith('A') ? 'B' : 'A') }]) {
    const { res, guardados } = await crear({ ...base, ...mal });
    assert.equal(res.code, 400, JSON.stringify(mal)); assert.equal(guardados.length, 0);
  }
  const vencida = firmarTarifa({ cp: '03100', carrier: 'dhl', service: 'Express', price: 180 }, Date.now() - 24 * 36e5);
  assert.equal((await crear({ ...base, ...bien, shipping_signature: vencida })).res.code, 400);
});

test('envío: la tarifa estimada la calcula el servidor, no el navegador', async () => {
  const { res } = await crear({ ...base, shipping_carrier: 'Envío estándar', shipping_price: 1 });
  assert.equal(res.data.envio, 120);
});

test('crear-pedido: cantidades negativas, cero, decimales o gigantes no pasan', async () => {
  for (const qty of [-1, 0, 1000, 'abc', null]) {
    const { res, guardados } = await crear({ ...base, shipping_carrier: 'Envío estándar', items: [{ id: 101, qty }] });
    assert.equal(res.code, 400, String(qty)); assert.equal(guardados.length, 0);
  }
});

test('crear-pedido: guarda con llave de servicio, sin < >, reintenta folio repetido y falla si no se guarda', async () => {
  const r = await crear({ ...base, shipping_carrier: 'Envío estándar', customer_name: '<img src=x onerror=alert(1)>Ana' }, [409, 201]);
  assert.equal(r.res.code, 200); assert.equal(r.guardados.length, 2);
  assert.equal(r.guardados[1].auth, 'Bearer sr');
  assert.ok(!/[<>]/.test(r.guardados[1].customer_name));
  assert.match(r.res.data.folio, /^WEB-\d{6}$/);
  assert.equal((await crear({ ...base, shipping_carrier: 'Envío estándar' }, [500])).res.code, 502);
});

test('Mercado Pago: cobra el total guardado e ignora precio, dominio y total del navegador', async () => {
  const pedido = { folio: 'WEB-123456', status: 'Pendiente', total: 130, items: [{ name: 'Globo', qty: 1, price: 10 }], shipping_cost: 120, shipping_carrier: 'dhl', customer_email: 'Ana@test.mx' };
  const pedir = async (body, p = pedido) => { let pref = null; const res = response();
    await con(async (u, o) => { if (String(u).includes('mercadopago')) { pref = JSON.parse(o.body); return ok({ id: '1', init_point: 'https://mp' }); } return ok(p ? [p] : []); },
      () => require('../api/mp-crear-preferencia.js')({ method: 'POST', headers: { host: 'malo.com' }, body }, res)); return { res, pref }; };
  const a = await pedir({ folio: 'WEB-123456', payerEmail: 'ana@test.mx', items: [{ name: 'x', price: 1, qty: 1 }], siteUrl: 'https://malo.com' });
  assert.equal(a.pref.items.reduce((s, i) => s + i.unit_price * i.quantity, 0), 130);
  assert.ok(a.pref.notification_url.startsWith('https://www.mifiestashop.com/')); assert.ok(!JSON.stringify(a.pref).includes('malo.com'));
  assert.equal((await pedir({ folio: 'WEB-123456', payerEmail: 'otro@test.mx' })).res.code, 404);
  assert.equal((await pedir({ folio: 'WEB-123456', payerEmail: 'ana@test.mx' }, { ...pedido, status: 'Pago aceptado' })).res.code, 409);
  assert.equal((await pedir({ folio: 'WEB-123456', payerEmail: 'ana@test.mx' }, { ...pedido, total: 0 })).res.code, 409);
  const c = await pedir({ folio: 'WEB-123456', payerEmail: 'ana@test.mx' }, { ...pedido, total: 117, cupon_codigo: 'X' });
  assert.deepEqual(c.pref.items.map(i => i.unit_price), [117]);
});

test('pago: menos del total, total 0 u otra moneda nunca se aprueba', () => {
  const { estadoDesdePago } = require('../lib/mp-pago.js');
  const p = (m, c = 'MXN') => ({ status: 'approved', transaction_amount: m, currency_id: c });
  assert.equal(estadoDesdePago(p(100), 100), 'Pago aceptado');
  for (const e of [estadoDesdePago(p(1), 100), estadoDesdePago(p(1), 0), estadoDesdePago(p(100, 'ARS'), 100)]) assert.equal(e, 'Error en el pago');
});

test('subir-foto y pedido-manual piden sesión; validan carpeta, tipo, cantidades y total', async () => {
  const s = require('../lib/sesion-panel.js'); const prev = s.sesionPanel;
  const foto = require('../api/subir-foto.js'), manual = require('../api/pedido-manual.js');
  await con(async (u, o) => String(u).includes('upload/sign') ? ok({ url: '/object/upload/sign/assets/x?token=t' }) : ok(null), async () => {
    for (const h of [foto, manual]) { const r = response(); await h({ method: 'POST', headers: {}, body: {} }, r); assert.equal(r.code, 401); }
    s.sesionPanel = async () => ({ nombre: 'Luisa', es_admin: false });
    try {
      const f = async b => { const r = response(); await foto({ method: 'POST', headers: {}, body: b }, r); return r; };
      assert.equal((await f({ carpeta: 'boda', tipo: 'image/png' })).code, 400);
      assert.equal((await f({ carpeta: 'productos', tipo: 'text/html' })).code, 400);
      assert.equal((await f({ carpeta: 'productos', tipo: 'image/svg+xml' })).code, 400);
      const bien = await f({ carpeta: 'entregas', tipo: 'image/png', nombre: '../../WEB-1' });
      assert.equal(bien.code, 200); assert.match(bien.data.url, /assets\/entregas\/WEB-1-[0-9a-f]{24}\.png$/);
    } finally { s.sesionPanel = prev; }
  });
  const p = { customer_name: 'Ana', items: [{ id: 1, name: 'x', price: 100, qty: 2 }], shipping_cost: 50, discount_amount: 20, total: 1, status: 'Pago aceptado' };
  const { fila } = manual.limpiar({ ...p, aplicar_iva: true }, 'Luisa');
  assert.equal(fila.total, 258.8); assert.equal(fila.status, 'Pendiente'); assert.equal(fila.created_by, 'Luisa');
  assert.ok(manual.limpiar({ ...p, items: [{ id: 1, price: 100, qty: -2 }] }, 'x').error);
  assert.ok(manual.limpiar({ ...p, shipping_cost: -5 }, 'x').error);
});

test('crear-pedido: cobra el mayoreo desde las piezas mínimas y solo si es más barato', async () => {
  const pedir = async (items, extra) => { const guardados = []; const res = response();
    await con(async (u, o = {}) => {
      if (String(u).includes('catalogo_productos')) return ok([{ id: 101, name: 'Globo', sku: 'G', price: 10, active: true, ...extra }]);
      if (String(u).includes('pedidos_online')) { guardados.push(JSON.parse(o.body)); return { ok: true, status: 201, json: async () => null, text: async () => '' }; }
      return ok([]);
    }, () => require('../api/crear-pedido.js')({ method: 'POST', body: { ...base, pickup_branch: undefined, shipping_carrier: 'Envío estándar', items } }, res));
    assert.equal(res.code, 200); assert.equal(guardados[0].items[0].price * guardados[0].items.reduce((s, i) => s + i.qty, 0), res.data.subtotal);
    return res.data.subtotal; };
  const may = { price_mayoreo: 8, price_mayoreo_desde_unidades: 3 };
  assert.equal(await pedir([{ id: 101, qty: 2 }], may), 20);
  assert.equal(await pedir([{ id: 101, qty: 3 }], may), 24);
  assert.equal(await pedir([{ id: 101, qty: 1 }, { id: 101, qty: 2 }], may), 24);
  assert.equal(await pedir([{ id: 101, qty: 5 }], { ...may, price_mayoreo_desde_unidades: 1 }), 50);
  assert.equal(await pedir([{ id: 101, qty: 5 }], { ...may, price_mayoreo: 12 }), 50);
});

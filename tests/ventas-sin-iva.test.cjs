const test = require('node:test'), assert = require('node:assert/strict');
// Nómina mide metas y comisiones sin IVA: los dos endpoints devuelven revenue (con IVA) y revenue_net (sin IVA).
require('../lib/api-auth.js').authenticateApiRequest = async () => ({ ok: true });
const tienda = require('../api/v1/branch-sales/index.js');
const enLinea = require('../api/v1/manual-online-sales/index.js');

async function call(handler, rutas) {
  const prev = { fetch: global.fetch, key: process.env.SUPABASE_SERVICE_ROLE_KEY };
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-test';
  const urls = [];
  global.fetch = async url => {
    urls.push(String(url));
    const ruta = Object.keys(rutas).find(k => String(url).includes(`/rest/v1/${k}?`));
    return { ok: true, json: async () => rutas[ruta] || [] };
  };
  const res = { code: 0, setHeader() {}, status(c) { this.code = c; return this; }, json(d) { this.data = d; return this; } };
  try {
    await handler({ method: 'GET', headers: {}, query: { from: '2026-12-15', to: '2026-12-31' } }, res);
  } finally {
    global.fetch = prev.fetch;
    if (prev.key === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = prev.key;
  }
  assert.equal(res.code, 200);
  return { data: res.data.data, reviews: res.data.reviews, urls };
}

test('tienda: revenue_net descuenta solo el IVA cobrado en cada ticket', async () => {
  const at = '2026-12-16T21:00:00Z', almacen = 'Bodega Principal (Rumania)';
  const { data, urls } = await call(tienda, {
    ps_pedidos: [{ total_paid: '100', date_add: '2026-12-16 10:00:00', id_employee: 225 }],
    pos_tickets: [
      { total: '28641.56', iva: '3950.56', almacen, created_at: at },
      { total: '4453.8', iva: '0', almacen, created_at: at },
      { total: '116', iva: '16', almacen, created_at: at, estado: 'Cancelado' },
    ],
  });
  assert.ok(urls.some(u => u.includes('pos_tickets') && /select=[^&]*\biva\b/.test(u)));
  assert.deepEqual(data, [{ store_id: 225, store: 'CDMX Rumania', date: '2026-12-16', revenue: 33195.36, revenue_net: 29244.8 }]);
});

test('en línea: descuenta el IVA de la columna o el que va dentro del total, y deja igual lo demás', async () => {
  const pedido = (folio, created_by, extra) => ({ folio, created_by, status: 'Entregado', iva: 0, discount_amount: null, shipping_cost: 0, evidencia_at: '2026-12-16T18:00:00Z', ...extra });
  const { data } = await call(enLinea, { pedidos_online: [
    pedido('A', 'dentro del total', { subtotal: 38500, total: 44660 }),
    pedido('B', 'con envio', { subtotal: 600, shipping_cost: 166.43, total: 862.43 }),
    pedido('C', 'columna', { subtotal: 100, iva: 16, total: 116 }),
    pedido('D', 'sin iva', { subtotal: 400, shipping_cost: 119, total: 519 }),
    pedido('E', 'muy chico', { subtotal: 5, total: 5 }),
    pedido('F', 'descuento', { subtotal: 200, discount_amount: 40, shipping_cost: 50, total: 235.6 }),
  ] });
  assert.deepEqual(Object.fromEntries(data.map(d => [d.created_by, [d.revenue, d.revenue_net]])), {
    'dentro del total': [44660, 38500], 'con envio': [862.43, 766.43], columna: [116, 100],
    'sin iva': [519, 519], 'muy chico': [5, 5], descuento: [235.6, 210],
  });
});

test('en línea: cuenta las reseñas por día (hora de México) y por persona', async () => {
  const { reviews } = await call(enLinea, { resenas_venta: [
    { subido_por: 'Luisa', creado_at: '2026-12-31T00:33:37Z' }, { subido_por: 'Luisa', creado_at: '2026-12-31T00:30:48Z' },
    { subido_por: 'Luisa', creado_at: '2026-12-22T17:31:00Z' }, { subido_por: 'Wendy', creado_at: '2026-12-22T17:31:00Z' },
  ] });
  assert.deepEqual(reviews, [
    { uploaded_by: 'Luisa', date: '2026-12-22', count: 1, times: ['2026-12-22T17:31:00.000Z'] },
    { uploaded_by: 'Wendy', date: '2026-12-22', count: 1, times: ['2026-12-22T17:31:00.000Z'] },
    { uploaded_by: 'Luisa', date: '2026-12-30', count: 2, times: ['2026-12-31T00:33:37.000Z', '2026-12-31T00:30:48.000Z'] },
  ]);
});

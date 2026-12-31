// Gasto en campañas de Meta (lib/meta-ads.js + api/gasto-ads.js), con Meta simulado.
const test = require('node:test'), assert = require('node:assert/strict');
const ads = require('../lib/meta-ads.js');
const ok = d => ({ ok: true, status: 200, json: async () => d });
const mal = code => ({ ok: false, status: 400, json: async () => ({ error: { code, message: 'x' } }) });

function meta(cuentas, insights) {
  const urls = [];
  process.env.META_ADS_TOKEN = 'secreto'; delete process.env.META_ADS_ACCOUNTS;
  global.fetch = async (u, o) => {
    u = new URL(u); urls.push(u); assert.equal(o.headers.Authorization, 'Bearer secreto'); assert.ok(!u.href.includes('secreto'));
    return u.pathname.endsWith('/me/adaccounts') ? ok({ data: cuentas }) : insights(u);
  };
  return urls;
}
const MFS = { account_id: '1', name: 'MFS', currency: 'MXN', account_status: 1 };

test('quincenas: 1-15 y 16-fin de mes, cruzando de año', () => {
  assert.deepEqual(ads.ultimasQuincenas('2027-01-02', 3).map(q => [q.desde, q.hasta]), [['2027-01-01', '2027-01-15'], ['2026-12-16', '2026-12-31'], ['2026-12-01', '2026-12-15']]);
});
test('tienda por nombre de campaña', () => {
  assert.deepEqual(['MFS-PUEBLA-X', 'MFS-Querétaro', 'MFS-CDMX-BATUCADA', 'MFS-TODO MEXICO'].map(ads.tiendaDe), ['puebla', 'queretaro', 'rumania', 'general']);
});
test('suma por quincena, tienda y campaña; sigue las páginas y no suma otras monedas', async () => {
  const urls = meta([{ ...MFS, account_status: 3 }, { account_id: '2', name: 'USD', currency: 'USD', account_status: 1 }], u => {
    if (u.searchParams.get('level') !== 'campaign') return ok({ data: [{ date_start: '2026-12-15', spend: '50' }, { date_start: '2026-12-16', spend: '100.10' }, { date_start: '2026-12-18', spend: '30.20' }] });
    return u.searchParams.get('after') ? ok({ data: [{ campaign_name: 'TODO MEXICO', spend: '30.20' }] })
      : ok({ data: [{ campaign_name: 'PUEBLA A', spend: '100.10' }, { campaign_name: 'CDMX', spend: '0' }], paging: { next: 'https://x', cursors: { after: 'c2' } } });
  });
  const d = await ads.gasto({ hoy: '2026-12-18' });
  assert.equal(d.total, 130.3); assert.equal(d.gasto_hoy, 30.2); assert.equal(d.promedio_dia, 43.43);
  assert.deepEqual(d.tiendas, [{ tienda: 'puebla', gasto: 100.1 }, { tienda: 'general', gasto: 30.2 }]);
  assert.equal(d.campanas.length, 2); assert.equal(d.quincenas[1].gasto, 50);
  assert.equal(d.cuentas[0].debe_pago, true); assert.match(d.cuentas[1].error, /USD/); assert.equal(d.completo, true);
  assert.ok(!urls.some(u => u.pathname.includes('act_2')));
  assert.ok(urls.some(u => u.searchParams.get('time_range') === '{"since":"2026-12-16","until":"2026-12-18"}'), 'no pide días futuros');
});
test('una cuenta que falla se marca incompleta; llave vencida o ausente da un mensaje claro', async () => {
  meta([MFS], () => mal(17));
  const d = await ads.gasto({ hoy: '2026-12-18' });
  assert.equal(d.completo, false); assert.match(d.cuentas[0].error, /esperar/);
  meta([MFS], () => mal(190));
  await assert.rejects(ads.gasto({ hoy: '2026-12-18' }), { codigo: 'token_vencido' });
  delete process.env.META_ADS_TOKEN;
  await assert.rejects(ads.gasto({}), { codigo: 'sin_token' });
});
test('ruta: sin sesión 401, sin permiso 403, sin llave 503', async () => {
  const s = require('../lib/sesion-panel.js'), h = require('../api/gasto-ads.js');
  const pedir = async () => { const r = { setHeader() {}, status(c) { r.code = c; return r; }, json(d) { r.data = d; return r; } }; await h({ method: 'POST', body: {}, headers: {} }, r); return r; };
  assert.equal((await pedir()).code, 401);
  s.sesionPanel = async (q, p) => { assert.deepEqual(p, ['gasto-ads']); throw new s.SesionError(403, 'no'); };
  assert.equal((await pedir()).code, 403);
  s.sesionPanel = async () => ({ es_admin: true });
  const r = await pedir(); assert.equal(r.code, 503); assert.equal(r.data.codigo, 'sin_token');
});

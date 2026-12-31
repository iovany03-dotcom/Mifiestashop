// Comparar ventas con el año pasado (api/ventas-comparar.js).
const test = require('node:test'), assert = require('node:assert/strict');
process.env.SUPABASE_SERVICE_ROLE_KEY = 'sr';
const s = require('../lib/sesion-panel.js'), h = require('../api/ventas-comparar.js');
const pedir = async body => { const r = { setHeader() {}, status(c) { r.code = c; return r; }, json(d) { r.data = d; return r; } }; await h({ method: 'POST', headers: {}, body }, r); return r; };

test('pide sesión y el permiso comparar-ventas; solo pasa años válidos', async () => {
  assert.equal((await pedir({})).code, 401);
  s.sesionPanel = async (q, p) => { assert.deepEqual(p, ['comparar-ventas']); throw new s.SesionError(403, 'no'); };
  assert.equal((await pedir({})).code, 403);
  s.sesionPanel = async () => ({ es_admin: true });
  const cuerpos = [];
  global.fetch = async (u, o) => { assert.match(u, /rpc\/ventas_comparativo$/); cuerpos.push(JSON.parse(o.body).p_anio); return { ok: true, json: async () => ({ anio: 2026 }) }; };
  assert.equal((await pedir({ anio: 2026 })).data.anio, 2026);
  await pedir({ anio: '1;drop' }); await pedir({}); await pedir({ anio: 1900 });
  assert.deepEqual(cuerpos, [2026, null, null, null]);
  global.fetch = async () => ({ ok: false, status: 500 });
  assert.equal((await pedir({})).code, 502);
});

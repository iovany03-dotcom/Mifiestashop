// Vercel serverless function: ventas de cada tienda por mes contra el año anterior.
//   POST { creds, anio?: 2026 }   administrador o permiso 'comparar-ventas'
// El cálculo está en la base: ventas_comparativo (docs/supabase-ventas-comparativo.sql).
const { exigirSesion } = require('../lib/sesion-panel.js');
const SUPABASE_URL = 'https://iuoirslxjcyarvmrqyjd.supabase.co';

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido.' });
  if (!(await exigirSesion(req, res, ['comparar-ventas']))) return;
  const anio = Number(req.body && req.body.anio);
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/ventas_comparativo`, {
      method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_anio: Number.isInteger(anio) && anio >= 2025 && anio <= 2100 ? anio : null })
    });
    if (!r.ok) throw new Error(`ventas_comparativo HTTP ${r.status}`);
    return res.status(200).json(await r.json());
  } catch (e) {
    console.error('ventas-comparar', e.message);
    return res.status(502).json({ error: 'No se pudieron leer las ventas. Intenta de nuevo.' });
  }
};

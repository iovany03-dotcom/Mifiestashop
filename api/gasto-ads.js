// Vercel serverless function: gasto en campañas de Meta por quincena (lib/meta-ads.js).
//   POST { creds, quincena?: 'YYYY-MM-DD', forzar?: true }   administrador o permiso 'gasto-ads'
// Se reutiliza la respuesta 5 minutos (Meta renueva el dato cada 15).
const { exigirSesion } = require('../lib/sesion-panel.js');
const ads = require('../lib/meta-ads.js');

const guardado = new Map();
const VIGENCIA = 5 * 60000, MINIMO = 30000;

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido.' });
  if (!(await exigirSesion(req, res, ['gasto-ads']))) return;
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const quincena = /^\d{4}-\d{2}-\d{2}$/.test(String(body.quincena || '')) ? body.quincena : '';
  const previo = guardado.get(quincena);
  if (previo && Date.now() - previo.at < (body.forzar ? MINIMO : VIGENCIA)) return res.status(200).json(previo.datos);
  try {
    const datos = await ads.gasto({ quincena });
    console.log('gasto-ads ok', JSON.stringify({ q: datos.quincena, total: datos.total, hoy: datos.gasto_hoy, quincenas: datos.quincenas.map(x => x.gasto), cuentas: datos.cuentas }));
    if (guardado.size > 20) guardado.clear();
    if (datos.completo) guardado.set(quincena, { at: Date.now(), datos });
    return res.status(200).json(datos);
  } catch (e) {
    console.error('gasto-ads falla', e.codigo || '', e.message);
    return res.status(e.codigo === 'sin_token' ? 503 : 502).json({ codigo: e.codigo || 'meta', error: e instanceof ads.MetaError ? e.message : 'No se pudo consultar a Meta. Intenta de nuevo.' });
  }
};

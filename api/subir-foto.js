// Subida de fotos del panel (productos, blog, reseñas, bauchers y entregas) al bucket "assets".
// Pide sesión del panel y responde un permiso de UNA sola subida (URL firmada de Supabase, con ruta que
// decide el servidor); el navegador manda el archivo directo a esa URL. Así la llave pública de la tienda
// no necesita permiso para escribir archivos.
//
// POST { creds, carpeta: 'productos'|'blog'|'entregas'|'comprobantes'|'resenas', nombre?, tipo: 'image/jpeg'... }
//   -> { subirA, url }   subirA: PUT con el archivo; url: liga pública de la foto
const crypto = require('node:crypto');
const sesion = require('../lib/sesion-panel.js');

const SUPABASE_URL = 'https://iuoirslxjcyarvmrqyjd.supabase.co';
const CARPETAS = ['productos', 'blog', 'entregas', 'comprobantes', 'resenas'];
const TIPOS = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/heic': 'heic', 'image/heif': 'heif' };

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).json({ error: 'Método no permitido' }); return; }
  if (!(await sesion.exigirSesion(req, res))) return;

  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const ext = TIPOS[String(b.tipo || '').toLowerCase()];
  if (!CARPETAS.includes(b.carpeta)) { res.status(400).json({ error: 'Carpeta no válida.' }); return; }
  if (!ext) { res.status(400).json({ error: 'La foto debe ser JPG, PNG, WEBP, GIF, AVIF o HEIC.' }); return; }

  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const nombre = String(b.nombre || '').normalize('NFD').replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'foto';
  const ruta = `${b.carpeta}/${nombre}-${crypto.randomBytes(12).toString('hex')}.${ext}`;
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/upload/sign/assets/${ruta}`, {
      method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: '{}'
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.url) throw new Error(`firma -> HTTP ${r.status}`);
    res.status(200).json({ subirA: `${SUPABASE_URL}/storage/v1${d.url}`, url: `${SUPABASE_URL}/storage/v1/object/public/assets/${ruta}` });
  } catch (e) {
    console.error('subir-foto:', e.message);
    res.status(502).json({ error: 'No se pudo preparar la subida de la foto. Intenta de nuevo.' });
  }
};

// Guarda un pedido manual del panel ("Crear pedido"). Antes el navegador lo insertaba directo en
// pedidos_online con la llave pública: con esa misma llave cualquiera podía inventar un pedido "pagado".
// Aquí se pide sesión, se revisan cantidades y precios, y el total lo calcula el servidor.
//
// POST { creds, pedido: {...} } -> { ok, folio, total }
const crypto = require('node:crypto');
const sesion = require('../lib/sesion-panel.js');

const SUPABASE_URL = 'https://iuoirslxjcyarvmrqyjd.supabase.co';
const FOTOS = `${SUPABASE_URL}/storage/v1/object/public/assets/comprobantes/`;
const r2 = n => Math.round(n * 100) / 100;
const txt = (v, max) => String(v ?? '').trim().slice(0, max) || null;
const monto = v => { const n = Number(v ?? 0); return Number.isFinite(n) && n >= 0 && n < 1e7 ? r2(n) : null; };

function limpiar(p, quien) {
  const items = (Array.isArray(p.items) ? p.items : []).slice(0, 200).map(i => ({
    id: i.id, name: String(i.name || '').slice(0, 300), sku: String(i.sku || '').slice(0, 80), price: monto(i.price), qty: Number(i.qty)
  }));
  if (!items.length) return { error: 'Agrega al menos un producto.' };
  if (items.some(i => i.price === null || !Number.isInteger(i.qty) || i.qty <= 0 || i.qty > 99999)) return { error: 'Hay un producto con precio o cantidad no válida.' };
  const envio = monto(p.shipping_cost), descuento = monto(p.discount_amount);
  if (envio === null || descuento === null) return { error: 'El envío o el descuento no son válidos.' };
  const subtotal = r2(items.reduce((s, i) => s + i.price * i.qty, 0));
  if (descuento > subtotal) return { error: 'El descuento no puede ser mayor que el subtotal.' };
  // "Aplicar IVA": 16% encima de los productos con descuento (así lo reconoce lib/factura-venta.js).
  const iva = p.aplicar_iva === true ? (subtotal - descuento) * 0.16 : 0;
  if (!txt(p.customer_name, 200)) return { error: 'Escribe el nombre del cliente.' };
  const foto = txt(p.comprobante_url, 500);
  if (foto && !(foto.startsWith(FOTOS) && /^[\w./:-]+$/.test(foto))) return { error: 'La foto del baucher no es válida.' };
  const fecha = txt(p.delivery_date, 10);
  if (fecha && !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return { error: 'Fecha de entrega no válida.' };
  return { fila: {
    customer_name: txt(p.customer_name, 200), customer_email: txt(p.customer_email, 200), customer_phone: txt(p.customer_phone, 40),
    shipping_address: txt(p.shipping_address, 600), billing_address: txt(p.billing_address, 600), bodega: txt(p.bodega, 40),
    delivery_date: fecha, nota: txt(p.nota, 2000), payment_method: txt(p.payment_method, 40), shipping_carrier: txt(p.shipping_carrier, 100),
    shipping_cost: envio, items, subtotal, discount_amount: descuento || null, total: r2(subtotal - descuento + envio + iva),
    comprobante_monto: p.comprobante_monto == null ? null : monto(p.comprobante_monto), comprobante_url: foto,
    status: 'Pendiente', created_by: quien, source: 'manual'
  } };
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).json({ error: 'Método no permitido' }); return; }
  const quien = await sesion.exigirSesion(req, res);
  if (!quien) return;
  const { fila, error } = limpiar((req.body && req.body.pedido) || {}, quien.es_admin ? 'Admin' : quien.nombre);
  if (error) { res.status(400).json({ error }); return; }

  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    for (let i = 0; i < 6; i++) {
      const folio = 'MAN-' + crypto.randomInt(100000, 1000000);
      const r = await fetch(`${SUPABASE_URL}/rest/v1/pedidos_online`, {
        method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify({ folio, ...fila })
      });
      if (r.ok) { res.status(200).json({ ok: true, folio, total: fila.total }); return; }
      if (r.status !== 409) throw new Error(`pedidos_online -> HTTP ${r.status}`);
    }
    throw new Error('sin folio disponible');
  } catch (e) {
    console.error('pedido-manual:', e.message);
    res.status(502).json({ error: 'No se pudo guardar el pedido. Intenta de nuevo.' });
  }
};
module.exports.limpiar = limpiar;

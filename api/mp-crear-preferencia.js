// Vercel serverless function: crea una preferencia de pago de Mercado Pago
// (Checkout Pro) para un pedido del checkout público, y regresa la URL a la
// que hay que redirigir al cliente para que pague.
//
// Lo que se cobra sale SIEMPRE del pedido guardado (pedidos_online, creado por
// api/crear-pedido.js con los precios del catálogo). Del navegador solo se usa
// el folio y el correo, para comprobar que es su pedido: los precios, el total
// y el dominio que mande se ignoran.
//
// Requiere en Vercel MP_ACCESS_TOKEN (nunca se guarda en el código ni en el
// repo) y SUPABASE_SERVICE_ROLE_KEY.
//
// POST /api/mp-crear-preferencia { folio, payerEmail }
//   -> { id, init_point } o { error }
const { ALLOWED_LINK_HOSTS } = require('../lib/correo.js');

const SUPABASE_URL = 'https://iuoirslxjcyarvmrqyjd.supabase.co';
const POR_PAGAR = ['Pendiente', 'Pendiente de pago', 'Factura anticipada', 'Error en el pago'];
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;

function origen(req) {
  const host = String((req.headers && req.headers.host) || '').toLowerCase().split(':')[0];
  return `https://${ALLOWED_LINK_HOSTS.includes(host) ? host : 'www.mifiestashop.com'}`;
}

// Renglones a cobrar. Si por un descuento o redondeo no suman exactamente el total, un solo renglón por el total.
function renglones(p) {
  const total = r2(p.total);
  const lineas = (Array.isArray(p.items) ? p.items : []).map(i => ({ title: String(i.name || 'Producto').slice(0, 256), quantity: Number(i.qty), unit_price: r2(i.price), currency_id: 'MXN' }));
  if (r2(p.shipping_cost) > 0) lineas.push({ title: `Envío (${p.shipping_carrier || 'paquetería'})`.slice(0, 256), quantity: 1, unit_price: r2(p.shipping_cost), currency_id: 'MXN' });
  if (r2(p.iva) > 0) lineas.push({ title: 'IVA 16%', quantity: 1, unit_price: r2(p.iva), currency_id: 'MXN' });
  const validas = lineas.length > 0 && lineas.every(l => Number.isInteger(l.quantity) && l.quantity > 0 && l.unit_price > 0);
  if (validas && r2(lineas.reduce((s, l) => s + l.unit_price * l.quantity, 0)) === total) return lineas;
  return [{ title: `Pedido ${p.folio} Mi Fiestashop${p.cupon_codigo ? ` (con cupón ${p.cupon_codigo})` : ''}`, quantity: 1, unit_price: total, currency_id: 'MXN' }];
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).json({ error: 'Método no permitido' }); return; }

  const accessToken = process.env.MP_ACCESS_TOKEN;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!accessToken || !key) { res.status(200).json({ error: 'Mercado Pago no está configurado todavía en el servidor.' }); return; }

  let body = {};
  try { body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {}); }
  catch (e) { res.status(400).json({ error: 'JSON inválido' }); return; }

  const folio = String(body.folio || '').trim();
  const correo = String(body.payerEmail || '').trim().toLowerCase();
  if (!/^WEB-\d{6}$/.test(folio) || !correo) { res.status(400).json({ error: 'Falta el folio o el correo del pedido' }); return; }

  try {
    const pr = await fetch(`${SUPABASE_URL}/rest/v1/pedidos_online?folio=eq.${encodeURIComponent(folio)}&select=folio,status,total,items,iva,shipping_cost,shipping_carrier,cupon_codigo,customer_name,customer_email&limit=1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` }
    });
    if (!pr.ok) throw new Error(`pedidos_online -> HTTP ${pr.status}`);
    const p = (await pr.json())[0];
    // Mismo mensaje si no existe o si el correo no es el suyo: no se revela qué folios existen.
    if (!p || String(p.customer_email || '').trim().toLowerCase() !== correo) { res.status(404).json({ error: 'No encontramos ese pedido.' }); return; }
    if (!POR_PAGAR.includes(p.status || 'Pendiente')) { res.status(409).json({ error: 'Este pedido ya no está pendiente de pago.' }); return; }
    const total = r2(p.total);
    if (!(total > 0)) { res.status(409).json({ error: 'El total del pedido no es válido.' }); return; }

    const origin = origen(req);
    const vuelta = `mp_folio=${encodeURIComponent(folio)}&mp_total=${encodeURIComponent(total.toFixed(2))}`;
    const r = await fetch('https://api.mercadopago.com/checkout/preferences', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: renglones(p),
        payer: { name: p.customer_name || undefined, email: p.customer_email },
        external_reference: folio,
        back_urls: {
          success: `${origin}/?${vuelta}&mp_status=approved`,
          pending: `${origin}/?${vuelta}&mp_status=pending`,
          failure: `${origin}/?${vuelta}&mp_status=failure`
        },
        auto_return: 'approved',
        notification_url: `${origin}/api/mp-webhook`,
        statement_descriptor: 'MI FIESTASHOP'
      })
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) { res.status(200).json({ error: data.message || 'Mercado Pago rechazó la preferencia de pago.' }); return; }
    res.status(200).json({ id: data.id, init_point: data.init_point, sandbox_init_point: data.sandbox_init_point });
  } catch (err) {
    console.error('mp-crear-preferencia:', err.message);
    res.status(200).json({ error: 'No se pudo conectar con Mercado Pago. Intenta de nuevo.' });
  }
};

module.exports.renglones = renglones;

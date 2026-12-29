// Vercel serverless function: crea un pedido del checkout público, validando
// los precios contra el catálogo en el servidor.
//
// Antes, el checkout calculaba el subtotal/total en el navegador a partir
// de los precios que ya traía cargados en memoria y los mandaba tal cual a
// Supabase — cualquiera con la consola del navegador abierta podía cambiar
// el precio de un artículo en el carrito antes de confirmar la compra y el
// pedido se guardaba con ese total falso, sin ninguna verificación. Este
// endpoint vuelve a consultar el precio real de cada producto en
// catalogo_productos y recalcula el subtotal/total con esos valores,
// ignorando cualquier precio que haya mandado el cliente.
//
// POST /api/crear-pedido
// body: {
//   items: [{ id, qty }],           // solo id + cantidad; el precio se ignora
//   customer_name, customer_email, customer_phone,
//   address, colonia, municipio, estado, cp,
//   shipping_price, shipping_signature, shipping_carrier,  // tarifa elegida y su firma (lib/envio-firma.js)
//   payment_method,
//   coupon_code                     // opcional (cupones de "Retransmisiones")
// }
// -> { folio, subtotal, descuento, total, items: [{id,name,sku,price,qty}] }

const { fetchPreciosActivos, precioPorCantidad, piezasPorProducto } = require('../lib/catalogo-supabase.js');
const { validarCupon, normalizarCodigo } = require('../lib/cupones.js');
const { costoEnvio } = require('../lib/envio-firma.js');
const crypto = require('node:crypto');

const SUPABASE_URL = 'https://iuoirslxjcyarvmrqyjd.supabase.co';

// Recoger en tienda: sin costo de envío ni dirección del cliente; se elige la sucursal.
const PICKUP_BRANCHES = {
  rumania: { name: 'CDMX Rumania', address: 'Rumania 613, Col. Portales, Benito Juárez' },
  queretaro: { name: 'Querétaro', address: 'C. Gral. Lázaro Cárdenas 67, Casa Blanca' },
  puebla: { name: 'Puebla', address: 'C. 35 Sur 2901, Sta. Cruz Los Ángeles' }
};

const MAX_LINES = 50;
const MAX_QTY_PER_LINE = 999;
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
// Datos del cliente: texto simple. Sin < ni > nunca pueden volverse código en ninguna pantalla.
const limpio = (v, max) => String(v ?? '').replace(/[<>\u0000-\u001f]/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, max);

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Método no permitido' });
    return;
  }

  let body = {};
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
  } catch (e) {
    res.status(400).json({ error: 'JSON inválido' });
    return;
  }

  const {
    items, payment_method, coupon_code, pickup_branch, requiere_factura, shipping_price, shipping_signature
  } = body;
  const customer_name = limpio(body.customer_name, 200), customer_phone = limpio(body.customer_phone, 40);
  const customer_email = String(body.customer_email || '').trim().slice(0, 200);
  const address = limpio(body.address, 300), colonia = limpio(body.colonia, 120), municipio = limpio(body.municipio, 120);
  const estado = limpio(body.estado, 60), cp = limpio(body.cp, 10);
  const shipping_carrier = limpio(body.shipping_carrier, 100);

  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_LINES) {
    res.status(400).json({ error: 'Carrito inválido' });
    return;
  }
  const cleanItems = items.map(it => ({ id: parseInt(it.id, 10), qty: parseInt(it.qty, 10) }));
  if (cleanItems.some(it => !Number.isInteger(it.id) || it.id <= 0 || !Number.isInteger(it.qty) || it.qty <= 0 || it.qty > MAX_QTY_PER_LINE)) {
    res.status(400).json({ error: 'Artículo o cantidad inválida en el carrito' });
    return;
  }
  const pickup = pickup_branch ? PICKUP_BRANCHES[String(pickup_branch)] : null;
  if (pickup_branch && !pickup) {
    res.status(400).json({ error: 'Sucursal para recoger inválida' });
    return;
  }
  if (!customer_name || !customer_email || !EMAIL_RE.test(customer_email) || !customer_phone || (!pickup && (!address || !colonia || !municipio || !estado || !cp))) {
    res.status(400).json({ error: 'Faltan datos de contacto o envío' });
    return;
  }
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceRoleKey) {
    res.status(500).json({ error: 'No se pueden registrar pedidos en este momento. Intenta en unos minutos o escríbenos por WhatsApp.' });
    return;
  }

  try {
    // Precio y nombre REALES de cada producto activo (catalogo_productos) —
    // el precio que haya mandado el navegador se descarta.
    const precios = await fetchPreciosActivos(cleanItems.map(it => it.id));
    const piezas = piezasPorProducto(cleanItems);
    const resolved = cleanItems.map(it => {
      const row = precios[String(it.id)];
      if (!row) return null;
      return { id: it.id, qty: it.qty, name: row.name || `Producto #${it.id}`, sku: row.sku || `PS-${it.id}`, price: precioPorCantidad(row, piezas[it.id]) };
    });

    if (resolved.some(r => r === null)) {
      res.status(400).json({ error: 'Uno o más productos ya no están disponibles' });
      return;
    }

    if (resolved.some(r => !(r.price > 0))) {
      res.status(400).json({ error: 'Uno de los productos no tiene precio de venta en línea. Escríbenos por WhatsApp para cotizarlo.' });
      return;
    }

    const subtotal = resolved.reduce((s, it) => s + it.price * it.qty, 0);

    // Envío: la tarifa debe venir firmada por nuestro cotizador (o ser la estimada, que se recalcula).
    const shippingCostNum = pickup ? 0 : costoEnvio({ cp, paqueteria: shipping_carrier, precio: shipping_price, firma: shipping_signature, subtotal });
    if (shippingCostNum === null) {
      res.status(400).json({ error: 'La cotización de tu envío venció. Recarga la página y vuelve a elegir tu opción de envío (tu carrito se conserva).' });
      return;
    }

    // Cupón: se valida y calcula aquí con el subtotal real (lo que haya
    // calculado el navegador se ignora). Si no aplica, se avisa en vez de
    // cobrar sin el descuento que el cliente esperaba.
    let descuento = 0, cuponCodigo = null, cuponEtiqueta = null;
    if (coupon_code && String(coupon_code).trim()) {
      const c = await validarCupon(serviceRoleKey, coupon_code, { email: customer_email, subtotal });
      if (!c.ok) { res.status(400).json({ error: c.error, cuponInvalido: true }); return; }
      descuento = c.descuento;
      cuponCodigo = normalizarCodigo(coupon_code);
      cuponEtiqueta = `Cupón ${cuponCodigo} (${c.etiqueta})`;
    }
    // "Requiero factura": los precios de la tienda son sin IVA (igual que en el POS), así que se suma el
    // 16% sobre los productos ya con el cupón; el envío no lleva IVA aparte (como en los pedidos manuales,
    // ver lib/factura-venta.js). Solo esos pedidos se pueden facturar en /facturar.
    const conFactura = requiere_factura === true || requiere_factura === 'true';
    const iva = conFactura ? Math.round((subtotal - descuento) * 0.16 * 100) / 100 : 0;
    const total = Math.round((subtotal - descuento + iva + shippingCostNum) * 100) / 100;
    const fullAddress = pickup ? `Recoger en tienda: ${pickup.name} (${pickup.address})` : `${address}, Col. ${colonia}, ${municipio}, ${estado}, CP ${cp}`;

    const orderPayload = {
      customer_name,
      customer_email,
      customer_phone,
      shipping_address: fullAddress,
      shipping_cp: pickup ? '' : String(cp).slice(0, 10),
      shipping_cost: shippingCostNum,
      shipping_carrier: pickup ? `Recoger en tienda - ${pickup.name}` : shipping_carrier,
      payment_method: limpio(payment_method, 40),
      items: resolved.map(({ id, name, sku, price, qty }) => ({ id, name, sku, price, qty })),
      subtotal,
      iva,
      requiere_factura: conFactura,
      total,
      status: 'Pendiente',
      ...(cuponCodigo ? { discount_amount: descuento, discount_label: cuponEtiqueta, cupon_codigo: cuponCodigo } : {})
    };

    if (!(total > 0)) { res.status(400).json({ error: 'El total del pedido no es válido. Escríbenos por WhatsApp.' }); return; }

    // Se guarda con la llave de servicio. Folio al azar (no se puede adivinar el del siguiente cliente);
    // la columna es única: si ya existe se intenta con otro. Sin guardar el pedido NO se cobra.
    let folio = null;
    for (let i = 0; i < 6 && !folio; i++) {
      const candidato = 'WEB-' + crypto.randomInt(100000, 1000000);
      const r = await fetch(`${SUPABASE_URL}/rest/v1/pedidos_online`, {
        method: 'POST',
        headers: {
          apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json', Prefer: 'return=minimal'
        },
        body: JSON.stringify({ folio: candidato, ...orderPayload })
      });
      if (r.ok) folio = candidato;
      else if (r.status !== 409) throw new Error(`pedidos_online -> HTTP ${r.status}`);
    }
    if (!folio) throw new Error('sin folio disponible');
    // Sin aviso push aquí: el pedido aún no está pagado. El aviso sale cuando el pago se acredita (lib/mp-pago.js).

    res.status(200).json({ folio, envio: shippingCostNum, subtotal, descuento, cupon: cuponCodigo, iva, total, items: orderPayload.items });
  } catch (err) {
    console.error('crear-pedido:', err.message);
    res.status(502).json({ error: 'No se pudo registrar tu pedido y no se hizo ningún cobro. Intenta de nuevo.' });
  }
};

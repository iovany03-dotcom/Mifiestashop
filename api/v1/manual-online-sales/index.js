// API pública /api/v1/manual-online-sales (scope manual-online-sales:read)
// GET ?from=YYYY-MM-DD&to=YYYY-MM-DD
//
// Devuelve, por día y por quién lo capturó, el total de pedidos de
// pedidos_online con source = 'manual' (un asesor lo tecleó a mano:
// WhatsApp, teléfono, etc.) YA ENTREGADOS, agrupados por el día en que se
// marcaron como "Entregado" (historial del pedido). A propósito EXCLUYE:
//   - source = 'checkout' (el cliente pagó solo vía Mercado Pago)
//   - todo lo que no esté "Entregado" (pendiente, pago aceptado, enviado,
//     cancelado): la comisión solo se paga por pedidos entregados
//     (pedido explícito 2026-11-30).
// Pedidos capturados antes de CUTOVER ya se pagaron con la regla anterior
// (por fecha de captura): no se vuelven a contar al entregarse.
// Existe para que un sistema externo (nómina) pueda pagar comisión
// individual por ventas en línea solo a quien de verdad las generó,
// sin mezclar los pagos automáticos de Mercado Pago.
// `reviews`: fotos de reseña subidas por día y por persona (una por ticket) con su hora, para el bono de reseñas.
// `revenue` lleva IVA; `revenue_net` es lo mismo sin el IVA cobrado (pedido 2026-12-30).
const { authenticateApiRequest, sendApiError } = require('../../../lib/api-auth.js');

const SUPABASE_URL = 'https://iuoirslxjcyarvmrqyjd.supabase.co';
// Desde esta fecha (inicio de la quincena del 16 nov 2026) la comisión se cuenta por fecha de ENTREGA.
const CUTOVER = '2026-11-16T00:00:00-06:00';

// IVA cobrado en el pedido: el de su columna o, en los capturados a mano con "Aplicar IVA" (columna en 0), el que
// va dentro del total: (subtotal − descuento) × 1.16 + envío. Misma regla que api/pedido-admin.js.
function ivaDelPedido(o) {
  const iva = Number(o.iva) || 0;
  if (iva > 0) return iva;
  const base = (Number(o.subtotal) || 0) - (Number(o.discount_amount) || 0);
  const envio = Number(o.shipping_cost) || 0;
  const conIva = base > 0 && Math.abs(base * 1.16 + envio - Number(o.total)) <= Math.min(1, base * 0.08);
  return conIva ? Number(o.total) - envio - base : 0;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (req.method !== 'GET') {
    return sendApiError(res, 405, 'Método no permitido. Usa GET.', 'method_not_allowed');
  }

  const auth = await authenticateApiRequest(req, 'manual-online-sales:read');
  if (!auth.ok) return sendApiError(res, auth.status, auth.error);

  const { from, to } = req.query;
  if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    return sendApiError(res, 400, 'Parámetros requeridos: from, to (YYYY-MM-DD).', 'invalid_params');
  }

  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceRoleKey) return sendApiError(res, 500, 'SUPABASE_SERVICE_ROLE_KEY no configurado en Vercel.', 'not_configured');

  try {
    const headers = { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` };
    // Un pedido puede entregarse semanas después de capturarse: se buscan los entregados capturados
    // desde 90 días antes del rango (o desde CUTOVER) y se filtran por su fecha de entrega.
    const fromMs = new Date(from + 'T00:00:00-06:00').getTime();
    const since = new Date(Math.max(fromMs - 90 * 86400000, new Date(CUTOVER).getTime())).toISOString();
    const url = `${SUPABASE_URL}/rest/v1/pedidos_online?select=folio,created_by,created_at,total,subtotal,iva,discount_amount,shipping_cost,status,evidencia_at&source=eq.manual` +
      `&status=eq.Entregado&created_at=gte.${encodeURIComponent(since)}` +
      `&created_at=lte.${encodeURIComponent(to + 'T23:59:59-06:00')}&limit=10000`;
    const r = await fetch(url, { headers });
    if (!r.ok) return sendApiError(res, 502, 'No se pudo consultar pedidos_online.', 'upstream_error');
    const rows = await r.json();

    // Fecha de entrega = primer cambio de estado a "Entregado" en el historial; si no hay, la evidencia de entrega.
    const deliveredAt = {};
    const folios = rows.map(o => o.folio).filter(Boolean);
    for (let i = 0; i < folios.length; i += 150) {
      const chunk = folios.slice(i, i + 150).map(f => `"${String(f).replace(/"/g, '')}"`).join(',');
      const hr = await fetch(`${SUPABASE_URL}/rest/v1/pedido_historial?select=folio,created_at,detalle` +
        `&folio=in.(${encodeURIComponent(chunk)})&detalle=ilike.${encodeURIComponent('*→ Entregado*')}&order=created_at.asc&limit=10000`, { headers });
      if (!hr.ok) return sendApiError(res, 502, 'No se pudo consultar pedido_historial.', 'upstream_error');
      (await hr.json()).forEach(h => { if (!deliveredAt[h.folio]) deliveredAt[h.folio] = h.created_at; });
    }

    const rr = await fetch(`${SUPABASE_URL}/rest/v1/resenas_venta?select=subido_por,creado_at` +
      `&creado_at=gte.${encodeURIComponent(from + 'T00:00:00-06:00')}&creado_at=lte.${encodeURIComponent(to + 'T23:59:59-06:00')}&limit=10000`, { headers });
    if (!rr.ok) return sendApiError(res, 502, 'No se pudo consultar resenas_venta.', 'upstream_error');
    const porDia = {};
    (await rr.json()).forEach(x => {
      const dia = new Date(x.creado_at).toLocaleString('sv-SE', { timeZone: 'America/Mexico_City' }).slice(0, 10);
      const quien = (x.subido_por || '').trim();
      const fila = porDia[`${quien}|${dia}`] || (porDia[`${quien}|${dia}`] = { uploaded_by: quien, date: dia, count: 0, times: [] });
      fila.count++;
      fila.times.push(new Date(x.creado_at).toISOString());
    });
    const reviews = Object.values(porDia).sort((a, b) => a.date.localeCompare(b.date) || a.uploaded_by.localeCompare(b.uploaded_by));

    const buckets = {}; // `${created_by}|${YYYY-MM-DD}` -> { revenue, net }

    rows.forEach(o => {
      const createdBy = (o.created_by || '').trim();
      if (!createdBy) return;
      const when = deliveredAt[o.folio] || o.evidencia_at;
      if (!when) return; // marcado como entregado sin fecha registrada: no se puede ubicar en un periodo
      const local = new Date(when).toLocaleString('sv-SE', { timeZone: 'America/Mexico_City' });
      const dateISO = local.slice(0, 10);
      if (dateISO < from || dateISO > to) return;
      const key = `${createdBy}|${dateISO}`;
      const total = parseFloat(o.total || 0);
      const b = buckets[key] || (buckets[key] = { revenue: 0, net: 0 });
      b.revenue += total;
      b.net += total - ivaDelPedido(o);
    });

    const data = Object.entries(buckets)
      .map(([key, b]) => {
        const [createdBy, date] = key.split('|');
        return { created_by: createdBy, date, revenue: Math.round(b.revenue * 100) / 100, revenue_net: Math.round(b.net * 100) / 100 };
      })
      .sort((a, b) => a.date.localeCompare(b.date) || a.created_by.localeCompare(b.created_by));

    res.status(200).json({
      data, reviews, from, to,
      note: 'Solo pedidos capturados a mano (source=manual) y ENTREGADOS, por fecha de entrega. Excluye checkout/Mercado Pago a propósito.',
    });
  } catch (err) {
    sendApiError(res, 500, 'Error al consultar ventas en línea manuales: ' + err.message, 'internal_error');
  }
};

// Vercel serverless function: acciones sobre un pedido desde el detalle del
// pedido en el back office.
//
// Origen del pedido:
//   - "online": pedidos_online (checkout de la tienda y pedidos creados a
//     mano con "+ Crear Pedido").
//   - "pos": pos_tickets (ventas del Sistema POS de esta app).
//   - "prestashop": ps_pedidos, el histórico de los pedidos de las cajas de
//     PrestaShop (ya desconectado): solo lectura, aquí se rechaza.
//
// Acciones:
//   - estado:   cambia el estado. Si el nuevo estado es "Cancelado" hace lo
//               mismo que cancelar.
//   - cancelar: estado "Cancelado" y regresa el stock que descontó el pedido
//               (los movimientos con su folio en pos_stock_moves se
//               compensan con uno de motivo "cancelacion"; si ya estaba
//               regresado, no hace nada — se puede llamar dos veces).
//   - eliminar: SOLO el super administrador (contraseña de admin, no
//               personal). Regresa el stock igual que cancelar y borra el
//               pedido.
//
//   - datos:     nota interna, fecha de entrega y guía (pedidos de la tienda).
//   - historial: lista el historial de movimientos del pedido (cualquier origen).
//   - productos: (solo pedidos de la tienda / manuales) quitar, agregar o cambiar cantidades.
//               { lineas: [{ linea (posición actual en items) | id (producto nuevo), qty }] }
//               Las líneas que ya estaban conservan su precio; las nuevas llevan el precio de menudeo del
//               catálogo. Se recalculan subtotal, IVA (si el pedido lo lleva) y total, y si el pedido ya
//               había descontado stock se ajusta la diferencia (motivo "edicion_pedido").
//   - resena_regalo: (solo tickets del POS) adjunta o quita la reseña que dejó el cliente por un producto de regalo.
//               { linea (posición en items), url?, comentario?, imagen?: {media_type, data (base64)}, quitar? }
//
// Cada estado, cancelación, borrado y cambio de datos se anota en pedido_historial (lib/pedido-historial.js)
// con el nombre de quien lo hizo (sacado de la sesión en el servidor) y la fecha y hora.
//
// POST { p_admin_password, p_staff_email, p_staff_pin, accion, origen, folio,
//        estado?, registradoPor? } -> { ok: true, estado?, piezasRegresadas, historialRegistrado }
const historial = require('../lib/pedido-historial.js');
const { rest, regresarStock, bodegaDePedido } = require('../lib/pedido-stock.js');

const SUPABASE_URL = 'https://iuoirslxjcyarvmrqyjd.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Iml1b2lyc2x4amN5YXJ2bXJxeWpkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkwOTg3OTUsImV4cCI6MjEwNDY3NDc5NX0.xX4w3DbmPuTenwpZcotLRH_O3YAdRrBdz4gTWviJs5k';
// "Factura anticipada": permite facturar el pedido aunque todavía no esté pagado (ver api/facturama.js);
// no cuenta como venta cobrada. Cuando se paga se cambia a Pago aceptado (o lo hace Mercado Pago solo).
const ESTADOS = ['Pendiente', 'Pendiente de pago', 'Factura anticipada', 'Pago aceptado', 'Error en el pago', 'En preparación', 'Enviado', 'Entregado', 'Cancelado', 'Reembolsado'];

async function rpc(fn, params) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  if (!r.ok) return false;
  return !!(await r.json());
}

// Valores del pedido ANTES del cambio, para escribir en el historial "de qué a qué". Si no se pueden
// leer, el cambio igual se hace y el historial queda sin el valor anterior.
async function leerPedido(api, origen, folio) {
  try {
    const table = origen === 'online' ? 'pedidos_online' : 'pos_tickets';
    const cols = origen === 'online' ? 'status,nota,delivery_date,tracking_number,evidencia_tipo,evidencia_url,evidencia_id_url' : 'estado';
    const rows = await api(`${table}?folio=eq.${encodeURIComponent(folio)}&select=${cols}&limit=1`);
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  } catch (e) {
    return null;
  }
}
const estadoActual = (origen, row) => row ? (origen === 'online' ? (row.status || 'Pendiente') : (row.estado || 'Pago aceptado')) : null;
const fmtFecha = v => (v ? String(v).slice(0, 10) : '—');

// Para marcar un pedido como Enviado o Entregado hace falta una prueba: la guía de la paquetería, el baucher
// del viaje de Uber / Lala Move, o el ticket firmado por quien recibió con la foto de su identificación.
const ESTADOS_CON_EVIDENCIA = ['Enviado', 'Entregado'];
const https = v => /^https:\/\/[^\s"'<>]+$/i.test(String(v || ''));
function tieneEvidencia(p) {
  if (!p) return false;
  if (String(p.tracking_number || '').trim()) return true;
  if (p.evidencia_tipo === 'uber_lala') return https(p.evidencia_url);
  if (p.evidencia_tipo === 'ticket_firmado') return https(p.evidencia_url) && https(p.evidencia_id_url);
  return false;
}
const MSG_EVIDENCIA = 'Para marcar el pedido como Enviado o Entregado primero genera la guía, o adjunta el baucher de Uber / Lala, o el ticket firmado por el cliente con su identificación (en el detalle del pedido, sección Envío).';

async function setEstado(api, origen, folio, estado) {
  const f = encodeURIComponent(folio);
  const table = origen === 'online' ? 'pedidos_online' : 'pos_tickets';
  const column = origen === 'online' ? 'status' : 'estado';
  const rows = await api(`${table}?folio=eq.${f}`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ [column]: estado }) });
  return Array.isArray(rows) && rows.length > 0;
}


const NO_EDITABLES = ['Enviado', 'Entregado', 'Cancelado', 'Reembolsado'];
const r2 = n => Math.round(n * 100) / 100;

// Quitar / agregar / cambiar cantidades de un pedido de la tienda en línea o manual.
async function editarProductos(api, folio, lineas, registradoPor) {
  if (!Array.isArray(lineas) || lineas.length > 300) return { error: 'Lista de productos inválida.' };
  const filas = await api(`pedidos_online?folio=eq.${encodeURIComponent(folio)}&select=status,items,subtotal,discount_amount,iva,shipping_cost,total,source,shipping_carrier&limit=1`);
  const p = Array.isArray(filas) && filas[0];
  if (!p) return { status: 404, error: 'Pedido no encontrado.' };
  const estado = p.status === 'Pagado' ? 'Pago aceptado' : (p.status || 'Pendiente');
  if (NO_EDITABLES.includes(estado)) return { status: 409, error: `El pedido está "${estado}": ya no se pueden cambiar sus productos.` };
  const viejos = Array.isArray(p.items) ? p.items : [];

  const nuevos = [];
  const idsNuevos = [];
  for (const l of lineas) {
    const qty = Number(l && l.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 9999) return { error: 'Cantidad inválida.' };
    if (l.linea !== undefined && l.linea !== null) {
      const it = viejos[Number(l.linea)];
      if (!Number.isInteger(Number(l.linea)) || !it) return { error: 'Línea del pedido inválida.' };
      nuevos.push({ ...it, qty });
    } else {
      const id = parseInt(l.id, 10);
      if (!(id > 0)) return { error: 'Producto inválido.' };
      idsNuevos.push(id);
      nuevos.push({ id, qty, _nuevo: true });
    }
  }
  if (!nuevos.length) return { error: 'El pedido debe tener al menos un producto. Si ya no lo quiere, cancélalo.' };
  if (idsNuevos.length) {
    const cat = await api(`catalogo_productos?select=id,name,sku,price&id=in.(${[...new Set(idsNuevos)].join(',')})`);
    const porId = new Map((Array.isArray(cat) ? cat : []).map(c => [Number(c.id), c]));
    for (const it of nuevos.filter(x => x._nuevo)) {
      const c = porId.get(it.id);
      if (!c) return { error: `El producto #${it.id} no existe en el catálogo.` };
      Object.assign(it, { name: c.name || `Producto #${it.id}`, sku: c.sku || `PS-${it.id}`, price: Number(c.price) || 0 });
    }
  }
  // Una sola línea por producto (si se agrega uno que ya estaba, se suma a esa línea).
  const items = [];
  nuevos.forEach(it => {
    const prev = it.id ? items.find(x => x.id && Number(x.id) === Number(it.id) && Number(x.price) === Number(it.price)) : null;
    if (prev) prev.qty += it.qty; else { const c = { ...it }; delete c._nuevo; items.push(c); }
  });

  const subtotalViejo = Number(p.subtotal) || 0, desc0 = Number(p.discount_amount) || 0, envio = Number(p.shipping_cost) || 0;
  const subtotal = r2(items.reduce((s, it) => s + (Number(it.price) || 0) * it.qty, 0));
  const descuento = Math.min(desc0, subtotal);
  const base = subtotal - descuento;
  // IVA: los pedidos con "Requiero factura" lo guardan en la columna iva; los manuales con IVA solo lo
  // llevan en el total ((subtotal − descuento) × 1.16 + envío). Se conserva la misma forma.
  const ivaCol = Number(p.iva) || 0;
  const base0 = subtotalViejo - desc0;
  const ivaEnTotal = !(ivaCol > 0) && base0 > 0 && Math.abs(base0 * 1.16 + envio - Number(p.total)) <= 1;
  const iva = ivaCol > 0 ? r2(base * 0.16) : 0;
  const total = r2(ivaEnTotal ? base * 1.16 + envio : base + iva + envio);
  const patch = { items, subtotal, iva: ivaCol > 0 ? iva : p.iva, total };
  if (desc0 > 0) patch.discount_amount = descuento;
  const rows = await api(`pedidos_online?folio=eq.${encodeURIComponent(folio)}`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(patch) });
  if (!Array.isArray(rows) || !rows.length) return { status: 404, error: 'Pedido no encontrado.' };

  // Stock: solo si el pedido ya lo había descontado (pagado o manual). Se lleva cada producto a lo que dice el pedido.
  let piezasAjustadas = 0;
  const moves = await api(`pos_stock_moves?select=id_product,almacen,qty&folio=eq.${encodeURIComponent(folio)}`);
  if (Array.isArray(moves) && moves.length) {
    const neto = new Map(), almacenDe = new Map();
    moves.forEach(m => {
      const id = Number(m.id_product);
      neto.set(id, (neto.get(id) || 0) + Number(m.qty || 0));
      if (!almacenDe.has(id)) almacenDe.set(id, m.almacen);
    });
    const porDefecto = moves[0].almacen || bodegaDePedido(p.shipping_carrier);
    const objetivo = new Map();
    items.forEach(it => { const id = Number(it.id); if (id > 0) objetivo.set(id, (objetivo.get(id) || 0) + it.qty); });
    const ajustes = [];
    new Set([...neto.keys(), ...objetivo.keys()]).forEach(id => {
      const delta = -(objetivo.get(id) || 0) - (neto.get(id) || 0);
      if (Math.abs(delta) < 1e-9) return;
      ajustes.push({ id_product: id, almacen: almacenDe.get(id) || porDefecto, qty: delta, motivo: 'edicion_pedido', folio, registrado_por: registradoPor || 'Admin' });
      piezasAjustadas += Math.abs(delta);
    });
    if (ajustes.length) await api('pos_stock_moves', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(ajustes) });
  }

  // Detalle para el historial: qué cambió.
  const cuenta = arr => { const m = new Map(); arr.forEach(it => { const k = `${it.id || ''}|${it.name}`; m.set(k, { name: it.name, qty: (m.get(k)?.qty || 0) + Number(it.qty) }); }); return m; };
  const a = cuenta(viejos), b = cuenta(items), cambios = [];
  new Set([...a.keys(), ...b.keys()]).forEach(k => {
    const x = a.get(k)?.qty || 0, y = b.get(k)?.qty || 0, n = (a.get(k) || b.get(k)).name;
    if (!x) cambios.push(`+ ${n} ×${y}`); else if (!y) cambios.push(`− ${n} (quitado)`); else if (x !== y) cambios.push(`${n}: ${x} → ${y}`);
  });
  const fmt = n => '$' + Number(n).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const detalle = `Productos editados: ${cambios.join(' · ') || 'sin cambios'} · Total: ${fmt(p.total)} → ${fmt(total)}`
    + (desc0 > descuento ? ` · descuento ajustado a ${fmt(descuento)}` : '')
    + (piezasAjustadas ? ` · stock ajustado (${piezasAjustadas} pzas)` : '');
  return { pedido: { items, subtotal, iva: patch.iva, total, totalAnterior: Number(p.total), estado }, piezasAjustadas, detalle };
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).json({ error: 'Método no permitido' }); return; }

  let body = {};
  try { body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {}); }
  catch (e) { res.status(400).json({ error: 'JSON inválido' }); return; }

  const { accion, origen } = body;
  const folio = String(body.folio || '').trim();
  const registradoPor = String(body.registradoPor || '').slice(0, 80);
  if (!folio || folio.length > 60) { res.status(400).json({ error: 'Folio inválido.' }); return; }
  if (!['online', 'pos', 'prestashop'].includes(origen)) { res.status(400).json({ error: 'Origen inválido.' }); return; }

  const session = await rpc('rpc_check_session', {
    p_admin_password: body.p_admin_password ?? null, p_staff_email: body.p_staff_email ?? null, p_staff_pin: body.p_staff_pin ?? null
  }).catch(() => false);
  if (!session) { res.status(401).json({ error: 'unauthorized' }); return; }

  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  // Historial de movimientos del pedido: quién hizo cada cambio, qué y cuándo.
  if (accion === 'historial') {
    if (!serviceKey) { res.status(500).json({ error: 'Falta SUPABASE_SERVICE_ROLE_KEY en Vercel' }); return; }
    try { res.status(200).json({ historial: await historial.listar(serviceKey, folio) }); }
    catch (e) { res.status(502).json({ error: 'No se pudo leer el historial.', detail: String(e.message || e).slice(0, 200) }); }
    return;
  }

  if (origen === 'prestashop') {
    res.status(409).json({ error: 'Este pedido es del histórico de las cajas de PrestaShop: es solo de consulta, no se puede cambiar su estado, cancelar ni borrar.' });
    return;
  }

  const usuario = (await historial.actorName(body)) || 'Desconocido';
  const serviceRoleKey = serviceKey;
  if (!serviceRoleKey) { res.status(500).json({ error: 'Falta SUPABASE_SERVICE_ROLE_KEY en Vercel' }); return; }
  const api = rest(serviceRoleKey);

  try {
    // Los folios viejos del POS (5 cifras al azar) a veces se repiten y todo aquí se busca por folio: cancelar,
    // borrar o editar uno cambiaría también la venta de otro cliente. Mejor no hacer nada y avisar.
    if (origen === 'pos') {
      const mismos = await api(`pos_tickets?folio=eq.${encodeURIComponent(folio)}&select=id,created_at,total&order=created_at.desc&limit=20`);
      if (Array.isArray(mismos) && mismos.length > 1) {
        const lista = mismos.map(t => `${new Date(t.created_at).toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' })} por $${Number(t.total).toFixed(2)}`).join(' y ');
        res.status(409).json({ error: `Hay ${mismos.length} ventas con el folio ${folio} (${lista}). No se cambió nada para no afectar la otra venta: pide que lo hagan directo en el sistema.` });
        return;
      }
    }

    if (accion === 'estado' || accion === 'cancelar') {
      const estado = accion === 'cancelar' ? 'Cancelado' : String(body.estado || '');
      if (!ESTADOS.includes(estado)) { res.status(400).json({ error: 'Estado no válido.' }); return; }
      const previo = await leerPedido(api, origen, folio);
      if (origen === 'online' && ESTADOS_CON_EVIDENCIA.includes(estado)) {
        // Se lee aparte (sin tragarse el error): si no se puede verificar, no se deja pasar.
        const filas = await api(`pedidos_online?folio=eq.${encodeURIComponent(folio)}&select=tracking_number,evidencia_tipo,evidencia_url,evidencia_id_url&limit=1`);
        if (!Array.isArray(filas) || !filas[0]) { res.status(404).json({ error: 'Pedido no encontrado.' }); return; }
        if (!tieneEvidencia(filas[0])) { res.status(409).json({ error: MSG_EVIDENCIA }); return; }
      }
      const de = estadoActual(origen, previo);
      if (!await setEstado(api, origen, folio, estado)) { res.status(404).json({ error: 'Pedido no encontrado.' }); return; }
      const piezasRegresadas = estado === 'Cancelado' ? await regresarStock(api, folio, registradoPor || usuario) : 0;
      let historialRegistrado = true;
      if (de !== estado || piezasRegresadas > 0) {
        const piezas = piezasRegresadas > 0 ? ` · se regresaron ${piezasRegresadas} piezas al stock` : '';
        historialRegistrado = await historial.registrar(serviceRoleKey, {
          folio, origen, accion, usuario,
          detalle: accion === 'cancelar' ? `Pedido cancelado${de ? ` (estaba en "${de}")` : ''}${piezas}` : `Estado: ${de || '—'} → ${estado}${piezas}`
        });
      }
      res.status(200).json({ ok: true, estado, piezasRegresadas, historialRegistrado });
      return;
    }

    // Nota interna, fecha de entrega y guía de la paquetería (solo pedidos
    // de la tienda en línea / manuales).
    if (accion === 'datos') {
      if (origen !== 'online') { res.status(400).json({ error: 'Solo se pueden editar pedidos de la tienda en línea o manuales.' }); return; }
      const patch = {};
      if (body.nota !== undefined) patch.nota = String(body.nota || '').slice(0, 2000) || null;
      if (body.deliveryDate !== undefined) {
        const d = body.deliveryDate ? String(body.deliveryDate) : null;
        if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) { res.status(400).json({ error: 'Fecha inválida.' }); return; }
        patch.delivery_date = d;
      }
      if (body.trackingNumber !== undefined) patch.tracking_number = String(body.trackingNumber || '').trim().slice(0, 100) || null;
      if (!Object.keys(patch).length) { res.status(400).json({ error: 'Nada que guardar.' }); return; }
      const antes = (await leerPedido(api, 'online', folio)) || {};
      const rows = await api(`pedidos_online?folio=eq.${encodeURIComponent(folio)}`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(patch) });
      if (!Array.isArray(rows) || rows.length === 0) { res.status(404).json({ error: 'Pedido no encontrado.' }); return; }
      const cambios = [];
      if (patch.nota !== undefined && (antes.nota || null) !== patch.nota) cambios.push('Nota interna actualizada');
      if (patch.delivery_date !== undefined && fmtFecha(antes.delivery_date) !== fmtFecha(patch.delivery_date)) cambios.push(`Fecha de entrega: ${fmtFecha(antes.delivery_date)} → ${fmtFecha(patch.delivery_date)}`);
      if (patch.tracking_number !== undefined && (antes.tracking_number || null) !== patch.tracking_number) cambios.push(`Guía de rastreo: ${antes.tracking_number || '—'} → ${patch.tracking_number || '—'}`);
      const historialRegistrado = await historial.registrar(serviceRoleKey, cambios.map(detalle => ({ folio, origen, accion: 'datos', detalle, usuario })));
      res.status(200).json({ ok: true, historialRegistrado });
      return;
    }

    // Evidencia de envío/entrega: baucher de Uber / Lala, o ticket firmado + identificación (fotos ya subidas
    // a assets/entregas/). La guía no se sube aquí: es el número de rastreo (acción "datos").
    //   { tipo: 'uber_lala'|'ticket_firmado', url, idUrl? } | { quitar: true }
    if (accion === 'evidencia') {
      if (origen !== 'online') { res.status(400).json({ error: 'Solo los pedidos de la tienda en línea o manuales llevan evidencia de envío.' }); return; }
      const prefijo = `${SUPABASE_URL}/storage/v1/object/public/assets/entregas/`;
      let patch;
      if (body.quitar === true) patch = { evidencia_tipo: null, evidencia_url: null, evidencia_id_url: null, evidencia_por: null, evidencia_at: null };
      else {
        const tipo = String(body.tipo || '');
        const url = String(body.url || ''), idUrl = String(body.idUrl || '');
        if (!['uber_lala', 'ticket_firmado'].includes(tipo)) { res.status(400).json({ error: 'Tipo de evidencia no válido.' }); return; }
        if (!url.startsWith(prefijo) || !https(url)) { res.status(400).json({ error: 'Falta la foto del baucher o del ticket firmado.' }); return; }
        if (tipo === 'ticket_firmado' && (!idUrl.startsWith(prefijo) || !https(idUrl))) { res.status(400).json({ error: 'El ticket firmado necesita también la foto de la identificación de quien recibió.' }); return; }
        patch = { evidencia_tipo: tipo, evidencia_url: url, evidencia_id_url: tipo === 'ticket_firmado' ? idUrl : null, evidencia_por: usuario, evidencia_at: new Date().toISOString() };
      }
      const rows = await api(`pedidos_online?folio=eq.${encodeURIComponent(folio)}`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(patch) });
      if (!Array.isArray(rows) || rows.length === 0) { res.status(404).json({ error: 'Pedido no encontrado.' }); return; }
      const historialRegistrado = await historial.registrar(serviceRoleKey, { folio, origen, accion: 'evidencia', usuario,
        detalle: body.quitar === true ? 'Se quitó la evidencia de envío' : `Evidencia de envío adjunta: ${patch.evidencia_tipo === 'uber_lala' ? 'baucher de Uber / Lala' : 'ticket firmado con identificación'}` });
      res.status(200).json({ ok: true, historialRegistrado });
      return;
    }

    // Reseña por un regalo del POS: el ticket lleva líneas con regalo:true (ver confirmPOSSale); aquí se
    // adjunta después la reseña que dejó el cliente (liga, comentario y/o captura) o se quita.
    if (accion === 'resena_regalo') {
      if (origen !== 'pos') { res.status(400).json({ error: 'Los regalos por reseña son de los tickets del POS.' }); return; }
      const rows = await api(`pos_tickets?folio=eq.${encodeURIComponent(folio)}&select=items&limit=1`);
      const items = Array.isArray(rows) && rows[0] && Array.isArray(rows[0].items) ? rows[0].items : null;
      if (!items) { res.status(404).json({ error: 'Ticket no encontrado.' }); return; }
      const idx = Number(body.linea);
      if (!Number.isInteger(idx) || !items[idx] || items[idx].regalo !== true) { res.status(400).json({ error: 'Esa línea no es un regalo por reseña.' }); return; }
      const it = items[idx];
      if (body.quitar === true) {
        delete it.resena;
        await api(`pos_tickets?folio=eq.${encodeURIComponent(folio)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ items }) });
        const historialRegistrado = await historial.registrar(serviceRoleKey, { folio, origen, accion: 'resena_regalo', usuario, detalle: `Se quitó la reseña del regalo "${it.name}"` });
        res.status(200).json({ ok: true, resena: null, historialRegistrado });
        return;
      }
      const url = String(body.url || '').trim();
      const comentario = String(body.comentario || '').trim().slice(0, 1000);
      if (url && !/^https:\/\/[^\s"'<>]+$/i.test(url)) { res.status(400).json({ error: 'La liga de la reseña debe empezar con https://' }); return; }
      let imagen = it.resena && it.resena.imagen || null;
      if (body.imagen && body.imagen.data) {
        const tipo = String(body.imagen.media_type || '');
        const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[tipo];
        if (!ext) { res.status(400).json({ error: 'La captura debe ser JPG, PNG o WEBP.' }); return; }
        const bytes = Buffer.from(String(body.imagen.data), 'base64');
        if (!bytes.length || bytes.length > 3 * 1024 * 1024) { res.status(400).json({ error: 'La captura debe pesar menos de 3 MB.' }); return; }
        const ruta = `resenas/${folio.replace(/[^A-Za-z0-9-]/g, '')}-${Date.now().toString(36)}.${ext}`;
        const up = await fetch(`${SUPABASE_URL}/storage/v1/object/assets/${ruta}`, {
          method: 'POST', headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}`, 'Content-Type': tipo }, body: bytes
        });
        if (!up.ok) { res.status(502).json({ error: `No se pudo guardar la captura (HTTP ${up.status}).` }); return; }
        imagen = `${SUPABASE_URL}/storage/v1/object/public/assets/${ruta}`;
      }
      if (!url && !comentario && !imagen) { res.status(400).json({ error: 'Agrega la liga, el comentario o la captura de la reseña.' }); return; }
      it.resena = { url: url || null, comentario: comentario || null, imagen, por: usuario, fecha: new Date().toISOString() };
      await api(`pos_tickets?folio=eq.${encodeURIComponent(folio)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ items }) });
      const historialRegistrado = await historial.registrar(serviceRoleKey, { folio, origen, accion: 'resena_regalo', usuario, detalle: `Reseña adjunta por el regalo "${it.name}"` });
      res.status(200).json({ ok: true, resena: it.resena, historialRegistrado });
      return;
    }

    if (accion === 'productos') {
      if (origen !== 'online') { res.status(400).json({ error: 'Solo se pueden editar los productos de pedidos de la tienda en línea o manuales.' }); return; }
      const r = await editarProductos(api, folio, body.lineas, registradoPor || usuario);
      if (r.error) { res.status(r.status || 400).json({ error: r.error }); return; }
      const historialRegistrado = await historial.registrar(serviceRoleKey, { folio, origen, accion: 'productos', usuario, detalle: r.detalle });
      res.status(200).json({ ok: true, ...r.pedido, piezasAjustadas: r.piezasAjustadas, historialRegistrado });
      return;
    }

    if (accion === 'eliminar') {
      const esAdmin = await rpc('rpc_check_admin', { p_password: body.p_admin_password ?? null }).catch(() => false);
      if (!esAdmin) { res.status(403).json({ error: 'Solo el super administrador puede borrar pedidos.' }); return; }
      const de = estadoActual(origen, await leerPedido(api, origen, folio));
      const piezasRegresadas = await regresarStock(api, folio, registradoPor || usuario);
      const table = origen === 'online' ? 'pedidos_online' : 'pos_tickets';
      const rows = await api(`${table}?folio=eq.${encodeURIComponent(folio)}`, { method: 'DELETE', headers: { Prefer: 'return=representation' } });
      if (!Array.isArray(rows) || rows.length === 0) { res.status(404).json({ error: 'Pedido no encontrado.' }); return; }
      const historialRegistrado = await historial.registrar(serviceRoleKey, {
        folio, origen, accion: 'eliminar', usuario,
        detalle: `Pedido borrado${de ? ` (estaba en "${de}")` : ''}${piezasRegresadas > 0 ? ` · se regresaron ${piezasRegresadas} piezas al stock` : ''}`
      });
      res.status(200).json({ ok: true, piezasRegresadas, historialRegistrado });
      return;
    }

    res.status(400).json({ error: 'Acción no reconocida.' });
  } catch (err) {
    res.status(502).json({ error: 'No se pudo completar la operación.', detail: String(err.message || err).slice(0, 300) });
  }
};

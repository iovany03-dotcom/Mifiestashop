// Firma de las tarifas de envío que se le muestran al cliente: api/skydropx-cotizar.js firma cada opción
// y api/crear-pedido.js solo acepta un costo de envío firmado (o la tarifa estimada, que se recalcula
// aquí). Así nadie puede mandar "envío $0" desde la consola del navegador.
const crypto = require('node:crypto');

const VIGENCIA_MS = 12 * 60 * 60 * 1000; // una pestaña de checkout abierta toda la tarde sigue sirviendo
const ENVIO_GRATIS_DESDE = 1500;         // mismo criterio que index.html: subtotal > 1500 y guía < $250
const ENVIO_GRATIS_TARIFA_MAX = 250;

function llave() {
  const k = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return k ? crypto.createHmac('sha256', k).update('mfs-envio-v1').digest() : null;
}
const texto = (cp, paqueteria, precio, vence) => [String(cp).trim(), String(paqueteria).replace(/[<>\s]+/g, ' ').trim().slice(0, 100), Number(precio).toFixed(2), vence].join('|');
const mac = (k, ...a) => crypto.createHmac('sha256', k).update(texto(...a)).digest('base64url');
const nombrePaqueteria = (carrier, service) => carrier + (service ? ' - ' + service : '');

function firmarTarifa({ cp, carrier, service, price }, ahora = Date.now()) {
  const k = llave();
  if (!k) return null;
  const vence = ahora + VIGENCIA_MS;
  return `${vence}.${mac(k, cp, nombrePaqueteria(carrier, service), price, vence)}`;
}

function firmaValida({ cp, paqueteria, precio, firma }, ahora = Date.now()) {
  const k = llave();
  const m = /^(\d{10,16})\.([A-Za-z0-9_-]{43})$/.exec(String(firma || ''));
  if (!k || !m || Number(m[1]) < ahora || !Number.isFinite(Number(precio))) return false;
  const a = Buffer.from(mac(k, cp, paqueteria, precio, Number(m[1]))), b = Buffer.from(m[2]);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Tarifa estimada cuando Skydropx no responde (igual que estimateShippingGuideCost en index.html).
function tarifaEstimada(cp) {
  if (!/^\d{5}$/.test(String(cp))) return null;
  const prefix = parseInt(cp.slice(0, 2), 10);
  let base;
  if (prefix >= 1 && prefix <= 16) base = 120;
  else if (prefix >= 50 && prefix <= 57) base = 150;
  else if (prefix >= 72 && prefix <= 75) base = 110;
  else if (prefix === 76) base = 110;
  else if ([42, 62, 90].includes(prefix)) base = 160;
  else if ([21, 22, 23, 77, 97, 98, 29, 30, 86, 80].includes(prefix)) base = 280;
  else base = 210;
  return base + (parseInt(cp.slice(-2), 10) % 40);
}

// Costo real de envío del pedido, o null si lo que mandó el navegador no se puede comprobar.
function costoEnvio({ cp, paqueteria, precio, firma, subtotal }) {
  const cpt = String(cp || '').trim();
  let tarifa = null;
  if (firma) { if (firmaValida({ cp: cpt, paqueteria, precio, firma })) tarifa = Number(Number(precio).toFixed(2)); }
  else if (paqueteria === 'Envío estándar') tarifa = tarifaEstimada(cpt);
  if (!(tarifa > 0)) return null;
  return tarifa < ENVIO_GRATIS_TARIFA_MAX && subtotal > ENVIO_GRATIS_DESDE ? 0 : tarifa;
}

module.exports = { firmarTarifa, firmaValida, tarifaEstimada, costoEnvio };

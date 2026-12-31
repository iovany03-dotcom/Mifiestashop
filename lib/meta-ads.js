// Gasto en campañas de Meta (Facebook e Instagram), leído en vivo de la API de Marketing.
//
// META_ADS_TOKEN (Vercel): token de un usuario del sistema con permiso ads_read, solo lectura. No sirve
// META_CAPI_TOKEN, que solo manda eventos. Las cuentas salen del propio token: las que se le hayan asignado.
// META_ADS_ACCOUNTS (opcional): números de cuenta separados por coma, para limitarlas.
//
// Meta actualiza el gasto cada 15 minutos y lo puede corregir unos días después, por eso no se guarda copia.
const cal = require('./fotos-comision.js');
const API = 'https://graph.facebook.com/v26.0';
const ACTIVA = 1;

class MetaError extends Error { constructor(codigo, msg) { super(msg); this.codigo = codigo; } }

async function leer(ruta, params) {
  const token = (process.env.META_ADS_TOKEN || '').trim();
  if (!token) throw new MetaError('sin_token', 'Falta conectar Meta: agrega META_ADS_TOKEN en Vercel.');
  const filas = [];
  let after = null;
  for (let pagina = 0; pagina < 40; pagina++) {
    const q = new URLSearchParams({ ...params, limit: '200', ...(after ? { after } : {}) });
    const r = await fetch(`${API}/${ruta}?${q}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) {
      const c = d.error && d.error.code;
      console.error('gasto-ads meta', r.status, c, d.error && d.error.error_subcode, String((d.error && d.error.message) || '').split(token).join('***').slice(0, 200));
      if (c === 190) throw new MetaError('token_vencido', 'Meta ya no acepta la llave: venció o se canceló. Hay que generar otra.');
      if (c === 10 || c === 200) throw new MetaError('sin_permiso', 'La llave no tiene permiso para leer los anuncios (ads_read).');
      if ([4, 17, 32, 613, 80000, 80004].includes(c)) throw new MetaError('limite', 'Meta pide esperar unos minutos antes de volver a consultar.');
      throw new MetaError('meta', `Meta no respondió bien (${c || 'HTTP ' + r.status}).`);
    }
    filas.push(...(d.data || []));
    after = d.paging && d.paging.next && d.paging.cursors && d.paging.cursors.after;
    if (!after) return filas;
  }
  throw new MetaError('meta', 'Meta devolvió demasiadas páginas; el gasto quedaría incompleto.');
}

const centavos = v => Math.round((Number(v) || 0) * 100);
const pesos = c => c / 100;

// La tienda se reconoce por el nombre de la campaña (ej. "MFS-PUEBLA-BATUCADA-CONTACTO").
function tiendaDe(nombre) {
  const t = String(nombre || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (t.includes('puebla')) return 'puebla';
  if (t.includes('queretaro')) return 'queretaro';
  if (t.includes('cdmx') || t.includes('rumania')) return 'rumania';
  return 'general';
}

// La quincena de hoy y las anteriores, de la más nueva a la más vieja.
function ultimasQuincenas(hoy, n) {
  const out = [];
  let q = cal.quincenaDe(hoy);
  while (out.length < n) {
    out.push(q);
    const d = new Date(`${q.desde}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    q = cal.quincenaDe(d.toISOString().slice(0, 10));
  }
  return out;
}

async function gasto({ quincena, hoy = cal.hoyMx(), historial = 6 } = {}) {
  const quincenas = ultimasQuincenas(hoy, historial);
  const q = quincenas.find(x => x.quincena === quincena) || quincenas[0];
  const permitidas = (process.env.META_ADS_ACCOUNTS || '').split(',').map(s => s.replace(/\D/g, '')).filter(Boolean);
  const cuentas = (await leer('me/adaccounts', { fields: 'account_id,name,currency,account_status' }))
    .filter(c => !permitidas.length || permitidas.includes(String(c.account_id)));
  if (!cuentas.length) throw new MetaError('sin_cuentas', 'La llave no tiene ninguna cuenta de anuncios asignada.');

  const rango = (desde, hasta) => JSON.stringify({ since: desde, until: hasta > hoy ? hoy : hasta });
  const datos = await Promise.all(cuentas.map(async c => {
    // Solo se suman pesos: mezclar monedas daría un total falso.
    if (c.currency !== 'MXN') return { c, error: `está en ${c.currency} y no se suma` };
    try {
      const [dias, campanas] = await Promise.all([
        leer(`act_${c.account_id}/insights`, { fields: 'spend', time_increment: '1', time_range: rango(quincenas[quincenas.length - 1].desde, hoy) }),
        leer(`act_${c.account_id}/insights`, { fields: 'campaign_id,campaign_name,spend', level: 'campaign', time_range: rango(q.desde, q.hasta) })
      ]);
      return { c, dias, campanas };
    } catch (e) {
      if (e.codigo === 'token_vencido') throw e;
      return { c, error: e.message };
    }
  }));

  const buenas = datos.filter(d => !d.error);
  const dias = buenas.flatMap(d => d.dias.map(x => ({ fecha: x.date_start, c: centavos(x.spend) })));
  const suma = (l, f) => l.filter(f).reduce((s, x) => s + x.c, 0);
  const campanas = buenas.flatMap(d => d.campanas.map(x => ({ nombre: x.campaign_name, cuenta: d.c.name, tienda: tiendaDe(x.campaign_name), c: centavos(x.spend) })))
    .filter(x => x.c > 0).sort((a, b) => b.c - a.c);
  const tiendas = {};
  campanas.forEach(x => { tiendas[x.tienda] = (tiendas[x.tienda] || 0) + x.c; });
  const total = suma(dias, x => x.fecha >= q.desde && x.fecha <= q.hasta);
  const corridos = Math.round((Date.parse(q.hasta > hoy ? hoy : q.hasta) - Date.parse(q.desde)) / 864e5) + 1;
  return {
    hoy, quincena: q.quincena, desde: q.desde, hasta: q.hasta, en_curso: q.hasta >= hoy,
    total: pesos(total), gasto_hoy: pesos(suma(dias, x => x.fecha === hoy)), promedio_dia: pesos(Math.round(total / corridos)),
    tiendas: Object.entries(tiendas).map(([tienda, c]) => ({ tienda, gasto: pesos(c) })).sort((a, b) => b.gasto - a.gasto),
    campanas: campanas.map(({ c, ...x }) => ({ ...x, gasto: pesos(c) })),
    quincenas: quincenas.map(x => ({ quincena: x.quincena, desde: x.desde, hasta: x.hasta, gasto: pesos(suma(dias, d => d.fecha >= x.desde && d.fecha <= x.hasta)) })),
    cuentas: datos.map(d => ({ nombre: d.c.name, activa: d.c.account_status === ACTIVA, debe_pago: [3, 8, 9].includes(d.c.account_status), error: d.error || null })),
    completo: datos.every(d => !d.error || d.c.currency !== 'MXN'),
    actualizado_at: new Date().toISOString()
  };
}

module.exports = { gasto, tiendaDe, ultimasQuincenas, MetaError };

// Calendario de las fotos del estado y limpieza de la tienda.
//
// Desde el 31 de diciembre de 2026 son DIARIAS: cada día, a cada persona del equipo le aparece en el panel el
// aviso para subir las fotos de su tienda, y solo se pueden subir las de hoy (hora de CDMX). `periodo` es el día.
// Antes eran una vez por quincena: en esos registros `periodo` es la fecha de la quincena.
//
// La comisión se sigue pagando cada quincena: el día 15 y el último del mes (si cae en domingo, el sábado),
// por eso la revisión se agrupa por quincena. Las tiendas abren de lunes a sábado: el domingo no cuenta como falta.
const INICIO_DIARIO = '2026-12-31';
const CERRADO = ['01-01', '12-25'];  // mes-día en que no abren las tiendas: tampoco cuentan como falta
const DIAS_QUINCENA = [15, 31];      // 31 = último día del mes (30 en meses de 30 días)
const ZONA = 'America/Mexico_City';

// Fecha de hoy en CDMX como 'YYYY-MM-DD'.
function hoyMx(ahora = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ahora);
}

const iso = d => d.toISOString().slice(0, 10);
const fecha = s => new Date(`${s}T12:00:00Z`);
const sumarDias = (s, n) => { const d = fecha(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };

// Quincena (YYYY-MM-DD) -> { periodo, pago }.
function calendarioDe(periodo) {
  const domingo = fecha(periodo).getUTCDay() === 0;
  return { periodo, pago: domingo ? sumarDias(periodo, -1) : periodo };
}

function quincenasDelMes(anio, mes) {
  const ultimo = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  return DIAS_QUINCENA.map(d => `${anio}-${String(mes).padStart(2, '0')}-${String(Math.min(d, ultimo)).padStart(2, '0')}`);
}

// Quincena a la que pertenece un día: { quincena, desde, hasta, pago }.
function quincenaDe(dia) {
  const [a, m, d] = dia.split('-').map(Number);
  const [q1, q2] = quincenasDelMes(a, m);
  const mes = dia.slice(0, 8);
  return d <= 15 ? { quincena: q1, desde: mes + '01', hasta: q1, pago: calendarioDe(q1).pago } : { quincena: q2, desde: mes + '16', hasta: q2, pago: calendarioDe(q2).pago };
}

// La entrega abierta hoy: siempre la de hoy.
function ventanaAbierta(hoy = hoyMx()) {
  const q = quincenaDe(hoy);
  return { periodo: hoy, quincena: q.quincena, pago: q.pago };
}

// Días de tienda (lunes a sábado) de una quincena que ya deben tener fotos, hasta hoy inclusive.
function diasEsperados(quincena, hoy = hoyMx()) {
  const { desde, hasta } = quincenaDe(quincena);
  const out = [];
  for (let d = desde < INICIO_DIARIO ? INICIO_DIARIO : desde; d <= hasta && d <= hoy; d = sumarDias(d, 1)) if (fecha(d).getUTCDay() !== 0 && !CERRADO.includes(d.slice(5))) out.push(d);
  return out;
}

// La siguiente quincena cuyo pago es hoy o después (para mostrar "próximo aviso").
function proxima(hoy = hoyMx()) {
  let [a, m] = hoy.split('-').map(Number);
  for (let i = 0; i < 3; i++) {
    for (const p of quincenasDelMes(a, m)) { const c = calendarioDe(p); if (c.pago >= hoy) return c; }
    m++; if (m > 12) { m = 1; a++; }
  }
  return null;
}

const SUCURSALES = { rumania: 'CDMX Rumania', puebla: 'Puebla', queretaro: 'Querétaro' };
// personal_equipo.bodega_asignada ('CDMX Rumania', 'Puebla', 'Todas'…) -> clave o null (puede elegir).
function sucursalDeBodega(b) {
  const t = String(b || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  if (t.includes('rumania')) return 'rumania';
  if (t.includes('puebla')) return 'puebla';
  if (t.includes('queretaro')) return 'queretaro';
  return null;
}

module.exports = { hoyMx, calendarioDe, ventanaAbierta, quincenaDe, diasEsperados, INICIO_DIARIO, proxima, sucursalDeBodega, SUCURSALES, DIAS_QUINCENA };

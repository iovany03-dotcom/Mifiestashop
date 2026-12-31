-- Ventas por mes y tienda contra el año anterior (aplicado en Supabase el 2026-12-31, migraciones
-- ventas_comparativo y ventas_comparativo_moneda). Lo usa api/ventas-comparar.js con la llave de servicio.
--
-- Fuentes: historico_pos_tickets (hasta el 17 de marzo de 2026; la tienda es id_shop del pedido ligado: 1 CDMX,
-- 2 Puebla, 3 Querétaro, comprobado con los cortes de caja), ps_pedidos (marzo a septiembre de 2026, por caja) y
-- pos_tickets (desde septiembre de 2026). No cuenta cancelados, material para decoraciones ni pedidos idénticos
-- repetidos en menos de 20 minutos. Los pedidos guardados en otra moneda (id_currency 1) se pasan a pesos.
CREATE OR REPLACE FUNCTION public.ventas_comparativo(p_anio integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
with par as (
  select (now() at time zone 'America/Mexico_City')::date hoy,
    greatest(2025, least(coalesce(p_anio, extract(year from now() at time zone 'America/Mexico_City')::int), extract(year from now() at time zone 'America/Mexico_City')::int)) anio
), r as (select hoy, anio, make_date(anio - 1, 1, 1) ini, make_date(anio + 1, 1, 1) fin from par),
ps as (
  select case p.id_employee when 230 then 'puebla' when 225 then 'rumania' else 'queretaro' end tienda, p.id::text ref, p.date_add::date f,
    p.total_paid::numeric total, p.id_currency, p.conversion_rate::numeric tasa,
    case when p.id_currency = 1 and p.conversion_rate > 100 and jsonb_typeof(p.items) = 'array' then (select sum((i->>'qty')::numeric) from jsonb_array_elements(p.items) i) end piezas,
    case when p.id_currency = 1 and jsonb_typeof(p.items) = 'array' then (select sum((i->>'qty')::numeric * (i->>'price')::numeric) from jsonb_array_elements(p.items) i) end importe,
    p.total_paid > 300 and lag(p.date_add) over w > p.date_add - interval '20 minutes' repetido
  from ps_pedidos p, r
  where p.id_employee in (225, 226, 230) and p.valid and p.date_add >= r.ini and p.date_add < r.fin
  window w as (partition by p.id_employee, p.total_paid, p.items::text order by p.date_add)
), v as (
  select case o.id_shop when 1 then 'rumania' when 2 then 'puebla' else 'queretaro' end tienda, h.folio ref, h.fecha::date f, h.total_paid::numeric m
  from historico_pos_tickets h join historico_ps5_pedidos o on o.id_order = h.id_order, r
  where o.id_shop in (1, 2, 3) and o.valid and coalesce(o.estado, '') !~* 'cancel' and h.fecha >= r.ini and h.fecha < r.fin
  union all
  select tienda, ref, f, case when id_currency = 1 and total > 20 * nullif(importe, 0) then importe when total > 1000 * nullif(piezas, 0) then round(total / tasa, 2) else total end from ps where not coalesce(repetido, false)
  union all
  select case when t.almacen ~* 'puebla' then 'puebla' when t.almacen ~* 'quer[eé]taro' then 'queretaro' else 'rumania' end,
    t.folio, (t.created_at at time zone 'America/Mexico_City')::date, t.total
  from pos_tickets t, r
  where t.almacen ~* 'puebla|quer[eé]taro|rumania|cdmx|popocat' and t.ps_order_id is null and coalesce(t.estado, '') !~* 'cancel' and coalesce(t.metodo, '') <> 'material'
    and t.created_at >= r.ini::timestamp at time zone 'America/Mexico_City' and t.created_at < r.fin::timestamp at time zone 'America/Mexico_City'
), x as (
  select v.*, extract(month from f)::int mes, extract(year from f)::int = r.anio actual, to_char(f, 'MMDD') <= to_char(r.hoy, 'MMDD') or r.anio < extract(year from r.hoy) corte from v, r
), g as (
  select t.tienda, n.mes,
    coalesce(sum(m) filter (where actual), 0) venta, count(m) filter (where actual) n,
    coalesce(sum(m) filter (where not actual), 0) previa, count(m) filter (where not actual) n_previa,
    coalesce(sum(m) filter (where not actual and corte), 0) previa_corte, count(m) filter (where not actual and corte) n_previa_corte
  from (values ('rumania'), ('puebla'), ('queretaro')) t(tienda) cross join generate_series(1, 12) n(mes) left join x on x.tienda = t.tienda and x.mes = n.mes
  group by 1, 2
)
select jsonb_build_object('hoy', r.hoy, 'anio', r.anio,
  'meses', (select jsonb_agg(jsonb_build_object('tienda', tienda, 'mes', mes, 'venta', round(venta, 2), 'n', n, 'previa', round(previa, 2), 'n_previa', n_previa,
     'previa_corte', round(previa_corte, 2), 'n_previa_corte', n_previa_corte) order by tienda, mes) from g),
  'grandes', (select coalesce(jsonb_agg(jsonb_build_object('tienda', tienda, 'folio', ref, 'fecha', f, 'monto', round(m, 2)) order by m desc), '[]') from x where m >= 10000))
from r
$function$;
revoke all on function public.ventas_comparativo(integer) from public, anon, authenticated;
grant execute on function public.ventas_comparativo(integer) to service_role;

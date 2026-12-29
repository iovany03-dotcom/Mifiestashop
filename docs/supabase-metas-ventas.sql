-- Metas de ventas por tienda y resultado de cada mes (¿fue rentable o se perdió dinero?).
-- Las cifras (margen, metas, bonos) viven solo en la tabla: este repositorio es público.
create table if not exists public.metas_ventas (
  tienda text primary key,            -- misma llave que gastos_generales.sucursales
  nombre text not null,
  id_caja integer not null,           -- empleado/caja de PrestaShop (225, 226, 230)
  patron text not null,               -- expresión que reconoce pos_tickets.almacen
  margen numeric not null check (margen > 0 and margen < 1),
  metas jsonb not null,               -- [{"venta":n,"bonos":[{"nombre":"","monto":n}]}] por quincena
  escalones jsonb not null default '[]', -- bonos antes de la Meta 1, mismo formato que metas
  estado text not null default 'Por aprobar',
  orden integer not null default 0,
  actualizado_at timestamptz not null default now()
);
alter table public.metas_ventas enable row level security;
revoke all on public.metas_ventas from anon, authenticated;

-- Regla: rentable = la venta del mes llega a la Meta 1 de las dos quincenas.
-- Si no llega pero cubre los gastos, "gano_poco"; si no los cubre, "perdio".
create or replace function public.metas_ventas_resumen(p_meses integer default 4)
returns jsonb language sql stable security definer set search_path to 'public' as $$
with hoy as (select (now() at time zone 'America/Mexico_City')::date d),
meses as (
  select g::date ini, (g + interval '1 month')::date fin
  from hoy, generate_series(date_trunc('month', d) - make_interval(months => greatest(1, least(p_meses, 12)) - 1), date_trunc('month', d), interval '1 month') g
  where g >= date '2026-10-01'
),
gastos as (
  select m.tienda, sum(coalesce((g.sucursales->>m.tienda)::numeric, 0)) mes
  from metas_ventas m cross join gastos_generales g group by 1
),
base as (
  select m.*, g.mes gastos_mes, (m.metas->0->>'venta')::numeric meta1 from metas_ventas m join gastos g using (tienda)
),
ventas as (
  select b.tienda, (t.created_at at time zone 'America/Mexico_City')::date f, t.total monto
  from pos_tickets t join base b on t.almacen ~* b.patron
  where t.created_at >= '2026-09-30' and t.ps_order_id is null
    and coalesce(t.estado, '') !~* 'cancel' and coalesce(t.metodo, '') <> 'material'
  union all
  select b.tienda, p.date_add::date, p.total_paid
  from ps_pedidos p join base b on p.id_employee = b.id_caja
  where p.valid and (p.id_currency = 3 or p.id_currency is null) and p.date_add >= '2026-10-01'
),
quincenas as (
  select b.tienda, x.ini, x.fin, q.n, coalesce(sum(v.monto), 0) venta
  from base b cross join meses x cross join (values (1), (2)) q(n)
  left join ventas v on v.tienda = b.tienda and v.f >= x.ini and v.f < x.fin and (extract(day from v.f) <= 15) = (q.n = 1)
  group by 1, 2, 3, 4
),
con_bono as (
  select q.*, coalesce((
    select sum((bo->>'monto')::numeric) from jsonb_array_elements((
      select t.value->'bonos' from base b, jsonb_array_elements(b.metas || b.escalones) t
      where b.tienda = q.tienda and q.venta >= (t.value->>'venta')::numeric
      order by (t.value->>'venta')::numeric desc limit 1)) bo), 0) bono
  from quincenas q
),
mensual as (
  select tienda, ini, fin, sum(venta) venta, sum(bono) bono,
    jsonb_agg(round(venta) order by n) quincenas from con_bono group by 1, 2, 3
),
res as (
  select e.tienda, e.ini, round(e.venta) venta, e.quincenas, round(e.bono) bonos,
    round(e.venta * b.margen - b.gastos_mes - e.bono) ganancia, e.fin > h.d en_curso,
    case when e.venta >= 2 * b.meta1 then 'rentable'
         when e.venta * b.margen - b.gastos_mes >= 0 then 'gano_poco' else 'perdio' end resultado
  from mensual e join base b using (tienda) cross join hoy h
)
select jsonb_build_object('hoy', (select d from hoy), 'tiendas', (
  select jsonb_agg(jsonb_build_object(
    'tienda', b.tienda, 'nombre', b.nombre, 'estado', b.estado, 'gastos_mes', round(b.gastos_mes),
    'minimo_quincena', round(b.gastos_mes / 2 / b.margen), 'minimo_mes', round(b.gastos_mes / b.margen),
    'rentable_quincena', b.meta1, 'rentable_mes', 2 * b.meta1, 'escalones', b.escalones,
    'metas', (select jsonb_agg(t.value || jsonb_build_object('ganancia', round((t.value->>'venta')::numeric * b.margen - b.gastos_mes / 2
        - coalesce((select sum((bo->>'monto')::numeric) from jsonb_array_elements(t.value->'bonos') bo), 0))) order by t.ordinality)
      from jsonb_array_elements(b.metas) with ordinality t),
    'meses', (select jsonb_agg(jsonb_build_object('mes', to_char(r.ini, 'YYYY-MM'), 'venta', r.venta, 'quincenas', r.quincenas, 'bonos', r.bonos,
        'ganancia', r.ganancia, 'en_curso', r.en_curso, 'resultado', r.resultado) order by r.ini desc) from res r where r.tienda = b.tienda)
  ) order by b.orden) from base b))
$$;
revoke all on function public.metas_ventas_resumen(integer) from public, anon, authenticated;

create or replace function public.rpc_admin_metas_ventas(p_edit_password text, p_meses integer default 4)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  if not rpc_check_edit(p_edit_password) then raise exception 'unauthorized'; end if;
  return metas_ventas_resumen(p_meses);
end $$;

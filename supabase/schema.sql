-- =====================================================================
-- SoleStreet - full e-commerce + dropshipping database (Supabase / Postgres)
-- Run this whole file once in Supabase -> SQL Editor.
-- Safe to re-run: it only creates what is missing.
-- =====================================================================

create extension if not exists pgcrypto;
drop function if exists public.payment_mark_failed(uuid, text);

-- ---------------------------------------------------------------------
-- PROFILES + ROLES
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  full_name text,
  phone text,
  role text not null default 'customer' check (role in ('customer','admin')),
  created_at timestamptz not null default now()
);

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, phone)
  values (new.id, new.email, new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'phone')
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
for each row execute function public.handle_new_user();

-- nobody can make themselves admin through the API
create or replace function public.protect_profile_role() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role is distinct from old.role and auth.uid() is not null and not public.is_admin()
     and coalesce(current_setting('ss.claiming', true), '') <> '1' then
    raise exception 'Not allowed to change role';
  end if;
  return new;
end $$;
drop trigger if exists trg_protect_role on public.profiles;
create trigger trg_protect_role before update on public.profiles
for each row execute function public.protect_profile_role();

-- First signed-in user can claim admin ONLY while no admin exists yet.
create or replace function public.claim_admin() returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Please log in first'; end if;
  if exists (select 1 from public.profiles where role = 'admin') then
    raise exception 'An admin already exists';
  end if;
  insert into public.profiles (id, email) select id, email from auth.users where id = auth.uid()
  on conflict (id) do nothing;
  perform set_config('ss.claiming', '1', true);
  update public.profiles set role = 'admin' where id = auth.uid();
  perform set_config('ss.claiming', '', true);
  return true;
end $$;

create or replace function public.admin_exists() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where role = 'admin');
$$;

-- ---------------------------------------------------------------------
-- STORE SETTINGS (public, non-secret) + SECRET SETTINGS (never readable via API)
-- ---------------------------------------------------------------------
create table if not exists public.settings (
  id int primary key default 1 check (id = 1),
  store_name text not null default 'SoleStreet',
  tagline text default 'Trainers, boots & shoes from the brands you love',
  logo_url text,
  announcement text default 'Secure checkout · Worldwide shipping · Track every order',
  site_url text not null default 'https://usamapartnerstore.github.io',
  currency text not null default 'USD',
  currency_symbol text not null default '$',
  shipping_flat numeric(10,2) not null default 9.99,
  free_shipping_threshold numeric(10,2) not null default 120,
  tax_rate numeric(5,2) not null default 0,
  tax_inclusive boolean not null default true,
  tax_label text not null default 'Tax',
  low_stock_threshold int not null default 3,
  card_enabled boolean not null default false,
  cod_enabled boolean not null default false,
  payment_provider text not null default 'stripe' check (payment_provider in ('stripe')),
  payment_mode text not null default 'test' check (payment_mode in ('test','live')),
  stripe_publishable_key_test text,
  stripe_publishable_key_live text,
  payment_fee_percent numeric(5,2) not null default 2.9,
  payment_fee_fixed numeric(10,2) not null default 0.30,
  support_email text,
  support_phone text,
  email_from text,
  admin_notify_email text,
  about_text text,
  shipping_policy text,
  returns_policy text,
  privacy_policy text,
  terms_text text,
  updated_at timestamptz not null default now()
);
insert into public.settings (id) values (1) on conflict (id) do nothing;
-- PayPal (PayPal account + Debit/Credit card through PayPal). Money goes to the store's PayPal business account.
alter table public.settings add column if not exists paypal_enabled boolean not null default false;
alter table public.settings add column if not exists paypal_mode text not null default 'test';
alter table public.settings add column if not exists paypal_client_id_test text;
alter table public.settings add column if not exists paypal_client_id_live text;
alter table public.settings drop constraint if exists settings_paypal_mode_check;
alter table public.settings add constraint settings_paypal_mode_check check (paypal_mode in ('test','live'));

create table if not exists public.secret_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

create or replace function public.admin_set_secret(p_key text, p_value text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  if p_key not in ('stripe_secret_test','stripe_secret_live','stripe_webhook_test','stripe_webhook_live','resend_api_key','paypal_secret_test','paypal_secret_live') then
    raise exception 'Unknown secret';
  end if;
  if p_value is null or btrim(p_value) = '' then
    delete from public.secret_settings where key = p_key;
  else
    insert into public.secret_settings (key, value, updated_at) values (p_key, btrim(p_value), now())
    on conflict (key) do update set value = excluded.value, updated_at = now();
  end if;
  return true;
end $$;

create or replace function public.admin_secret_status()
returns table (key text, is_set boolean, hint text, updated_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  return query
  select k.key, s.value is not null,
         case when s.value is null then null else '••••' || right(s.value, 4) end,
         s.updated_at
  from unnest(array['stripe_secret_test','stripe_secret_live','stripe_webhook_test','stripe_webhook_live','resend_api_key','paypal_secret_test','paypal_secret_live']) as k(key)
  left join public.secret_settings s on s.key = k.key;
end $$;

-- ---------------------------------------------------------------------
-- CATALOGUE
-- ---------------------------------------------------------------------
create table if not exists public.brands (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  slug text not null unique,
  description text,
  banner_url text,
  logo_url text,
  sort int not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  slug text not null unique,
  description text,
  image_url text,
  sort int not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.suppliers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  contact_name text,
  email text,
  phone text,
  website text,
  address text,
  shipping_info text,
  processing_time text,
  notes text,
  integration text not null default 'manual' check (integration in ('manual','api')),
  api_endpoint text,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  slug text not null unique,
  description text,
  brand_id uuid references public.brands(id) on delete set null,
  category_id uuid references public.categories(id) on delete set null,
  gender text not null default 'unisex' check (gender in ('men','women','kids','unisex')),
  price numeric(10,2) not null check (price >= 0),
  compare_at_price numeric(10,2) check (compare_at_price is null or compare_at_price >= 0),
  images text[] not null default '{}',
  colors text[] not null default '{}',
  sizes text[] not null default '{}',
  sku text unique,
  tags text[] not null default '{}',
  is_published boolean not null default false,
  is_featured boolean not null default false,
  track_stock boolean not null default true,
  stock int not null default 0,
  sold_count int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.products add column if not exists on_sale boolean
  generated always as (compare_at_price is not null and compare_at_price > price) stored;
create index if not exists products_brand_idx on public.products(brand_id);
create index if not exists products_cat_idx on public.products(category_id);
create index if not exists products_pub_idx on public.products(is_published, created_at desc);

create table if not exists public.product_variants (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  color text not null default '',
  size text not null default '',
  stock int not null default 0 check (stock >= 0),
  sku text,
  unique (product_id, color, size)
);
create index if not exists variants_product_idx on public.product_variants(product_id);

-- Supplier data is kept in its own table so customers can never read your costs.
create table if not exists public.product_supplier (
  product_id uuid primary key references public.products(id) on delete cascade,
  supplier_id uuid references public.suppliers(id) on delete set null,
  supplier_sku text,
  supplier_url text,
  supplier_cost numeric(10,2),
  supplier_shipping_cost numeric(10,2),
  supplier_stock int,
  updated_at timestamptz not null default now()
);

create or replace function public.sync_product_stock() returns trigger
language plpgsql security definer set search_path = public as $$
declare pid uuid := coalesce(new.product_id, old.product_id);
begin
  update public.products
     set stock = coalesce((select sum(stock) from public.product_variants where product_id = pid), 0),
         updated_at = now()
   where id = pid;
  return null;
end $$;
drop trigger if exists trg_variant_stock on public.product_variants;
create trigger trg_variant_stock after insert or update or delete on public.product_variants
for each row execute function public.sync_product_stock();

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists trg_products_touch on public.products;
create trigger trg_products_touch before update on public.products
for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- COUPONS
-- ---------------------------------------------------------------------
create table if not exists public.coupons (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  kind text not null default 'percent' check (kind in ('percent','fixed')),
  value numeric(10,2) not null check (value > 0),
  min_subtotal numeric(10,2) not null default 0,
  starts_at timestamptz,
  expires_at timestamptz,
  max_uses int,
  used_count int not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- CUSTOMERS' ADDRESSES
-- ---------------------------------------------------------------------
create table if not exists public.addresses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  label text,
  full_name text not null,
  phone text not null,
  country text not null,
  city text not null,
  state text,
  address_line1 text not null,
  address_line2 text,
  postal_code text not null,
  is_default boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists addresses_user_idx on public.addresses(user_id);

-- ---------------------------------------------------------------------
-- ORDERS
-- ---------------------------------------------------------------------
create sequence if not exists public.order_number_seq start 1001;

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_number text not null unique default ('SS' || nextval('public.order_number_seq')),
  access_token uuid not null default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  email text not null,
  full_name text not null,
  phone text not null,
  country text not null,
  city text not null,
  state text,
  address_line1 text not null,
  address_line2 text,
  postal_code text not null,
  customer_note text,
  currency text not null,
  subtotal numeric(10,2) not null,
  discount numeric(10,2) not null default 0,
  shipping_fee numeric(10,2) not null default 0,
  tax numeric(10,2) not null default 0,
  tax_inclusive boolean not null default true,
  total numeric(10,2) not null,
  coupon_code text,
  payment_method text not null check (payment_method in ('card','cod','paypal')),
  payment_status text not null default 'unpaid' check (payment_status in ('unpaid','pending','paid','failed','refunded')),
  status text not null default 'pending' check (status in ('pending','paid','processing','shipped','delivered','cancelled','refunded')),
  payment_provider text,
  payment_mode text,
  payment_session_id text,
  payment_intent_id text,
  paid_at timestamptz,
  payment_fee numeric(10,2) not null default 0,
  payment_fee_is_actual boolean not null default false,
  supplier_shipping_cost numeric(10,2) not null default 0,
  supplier_status text not null default 'not_ordered' check (supplier_status in ('not_ordered','ordered','shipped','cancelled')),
  supplier_order_ref text,
  supplier_ordered_at timestamptz,
  supplier_notes text,
  tracking_carrier text,
  tracking_number text,
  tracking_url text,
  admin_notes text,
  stock_restored boolean not null default false,
  confirmation_email_sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists orders_created_idx on public.orders(created_at desc);
create index if not exists orders_user_idx on public.orders(user_id);
create index if not exists orders_email_idx on public.orders(lower(email));
alter table public.orders drop constraint if exists orders_payment_method_check;
alter table public.orders add constraint orders_payment_method_check check (payment_method in ('card','cod','paypal'));
drop trigger if exists trg_orders_touch on public.orders;
create trigger trg_orders_touch before update on public.orders
for each row execute function public.touch_updated_at();

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  variant_id uuid references public.product_variants(id) on delete set null,
  title text not null,
  brand text,
  image text,
  color text,
  size text,
  sku text,
  unit_price numeric(10,2) not null,
  quantity int not null check (quantity > 0),
  line_total numeric(10,2) not null,
  supplier_id uuid references public.suppliers(id) on delete set null,
  supplier_name text,
  supplier_sku text,
  supplier_url text,
  supplier_cost numeric(10,2)
);
create index if not exists order_items_order_idx on public.order_items(order_id);

create table if not exists public.order_events (
  id bigserial primary key,
  order_id uuid not null references public.orders(id) on delete cascade,
  kind text not null,
  message text,
  is_public boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists order_events_order_idx on public.order_events(order_id);

-- ---------------------------------------------------------------------
-- ROW LEVEL SECURITY (API roles can reach tables; RLS policies decide what each person may do)
-- ---------------------------------------------------------------------
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to anon, authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;
alter table public.profiles enable row level security;
alter table public.settings enable row level security;
alter table public.secret_settings enable row level security;
alter table public.brands enable row level security;
alter table public.categories enable row level security;
alter table public.suppliers enable row level security;
alter table public.products enable row level security;
alter table public.product_variants enable row level security;
alter table public.product_supplier enable row level security;
alter table public.coupons enable row level security;
alter table public.addresses enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.order_events enable row level security;

do $$
declare r record;
begin
  for r in select policyname, tablename from pg_policies where schemaname = 'public' and policyname like 'ss_%' loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

-- profiles
create policy ss_profiles_self_read on public.profiles for select using (id = auth.uid() or public.is_admin());
create policy ss_profiles_self_update on public.profiles for update using (id = auth.uid() or public.is_admin()) with check (id = auth.uid() or public.is_admin());

-- settings: everyone reads (contains no secrets), only admin edits
create policy ss_settings_read on public.settings for select using (true);
create policy ss_settings_admin on public.settings for update using (public.is_admin()) with check (public.is_admin());

-- secret_settings: NO policies at all = nobody can read/write through the API.
revoke all on public.secret_settings from anon, authenticated;

-- catalogue: public reads active/published rows, admin does everything
create policy ss_brands_read on public.brands for select using (is_active or public.is_admin());
create policy ss_brands_admin on public.brands for all using (public.is_admin()) with check (public.is_admin());
create policy ss_categories_read on public.categories for select using (is_active or public.is_admin());
create policy ss_categories_admin on public.categories for all using (public.is_admin()) with check (public.is_admin());
create policy ss_products_read on public.products for select using (is_published or public.is_admin());
create policy ss_products_admin on public.products for all using (public.is_admin()) with check (public.is_admin());
create policy ss_variants_read on public.product_variants for select
  using (public.is_admin() or exists (select 1 from public.products p where p.id = product_id and p.is_published));
create policy ss_variants_admin on public.product_variants for all using (public.is_admin()) with check (public.is_admin());

-- admin-only tables
create policy ss_suppliers_admin on public.suppliers for all using (public.is_admin()) with check (public.is_admin());
create policy ss_psupplier_admin on public.product_supplier for all using (public.is_admin()) with check (public.is_admin());
create policy ss_coupons_admin on public.coupons for all using (public.is_admin()) with check (public.is_admin());

-- addresses: owner only
create policy ss_addresses_owner on public.addresses for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- orders: admins can read; all writes go through the secure functions below
create policy ss_orders_admin_read on public.orders for select using (public.is_admin());
create policy ss_items_admin_read on public.order_items for select using (public.is_admin());
create policy ss_events_admin_read on public.order_events for select using (public.is_admin());

-- ---------------------------------------------------------------------
-- STOREFRONT FUNCTIONS
-- ---------------------------------------------------------------------
create or replace function public._calc_discount(p_code text, p_subtotal numeric, out o_discount numeric, out o_code text, out o_message text)
language plpgsql security definer set search_path = public as $$
declare c public.coupons;
begin
  o_discount := 0; o_code := null; o_message := null;
  if p_code is null or btrim(p_code) = '' then return; end if;
  select * into c from public.coupons where upper(code) = upper(btrim(p_code));
  if not found or not c.is_active then o_message := 'This code is not valid'; return; end if;
  if c.starts_at is not null and now() < c.starts_at then o_message := 'This code is not active yet'; return; end if;
  if c.expires_at is not null and now() > c.expires_at then o_message := 'This code has expired'; return; end if;
  if c.max_uses is not null and c.used_count >= c.max_uses then o_message := 'This code has been fully used'; return; end if;
  if p_subtotal < c.min_subtotal then o_message := 'Spend at least ' || c.min_subtotal || ' to use this code'; return; end if;
  if c.kind = 'percent' then o_discount := round(p_subtotal * least(c.value, 100) / 100, 2);
  else o_discount := least(c.value, p_subtotal); end if;
  o_code := c.code;
end $$;

-- Offers the admin chose to show on the website (homepage, shop, bag). Only public, active, usable codes.
alter table public.coupons add column if not exists is_public boolean not null default false;
alter table public.coupons add column if not exists label text;
create or replace function public.public_offers() returns table(code text, kind text, value numeric, min_subtotal numeric, expires_at timestamptz, label text)
language sql stable security definer set search_path = public as $$
  select c.code, c.kind, c.value, c.min_subtotal, c.expires_at, c.label from public.coupons c
  where c.is_public and c.is_active
    and (c.starts_at is null or c.starts_at <= now()) and (c.expires_at is null or c.expires_at > now())
    and (c.max_uses is null or c.used_count < c.max_uses)
  order by c.value desc, c.code;
$$;
grant execute on function public.public_offers() to anon, authenticated;

create or replace function public.check_coupon(p_code text, p_subtotal numeric) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d record;
begin
  select * into d from public._calc_discount(p_code, p_subtotal);
  if d.o_code is null then return jsonb_build_object('valid', false, 'message', coalesce(d.o_message, 'Invalid code')); end if;
  return jsonb_build_object('valid', true, 'code', d.o_code, 'discount', d.o_discount);
end $$;

-- Prices, stock, shipping, tax and totals are ALWAYS calculated here on the server.
create or replace function public.place_order(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s public.settings;
  v_method text := p->>'payment_method';
  v_email text := lower(btrim(coalesce(p->>'email','')));
  v_order public.orders;
  v_subtotal numeric := 0;
  v_discount numeric := 0;
  v_code text;
  v_ship numeric := 0;
  v_tax numeric := 0;
  v_total numeric;
  v_taxable numeric;
  d record;
  it record;
  v_count int;
begin
  select * into s from public.settings where id = 1;

  if v_method = 'card' and not s.card_enabled then raise exception 'Card payments are not available right now'; end if;
  if v_method = 'cod' and not s.cod_enabled then raise exception 'Cash on Delivery is not available'; end if;
  if v_method not in ('card','cod','paypal') then raise exception 'Please choose a payment method'; end if;

  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 200 then raise exception 'Please enter a valid email address'; end if;
  if length(btrim(coalesce(p->>'full_name',''))) < 2 then raise exception 'Please enter your full name'; end if;
  if length(regexp_replace(coalesce(p->>'phone',''), '[^0-9]', '', 'g')) < 6 then raise exception 'Please enter a valid phone number'; end if;
  if length(btrim(coalesce(p->>'country',''))) < 2 then raise exception 'Please choose your country'; end if;
  if length(btrim(coalesce(p->>'city',''))) < 2 then raise exception 'Please enter your city'; end if;
  if length(btrim(coalesce(p->>'address_line1',''))) < 4 then raise exception 'Please enter your full shipping address'; end if;
  if length(btrim(coalesce(p->>'postal_code',''))) < 2 then raise exception 'Please enter your postal code'; end if;

  -- merge duplicate lines
  drop table if exists _lines;
  create temp table _lines on commit drop as
  select (x->>'variant_id')::uuid as variant_id, sum(greatest(least(coalesce((x->>'quantity')::int,1), 10), 1))::int as qty
  from jsonb_array_elements(coalesce(p->'items','[]'::jsonb)) x
  group by 1;

  select count(*) into v_count from _lines;
  if v_count = 0 then raise exception 'Your cart is empty'; end if;
  if v_count > 50 then raise exception 'Too many items in one order'; end if;
  if (select count(*) from _lines l join public.product_variants v on v.id = l.variant_id) <> v_count then
    raise exception 'An item in your cart is no longer available. Please review your cart.';
  end if;

  -- lock rows and validate
  for it in
    select l.variant_id, l.qty, v.stock, v.color, v.size, v.sku as vsku, p2.id as product_id, p2.title, p2.price,
           p2.track_stock, p2.is_published, p2.images, p2.sku as psku, b.name as brand
    from _lines l
    join public.product_variants v on v.id = l.variant_id
    join public.products p2 on p2.id = v.product_id
    left join public.brands b on b.id = p2.brand_id
    order by l.variant_id
    for update of v
  loop
    if not it.is_published then raise exception 'An item in your cart is no longer available. Please review your cart.'; end if;
    if it.track_stock and it.stock < it.qty then
      raise exception 'Only % left of "%" (%). Please update your cart.', it.stock, it.title, nullif(btrim(it.color || ' ' || it.size), '');
    end if;
    v_subtotal := v_subtotal + it.price * it.qty;
  end loop;

  select * into d from public._calc_discount(p->>'coupon_code', v_subtotal);
  if coalesce(btrim(p->>'coupon_code'),'') <> '' and d.o_code is null then raise exception '%', coalesce(d.o_message,'Invalid discount code'); end if;
  v_discount := d.o_discount; v_code := d.o_code;

  v_taxable := v_subtotal - v_discount;
  if s.free_shipping_threshold > 0 and v_taxable >= s.free_shipping_threshold then v_ship := 0; else v_ship := s.shipping_flat; end if;
  if s.tax_rate > 0 then
    if s.tax_inclusive then v_tax := round(v_taxable * s.tax_rate / (100 + s.tax_rate), 2);
    else v_tax := round(v_taxable * s.tax_rate / 100, 2); end if;
  end if;
  v_total := v_taxable + v_ship + case when s.tax_inclusive then 0 else v_tax end;
  if v_method in ('card','paypal') and v_total < 0.5 then raise exception 'Order total is too small for online payment'; end if;

  insert into public.orders (user_id, email, full_name, phone, country, city, state, address_line1, address_line2, postal_code,
    customer_note, currency, subtotal, discount, shipping_fee, tax, tax_inclusive, total, coupon_code, payment_method,
    payment_status, status, payment_provider, payment_mode, payment_fee)
  values (auth.uid(), v_email, btrim(p->>'full_name'), btrim(p->>'phone'), btrim(p->>'country'), btrim(p->>'city'),
    nullif(btrim(coalesce(p->>'state','')), ''), btrim(p->>'address_line1'), nullif(btrim(coalesce(p->>'address_line2','')), ''),
    btrim(p->>'postal_code'), nullif(left(btrim(coalesce(p->>'note','')), 1000), ''), s.currency,
    v_subtotal, v_discount, v_ship, v_tax, s.tax_inclusive, v_total, v_code, v_method,
    case when v_method in ('card','paypal') then 'pending' else 'unpaid' end, 'pending',
    case when v_method = 'card' then s.payment_provider when v_method = 'paypal' then 'paypal' else null end,
    case when v_method = 'card' then s.payment_mode when v_method = 'paypal' then s.paypal_mode else null end,
    case when v_method in ('card','paypal') then round(v_total * s.payment_fee_percent / 100 + s.payment_fee_fixed, 2) else 0 end)
  returning * into v_order;

  insert into public.order_items (order_id, product_id, variant_id, title, brand, image, color, size, sku, unit_price, quantity, line_total,
    supplier_id, supplier_name, supplier_sku, supplier_url, supplier_cost)
  select v_order.id, p2.id, v.id, p2.title, b.name, p2.images[1], nullif(v.color,''), nullif(v.size,''), coalesce(v.sku, p2.sku),
         p2.price, l.qty, p2.price * l.qty, ps.supplier_id, sp.name, ps.supplier_sku, ps.supplier_url, ps.supplier_cost
  from _lines l
  join public.product_variants v on v.id = l.variant_id
  join public.products p2 on p2.id = v.product_id
  left join public.brands b on b.id = p2.brand_id
  left join public.product_supplier ps on ps.product_id = p2.id
  left join public.suppliers sp on sp.id = ps.supplier_id;

  update public.product_variants v set stock = v.stock - l.qty
  from _lines l join public.product_variants vv on vv.id = l.variant_id join public.products p2 on p2.id = vv.product_id
  where v.id = l.variant_id and p2.track_stock;

  update public.products p2 set sold_count = p2.sold_count + x.q
  from (select v.product_id, sum(l.qty) q from _lines l join public.product_variants v on v.id = l.variant_id group by 1) x
  where p2.id = x.product_id;

  update public.orders o set supplier_shipping_cost = coalesce((
    select sum(distinct_cost) from (
      select max(ps.supplier_shipping_cost) as distinct_cost
      from public.order_items oi join public.product_supplier ps on ps.product_id = oi.product_id
      where oi.order_id = v_order.id group by oi.product_id) z), 0)
  where o.id = v_order.id;

  if v_code is not null then update public.coupons set used_count = used_count + 1 where code = v_code; end if;

  insert into public.order_events (order_id, kind, message)
  values (v_order.id, 'created', case when v_method = 'cod' then 'Order placed - Cash on Delivery' when v_method = 'paypal' then 'Order placed - awaiting PayPal / card payment' else 'Order placed - awaiting card payment' end);

  if auth.uid() is not null and coalesce((p->>'save_address')::boolean, false) then
    if not exists (select 1 from public.addresses a where a.user_id = auth.uid()
                   and lower(a.address_line1) = lower(btrim(p->>'address_line1')) and lower(a.postal_code) = lower(btrim(p->>'postal_code'))) then
      insert into public.addresses (user_id, full_name, phone, country, city, state, address_line1, address_line2, postal_code, is_default)
      values (auth.uid(), btrim(p->>'full_name'), btrim(p->>'phone'), btrim(p->>'country'), btrim(p->>'city'),
              nullif(btrim(coalesce(p->>'state','')), ''), btrim(p->>'address_line1'), nullif(btrim(coalesce(p->>'address_line2','')), ''),
              btrim(p->>'postal_code'), not exists (select 1 from public.addresses where user_id = auth.uid()));
    end if;
  end if;

  return jsonb_build_object('id', v_order.id, 'order_number', v_order.order_number, 'access_token', v_order.access_token,
                            'total', v_total, 'payment_method', v_method);
end $$;

-- customer-safe order view (no supplier or cost data)
create or replace function public._order_public_json(o public.orders) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', o.id, 'order_number', o.order_number, 'created_at', o.created_at,
    'email', o.email, 'full_name', o.full_name, 'phone', o.phone,
    'country', o.country, 'city', o.city, 'state', o.state, 'address_line1', o.address_line1,
    'address_line2', o.address_line2, 'postal_code', o.postal_code,
    'currency', o.currency, 'subtotal', o.subtotal, 'discount', o.discount, 'shipping_fee', o.shipping_fee,
    'tax', o.tax, 'tax_inclusive', o.tax_inclusive, 'total', o.total, 'coupon_code', o.coupon_code,
    'payment_method', o.payment_method, 'payment_status', o.payment_status, 'status', o.status,
    'tracking_carrier', o.tracking_carrier, 'tracking_number', o.tracking_number, 'tracking_url', o.tracking_url,
    'items', coalesce((select jsonb_agg(jsonb_build_object('title', i.title, 'brand', i.brand, 'image', i.image, 'color', i.color,
                 'size', i.size, 'unit_price', i.unit_price, 'quantity', i.quantity, 'line_total', i.line_total, 'product_id', i.product_id))
               from public.order_items i where i.order_id = o.id), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(jsonb_build_object('kind', e.kind, 'message', e.message, 'created_at', e.created_at) order by e.created_at)
               from public.order_events e where e.order_id = o.id and e.is_public), '[]'::jsonb));
$$;

create or replace function public.get_order(p_id uuid, p_token uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare o public.orders;
begin
  select * into o from public.orders where id = p_id;
  if not found then return null; end if;
  if not (o.access_token = p_token or (auth.uid() is not null and o.user_id = auth.uid()) or public.is_admin()) then return null; end if;
  return public._order_public_json(o);
end $$;

create or replace function public.track_order(p_order_number text, p_email text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare o public.orders;
begin
  select * into o from public.orders where upper(order_number) = upper(btrim(p_order_number)) and lower(email) = lower(btrim(p_email));
  if not found then return null; end if;
  return public._order_public_json(o);
end $$;

create or replace function public.my_orders() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(public._order_public_json(o) || jsonb_build_object('access_token', o.access_token) order by o.created_at desc), '[]'::jsonb)
  from public.orders o
  where auth.uid() is not null
    and (o.user_id = auth.uid() or lower(o.email) = lower((select email from auth.users where id = auth.uid())));
$$;

-- ---------------------------------------------------------------------
-- PAYMENT FUNCTIONS (only the server / Edge Functions can call these)
-- ---------------------------------------------------------------------
create or replace function public._restore_stock(p_order_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.orders where id = p_order_id and not stock_restored) then
    update public.product_variants v set stock = v.stock + x.q
    from (select oi.variant_id, sum(oi.quantity) q from public.order_items oi
          join public.product_variants pv on pv.id = oi.variant_id
          join public.products p on p.id = pv.product_id and p.track_stock
          where oi.order_id = p_order_id group by 1) x
    where v.id = x.variant_id;
    update public.products p set sold_count = greatest(p.sold_count - x.q, 0)
    from (select product_id, sum(quantity) q from public.order_items where order_id = p_order_id group by 1) x
    where p.id = x.product_id;
    update public.orders set stock_restored = true where id = p_order_id;
  end if;
end $$;

create or replace function public.payment_attach_session(p_order_id uuid, p_session_id text) returns void
language sql security definer set search_path = public as $$
  update public.orders set payment_session_id = p_session_id where id = p_order_id;
$$;

create or replace function public.payment_mark_paid(p_order_id uuid, p_session_id text, p_intent_id text,
  p_amount_cents bigint, p_currency text, p_fee numeric, p_livemode boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare o public.orders;
begin
  select * into o from public.orders where id = p_order_id for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'order not found'); end if;
  if o.payment_status = 'paid' then return jsonb_build_object('ok', true, 'already', true); end if;
  if o.payment_method not in ('card','paypal') then return jsonb_build_object('ok', false, 'reason', 'not an online payment order'); end if;
  if o.payment_session_id is not null and o.payment_session_id <> p_session_id then
    return jsonb_build_object('ok', false, 'reason', 'session mismatch');
  end if;
  if round(o.total * 100)::bigint <> p_amount_cents or lower(o.currency) <> lower(p_currency) then
    insert into public.order_events (order_id, kind, message, is_public)
    values (o.id, 'payment_mismatch', 'Stripe amount ' || p_amount_cents || ' ' || p_currency || ' does not match order total', false);
    return jsonb_build_object('ok', false, 'reason', 'amount mismatch');
  end if;
  update public.orders set payment_status = 'paid', paid_at = now(), payment_intent_id = p_intent_id,
         payment_session_id = p_session_id, payment_mode = case when p_livemode then 'live' else 'test' end,
         status = case when status in ('pending','cancelled') then 'paid' else status end,
         payment_fee = coalesce(p_fee, payment_fee), payment_fee_is_actual = p_fee is not null
   where id = o.id;
  -- if the order had been cancelled (session expired) but payment still arrived, take the stock back out
  if o.stock_restored then
    update public.product_variants v set stock = greatest(v.stock - x.q, 0)
    from (select variant_id, sum(quantity) q from public.order_items where order_id = o.id group by 1) x where v.id = x.variant_id;
    update public.orders set stock_restored = false where id = o.id;
  end if;
  insert into public.order_events (order_id, kind, message)
  values (o.id, 'paid', 'Payment received' || case when p_livemode then '' else ' (TEST MODE)' end);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.payment_mark_failed(p_order_id uuid, p_session_id text, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare o public.orders;
begin
  select * into o from public.orders where id = p_order_id for update;
  if not found or o.payment_status = 'paid' then return; end if;
  -- ignore events from an older checkout session that was replaced
  if p_session_id is not null and o.payment_session_id is not null and o.payment_session_id <> p_session_id then return; end if;
  update public.orders set payment_status = 'failed',
         status = case when status = 'pending' then 'cancelled' else status end where id = o.id;
  perform public._restore_stock(o.id);
  insert into public.order_events (order_id, kind, message) values (o.id, 'payment_failed', coalesce(p_reason, 'Payment was not completed'));
end $$;

create or replace function public.payment_mark_refunded(p_intent_id text, p_full boolean) returns void
language plpgsql security definer set search_path = public as $$
declare o public.orders;
begin
  select * into o from public.orders where payment_intent_id = p_intent_id;
  if not found then return; end if;
  if p_full then
    update public.orders set payment_status = 'refunded', status = 'refunded' where id = o.id;
    insert into public.order_events (order_id, kind, message) values (o.id, 'refunded', 'Payment refunded');
  else
    insert into public.order_events (order_id, kind, message) values (o.id, 'partial_refund', 'Partial refund issued');
  end if;
end $$;

create or replace function public.mark_confirmation_sent(p_order_id uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update public.orders set confirmation_email_sent_at = now() where id = p_order_id and confirmation_email_sent_at is null;
  return found;
end $$;

revoke execute on function public.payment_attach_session(uuid, text) from public, anon, authenticated;
revoke execute on function public.payment_mark_paid(uuid, text, text, bigint, text, numeric, boolean) from public, anon, authenticated;
revoke execute on function public.payment_mark_failed(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.payment_mark_refunded(text, boolean) from public, anon, authenticated;
revoke execute on function public.mark_confirmation_sent(uuid) from public, anon, authenticated;
revoke execute on function public._restore_stock(uuid) from public, anon, authenticated;
revoke execute on function public._calc_discount(text, numeric) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- ADMIN FUNCTIONS
-- ---------------------------------------------------------------------
-- PayPal (client-side buttons, same as BIATOR): the order page reports the PayPal transaction here.
-- It is NOT marked Paid automatically - check the transaction in your PayPal account, then set Payment status to Paid in Admin.
create or replace function public.paypal_report_payment(p_id uuid, p_token uuid, p_paypal_order text, p_capture_id text,
  p_status text, p_amount numeric, p_currency text, p_payer text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare o public.orders;
begin
  select * into o from public.orders where id = p_id for update;
  if not found or o.access_token <> p_token then raise exception 'Order not found'; end if;
  if o.payment_method <> 'paypal' then raise exception 'Not a PayPal order'; end if;
  if exists (select 1 from public.order_events where order_id = o.id and kind = 'paypal_reported') then
    return jsonb_build_object('ok', true, 'already', true);
  end if;
  update public.orders set payment_session_id = left(coalesce(p_paypal_order, ''), 100),
    payment_intent_id = left(coalesce(p_capture_id, ''), 100) where id = o.id;
  insert into public.order_events (order_id, kind, message, is_public) values
    (o.id, 'paypal_reported', 'PayPal payment received - we are confirming it', true),
    (o.id, 'paypal_check', left('PayPal: ' || coalesce(p_status, '?') || ' ' || coalesce(p_amount::text, '?') || ' ' || coalesce(p_currency, '')
      || ' (order total ' || o.total || ' ' || o.currency || '), transaction ' || coalesce(p_capture_id, '?') || coalesce(', payer ' || p_payer, '')
      || '. Check it in your PayPal account, then set Payment status to Paid.', 1000), false);
  return jsonb_build_object('ok', true);
end $$;
grant execute on function public.paypal_report_payment(uuid, uuid, text, text, text, numeric, text, text) to anon, authenticated;

create or replace function public.admin_update_order(p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare o public.orders; v_status text; v_pay text; v_msg text;
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  select * into o from public.orders where id = p_id for update;
  if not found then raise exception 'Order not found'; end if;

  v_status := coalesce(p->>'status', o.status);
  v_pay := coalesce(p->>'payment_status', o.payment_status);

  if v_status not in ('pending','paid','processing','shipped','delivered','cancelled','refunded') then raise exception 'Invalid status'; end if;

  -- Card payments can only be marked paid by the verified payment webhook.
  if o.payment_method = 'card' then
    if v_pay is distinct from o.payment_status and not (o.payment_method = 'paypal' and o.payment_status = 'paid' and v_pay = 'refunded') then
      raise exception 'Online payment status is set automatically by the payment gateway';
    end if;
    if o.payment_status <> 'paid' and v_status in ('paid','processing','shipped','delivered') then
      raise exception 'This card order has not been paid yet';
    end if;
    if v_status = 'refunded' and v_pay <> 'refunded' then
      raise exception '%', case when o.payment_method = 'paypal' then 'Refund the payment in PayPal first, then set Payment status to Refunded' else 'Issue the refund in your Stripe dashboard - the order updates automatically' end;
    end if;
  else
    if v_pay not in ('unpaid','paid','refunded') then raise exception 'Invalid payment status'; end if;
    if v_status = 'paid' and v_pay <> 'paid' then raise exception 'Mark the cash as collected (payment status Paid) first'; end if;
  end if;

  update public.orders set
    status = v_status,
    payment_status = v_pay,
    paid_at = case when v_pay = 'paid' and o.payment_status <> 'paid' then now() else paid_at end,
    tracking_carrier = coalesce(p->>'tracking_carrier', tracking_carrier),
    tracking_number = coalesce(p->>'tracking_number', tracking_number),
    tracking_url = coalesce(p->>'tracking_url', tracking_url),
    admin_notes = coalesce(p->>'admin_notes', admin_notes),
    supplier_shipping_cost = coalesce((p->>'supplier_shipping_cost')::numeric, supplier_shipping_cost),
    payment_fee = case when p ? 'payment_fee' and not payment_fee_is_actual then (p->>'payment_fee')::numeric else payment_fee end
  where id = p_id;

  if v_status is distinct from o.status then
    v_msg := case v_status
      when 'processing' then 'Your order is being prepared'
      when 'shipped' then 'Your order has been shipped' || coalesce(' - ' || nullif(coalesce(p->>'tracking_carrier', o.tracking_carrier),'') , '') || coalesce(' tracking ' || nullif(coalesce(p->>'tracking_number', o.tracking_number),''), '')
      when 'delivered' then 'Your order has been delivered'
      when 'cancelled' then 'Your order has been cancelled'
      when 'refunded' then 'Your order has been refunded'
      when 'paid' then 'Payment received'
      else 'Order status updated to ' || v_status end;
    insert into public.order_events (order_id, kind, message) values (p_id, v_status, v_msg);
    if v_status = 'cancelled' then perform public._restore_stock(p_id); end if;
  end if;
  if v_pay is distinct from o.payment_status then
    insert into public.order_events (order_id, kind, message, is_public) values (p_id, 'payment_' || v_pay, 'Payment status set to ' || v_pay || ' by admin', false);
  end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_supplier_order(p_id uuid, p_status text, p_ref text, p_notes text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  if p_status not in ('not_ordered','ordered','shipped','cancelled') then raise exception 'Invalid supplier status'; end if;
  if p_status in ('ordered','shipped') and coalesce(btrim(p_ref),'') = '' then
    raise exception 'Enter the supplier order number you received from the supplier to confirm the order was placed';
  end if;
  update public.orders set supplier_status = p_status,
         supplier_order_ref = nullif(btrim(coalesce(p_ref,'')),''),
         supplier_notes = p_notes,
         supplier_ordered_at = case when p_status = 'ordered' and supplier_ordered_at is null then now() else supplier_ordered_at end
   where id = p_id;
  insert into public.order_events (order_id, kind, message, is_public)
  values (p_id, 'supplier_' || p_status, 'Supplier status: ' || p_status || coalesce(' (ref ' || nullif(btrim(coalesce(p_ref,'')),'') || ')', ''), false);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_stats() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.settings; r jsonb;
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  select * into s from public.settings where id = 1;
  select jsonb_build_object(
    'total_orders', (select count(*) from public.orders),
    'revenue', (select coalesce(sum(total),0) from public.orders where payment_status = 'paid'),
    'revenue_30d', (select coalesce(sum(total),0) from public.orders where payment_status = 'paid' and created_at > now() - interval '30 days'),
    'pending', (select count(*) from public.orders where status = 'pending'),
    'paid', (select count(*) from public.orders where status = 'paid'),
    'processing', (select count(*) from public.orders where status = 'processing'),
    'shipped', (select count(*) from public.orders where status = 'shipped'),
    'delivered', (select count(*) from public.orders where status = 'delivered'),
    'cancelled', (select count(*) from public.orders where status = 'cancelled'),
    'refunded', (select count(*) from public.orders where status = 'refunded'),
    'awaiting_supplier', (select count(*) from public.orders where supplier_status = 'not_ordered'
                          and (payment_status = 'paid' or payment_method = 'cod') and status not in ('cancelled','refunded')),
    'total_products', (select count(*) from public.products),
    'published_products', (select count(*) from public.products where is_published),
    'low_stock', (select count(*) from public.products where track_stock and stock <= s.low_stock_threshold),
    'customers', (select count(distinct lower(email)) from public.orders),
    'est_profit', (select coalesce(sum(
        (o.subtotal - o.discount + o.shipping_fee - case when o.tax_inclusive then o.tax else 0 end)
        - coalesce((select sum(coalesce(i.supplier_cost,0) * i.quantity) from public.order_items i where i.order_id = o.id), 0)
        - o.payment_fee - o.supplier_shipping_cost), 0)
      from public.orders o where o.payment_status = 'paid' and o.status not in ('cancelled','refunded'))
  ) into r;
  return r;
end $$;

create or replace function public.admin_customers(p_search text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  return coalesce((
    select jsonb_agg(c order by c->>'last_order_at' desc nulls last) from (
      select jsonb_build_object(
        'email', e.email,
        'full_name', coalesce(pr.full_name, lo.full_name),
        'phone', coalesce(lo.phone, pr.phone),
        'has_account', pr.id is not null,
        'joined_at', pr.created_at,
        'orders_count', (select count(*) from public.orders o where lower(o.email) = e.email),
        'total_spent', (select coalesce(sum(total),0) from public.orders o where lower(o.email) = e.email and o.payment_status = 'paid'),
        'last_order_at', lo.created_at,
        'last_address', case when lo.id is null then null else concat_ws(', ', lo.address_line1, lo.address_line2, lo.city, lo.state, lo.postal_code, lo.country) end
      ) c
      from (select distinct lower(email) email from public.orders
            union select lower(email) from public.profiles where email is not null and role = 'customer') e
      left join public.profiles pr on lower(pr.email) = e.email
      left join lateral (select * from public.orders o where lower(o.email) = e.email order by created_at desc limit 1) lo on true
      where p_search is null or p_search = '' or e.email ilike '%' || p_search || '%' or coalesce(pr.full_name, lo.full_name, '') ilike '%' || p_search || '%'
    ) x), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- IMAGE STORAGE (public bucket "media"; only admins can upload/delete)
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public) values ('media', 'media', true) on conflict (id) do update set public = true;
drop policy if exists ss_media_admin_insert on storage.objects;
drop policy if exists ss_media_admin_update on storage.objects;
drop policy if exists ss_media_admin_delete on storage.objects;
create policy ss_media_admin_insert on storage.objects for insert to authenticated with check (bucket_id = 'media' and public.is_admin());
create policy ss_media_admin_update on storage.objects for update to authenticated using (bucket_id = 'media' and public.is_admin());
create policy ss_media_admin_delete on storage.objects for delete to authenticated using (bucket_id = 'media' and public.is_admin());

-- ---------------------------------------------------------------------
-- STARTING DATA: brands & categories (no fake products, no fake orders)
-- ---------------------------------------------------------------------
insert into public.brands (name, slug, description, sort) values
 ('Nike','nike','Iconic performance and lifestyle trainers, from everyday classics to the latest running technology.',1),
 ('Adidas','adidas','Three stripes, endless classics - court shoes, runners and terrace favourites.',2),
 ('Puma','puma','Sport-inspired sneakers with bold design and everyday comfort.',3),
 ('New Balance','new-balance','Heritage runners and modern lifestyle sneakers known for their fit and comfort.',4),
 ('UGG','ugg','Cosy boots, slippers and winter essentials made for comfort.',5),
 ('ASICS','asics','Running shoes and retro sneakers engineered for comfort and support.',6),
 ('Converse','converse','The original canvas sneaker - high tops, low tops and platform styles.',7),
 ('Vans','vans','Skate-born classics: Old Skool, Sk8-Hi, Authentic and more.',8),
 ('Dr. Martens','dr-martens','Tough leather boots and shoes with the famous air-cushioned sole.',9),
 ('Timberland','timberland','Rugged, waterproof boots built for the outdoors and the city.',10),
 ('Reebok','reebok','Classic leather sneakers and training shoes with retro style.',11),
 ('HOKA','hoka','Max-cushioned running and walking shoes for all-day comfort.',12),
 ('Salomon','salomon','Trail, hiking and outdoor footwear built for grip and stability.',13),
 ('Crocs','crocs','Lightweight, comfortable clogs and sandals for every day.',14),
 ('Birkenstock','birkenstock','Contoured cork footbed sandals and clogs made for comfort.',15)
on conflict (slug) do nothing;

insert into public.categories (name, slug, sort) values
 ('Trainers','trainers',1),('Running','running',2),('Boots','boots',3),('Shoes','shoes',4),
 ('Sandals','sandals',5),('Slippers','slippers',6),('Heels','heels',7),('Clogs','clogs',8)
on conflict (slug) do nothing;

update public.settings set
  about_text = coalesce(about_text, 'SoleStreet is an online footwear store. We sell trainers, boots, sandals and shoes and ship orders to customers around the world. Every order is placed and paid for securely on our own website, and you can track it from your account or with your order number.'),
  shipping_policy = coalesce(shipping_policy, 'Orders are usually processed within 1-3 business days. Delivery times depend on your country and are shown in your order updates. Shipping charges are calculated at checkout. Once your order ships you will receive a tracking number.'),
  returns_policy = coalesce(returns_policy, 'If you are not happy with your order, contact us within 14 days of delivery. Items must be unworn and in their original packaging. Once we receive and check the return, your refund will be issued to the original payment method.'),
  privacy_policy = coalesce(privacy_policy, 'We collect only the information needed to process and deliver your order: your name, email, phone number and delivery address. Card payments are handled by our payment provider - we never see or store your card number or security code. We do not sell your personal data. You can ask us to delete your account and data at any time.'),
  terms_text = coalesce(terms_text, 'By placing an order you agree to pay the total shown at checkout. Prices and availability may change without notice. We may cancel an order if an item is out of stock or a pricing error occurs, in which case any payment will be refunded in full. All brand names are trademarks of their respective owners.')
where id = 1;

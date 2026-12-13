// SoleStreet storefront core: database client, settings, cart, header & footer.
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";

export const configured = !SUPABASE_URL.startsWith("YOUR_") && !SUPABASE_KEY.startsWith("YOUR_");
export const sb = configured ? createClient(SUPABASE_URL, SUPABASE_KEY) : null;
export const FN_URL = configured ? `${SUPABASE_URL}/functions/v1` : "";

/* ---------- small helpers ---------- */
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const param = (k) => new URLSearchParams(location.search).get(k);
export const slugify = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
export function toast(msg) {
  let t = $(".toast");
  if (!t) { t = document.createElement("div"); t.className = "toast"; document.body.appendChild(t); }
  t.textContent = msg; t.classList.add("show");
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), 2600);
}
export const PLACEHOLDER = "data:image/svg+xml," + encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 200 200'><rect width='200' height='200' fill='#f5f5f3'/><path d='M30 120c20 0 40-10 55-30l15 10c10 8 30 14 50 16 15 2 22 10 22 20v6H30z' fill='#d8d8d4'/></svg>`);
export const img = (src) => esc(src || PLACEHOLDER);
export const errMsg = (e) => (e?.message || String(e || "Something went wrong")).replace(/^.*?ERROR:\s*/, "");

/* ---------- settings, brands & categories (shown instantly from cache, refreshed in the background) ---------- */
const CACHE_MS = 5 * 60 * 1000;
function cached(key) { try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; } }
async function loadCached(key, fetcher, fallback, fresh = false) {
  const c = cached(key);
  const refresh = async () => {
    if (!sb) return fallback;
    const v = await fetcher();
    if (v == null) return c?.v ?? fallback;
    try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), v })); } catch {}
    return v;
  };
  if (c && !fresh) { if (Date.now() - c.t > CACHE_MS) refresh().catch(() => {}); return c.v; }
  return refresh();
}
let _settings = null;
const SETTINGS_FALLBACK = { store_name: "SoleStreet", currency: "USD", currency_symbol: "$", shipping_flat: 0, free_shipping_threshold: 0, tax_rate: 0, tax_inclusive: true, tax_label: "Tax" };
export async function getSettings(fresh = false) {
  if (_settings && !fresh) return _settings;
  _settings = await loadCached("ss_settings_v2", async () => (await sb.from("settings").select("*").eq("id", 1).maybeSingle()).data, SETTINGS_FALLBACK, fresh);
  return _settings;
}
export function money(n, s = _settings) {
  const sym = s?.currency_symbol ?? "$";
  return sym + Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
let _brands = null, _cats = null;
export async function getBrands() {
  return _brands ||= await loadCached("ss_brands_v2", async () => (await sb.from("brands").select("*").eq("is_active", true).order("sort").order("name")).data, []);
}
export async function getCategories() {
  return _cats ||= await loadCached("ss_cats_v2", async () => (await sb.from("categories").select("*").eq("is_active", true).order("sort").order("name")).data, []);
}

/* ---------- totals (display only - the server recalculates everything at checkout) ---------- */
export function calcTotals(subtotal, discount, s) {
  const taxable = Math.max(subtotal - discount, 0);
  const shipping = subtotal === 0 ? 0 : (Number(s.free_shipping_threshold) > 0 && taxable >= Number(s.free_shipping_threshold) ? 0 : Number(s.shipping_flat));
  let tax = 0;
  const rate = Number(s.tax_rate) || 0;
  if (rate > 0) tax = s.tax_inclusive ? Math.round(taxable * rate / (100 + rate) * 100) / 100 : Math.round(taxable * rate) / 100;
  const total = taxable + shipping + (s.tax_inclusive ? 0 : tax);
  return { subtotal, discount, shipping, tax, total };
}

/* ---------- cart (saved in the browser so it survives visits) ---------- */
const CART_KEY = "ss_cart_v1";
export function getCart() { try { return JSON.parse(localStorage.getItem(CART_KEY)) || []; } catch { return []; } }
export function saveCart(c) { localStorage.setItem(CART_KEY, JSON.stringify(c)); updateCartBadge(); }
export function cartCount() { return getCart().reduce((a, i) => a + i.qty, 0); }
export function addToCart(item, qty = 1) {
  const c = getCart();
  const ex = c.find((i) => i.variant_id === item.variant_id);
  if (ex) ex.qty = Math.min(ex.qty + qty, 10); else c.push({ ...item, qty: Math.min(qty, 10) });
  saveCart(c);
}
export function setQty(variant_id, qty) {
  let c = getCart();
  if (qty <= 0) c = c.filter((i) => i.variant_id !== variant_id);
  else c.forEach((i) => { if (i.variant_id === variant_id) i.qty = Math.min(qty, 10); });
  saveCart(c);
}
export function clearCart() { saveCart([]); localStorage.removeItem("ss_coupon"); }
export function updateCartBadge() { $$(".cart-count").forEach((b) => { const n = cartCount(); b.textContent = n; b.classList.toggle("hidden", !n); }); }

// Refresh cart lines with the latest price/stock from the database.
export async function refreshCart() {
  const c = getCart();
  if (!c.length || !sb) return c;
  const ids = c.map((i) => i.variant_id);
  const { data } = await sb.from("product_variants")
    .select("id,stock,color,size,product:products(id,slug,title,price,images,track_stock,is_published,brand:brands(name))")
    .in("id", ids);
  const map = Object.fromEntries((data || []).map((v) => [v.id, v]));
  const out = c.map((i) => {
    const v = map[i.variant_id];
    if (!v || !v.product || !v.product.is_published) return { ...i, unavailable: true };
    const p = v.product;
    return { ...i, title: p.title, slug: p.slug, price: Number(p.price), image: p.images?.[0] || i.image, brand: p.brand?.name || "",
      color: v.color, size: v.size, max: p.track_stock ? v.stock : 10, unavailable: p.track_stock && v.stock <= 0 };
  });
  localStorage.setItem(CART_KEY, JSON.stringify(out.map(({ unavailable, max, ...r }) => r)));
  updateCartBadge();
  return out;
}

/* ---------- auth ---------- */
export async function getUser() {
  if (!sb) return null;
  const { data } = await sb.auth.getSession();
  return data.session?.user || null;
}

/* ---------- product card ---------- */
export function productCard(p) {
  const sale = p.compare_at_price && Number(p.compare_at_price) > Number(p.price);
  const off = sale ? Math.round((1 - p.price / p.compare_at_price) * 100) : 0;
  const isNew = Date.now() - new Date(p.created_at).getTime() < 30 * 864e5;
  const oos = p.track_stock && p.stock <= 0;
  const tag = oos ? `<span class="tag oos">Sold out</span>` : sale ? `<span class="tag">-${off}%</span>` : isNew ? `<span class="tag new">New</span>` : "";
  const url = `product.html?slug=${encodeURIComponent(p.slug)}`;
  const second = p.images?.[1] ? `<img class="alt" src="${img(p.images[1])}" alt="" loading="lazy">` : "";
  const colors = p.colors?.length > 1 ? `<div class="swatches">${p.colors.length} colours</div>` : "";
  return `<div class="card">
    <a class="img" href="${url}">${tag}<img src="${img(p.images?.[0])}" alt="${esc(p.title)}" loading="lazy" onerror="this.src='${PLACEHOLDER}'">${second}</a>
    <div class="b">${esc(p.brand?.name || "")}</div>
    <a class="n" href="${url}">${esc(p.title)}</a>
    <div class="price">${money(p.price)}${sale ? `<s>${money(p.compare_at_price)}</s>` : ""}</div>${colors}
  </div>`;
}
export const CARD_FIELDS = "id,slug,title,price,compare_at_price,images,colors,created_at,stock,track_stock,sold_count,brand:brands(name,slug)";

/* ---------- public discount offers (only codes the admin marked "show on website") ---------- */
let _offers = null;
export async function getOffers() {
  if (_offers) return _offers;
  if (!sb) return (_offers = []);
  const { data } = await sb.rpc("public_offers");
  return (_offers = data || []);
}
export function offerAmount(o, s = _settings) {
  const v = Number(o.value);
  return o.kind === "percent" ? `${v}% OFF` : `${s?.currency_symbol ?? "$"}${Number.isInteger(v) ? v : v.toFixed(2)} OFF`;
}
function offerTerms(o) {
  return [Number(o.min_subtotal) > 0 && `Min. spend ${money(o.min_subtotal)}`, o.expires_at && `Ends ${new Date(o.expires_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`].filter(Boolean).join(" · ");
}
export function offerCards(list) {
  return list.map((o) => `<div class="offer">
    <div class="amt">${esc(offerAmount(o))}</div>
    <div class="lbl">${esc(o.label || "Discount on your order")}</div>
    <div class="code"><span>${esc(o.code)}</span><button type="button" class="btn sm" data-copy="${esc(o.code)}">Copy code</button></div>
    ${offerTerms(o) ? `<div class="small muted">${esc(offerTerms(o))}</div>` : ""}
  </div>`).join("");
}
export function offerStrip(list) {
  if (!list.length) return "";
  return `<div class="offer-strip"><b>Offers:</b> ${list.map((o) => `<span>${esc(offerAmount(o))} with <button type="button" class="codechip" data-copy="${esc(o.code)}" title="Copy code">${esc(o.code)}</button></span>`).join("")}<span class="muted">One code per order.</span></div>`;
}
export function bindCopy(root = document, onCopy) {
  $$("[data-copy]", root).forEach((b) => b.addEventListener("click", async () => {
    const code = b.dataset.copy;
    try { await navigator.clipboard.writeText(code); } catch {
      const t = document.createElement("textarea"); t.value = code; document.body.appendChild(t); t.select();
      try { document.execCommand("copy"); } catch {} t.remove();
    }
    if (onCopy) onCopy(code); else toast(`Code ${code} copied - use it in your bag or at checkout`);
  }));
}

/* ---------- header & footer ---------- */
const ICON = {
  search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`,
  user: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/></svg>`,
  bag: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 8h14l-1 13H6L5 8Z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>`,
  menu: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M3 12h18M3 18h18"/></svg>`,
};

function logoHtml(s) {
  if (s.logo_url) return `<a href="index.html" class="logo"><img src="${esc(s.logo_url)}" alt="${esc(s.store_name)}"></a>`;
  const name = s.store_name || "SoleStreet";
  const m = name.match(/^(.*?)([A-Z][a-z]+)$/);
  return `<a href="index.html" class="logo">${m && m[1] ? esc(m[1]) + "<span>" + esc(m[2]) + "</span>" : esc(name)}</a>`;
}

export async function renderShell() {
  const [s, brands, cats] = await Promise.all([getSettings(), getBrands(), getCategories()]);
  document.title = document.title.replace("SoleStreet", s.store_name || "SoleStreet");
  const catLinks = (g) => cats.map((c) => `<a href="shop.html?gender=${g}&category=${c.slug}">${esc(c.name)}</a>`).join("");
  const genderMega = (g, label) => `<div class="mega"><div class="wrap cols">
      <div><h4>Shop ${label}</h4><a href="shop.html?gender=${g}"><b>All ${label}</b></a><a href="shop.html?gender=${g}&sort=new">New arrivals</a><a href="shop.html?gender=${g}&sort=best">Bestsellers</a><a href="shop.html?gender=${g}&sale=1">Sale</a></div>
      <div><h4>Categories</h4>${catLinks(g)}</div>
      <div style="grid-column:span 3"><h4>Top brands</h4><div class="brandcols" style="columns:3">${brands.slice(0, 15).map((b) => `<a href="shop.html?gender=${g}&brand=${b.slug}">${esc(b.name)}</a>`).join("")}</div></div>
    </div></div>`;

  const header = `
  ${s.announcement ? `<div class="topbar">${esc(s.announcement)}</div>` : ""}
  ${configured ? "" : `<div class="setup-note">Store setup in progress: database connection is not configured yet (assets/config.js).</div>`}
  <header class="site-header"><div class="wrap head">
    <button class="iconbtn burger" id="burger" aria-label="Menu">${ICON.menu}</button>
    ${logoHtml(s)}
    <nav class="mainnav">
      <div class="ni"><a href="shop.html?gender=women">Women</a>${genderMega("women", "Women")}</div>
      <div class="ni"><a href="shop.html?gender=men">Men</a>${genderMega("men", "Men")}</div>
      <div class="ni"><a href="shop.html?gender=kids">Kids</a>${genderMega("kids", "Kids")}</div>
      <div class="ni"><a href="brands.html">Brands</a><div class="mega"><div class="wrap"><h4>All brands</h4><div class="brandcols">${brands.map((b) => `<a href="shop.html?brand=${b.slug}">${esc(b.name)}</a>`).join("")}</div><p style="margin-top:14px"><a href="brands.html"><b>Brand directory →</b></a></p></div></div></div>
      <div class="ni"><a href="shop.html?sort=new">New in</a></div>
      <div class="ni"><a href="shop.html?sort=best">Bestsellers</a></div>
      <div class="ni"><a href="shop.html?sale=1" class="sale">Sale</a></div>
    </nav>
    <div class="head-right">
      <form class="search" action="shop.html"><input name="q" type="search" placeholder="Search shoes, brands…" aria-label="Search"><button aria-label="Search">${ICON.search}</button></form>
      <a class="iconbtn" href="account.html" aria-label="Account">${ICON.user}</a>
      <a class="iconbtn" href="cart.html" aria-label="Cart">${ICON.bag}<span class="badge-count cart-count hidden">0</span></a>
    </div>
  </div></header>
  <div class="drawer" id="drawer"><div class="bg"></div><div class="panel">
    <form action="shop.html"><input name="q" type="search" placeholder="Search…"><button>Go</button></form>
    <a href="shop.html?gender=women">Women</a><a href="shop.html?gender=men">Men</a><a href="shop.html?gender=kids">Kids</a>
    <a href="shop.html?sort=new">New in</a><a href="shop.html?sort=best">Bestsellers</a><a href="shop.html?sale=1" style="color:var(--accent)">Sale</a>
    <a href="brands.html">All brands</a><a href="account.html">My account</a><a href="order.html">Track order</a>
    <h4>Categories</h4>${cats.map((c) => `<a href="shop.html?category=${c.slug}">${esc(c.name)}</a>`).join("")}
    <h4>Brands</h4>${brands.map((b) => `<a href="shop.html?brand=${b.slug}">${esc(b.name)}</a>`).join("")}
  </div></div>`;

  const footer = `<footer class="site-footer"><div class="wrap">
    <div class="fcols">
      <div>${logoHtml(s)}<p style="margin-top:10px;max-width:360px">${esc(s.tagline || "")}</p>
        ${s.support_email ? `<p style="margin-top:10px">${esc(s.support_email)}</p>` : ""}${s.support_phone ? `<p>${esc(s.support_phone)}</p>` : ""}</div>
      <div><h5>Shop</h5><ul><li><a href="shop.html?gender=women">Women</a></li><li><a href="shop.html?gender=men">Men</a></li><li><a href="shop.html?gender=kids">Kids</a></li><li><a href="shop.html?sort=new">New in</a></li><li><a href="shop.html?sale=1">Sale</a></li><li><a href="brands.html">Brands</a></li></ul></div>
      <div><h5>Help</h5><ul><li><a href="order.html">Track your order</a></li><li><a href="page.html?p=shipping">Shipping</a></li><li><a href="page.html?p=returns">Returns &amp; refunds</a></li><li><a href="page.html?p=payment">Payment information</a></li><li><a href="page.html?p=faq">FAQ</a></li><li><a href="page.html?p=contact">Contact us</a></li><li><a href="account.html">My account</a></li></ul></div>
      <div><h5>Company</h5><ul><li><a href="page.html?p=about">About us</a></li><li><a href="page.html?p=privacy">Privacy policy</a></li><li><a href="page.html?p=terms">Terms &amp; conditions</a></li></ul></div>
    </div>
    <div class="legal"><span>&copy; ${new Date().getFullYear()} ${esc(s.store_name)}. All rights reserved.</span><span>Secure payments. We never store your card details.</span></div>
  </div></footer>`;

  document.body.insertAdjacentHTML("afterbegin", header);
  document.body.insertAdjacentHTML("beforeend", footer);
  const dr = $("#drawer");
  $("#burger").onclick = () => dr.classList.add("open");
  $(".bg", dr).onclick = () => dr.classList.remove("open");
  updateCartBadge();
  window.addEventListener("storage", updateCartBadge);
  return s;
}

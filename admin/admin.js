// SoleStreet admin dashboard
import { sb, FN_URL, configured, esc, $, $$, slugify, toast, errMsg, PLACEHOLDER } from "../assets/app.js";
import { SUPABASE_URL, SUPABASE_KEY } from "../assets/config.js";

const app = $("#app");
let S = null, brands = [], cats = [], suppliers = [], me = null;
const STATUSES = ["pending", "paid", "processing", "shipped", "delivered", "cancelled", "refunded"];
const SLABEL = { pending: "Pending", paid: "Paid", processing: "Processing", shipped: "Shipped", delivered: "Delivered", cancelled: "Cancelled", refunded: "Refunded" };
const money = (n) => (S?.currency_symbol ?? "$") + Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pill = (v, l) => `<span class="status-pill st-${esc(v)}">${esc(l || v)}</span>`;
const dt = (d) => d ? new Date(d).toLocaleString() : "";
const num = (v) => v === "" || v == null ? null : Number(v);
const arr = (v) => String(v || "").split(/[,|;]/).map((x) => x.trim()).filter(Boolean);
async function must(q) { const r = await q; if (r.error) throw r.error; return r.data; }
async function guard(fn, btn) {
  if (btn) btn.disabled = true;
  try { await fn(); } catch (e) { toast(errMsg(e)); console.error(e); } finally { if (btn) btn.disabled = false; }
}
async function upload(file, folder = "products") {
  const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "");
  const path = `${folder}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const { error } = await sb.storage.from("media").upload(path, file, { cacheControl: "31536000", upsert: false, contentType: file.type });
  if (error) throw error;
  return sb.storage.from("media").getPublicUrl(path).data.publicUrl;
}
function modal(html, onReady) {
  const m = document.createElement("div"); m.className = "modal";
  m.innerHTML = `<div class="mb">${html}</div>`;
  m.onclick = (e) => { if (e.target === m) m.remove(); };
  document.body.appendChild(m); onReady?.(m); return m;
}

/* ================= AUTH ================= */
async function boot() {
  if (!configured) { app.innerHTML = `<div class="login"><h2>Setup needed</h2><p>Add your Supabase URL and key to <code>assets/config.js</code>.</p></div>`; return; }
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return loginView();
  me = session.user;
  const { data: prof } = await sb.from("profiles").select("*").eq("id", me.id).maybeSingle();
  if (prof?.role !== "admin") {
    const { data: exists } = await sb.rpc("admin_exists");
    app.innerHTML = `<div class="login"><h2 style="margin-bottom:10px">Admin access</h2><p>Signed in as <b>${esc(me.email)}</b>.</p>
      ${exists ? `<div class="alert err">This account is not an admin.</div>` :
        `<div class="alert info">No admin has been set up yet. Make this account the store owner (admin)? This can only be done once.</div><button class="btn block" id="claim">Make me the admin</button>`}
      <button class="btn outline block" id="out" style="margin-top:10px">Sign out</button></div>`;
    $("#out").onclick = async () => { await sb.auth.signOut(); loginView(); };
    $("#claim")?.addEventListener("click", () => guard(async () => { await must(sb.rpc("claim_admin")); toast("You are now the admin"); boot(); }));
    return;
  }
  await loadRefs();
  shell();
  window.onhashchange = route; route();
}
function loginView(msg = "") {
  app.innerHTML = `<div class="login"><h2 style="margin-bottom:6px;text-transform:uppercase">Admin sign in</h2>
    <p class="small muted" style="margin-bottom:16px">SoleStreet store dashboard</p>${msg ? `<div class="alert err">${esc(msg)}</div>` : ""}
    <form id="lf"><label class="f"><span>Email</span><input class="in" name="email" type="email" required autocomplete="username"></label>
    <label class="f"><span>Password</span><input class="in" name="password" type="password" required autocomplete="current-password"></label>
    <button class="btn block">Sign in</button></form>
    <p class="small muted" style="margin-top:14px">First time? <a href="../account.html?mode=register"><u>Create your account</u></a> on the store, confirm your email, then sign in here to claim admin access. <a href="../account.html"><u>Forgot password?</u></a></p></div>`;
  $("#lf").onsubmit = async (e) => {
    e.preventDefault();
    const { error } = await sb.auth.signInWithPassword({ email: e.target.email.value.trim(), password: e.target.password.value });
    error ? loginView(errMsg(error)) : boot();
  };
}
async function loadRefs() {
  [S, brands, cats, suppliers] = await Promise.all([
    must(sb.from("settings").select("*").eq("id", 1).single()),
    must(sb.from("brands").select("*").order("sort").order("name")),
    must(sb.from("categories").select("*").order("sort").order("name")),
    must(sb.from("suppliers").select("*").order("name")),
  ]);
  ["ss_settings_v2", "ss_brands_v2", "ss_cats_v2"].forEach((k) => localStorage.removeItem(k));
}

/* ================= LAYOUT & ROUTER ================= */
const NAV = [["dashboard", "Dashboard"], ["orders", "Orders"], ["customers", "Customers"], "Catalogue", ["products", "Products"], ["import", "Import products"],
  ["brands", "Brands"], ["categories", "Categories"], "Dropshipping", ["suppliers", "Suppliers"], "Marketing", ["coupons", "Discount codes"], "Store", ["settings", "Settings"], ["payments", "Payments"]];
function shell() {
  app.innerHTML = `<div class="topm"><button class="iconbtn" id="mtog" style="color:#fff">☰</button><b>SoleStreet Admin</b></div>
  <div class="adm"><aside class="side" id="side"><a class="logo" href="#dashboard">Sole<span>Street</span></a>
    ${NAV.map((n) => typeof n === "string" ? `<div class="sep">${n}</div>` : `<a class="nav" href="#${n[0]}" data-n="${n[0]}">${n[1]}<span id="nb-${n[0]}"></span></a>`).join("")}
    <div class="sep">Account</div><a class="nav" href="../" target="_blank">View store ↗</a><a class="nav" href="#" id="logout">Sign out</a>
    <p class="small" style="padding:10px 20px;color:#777">${esc(me.email)}</p></aside>
  <main class="content" id="view"></main></div>`;
  $("#logout").onclick = async (e) => { e.preventDefault(); await sb.auth.signOut(); location.hash = ""; loginView(); };
  $("#mtog").onclick = () => $("#side").classList.toggle("open");
  sb.from("orders").select("id", { count: "exact", head: true }).eq("status", "pending").then(({ count }) => { if (count) $("#nb-orders").innerHTML = `<span class="nb">${count}</span>`; });
}
const VIEWS = {};
async function route() {
  const [name, arg] = (location.hash.slice(1) || "dashboard").split("/");
  $$("a.nav").forEach((a) => a.classList.toggle("on", a.dataset.n === name || (a.dataset.n === "orders" && name === "order") || (a.dataset.n === "products" && name === "product")));
  $("#side")?.classList.remove("open");
  const v = $("#view"); v.innerHTML = `<div class="spinner"></div>`;
  try { await (VIEWS[name] || VIEWS.dashboard)(v, arg ? decodeURIComponent(arg) : undefined); }
  catch (e) { v.innerHTML = `<div class="alert err">${esc(errMsg(e))}</div>`; console.error(e); }
  window.scrollTo(0, 0);
}

/* ================= DASHBOARD ================= */
VIEWS.dashboard = async (v) => {
  const st = await must(sb.rpc("admin_stats"));
  const recent = await must(sb.from("orders").select("id,order_number,created_at,full_name,total,status,payment_status,payment_method").order("created_at", { ascending: false }).limit(8));
  const low = await must(sb.from("products").select("id,title,stock,images").eq("track_stock", true).lte("stock", S.low_stock_threshold).order("stock").limit(8));
  const card = (l, val, cls = "", href = "") => `<a class="stat ${cls}" ${href ? `href="${href}"` : ""}><div class="v">${val}</div><div class="l">${l}</div></a>`;
  const setup = [];
  if (!S.card_enabled && !S.cod_enabled && !S.paypal_enabled) setup.push(`No payment method is switched on yet - customers cannot check out. <a href="#payments"><u>Set up payments</u></a>`);
  if (!st.published_products) setup.push(`No published products yet. <a href="#product/new"><u>Add your first product</u></a> or <a href="#import"><u>import a CSV</u></a>.`);
  if (S.card_enabled && S.payment_mode === "test") setup.push(`Card payments are in <b>TEST</b> mode. Switch to live in <a href="#payments"><u>Payments</u></a> once your Stripe account is approved.`);
  v.innerHTML = `<h1>Dashboard</h1>
  ${setup.map((m) => `<div class="alert info">${m}</div>`).join("")}
  <div class="stats">
    ${card("Total orders", st.total_orders, "", "#orders")}${card("Revenue (paid)", money(st.revenue))}${card("Revenue last 30 days", money(st.revenue_30d))}${card("Est. profit (paid)", money(st.est_profit))}
    ${card("Pending", st.pending, st.pending ? "red" : "", "#orders/pending")}${card("Paid", st.paid, "", "#orders/paid")}${card("Processing", st.processing, "", "#orders/processing")}${card("Shipped", st.shipped, "", "#orders/shipped")}
    ${card("Delivered", st.delivered, "", "#orders/delivered")}${card("Cancelled", st.cancelled, "", "#orders/cancelled")}${card("Need supplier order", st.awaiting_supplier, st.awaiting_supplier ? "red" : "", "#orders/supplier")}${card("Customers", st.customers, "", "#customers")}
    ${card("Total products", st.total_products, "", "#products")}${card("Published", st.published_products, "", "#products")}${card("Low stock", st.low_stock, st.low_stock ? "red" : "", "#products/low")}
  </div>
  <div class="g2"><div class="panel"><h3>Recent orders</h3>${recent.length ? `<table class="t">${recent.map((o) => `<tr class="click" onclick="location.hash='order/${o.id}'"><td><b>${esc(o.order_number)}</b><br><span class="small muted">${dt(o.created_at)}</span></td><td>${esc(o.full_name)}</td><td>${money(o.total)}</td><td>${pill(o.status, SLABEL[o.status])}</td></tr>`).join("")}</table>` : `<p class="muted">No orders yet.</p>`}</div>
  <div class="panel"><h3>Low stock</h3>${low.length ? `<table class="t">${low.map((p) => `<tr class="click" onclick="location.hash='product/${p.id}'"><td><img class="thumb" src="${esc(p.images?.[0] || PLACEHOLDER)}"></td><td>${esc(p.title)}</td><td><b style="color:var(--accent)">${p.stock}</b></td></tr>`).join("")}</table>` : `<p class="muted">Nothing is running low.</p>`}</div></div>`;
};

/* ================= ORDERS ================= */
VIEWS.orders = async (v, filter = "") => {
  let page = 0, q = "";
  const PAGE = 50;
  v.innerHTML = `<h1>Orders</h1>
    <div class="bar"><input class="in" id="oq" placeholder="Search order #, name or email" value="${esc(filter.includes("@") ? filter : "")}">
    <select class="in" id="of"><option value="">All statuses</option>${STATUSES.map((s) => `<option value="${s}" ${filter === s ? "selected" : ""}>${SLABEL[s]}</option>`).join("")}<option value="supplier" ${filter === "supplier" ? "selected" : ""}>Needs supplier order</option></select>
    <button class="btn sm" id="ocsv">Export CSV</button></div>
    <div class="tw"><table class="t"><thead><tr><th>Order</th><th>Date</th><th>Customer</th><th>Total</th><th>Payment</th><th>Status</th><th>Supplier</th></tr></thead><tbody id="ob"></tbody></table></div>
    <div class="pager"><span id="oc"></span><button class="btn sm outline" id="pp">‹ Prev</button><button class="btn sm outline" id="pn">Next ›</button></div>`;
  if (filter.includes("@")) q = filter;
  const build = (sel, opts) => {
    let x = sb.from("orders").select(sel, opts);
    const f = $("#of").value;
    if (f === "supplier") x = x.eq("supplier_status", "not_ordered").not("status", "in", "(cancelled,refunded)").or("payment_status.eq.paid,payment_method.eq.cod");
    else if (f) x = x.eq("status", f);
    if (q) { const s = q.replace(/[%,()]/g, " "); x = x.or(`order_number.ilike.%${s}%,email.ilike.%${s}%,full_name.ilike.%${s}%,phone.ilike.%${s}%`); }
    return x;
  };
  async function load() {
    const { data, count, error } = await build("id,order_number,created_at,full_name,email,country,total,status,payment_status,payment_method,supplier_status", { count: "exact" })
      .order("created_at", { ascending: false }).range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw error;
    $("#ob").innerHTML = data.map((o) => `<tr class="click" onclick="location.hash='order/${o.id}'"><td><b>${esc(o.order_number)}</b></td><td class="small">${dt(o.created_at)}</td>
      <td>${esc(o.full_name)}<br><span class="small muted">${esc(o.email)} · ${esc(o.country)}</span></td><td><b>${money(o.total)}</b></td>
      <td>${o.payment_method === "cod" ? "COD" : "Card"}<br>${pill(o.payment_status)}</td><td>${pill(o.status, SLABEL[o.status])}</td><td>${pill(o.supplier_status === "not_ordered" ? "pending" : "paid", o.supplier_status.replace("_", " "))}</td></tr>`).join("")
      || `<tr><td colspan="7" class="muted" style="padding:30px;text-align:center">No orders found.</td></tr>`;
    $("#oc").textContent = `${count} orders`;
    $("#pp").disabled = page === 0; $("#pn").disabled = (page + 1) * PAGE >= count;
  }
  let tm; $("#oq").oninput = (e) => { clearTimeout(tm); tm = setTimeout(() => { q = e.target.value.trim(); page = 0; guard(load); }, 300); };
  $("#of").onchange = () => { page = 0; guard(load); };
  $("#pp").onclick = () => { page--; guard(load); }; $("#pn").onclick = () => { page++; guard(load); };
  $("#ocsv").onclick = () => guard(async () => {
    const rows = await must(build("*").order("created_at", { ascending: false }).limit(5000));
    const cols = ["order_number", "created_at", "status", "payment_method", "payment_status", "full_name", "email", "phone", "address_line1", "address_line2", "city", "state", "postal_code", "country", "subtotal", "discount", "shipping_fee", "tax", "total", "currency", "supplier_status", "supplier_order_ref", "tracking_carrier", "tracking_number"];
    downloadCsv("orders.csv", [cols, ...rows.map((r) => cols.map((c) => r[c]))]);
  });
  await load();
};
function downloadCsv(name, rows) {
  const csv = rows.map((r) => r.map((c) => { const s = String(c ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(",")).join("\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = name; a.click();
}

VIEWS.order = async (v, id) => {
  const o = await must(sb.from("orders").select("*").eq("id", id).single());
  const items = await must(sb.from("order_items").select("*").eq("order_id", id));
  const events = await must(sb.from("order_events").select("*").eq("order_id", id).order("created_at", { ascending: false }));
  const revenue = Number(o.subtotal) - Number(o.discount) + Number(o.shipping_fee) - (o.tax_inclusive ? Number(o.tax) : 0);
  const cost = items.reduce((a, i) => a + Number(i.supplier_cost || 0) * i.quantity, 0);
  const missingCost = items.some((i) => i.supplier_cost == null);
  const profit = revenue - cost - Number(o.payment_fee) - Number(o.supplier_shipping_cost);
  const card = o.payment_method === "card";
  const addr = [o.address_line1, o.address_line2, o.city, o.state, o.postal_code, o.country].filter(Boolean).join(", ");
  v.innerHTML = `<h1><span>Order ${esc(o.order_number)} ${pill(o.status, SLABEL[o.status])}</span><a class="btn sm outline" href="#orders">‹ All orders</a></h1>
  ${card && o.payment_status !== "paid" ? `<div class="alert info">This card order is <b>not paid</b>. It will be marked paid automatically only when Stripe confirms the payment. Do not ship it until then.</div>` : ""}
  ${o.payment_mode === "test" && card ? `<div class="alert info">This order was paid in Stripe TEST mode - no real money was received.</div>` : ""}
  <div class="g2">
    <div>
      <div class="panel"><h3>Customer &amp; delivery</h3><div class="kv">
        <b>Name</b><span>${esc(o.full_name)}</span><b>Email</b><span><a href="mailto:${esc(o.email)}"><u>${esc(o.email)}</u></a></span>
        <b>Phone</b><span>${esc(o.phone)}</span><b>Ship to</b><span>${esc(addr)}</span>
        ${o.customer_note ? `<b>Customer note</b><span>${esc(o.customer_note)}</span>` : ""}<b>Placed</b><span>${dt(o.created_at)}</span>
        <b>Account</b><span>${o.user_id ? "Registered customer" : "Guest checkout"} · <a href="#orders/${encodeURIComponent(o.email)}"><u>all orders from this email</u></a></span>
      </div><button class="btn sm outline" style="margin-top:12px" id="cpaddr">Copy address for supplier</button></div>

      <div class="panel"><h3>Items &amp; supplier</h3><div class="tw"><table class="t"><thead><tr><th></th><th>Item</th><th>Qty</th><th>Price</th><th>Supplier</th><th>Cost</th></tr></thead><tbody>
      ${items.map((i) => `<tr><td><img class="thumb" src="${esc(i.image || PLACEHOLDER)}"></td><td><b>${esc(i.title)}</b><br><span class="small muted">${esc([i.brand, i.color, i.size && "Size " + i.size, i.sku].filter(Boolean).join(" · "))}</span></td>
        <td>${i.quantity}</td><td>${money(i.line_total)}</td>
        <td class="small">${i.supplier_name ? esc(i.supplier_name) : `<span style="color:var(--accent)">No supplier set</span>`}${i.supplier_sku ? `<br>SKU ${esc(i.supplier_sku)}` : ""}${i.supplier_url ? `<br><a href="${esc(i.supplier_url)}" target="_blank" rel="noopener"><u>Open supplier page ↗</u></a>` : ""}</td>
        <td>${i.supplier_cost != null ? money(i.supplier_cost * i.quantity) : "—"}</td></tr>`).join("")}</tbody></table></div>
      <form id="supf" style="margin-top:16px"><div class="row3">
        <label class="f"><span>Supplier order status</span><select class="in" name="st">${["not_ordered", "ordered", "shipped", "cancelled"].map((s) => `<option value="${s}" ${o.supplier_status === s ? "selected" : ""}>${s.replace("_", " ")}</option>`).join("")}</select></label>
        <label class="f"><span>Supplier order number</span><input class="in" name="ref" value="${esc(o.supplier_order_ref || "")}" placeholder="from supplier's confirmation"></label>
        <label class="f"><span>&nbsp;</span><button class="btn block">Save supplier info</button></label></div>
        <label class="f"><span>Supplier notes</span><textarea class="in" name="notes" style="min-height:60px">${esc(o.supplier_notes || "")}</textarea></label>
        <p class="small muted">Orders are forwarded to suppliers manually. Place the order on the supplier's site, then enter their order number here.</p></form></div>

      <div class="panel"><h3>History</h3><div class="timeline">${events.map((e) => `<div><b>${esc(e.message || e.kind)}</b>${e.is_public ? "" : ` <span class="small muted">(internal)</span>`}<br><span class="small muted">${dt(e.created_at)}</span></div>`).join("")}</div></div>
    </div>
    <div>
      <div class="panel"><h3>Payment</h3><div class="kv">
        <b>Method</b><span>${card ? "Card (Stripe)" : "Cash on Delivery"}</span><b>Status</b><span>${pill(o.payment_status)}</span>
        ${o.paid_at ? `<b>Paid at</b><span>${dt(o.paid_at)}</span>` : ""}${o.payment_intent_id ? `<b>Stripe payment</b><span class="small">${esc(o.payment_intent_id)} (${esc(o.payment_mode)})</span>` : ""}
        <b>Subtotal</b><span>${money(o.subtotal)}</span>${Number(o.discount) ? `<b>Discount</b><span>−${money(o.discount)} ${esc(o.coupon_code || "")}</span>` : ""}
        <b>Shipping charged</b><span>${money(o.shipping_fee)}</span><b>${esc(S.tax_label)}</b><span>${money(o.tax)} ${o.tax_inclusive ? "(included)" : ""}</span><b>Total</b><span><b>${money(o.total)}</b></span>
      </div></div>
      <div class="panel"><h3>Profit estimate</h3><div class="kv">
        <b>Customer paid</b><span>${money(revenue)} <span class="small muted">(excl. tax)</span></span>
        <b>Supplier cost</b><span>−${money(cost)} ${missingCost ? `<span class="small" style="color:var(--accent)">some costs missing</span>` : ""}</span>
        <b>Payment fees</b><span>−${money(o.payment_fee)} <span class="small muted">${o.payment_fee_is_actual ? "(from Stripe)" : "(estimate)"}</span></span>
        <b>Supplier shipping</b><span>−${money(o.supplier_shipping_cost)}</span>
        <b>Estimated profit</b><span><b style="color:${profit >= 0 ? "var(--ok)" : "var(--accent)"}">${money(profit)}</b></span></div></div>
      <div class="panel"><h3>Update order</h3><form id="upf">
        <div class="row2"><label class="f"><span>Order status</span><select class="in" name="status">${STATUSES.map((s) => `<option value="${s}" ${o.status === s ? "selected" : ""}>${SLABEL[s]}</option>`).join("")}</select></label>
        <label class="f"><span>Payment status</span>${card ? `<input class="in" value="${esc(o.payment_status)} (set by Stripe)" disabled>` : `<select class="in" name="payment_status">${["unpaid", "paid", "refunded"].map((s) => `<option ${o.payment_status === s ? "selected" : ""}>${s}</option>`).join("")}</select>`}</label></div>
        <div class="row2"><label class="f"><span>Carrier</span><input class="in" name="tracking_carrier" value="${esc(o.tracking_carrier || "")}" placeholder="e.g. DHL, Royal Mail"></label>
        <label class="f"><span>Tracking number</span><input class="in" name="tracking_number" value="${esc(o.tracking_number || "")}"></label></div>
        <label class="f"><span>Tracking link</span><input class="in" name="tracking_url" value="${esc(o.tracking_url || "")}" placeholder="https://"></label>
        <div class="row2"><label class="f"><span>Supplier shipping cost</span><input class="in" name="supplier_shipping_cost" type="number" step="0.01" value="${esc(o.supplier_shipping_cost)}"></label>
        <label class="f"><span>Payment fee</span><input class="in" name="payment_fee" type="number" step="0.01" value="${esc(o.payment_fee)}" ${o.payment_fee_is_actual ? "disabled" : ""}></label></div>
        <label class="f"><span>Internal notes</span><textarea class="in" name="admin_notes" style="min-height:60px">${esc(o.admin_notes || "")}</textarea></label>
        <label class="check"><input type="checkbox" name="notify" checked> Email the customer if the status changes (when email is set up)</label>
        <button class="btn block">Save changes</button></form></div>
    </div>
  </div>`;
  $("#cpaddr").onclick = () => { navigator.clipboard.writeText(`${o.full_name}\n${o.address_line1}${o.address_line2 ? "\n" + o.address_line2 : ""}\n${o.city}${o.state ? ", " + o.state : ""} ${o.postal_code}\n${o.country}\nPhone: ${o.phone}`); toast("Address copied"); };
  $("#supf").onsubmit = (e) => { e.preventDefault(); const f = e.target; guard(async () => {
    await must(sb.rpc("admin_supplier_order", { p_id: id, p_status: f.st.value, p_ref: f.ref.value, p_notes: f.notes.value })); toast("Supplier info saved"); route();
  }, f.querySelector("button")); };
  $("#upf").onsubmit = (e) => { e.preventDefault(); const f = e.target; guard(async () => {
    const p = { status: f.status.value, tracking_carrier: f.tracking_carrier.value, tracking_number: f.tracking_number.value, tracking_url: f.tracking_url.value,
      admin_notes: f.admin_notes.value, supplier_shipping_cost: f.supplier_shipping_cost.value || 0 };
    if (!card) p.payment_status = f.payment_status.value;
    if (!o.payment_fee_is_actual) p.payment_fee = f.payment_fee.value || 0;
    await must(sb.rpc("admin_update_order", { p_id: id, p }));
    if (f.notify.checked && p.status !== o.status && ["processing", "shipped", "delivered", "cancelled", "refunded"].includes(p.status)) {
      const { data: { session } } = await sb.auth.getSession();
      const r = await fetch(`${FN_URL}/send-order-email`, { method: "POST", headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY, Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ order_id: id, type: "status" }) }).then((r) => r.json()).catch(() => ({}));
      toast(r.sent ? "Saved - customer emailed" : "Saved" + (r.reason ? ` (email not sent: ${r.reason})` : ""));
    } else toast("Saved");
    route();
  }, f.querySelector("button")); };
};

/* ================= CUSTOMERS ================= */
VIEWS.customers = async (v) => {
  v.innerHTML = `<h1>Customers</h1><div class="bar"><input class="in" id="cq" placeholder="Search name or email"></div><div class="tw"><table class="t"><thead><tr><th>Customer</th><th>Phone</th><th>Orders</th><th>Total spent</th><th>Last order</th><th>Last shipping address</th></tr></thead><tbody id="cb"></tbody></table></div>`;
  const load = async (q = "") => {
    const rows = await must(sb.rpc("admin_customers", { p_search: q }));
    $("#cb").innerHTML = rows.map((c) => `<tr class="click" onclick="location.hash='orders/${encodeURIComponent(c.email)}'"><td><b>${esc(c.full_name || "—")}</b><br><span class="small muted">${esc(c.email)}</span>${c.has_account ? ` <span class="status-pill st-paid">account</span>` : ""}</td>
      <td>${esc(c.phone || "")}</td><td>${c.orders_count}</td><td>${money(c.total_spent)}</td><td class="small">${dt(c.last_order_at)}</td><td class="small">${esc(c.last_address || "")}</td></tr>`).join("") || `<tr><td colspan="6" class="muted" style="padding:30px;text-align:center">No customers yet.</td></tr>`;
  };
  let tm; $("#cq").oninput = (e) => { clearTimeout(tm); tm = setTimeout(() => guard(() => load(e.target.value.trim())), 300); };
  await load();
};

/* ================= PRODUCTS ================= */
VIEWS.products = async (v, filter = "") => {
  let page = 0; const PAGE = 50;
  v.innerHTML = `<h1>Products <span><a class="btn sm outline" href="#import">Import CSV / feed</a> <a class="btn sm" href="#product/new">+ Add product</a></span></h1>
  <div class="bar"><input class="in" id="pq" placeholder="Search title or SKU"><select class="in" id="pb"><option value="">All brands</option>${brands.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join("")}</select>
  <select class="in" id="ps"><option value="">All</option><option value="pub">Published</option><option value="draft">Unpublished</option><option value="low" ${filter === "low" ? "selected" : ""}>Low stock</option></select></div>
  <div class="tw"><table class="t"><thead><tr><th></th><th>Product</th><th>Brand</th><th>Price</th><th>Stock</th><th>Sold</th><th>Published</th><th></th></tr></thead><tbody id="pt"></tbody></table></div>
  <div class="pager"><span id="pc"></span><button class="btn sm outline" id="pp">‹ Prev</button><button class="btn sm outline" id="pn">Next ›</button></div>`;
  const bn = Object.fromEntries(brands.map((b) => [b.id, b.name]));
  async function load() {
    let q = sb.from("products").select("id,title,slug,sku,images,brand_id,price,compare_at_price,stock,track_stock,sold_count,is_published", { count: "exact" });
    const s = $("#pq").value.trim().replace(/[%,()]/g, " ");
    if (s) q = q.or(`title.ilike.%${s}%,sku.ilike.%${s}%`);
    if ($("#pb").value) q = q.eq("brand_id", $("#pb").value);
    const f = $("#ps").value;
    if (f === "pub") q = q.eq("is_published", true); if (f === "draft") q = q.eq("is_published", false);
    if (f === "low") q = q.eq("track_stock", true).lte("stock", S.low_stock_threshold);
    const { data, count, error } = await q.order("created_at", { ascending: false }).range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw error;
    $("#pt").innerHTML = data.map((p) => `<tr><td><img class="thumb" src="${esc(p.images?.[0] || PLACEHOLDER)}"></td>
      <td><a href="#product/${p.id}"><b>${esc(p.title)}</b></a><br><span class="small muted">${esc(p.sku || "")}</span></td><td>${esc(bn[p.brand_id] || "—")}</td>
      <td>${money(p.price)}${p.compare_at_price ? `<br><s class="small muted">${money(p.compare_at_price)}</s>` : ""}</td>
      <td>${p.track_stock ? `<b style="color:${p.stock <= S.low_stock_threshold ? "var(--accent)" : "inherit"}">${p.stock}</b>` : "∞"}</td><td>${p.sold_count}</td>
      <td><label class="check"><input type="checkbox" data-pub="${p.id}" ${p.is_published ? "checked" : ""}></label></td>
      <td style="white-space:nowrap"><a class="btn sm outline" href="#product/${p.id}">Edit</a> <a class="btn sm outline" href="../product.html?slug=${encodeURIComponent(p.slug)}" target="_blank">View</a> <button class="btn sm outline" data-del="${p.id}">Delete</button></td></tr>`).join("")
      || `<tr><td colspan="8" class="muted" style="padding:30px;text-align:center">No products yet. <a href="#product/new"><u>Add your first product</u></a>.</td></tr>`;
    $("#pc").textContent = `${count} products`; $("#pp").disabled = page === 0; $("#pn").disabled = (page + 1) * PAGE >= count;
    $$("[data-pub]").forEach((c) => c.onchange = () => guard(async () => { await must(sb.from("products").update({ is_published: c.checked }).eq("id", c.dataset.pub)); toast(c.checked ? "Published" : "Unpublished"); }));
    $$("[data-del]").forEach((b) => b.onclick = () => { if (confirm("Delete this product permanently? Past orders keep their copy of the item.")) guard(async () => { await must(sb.from("products").delete().eq("id", b.dataset.del)); toast("Deleted"); load(); }); });
  }
  let tm; $("#pq").oninput = () => { clearTimeout(tm); tm = setTimeout(() => { page = 0; guard(load); }, 300); };
  $("#pb").onchange = $("#ps").onchange = () => { page = 0; guard(load); };
  $("#pp").onclick = () => { page--; guard(load); }; $("#pn").onclick = () => { page++; guard(load); };
  await load();
};

VIEWS.product = async (v, id) => {
  const isNew = !id || id === "new";
  let p = { title: "", slug: "", description: "", gender: "unisex", price: "", compare_at_price: "", images: [], colors: [], sizes: [], tags: [], is_published: false, is_featured: false, track_stock: true, sku: "" };
  let variants = [], sup = {};
  if (!isNew) {
    p = await must(sb.from("products").select("*").eq("id", id).single());
    variants = await must(sb.from("product_variants").select("*").eq("product_id", id));
    sup = (await must(sb.from("product_supplier").select("*").eq("product_id", id))).at(0) || {};
  }
  let images = [...(p.images || [])];
  const opt = (list, sel) => list.map((x) => `<option value="${x.id}" ${x.id === sel ? "selected" : ""}>${esc(x.name)}</option>`).join("");
  v.innerHTML = `<h1><span>${isNew ? "Add product" : "Edit product"}</span><a class="btn sm outline" href="#products">‹ All products</a></h1>
  <form id="pf"><div class="g2">
    <div>
      <div class="panel"><h3>Details</h3>
        <label class="f"><span>Title *</span><input class="in" name="title" required value="${esc(p.title)}"></label>
        <label class="f"><span>URL slug</span><input class="in" name="slug" value="${esc(p.slug)}" placeholder="auto from title"></label>
        <label class="f"><span>Description</span><textarea class="in" name="description" style="min-height:150px">${esc(p.description || "")}</textarea></label>
        <div class="g3"><label class="f"><span>Brand</span><select class="in" name="brand_id"><option value="">—</option>${opt(brands, p.brand_id)}</select></label>
        <label class="f"><span>Category</span><select class="in" name="category_id"><option value="">—</option>${opt(cats, p.category_id)}</select></label>
        <label class="f"><span>Gender</span><select class="in" name="gender">${["men", "women", "kids", "unisex"].map((g) => `<option ${p.gender === g ? "selected" : ""}>${g}</option>`).join("")}</select></label></div>
        <div class="row2"><label class="f"><span>SKU (your product code)</span><input class="in" name="sku" value="${esc(p.sku || "")}"></label>
        <label class="f"><span>Tags (comma separated)</span><input class="in" name="tags" value="${esc((p.tags || []).join(", "))}"></label></div>
      </div>
      <div class="panel"><h3>Images</h3><div class="imgs" id="imgs"></div>
        <div class="bar" style="margin-top:12px"><label class="btn sm">Upload images<input type="file" id="up" accept="image/*" multiple hidden></label>
        <input class="in" id="iurl" placeholder="or paste image URL"><button type="button" class="btn sm outline" id="iadd">Add URL</button></div>
        <p class="small muted">First image is the main photo. Only use images you own or that your supplier has licensed to you.</p></div>
      <div class="panel"><h3>Sizes, colours &amp; stock</h3>
        <div class="row2"><label class="f"><span>Sizes (comma separated)</span><input class="in" id="sizes" value="${esc((p.sizes || []).join(", "))}" placeholder="e.g. 6, 7, 8, 9, 10"></label>
        <label class="f"><span>Colours (comma separated)</span><input class="in" id="colors" value="${esc((p.colors || []).join(", "))}" placeholder="e.g. Black, White"></label></div>
        <label class="check"><input type="checkbox" name="track_stock" ${p.track_stock ? "checked" : ""}> Track stock (stop selling when stock reaches 0)</label>
        <div class="bar" style="margin-top:8px"><span class="small">Set all stock to</span><input class="in" id="allst" type="number" min="0" style="min-width:0;width:90px"><button type="button" class="btn sm outline" id="applyst">Apply</button></div>
        <div class="tw"><table class="t vt" id="vt"></table></div></div>
    </div>
    <div>
      <div class="panel"><h3>Publish</h3>
        <label class="check"><input type="checkbox" name="is_published" ${p.is_published ? "checked" : ""}> <b>Published</b> (visible in the store)</label>
        <label class="check"><input type="checkbox" name="is_featured" ${p.is_featured ? "checked" : ""}> Feature in Bestsellers</label>
        <button class="btn block" style="margin-top:12px">Save product</button>
        ${isNew ? "" : `<a class="btn outline block" style="margin-top:8px" href="../product.html?slug=${encodeURIComponent(p.slug)}" target="_blank">View in store ↗</a>`}</div>
      <div class="panel"><h3>Pricing</h3>
        <label class="f"><span>Selling price (${esc(S.currency)}) *</span><input class="in" name="price" type="number" step="0.01" min="0" required value="${esc(p.price)}"></label>
        <label class="f"><span>Original / reference price (shows as "was" price)</span><input class="in" name="compare_at_price" type="number" step="0.01" min="0" value="${esc(p.compare_at_price ?? "")}"></label>
        <div class="row2"><label class="f"><span>Discount %</span><input class="in" id="pct" type="number" min="0" max="95" placeholder="e.g. 20"></label><label class="f"><span>&nbsp;</span><button type="button" class="btn outline block" id="applypct">Apply sale</button></label></div>
        <p class="small muted">"Apply sale" keeps the original price and sets the selling price that much lower.</p><div id="margin" class="small" style="margin-top:8px"></div></div>
      <div class="panel"><h3>Supplier (private)</h3>
        <label class="f"><span>Supplier</span><select class="in" name="supplier_id"><option value="">—</option>${opt(suppliers, sup.supplier_id)}</select></label>
        <div class="row2"><label class="f"><span>Supplier cost price</span><input class="in" name="supplier_cost" type="number" step="0.01" min="0" value="${esc(sup.supplier_cost ?? "")}"></label>
        <label class="f"><span>Supplier shipping cost</span><input class="in" name="supplier_shipping_cost" type="number" step="0.01" min="0" value="${esc(sup.supplier_shipping_cost ?? "")}"></label></div>
        <div class="row2"><label class="f"><span>Supplier SKU</span><input class="in" name="supplier_sku" value="${esc(sup.supplier_sku || "")}"></label>
        <label class="f"><span>Supplier stock</span><input class="in" name="supplier_stock" type="number" value="${esc(sup.supplier_stock ?? "")}"></label></div>
        <label class="f"><span>Supplier product URL</span><input class="in" name="supplier_url" value="${esc(sup.supplier_url || "")}" placeholder="https://"></label>
        <p class="small muted">Customers never see this section.</p></div>
    </div>
  </div></form>`;

  const f = $("#pf");
  const drawImgs = () => {
    $("#imgs").innerHTML = images.map((u, i) => `<div class="im"><img src="${esc(u)}" onerror="this.src='${PLACEHOLDER}'"><div>${i ? `<button type="button" data-l="${i}">◀</button>` : ""}${i < images.length - 1 ? `<button type="button" data-r="${i}">▶</button>` : ""}<button type="button" data-x="${i}">✕</button></div></div>`).join("") || `<p class="muted small">No images yet.</p>`;
    $$("[data-x]").forEach((b) => b.onclick = () => { images.splice(+b.dataset.x, 1); drawImgs(); });
    $$("[data-l]").forEach((b) => b.onclick = () => { const i = +b.dataset.l; [images[i - 1], images[i]] = [images[i], images[i - 1]]; drawImgs(); });
    $$("[data-r]").forEach((b) => b.onclick = () => { const i = +b.dataset.r; [images[i + 1], images[i]] = [images[i], images[i + 1]]; drawImgs(); });
  };
  drawImgs();
  $("#up").onchange = (e) => guard(async () => { for (const file of e.target.files) { toast("Uploading " + file.name); images.push(await upload(file)); drawImgs(); } toast("Uploaded"); });
  $("#iadd").onclick = () => { const u = $("#iurl").value.trim(); if (/^https?:\/\//.test(u)) { images.push(u); $("#iurl").value = ""; drawImgs(); } };

  const stockMap = Object.fromEntries(variants.map((x) => [`${x.color}|${x.size}`, x]));
  const drawVariants = () => {
    const keep = Object.fromEntries($$("#vt input[data-k]").map((i) => [i.dataset.k, i.value]));
    const sizes = arr($("#sizes").value), colors = arr($("#colors").value);
    const rows = (colors.length ? colors : [""]).flatMap((c) => (sizes.length ? sizes : [""]).map((s) => [c, s]));
    $("#vt").innerHTML = `<thead><tr><th>Colour</th><th>Size</th><th>Stock</th><th>SKU (optional)</th></tr></thead><tbody>${rows.map(([c, s]) => {
      const k = `${c}|${s}`, ex = stockMap[k];
      return `<tr><td>${esc(c || "—")}</td><td>${esc(s || "—")}</td><td><input type="number" min="0" data-k="${esc(k)}" value="${esc(keep[k] ?? ex?.stock ?? 0)}"></td><td><input data-sku="${esc(k)}" style="width:140px" value="${esc(ex?.sku || "")}"></td></tr>`;
    }).join("")}</tbody>`;
  };
  drawVariants();
  $("#sizes").onchange = $("#colors").onchange = drawVariants;
  $("#applyst").onclick = () => $$("#vt input[data-k]").forEach((i) => i.value = $("#allst").value || 0);
  $("#applypct").onclick = () => {
    const pct = Number($("#pct").value); if (!pct) return;
    const base = Number(f.compare_at_price.value) || Number(f.price.value); if (!base) return;
    f.compare_at_price.value = base.toFixed(2); f.price.value = (base * (1 - pct / 100)).toFixed(2); showMargin();
  };
  const showMargin = () => {
    const pr = Number(f.price.value), c = Number(f.supplier_cost.value) + Number(f.supplier_shipping_cost.value || 0);
    if (!pr || !f.supplier_cost.value) { $("#margin").textContent = ""; return; }
    const fee = pr * S.payment_fee_percent / 100 + Number(S.payment_fee_fixed);
    const m = pr - c - fee;
    $("#margin").innerHTML = `Estimated profit per sale: <b style="color:${m >= 0 ? "var(--ok)" : "var(--accent)"}">${money(m)}</b> (${Math.round(m / pr * 100)}% margin, after supplier cost, supplier shipping and ~${money(fee)} card fee)`;
  };
  ["price", "supplier_cost", "supplier_shipping_cost"].forEach((n) => f[n].oninput = showMargin); showMargin();

  f.onsubmit = (e) => { e.preventDefault(); guard(async () => {
    const sizes = arr($("#sizes").value), colors = arr($("#colors").value);
    const row = {
      title: f.title.value.trim(), slug: slugify(f.slug.value || f.title.value), description: f.description.value,
      brand_id: f.brand_id.value || null, category_id: f.category_id.value || null, gender: f.gender.value,
      sku: f.sku.value.trim() || null, tags: arr(f.tags.value).map((t) => t.toLowerCase()), images, sizes, colors,
      price: Number(f.price.value), compare_at_price: num(f.compare_at_price.value),
      is_published: f.is_published.checked, is_featured: f.is_featured.checked, track_stock: f.track_stock.checked,
    };
    if (!row.title || !(row.price >= 0)) throw new Error("Title and price are required");
    if (row.is_published && !images.length && !confirm("This product has no images. Publish anyway?")) return;
    let pid = isNew ? null : id;
    const clash = await must(sb.from("products").select("id").eq("slug", row.slug).neq("id", pid || "00000000-0000-0000-0000-000000000000"));
    if (clash.length) row.slug += "-" + Math.random().toString(36).slice(2, 6);
    if (isNew) { const ins = await must(sb.from("products").insert(row).select("id").single()); pid = ins.id; }
    else await must(sb.from("products").update(row).eq("id", pid));
    const vrows = $$("#vt input[data-k]").map((i) => { const [color, size] = i.dataset.k.split("|"); return { product_id: pid, color, size, stock: Math.max(0, parseInt(i.value) || 0), sku: $(`[data-sku="${CSS.escape(i.dataset.k)}"]`).value.trim() || null }; });
    await must(sb.from("product_variants").upsert(vrows, { onConflict: "product_id,color,size" }));
    const keepKeys = new Set(vrows.map((r) => `${r.color}|${r.size}`));
    const old = await must(sb.from("product_variants").select("id,color,size").eq("product_id", pid));
    const del = old.filter((o) => !keepKeys.has(`${o.color}|${o.size}`)).map((o) => o.id);
    if (del.length) await must(sb.from("product_variants").delete().in("id", del));
    await must(sb.from("product_supplier").upsert({ product_id: pid, supplier_id: f.supplier_id.value || null, supplier_cost: num(f.supplier_cost.value),
      supplier_shipping_cost: num(f.supplier_shipping_cost.value), supplier_sku: f.supplier_sku.value.trim() || null, supplier_url: f.supplier_url.value.trim() || null,
      supplier_stock: num(f.supplier_stock.value), updated_at: new Date().toISOString() }));
    toast("Product saved");
    if (isNew) location.hash = `product/${pid}`; else route();
  }, f.querySelector("button.btn.block")); };
};

/* ================= SIMPLE CRUD (brands, categories, suppliers, coupons) ================= */
function crud({ title, table, order = "name", cols, fields, after }) {
  return async (v) => {
    const rows = await must(sb.from(table).select("*").order(order));
    v.innerHTML = `<h1>${title}<button class="btn sm" id="add">+ Add</button></h1><div class="tw"><table class="t"><thead><tr>${cols.map((c) => `<th>${c[0]}</th>`).join("")}<th></th></tr></thead><tbody>
      ${rows.map((r) => `<tr>${cols.map((c) => `<td>${c[1](r)}</td>`).join("")}<td style="white-space:nowrap"><button class="btn sm outline" data-e="${r.id}">Edit</button> <button class="btn sm outline" data-d="${r.id}">Delete</button></td></tr>`).join("")
      || `<tr><td colspan="${cols.length + 1}" class="muted" style="padding:30px;text-align:center">Nothing here yet.</td></tr>`}</tbody></table></div>`;
    const edit = (r = {}) => modal(`<h3 style="margin-bottom:14px">${r.id ? "Edit" : "Add"} ${title.replace(/s$/, "").toLowerCase()}</h3><form id="cf">${fields.map((fd) => {
        const val = r[fd.n] ?? fd.def ?? "";
        if (fd.t === "check") return `<label class="check"><input type="checkbox" name="${fd.n}" ${val === true || (val === "" && fd.def) ? "checked" : ""}> ${fd.l}</label>`;
        if (fd.t === "select") return `<label class="f"><span>${fd.l}</span><select class="in" name="${fd.n}">${fd.o.map((o) => `<option ${o === val ? "selected" : ""}>${o}</option>`).join("")}</select></label>`;
        if (fd.t === "area") return `<label class="f"><span>${fd.l}</span><textarea class="in" name="${fd.n}">${esc(val)}</textarea></label>`;
        if (fd.t === "image") return `<label class="f"><span>${fd.l}</span><input class="in" name="${fd.n}" value="${esc(val)}" placeholder="https://"><input type="file" accept="image/*" data-for="${fd.n}" style="margin-top:6px"></label>`;
        return `<label class="f"><span>${fd.l}</span><input class="in" name="${fd.n}" type="${fd.t || "text"}" ${fd.req ? "required" : ""} ${fd.t === "number" ? 'step="0.01"' : ""} value="${esc(fd.t === "datetime-local" && val ? String(val).slice(0, 16) : val)}"></label>`;
      }).join("")}<button class="btn block">Save</button></form>`, (m) => {
        $$("input[type=file]", m).forEach((inp) => inp.onchange = () => guard(async () => { toast("Uploading…"); $(`[name=${inp.dataset.for}]`, m).value = await upload(inp.files[0], table); toast("Uploaded"); }));
        $("#cf", m).onsubmit = (e) => { e.preventDefault(); guard(async () => {
          const o = {};
          fields.forEach((fd) => { const el = e.target[fd.n]; o[fd.n] = fd.t === "check" ? el.checked : fd.t === "number" ? num(el.value) : fd.t === "datetime-local" ? (el.value ? new Date(el.value).toISOString() : null) : (el.value.trim() || null); });
          after?.(o, r);
          await must(r.id ? sb.from(table).update(o).eq("id", r.id) : sb.from(table).insert(o));
          m.remove(); toast("Saved"); await loadRefs(); route();
        }, e.target.querySelector("button")); };
      });
    $("#add").onclick = () => edit();
    $$("[data-e]").forEach((b) => b.onclick = () => edit(rows.find((r) => r.id === b.dataset.e)));
    $$("[data-d]").forEach((b) => b.onclick = () => { if (confirm("Delete this item?")) guard(async () => { await must(sb.from(table).delete().eq("id", b.dataset.d)); await loadRefs(); route(); }); });
  };
}
VIEWS.brands = crud({ title: "Brands", table: "brands", order: "sort",
  cols: [["Brand", (r) => `<b>${esc(r.name)}</b><br><span class="small muted">/shop.html?brand=${esc(r.slug)}</span>`], ["Banner", (r) => r.banner_url ? `<img class="thumb" src="${esc(r.banner_url)}">` : "—"], ["Order", (r) => r.sort], ["Active", (r) => r.is_active ? "Yes" : "No"]],
  fields: [{ n: "name", l: "Name", req: 1 }, { n: "slug", l: "URL slug (auto if empty)" }, { n: "description", l: "Description", t: "area" }, { n: "banner_url", l: "Banner image", t: "image" }, { n: "logo_url", l: "Logo (optional, only if you have permission to use it)", t: "image" }, { n: "sort", l: "Sort order", t: "number", def: 0 }, { n: "is_active", l: "Active (shown in store)", t: "check", def: true }],
  after: (o) => { o.slug = slugify(o.slug || o.name); o.sort = o.sort || 0; } });
VIEWS.categories = crud({ title: "Categories", table: "categories", order: "sort",
  cols: [["Category", (r) => `<b>${esc(r.name)}</b>`], ["Slug", (r) => esc(r.slug)], ["Order", (r) => r.sort], ["Active", (r) => r.is_active ? "Yes" : "No"]],
  fields: [{ n: "name", l: "Name", req: 1 }, { n: "slug", l: "URL slug (auto if empty)" }, { n: "description", l: "Description", t: "area" }, { n: "image_url", l: "Image", t: "image" }, { n: "sort", l: "Sort order", t: "number", def: 0 }, { n: "is_active", l: "Active", t: "check", def: true }],
  after: (o) => { o.slug = slugify(o.slug || o.name); o.sort = o.sort || 0; } });
VIEWS.coupons = crud({ title: "Discount codes", table: "coupons", order: "created_at",
  cols: [["Code", (r) => `<b>${esc(r.code)}</b>`], ["Discount", (r) => r.kind === "percent" ? `${r.value}%` : money(r.value)], ["Min spend", (r) => money(r.min_subtotal)], ["Used", (r) => `${r.used_count}${r.max_uses ? " / " + r.max_uses : ""}`], ["Expires", (r) => r.expires_at ? dt(r.expires_at) : "—"], ["Active", (r) => r.is_active ? "Yes" : "No"], ["On website", (r) => r.is_public ? "Shown" : "Hidden"]],
  fields: [{ n: "code", l: "Code (customers can type it in any letter case)", req: 1 }, { n: "kind", l: "Type", t: "select", o: ["percent", "fixed"] }, { n: "value", l: "Value (% or amount)", t: "number", req: 1 }, { n: "min_subtotal", l: "Minimum spend", t: "number", def: 0 }, { n: "max_uses", l: "Max uses (empty = unlimited)", t: "number" }, { n: "starts_at", l: "Starts", t: "datetime-local" }, { n: "expires_at", l: "Expires", t: "datetime-local" }, { n: "is_active", l: "Active", t: "check", def: true }, { n: "is_public", l: "Show this offer on the website (homepage, shop, bag)", t: "check", def: false }, { n: "label", l: "Offer text shown on the website (e.g. New Year offer)" }],
  after: (o) => { o.code = String(o.code).replace(/\s+/g, ""); o.min_subtotal = o.min_subtotal || 0; o.max_uses = o.max_uses ? Math.round(o.max_uses) : null; } });

const supplierCrud = crud({ title: "Suppliers", table: "suppliers",
  cols: [["Supplier", (r) => `<b>${esc(r.name)}</b><br><span class="small muted">${esc(r.website || "")}</span>`], ["Contact", (r) => esc([r.contact_name, r.email, r.phone].filter(Boolean).join(" · "))], ["Shipping", (r) => esc(r.shipping_info || "")], ["Orders", (r) => r.integration === "api" ? "API (planned)" : "Manual"], ["Catalogue", (r) => `<a href="#supplier/${r.id}"><u>View products</u></a>`]],
  fields: [{ n: "name", l: "Supplier name", req: 1 }, { n: "contact_name", l: "Contact person" }, { n: "email", l: "Email", t: "email" }, { n: "phone", l: "Phone" }, { n: "website", l: "Website" }, { n: "address", l: "Address", t: "area" }, { n: "shipping_info", l: "Shipping information (methods, times, regions)", t: "area" }, { n: "processing_time", l: "Processing time" }, { n: "notes", l: "Notes / authorisation details", t: "area" }, { n: "integration", l: "Order method", t: "select", o: ["manual", "api"] }, { n: "api_endpoint", l: "API endpoint (for future automation)" }, { n: "is_active", l: "Active", t: "check", def: true }] });
VIEWS.suppliers = async (v) => {
  await supplierCrud(v);
  v.insertAdjacentHTML("beforeend", `<div class="alert info" style="margin-top:16px">Supplier orders are placed <b>manually</b>: open an order, use the supplier link and copied address to order from the supplier, then save the supplier's order number. Automatic order forwarding can be added later for suppliers that offer an ordering API - until then nothing is sent to a supplier automatically.</div>`);
};
VIEWS.supplier = async (v, id) => {
  const s = suppliers.find((x) => x.id === id);
  const rows = await must(sb.from("product_supplier").select("*,product:products(id,title,price,stock,images,is_published)").eq("supplier_id", id));
  v.innerHTML = `<h1><span>${esc(s?.name || "Supplier")} - catalogue</span><a class="btn sm outline" href="#suppliers">‹ Suppliers</a></h1>
  <div class="tw"><table class="t"><thead><tr><th></th><th>Product</th><th>Supplier SKU</th><th>Supplier cost</th><th>Your price</th><th>Margin</th><th>Supplier stock</th><th>Your stock</th></tr></thead><tbody>
  ${rows.map((r) => { const p = r.product || {}; const m = r.supplier_cost != null ? p.price - r.supplier_cost - (r.supplier_shipping_cost || 0) : null;
    return `<tr class="click" onclick="location.hash='product/${p.id}'"><td><img class="thumb" src="${esc(p.images?.[0] || PLACEHOLDER)}"></td><td><b>${esc(p.title)}</b>${r.supplier_url ? `<br><a class="small" href="${esc(r.supplier_url)}" target="_blank" onclick="event.stopPropagation()"><u>supplier page ↗</u></a>` : ""}</td>
    <td>${esc(r.supplier_sku || "")}</td><td>${r.supplier_cost != null ? money(r.supplier_cost) : "—"}</td><td>${money(p.price)}</td><td>${m != null ? money(m) : "—"}</td><td>${r.supplier_stock ?? "—"}</td><td>${p.stock}</td></tr>`; }).join("")
    || `<tr><td colspan="8" class="muted" style="padding:30px;text-align:center">No products linked to this supplier yet. Choose this supplier on a product, or import a feed with this supplier selected.</td></tr>`}</tbody></table></div>`;
};

/* ================= IMPORT (CSV / XML / feed URL) ================= */
function parseCSV(text) {
  const rows = []; let row = [], cur = "", q = false;
  const d = (text.split("\n")[0].match(/;/g) || []).length > (text.split("\n")[0].match(/,/g) || []).length ? ";" : (text.split("\n")[0].includes("\t") ? "\t" : ",");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === d) { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cur); rows.push(row); row = []; cur = ""; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const clean = rows.filter((r) => r.some((c) => c.trim()));
  const head = clean.shift() || [];
  return { head: head.map((h) => h.trim()), rows: clean.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? "").trim()]))) };
}
function parseXML(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("This XML file could not be read");
  const counts = {};
  doc.querySelectorAll("*").forEach((el) => { if (el.children.length) counts[el.tagName] = (counts[el.tagName] || 0) + 1; });
  const tag = Object.entries(counts).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])[0]?.[0];
  const items = [...doc.getElementsByTagName(tag)];
  const head = new Set();
  const rows = items.map((it) => { const o = {}; [...it.children].forEach((c) => { const k = c.tagName; head.add(k); o[k] = o[k] ? o[k] + "|" + c.textContent.trim() : c.textContent.trim(); }); return o; });
  return { head: [...head], rows };
}
const TARGETS = [
  ["title", "Title *", ["title", "name", "product_name", "productname", "product title"]],
  ["description", "Description", ["description", "desc", "body", "body_html", "details"]],
  ["brand", "Brand", ["brand", "brand_name", "manufacturer", "vendor"]],
  ["category", "Category", ["category", "product_type", "type", "category_name"]],
  ["gender", "Gender (men/women/kids/unisex)", ["gender", "sex", "department"]],
  ["price", "Selling price", ["price", "selling_price", "sale_price", "retail_price", "rrp_price"]],
  ["compare_at_price", "Original / reference price", ["compare_at_price", "original_price", "rrp", "msrp", "list_price", "was_price"]],
  ["cost", "Supplier cost price", ["cost", "cost_price", "wholesale_price", "supplier_price", "buy_price", "sell_price"]],
  ["sku", "Your SKU (used to match updates)", ["sku", "product_code", "code", "id", "item_id", "variant_sku"]],
  ["supplier_sku", "Supplier SKU", ["supplier_sku", "vendor_sku", "mpn", "supplier_code"]],
  ["supplier_url", "Supplier product URL", ["supplier_url", "url", "link", "product_url"]],
  ["sizes", "Sizes (8|9|10)", ["sizes", "size", "size_list"]],
  ["colors", "Colours (Black|White)", ["colors", "colours", "color", "colour"]],
  ["stock", "Stock (per size)", ["stock", "quantity", "qty", "inventory", "stock_qty"]],
  ["size_stock", "Size stock (8:3|9:5)", ["size_stock", "stock_by_size"]],
  ["images", "Images (URLs separated by | or ,)", ["images", "image", "image_url", "image_link", "image_src", "picture", "photo", "main_image"]],
  ["image2", "Extra image", ["image2", "image_2", "additional_image_link", "image_url_2"]],
  ["tags", "Tags", ["tags", "keywords"]],
];
VIEWS.import = async (v) => {
  let data = null;
  v.innerHTML = `<h1>Import products</h1>
  <div class="alert info">Import only from <b>authorised supplier feeds or catalogues you have permission to use</b>. Do not copy product listings, photos or descriptions from other retailers' websites.</div>
  <div class="panel"><h3>1. Choose your file or feed</h3>
    <div class="bar"><input type="file" id="file" accept=".csv,.txt,.tsv,.xml"><span class="muted small">or</span><input class="in" id="url" placeholder="Feed URL (CSV or XML)" style="min-width:320px"><button class="btn sm outline" id="fetch">Load URL</button></div>
    <details><summary class="small" style="cursor:pointer"><u>Download a CSV template</u></summary><p class="small" style="margin-top:8px">Columns: title, description, brand, category, gender, price, compare_at_price, cost, sku, supplier_sku, supplier_url, sizes, colors, stock, images, tags</p><button class="btn sm outline" id="tpl" style="margin-top:6px">Download template.csv</button></details>
    <p class="small muted" style="margin-top:8px">Feed URLs only load if the supplier allows browser access (CORS). If loading fails, download the feed and upload the file instead.</p></div>
  <div id="step2"></div>`;
  $("#tpl").onclick = () => downloadCsv("solestreet-import-template.csv", [TARGETS.filter((t) => !["image2", "size_stock"].includes(t[0])).map((t) => t[0] === "cost" ? "cost" : t[0])]);
  const ingest = (text, name = "") => {
    data = /^\s*</.test(text) || name.endsWith(".xml") ? parseXML(text) : parseCSV(text);
    if (!data.rows.length) throw new Error("No rows found in this file");
    mapping();
  };
  $("#file").onchange = (e) => guard(async () => { const f = e.target.files[0]; ingest(await f.text(), f.name.toLowerCase()); });
  $("#fetch").onclick = () => guard(async () => { const r = await fetch($("#url").value.trim()); if (!r.ok) throw new Error("Could not load the feed (" + r.status + ")"); ingest(await r.text(), $("#url").value); });

  function mapping() {
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
    const guess = (syn) => data.head.find((h) => syn.some((x) => norm(x) === norm(h))) || "";
    $("#step2").innerHTML = `<div class="panel"><h3>2. Match the columns (${data.rows.length} rows found)</h3><div class="g3">
      ${TARGETS.map(([k, l, syn]) => `<label class="f"><span>${l}</span><select class="in" data-map="${k}"><option value="">— not in file —</option>${data.head.map((h) => `<option ${h === guess(syn) ? "selected" : ""}>${esc(h)}</option>`).join("")}</select></label>`).join("")}</div></div>
    <div class="panel"><h3>3. Options</h3><div class="g3">
      <label class="f"><span>Import mode</span><select class="in" id="mode"><option value="upsert">Create new + update existing (match by SKU)</option><option value="create">Create new only (skip existing SKUs)</option><option value="update">Update price &amp; stock only (match by SKU)</option></select></label>
      <label class="f"><span>Supplier</span><select class="in" id="isup"><option value="">—</option>${suppliers.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join("")}</select></label>
      <label class="f"><span>Default brand (if not in file)</span><select class="in" id="ibrand"><option value="">—</option>${brands.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join("")}</select></label>
      <label class="f"><span>Selling price rule</span><select class="in" id="prule"><option value="col">Use the selling price column</option><option value="markup">Supplier cost + markup %</option></select></label>
      <label class="f"><span>Markup % (if using cost + markup)</span><input class="in" id="markup" type="number" value="60"></label>
      <label class="f"><span>Round prices to</span><select class="in" id="round"><option value="">Exact</option><option value=".99">.99</option><option value=".00">.00</option></select></label>
    </div>
      <label class="check"><input type="checkbox" id="mkbrand" checked> Create brands and categories that don't exist yet</label>
      <label class="check"><input type="checkbox" id="ipub"> Publish imported products immediately (otherwise they stay as drafts for you to review)</label>
      <button class="btn" id="go" style="margin-top:12px">Start import</button><div id="res" style="margin-top:14px"></div></div>
    <div class="panel"><h3>Preview</h3><div class="tw"><table class="t"><thead><tr>${data.head.slice(0, 8).map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${data.rows.slice(0, 5).map((r) => `<tr>${data.head.slice(0, 8).map((h) => `<td class="small">${esc(String(r[h]).slice(0, 80))}</td>`).join("")}</tr>`).join("")}</tbody></table></div></div>`;
    $("#go").onclick = (e) => guard(() => runImport(), e.target);
  }

  async function runImport() {
    const map = Object.fromEntries($$("[data-map]").map((s) => [s.dataset.map, s.value]));
    if (!map.title && $("#mode").value !== "update") throw new Error("Please match the Title column");
    if ($("#mode").value === "update" && !map.sku) throw new Error("Updating needs the SKU column");
    const get = (r, k) => (map[k] ? String(r[map[k]] ?? "").trim() : "");
    const money2 = (x) => { const n = parseFloat(String(x).replace(/[^0-9.,-]/g, "").replace(/,(?=\d{3}\b)/g, "").replace(",", ".")); return isNaN(n) ? null : n; };
    const round = (n) => { const r = $("#round").value; if (n == null) return n; if (r === ".99") return Math.max(Math.ceil(n) - 0.01, 0.99); if (r === ".00") return Math.round(n); return Math.round(n * 100) / 100; };
    const res = { created: 0, updated: 0, skipped: 0, errors: [] };
    const out = $("#res");
    const brandId = async (name) => {
      if (!name) return $("#ibrand").value || null;
      let b = brands.find((x) => x.name.toLowerCase() === name.toLowerCase()); if (b) return b.id;
      if (!$("#mkbrand").checked) return $("#ibrand").value || null;
      b = await must(sb.from("brands").insert({ name, slug: slugify(name), sort: 99 }).select().single()); brands.push(b); return b.id;
    };
    const catId = async (name) => {
      if (!name) return null; const leaf = name.split(/>|\//).pop().trim();
      let c = cats.find((x) => x.name.toLowerCase() === leaf.toLowerCase()); if (c) return c.id;
      if (!$("#mkbrand").checked) return null;
      c = await must(sb.from("categories").insert({ name: leaf, slug: slugify(leaf), sort: 99 }).select().single()); cats.push(c); return c.id;
    };
    for (let i = 0; i < data.rows.length; i++) {
      const r = data.rows[i];
      out.innerHTML = `<div class="alert info">Importing ${i + 1} / ${data.rows.length}…</div>`;
      try {
        const sku = get(r, "sku") || null;
        const cost = money2(get(r, "cost"));
        let price = $("#prule").value === "markup" && cost != null ? cost * (1 + Number($("#markup").value || 0) / 100) : money2(get(r, "price"));
        price = round(price);
        const sizes = arr(get(r, "sizes")), colors = arr(get(r, "colors"));
        const sizeStock = Object.fromEntries(arr(get(r, "size_stock")).map((x) => x.split(":").map((y) => y.trim())));
        const stock = get(r, "stock") === "" ? null : Math.max(0, parseInt(get(r, "stock")) || 0);
        const existing = sku ? (await must(sb.from("products").select("id,price").eq("sku", sku))).at(0) : null;
        const mode = $("#mode").value;
        let pid;
        if (mode === "update") {
          if (!existing) { res.skipped++; continue; }
          pid = existing.id;
          const up = {}; if (price != null) up.price = price; const cap = money2(get(r, "compare_at_price")); if (cap != null) up.compare_at_price = cap;
          if (Object.keys(up).length) await must(sb.from("products").update(up).eq("id", pid));
          res.updated++;
        } else {
          if (existing && mode === "create") { res.skipped++; continue; }
          const title = get(r, "title"); if (!title) { res.skipped++; continue; }
          if (price == null) throw new Error("no price");
          const imgs = [...arr(get(r, "images").replace(/,(?=\s*https?:)/g, "|")), ...arr(get(r, "image2"))].filter((u) => /^https?:\/\//.test(u));
          const g = get(r, "gender").toLowerCase(); const gender = /kid|child|junior|boy|girl/.test(g) ? "kids" : /wom|lad|female/.test(g) ? "women" : /men|male/.test(g) ? "men" : "unisex";
          const row = { title, description: get(r, "description").replace(/<[^>]+>/g, " ").replace(/\s+\n/g, "\n").trim() || null, price,
            compare_at_price: money2(get(r, "compare_at_price")), brand_id: await brandId(get(r, "brand")), category_id: await catId(get(r, "category")),
            gender, sizes, colors, sku, tags: arr(get(r, "tags")).map((t) => t.toLowerCase()) };
          if (imgs.length || !existing) row.images = imgs;
          if (existing) { pid = existing.id; await must(sb.from("products").update(row).eq("id", pid)); res.updated++; }
          else {
            row.slug = slugify(title) + "-" + Math.random().toString(36).slice(2, 6); row.is_published = $("#ipub").checked;
            pid = (await must(sb.from("products").insert(row).select("id").single())).id; res.created++;
          }
        }
        // variants & stock
        if (stock != null || Object.keys(sizeStock).length || mode !== "update") {
          const ss = sizes.length ? sizes : (Object.keys(sizeStock).length ? Object.keys(sizeStock) : [""]);
          const vr = (colors.length ? colors : [""]).flatMap((c) => ss.map((s) => ({ product_id: pid, color: c, size: s, stock: sizeStock[s] != null ? Math.max(0, parseInt(sizeStock[s]) || 0) : (stock ?? 0) })));
          if (mode === "update" && !sizes.length && !Object.keys(sizeStock).length) {
            if (stock != null) await must(sb.from("product_variants").update({ stock }).eq("product_id", pid));
          } else await must(sb.from("product_variants").upsert(vr, { onConflict: "product_id,color,size" }));
        }
        const ps = { product_id: pid, updated_at: new Date().toISOString() };
        if ($("#isup").value) ps.supplier_id = $("#isup").value;
        if (cost != null) ps.supplier_cost = cost;
        if (get(r, "supplier_sku")) ps.supplier_sku = get(r, "supplier_sku");
        if (get(r, "supplier_url")) ps.supplier_url = get(r, "supplier_url");
        if (stock != null) ps.supplier_stock = stock;
        if (Object.keys(ps).length > 2) await must(sb.from("product_supplier").upsert(ps));
      } catch (e) { res.errors.push(`Row ${i + 2}: ${errMsg(e)}`); }
    }
    out.innerHTML = `<div class="alert ok">Done: ${res.created} created, ${res.updated} updated, ${res.skipped} skipped.${res.created && !$("#ipub").checked ? ` New products are <b>unpublished</b> - review them in <a href="#products"><u>Products</u></a>.` : ""}</div>${res.errors.length ? `<div class="alert err">${res.errors.slice(0, 30).map(esc).join("<br>")}</div>` : ""}`;
  }
};

/* ================= SETTINGS ================= */
VIEWS.settings = async (v) => {
  await loadRefs();
  const fld = (n, l, t = "text", extra = "") => `<label class="f"><span>${l}</span><input class="in" name="${n}" type="${t}" ${t === "number" ? 'step="0.01"' : ""} value="${esc(S[n] ?? "")}" ${extra}></label>`;
  const area = (n, l) => `<label class="f"><span>${l}</span><textarea class="in" name="${n}" style="min-height:120px">${esc(S[n] ?? "")}</textarea></label>`;
  const secrets = await must(sb.rpc("admin_secret_status"));
  const resend = secrets.find((s) => s.key === "resend_api_key");
  v.innerHTML = `<h1>Store settings</h1><form id="sf">
  <div class="g2"><div>
    <div class="panel"><h3>Store</h3>${fld("store_name", "Store name")}${fld("tagline", "Tagline")}${fld("announcement", "Announcement bar text")}
      <label class="f"><span>Logo</span><input class="in" name="logo_url" value="${esc(S.logo_url || "")}" placeholder="leave empty to use the text logo"><input type="file" id="logo" accept="image/*" style="margin-top:6px"></label>
      ${fld("site_url", "Store web address (used in payment &amp; email links)")}${fld("support_email", "Customer support email", "email")}${fld("support_phone", "Support phone")}</div>
    <div class="panel"><h3>Currency</h3><div class="row2">${fld("currency", "Currency code (e.g. USD, GBP, EUR)")}${fld("currency_symbol", "Symbol")}</div>
      <p class="small muted">Card payments are charged in this currency. Change it before taking orders.</p></div>
    <div class="panel"><h3>Shipping</h3><div class="row2">${fld("shipping_flat", "Standard shipping charge", "number")}${fld("free_shipping_threshold", "Free shipping over (0 = never)", "number")}</div>${fld("low_stock_threshold", "Low stock warning at", "number")}</div>
    <div class="panel"><h3>Tax</h3><div class="row2">${fld("tax_rate", "Tax rate %", "number")}${fld("tax_label", "Tax name (e.g. VAT, Sales tax)")}</div>
      <label class="check"><input type="checkbox" name="tax_inclusive" ${S.tax_inclusive ? "checked" : ""}> Prices already include tax</label></div>
  </div><div>
    <div class="panel"><h3>Email (order confirmations)</h3>
      <p class="small" style="margin-bottom:10px">Uses <a href="https://resend.com" target="_blank"><u>Resend</u></a> (free up to 3,000 emails/month). Verify your sending domain in Resend first.</p>
      ${fld("email_from", "From address, e.g. SoleStreet &lt;orders@yourdomain.com&gt;")}${fld("admin_notify_email", "Send new-order alerts to", "email")}
      <label class="f"><span>Resend API key ${resend?.is_set ? `<span class="status-pill st-paid">saved ${esc(resend.hint)}</span>` : `<span class="status-pill st-pending">not set</span>`}</span><input class="in" id="resend" type="password" autocomplete="off" placeholder="re_… (leave empty to keep)"></label></div>
    <div class="panel"><h3>Policies &amp; pages</h3>${area("about_text", "About us")}${area("shipping_policy", "Shipping policy")}${area("returns_policy", "Returns &amp; refunds policy")}${area("privacy_policy", "Privacy policy")}${area("terms_text", "Terms &amp; conditions")}</div>
  </div></div><button class="btn">Save settings</button></form>
  <div class="panel" style="margin-top:24px;max-width:560px"><h3>Admin account</h3><p class="small" style="margin-bottom:10px">Signed in as <b>${esc(me.email)}</b></p>
    <form id="aw"><label class="f"><span>New password</span><input class="in" name="pw" type="password" minlength="10" required autocomplete="new-password"></label><button class="btn sm">Change password</button></form>
    <form id="ae" style="margin-top:14px"><label class="f"><span>Change login email</span><input class="in" name="em" type="email" required></label><button class="btn sm outline">Change email</button></form></div>`;
  $("#logo").onchange = (e) => guard(async () => { $("[name=logo_url]").value = await upload(e.target.files[0], "brand"); toast("Logo uploaded - remember to save"); });
  $("#sf").onsubmit = (e) => { e.preventDefault(); const f = e.target; guard(async () => {
    const o = {};
    ["store_name", "tagline", "announcement", "logo_url", "site_url", "support_email", "support_phone", "currency", "currency_symbol", "tax_label", "email_from", "admin_notify_email", "about_text", "shipping_policy", "returns_policy", "privacy_policy", "terms_text"]
      .forEach((n) => o[n] = f[n].value.trim() || null);
    ["shipping_flat", "free_shipping_threshold", "tax_rate"].forEach((n) => o[n] = Number(f[n].value) || 0);
    o.low_stock_threshold = parseInt(f.low_stock_threshold.value) || 0;
    o.tax_inclusive = f.tax_inclusive.checked;
    o.currency = (o.currency || "USD").toUpperCase(); o.currency_symbol = o.currency_symbol || "$"; o.store_name = o.store_name || "SoleStreet";
    o.site_url = (o.site_url || location.origin).replace(/\/+$/, ""); o.tax_label = o.tax_label || "Tax";
    o.updated_at = new Date().toISOString();
    await must(sb.from("settings").update(o).eq("id", 1));
    if ($("#resend").value.trim()) await must(sb.rpc("admin_set_secret", { p_key: "resend_api_key", p_value: $("#resend").value.trim() }));
    toast("Settings saved"); route();
  }, f.querySelector("button")); };
  $("#aw").onsubmit = (e) => { e.preventDefault(); guard(async () => { const { error } = await sb.auth.updateUser({ password: e.target.pw.value }); if (error) throw error; e.target.reset(); toast("Password changed"); }); };
  $("#ae").onsubmit = (e) => { e.preventDefault(); guard(async () => { const { error } = await sb.auth.updateUser({ email: e.target.em.value.trim() }); if (error) throw error; toast("Check both inboxes to confirm the change"); }); };
};

VIEWS.payments = async (v) => {
  await loadRefs();
  const sec = Object.fromEntries((await must(sb.rpc("admin_secret_status"))).map((s) => [s.key, s]));
  const st = (k) => sec[k]?.is_set ? `<span class="status-pill st-paid">saved ${esc(sec[k].hint)}</span>` : `<span class="status-pill st-pending">not set</span>`;
  const wh = `${SUPABASE_URL}/functions/v1/stripe-webhook`;
  const liveReady = sec.stripe_secret_live?.is_set && sec.stripe_webhook_live?.is_set && S.stripe_publishable_key_live;
  const testReady = sec.stripe_secret_test?.is_set && sec.stripe_webhook_test?.is_set;
  v.innerHTML = `<h1>Payments</h1>
  <div class="panel"><h3>Payment methods</h3><form id="pm">
    <label class="check"><input type="checkbox" name="card_enabled" ${S.card_enabled ? "checked" : ""}> <b>Card payments (Stripe Checkout)</b></label>
    <label class="check"><input type="checkbox" name="cod_enabled" ${S.cod_enabled ? "checked" : ""}> <b>Cash on Delivery</b> - only enable for countries where your supplier/courier can collect cash</label>
    <div class="row2" style="margin-top:10px"><label class="f"><span>Gateway</span><select class="in" name="payment_provider"><option value="stripe">Stripe</option></select></label>
    <label class="f"><span>Mode</span><select class="in" name="payment_mode"><option value="test" ${S.payment_mode === "test" ? "selected" : ""}>Test (no real money)</option><option value="live" ${S.payment_mode === "live" ? "selected" : ""} ${liveReady ? "" : "disabled"}>Live ${liveReady ? "" : "(add live keys first)"}</option></select></label></div>
    <div class="row2"><label class="f"><span>Card fee % (for profit estimates)</span><input class="in" name="payment_fee_percent" type="number" step="0.01" value="${esc(S.payment_fee_percent)}"></label>
    <label class="f"><span>Card fee fixed amount</span><input class="in" name="payment_fee_fixed" type="number" step="0.01" value="${esc(S.payment_fee_fixed)}"></label></div>
    <button class="btn">Save payment methods</button></form>
    <p class="small muted" style="margin-top:10px">Current status: card payments ${S.card_enabled ? `<b>ON</b> in <b>${S.payment_mode.toUpperCase()}</b> mode` : "<b>OFF</b>"}${S.card_enabled && !(S.payment_mode === "live" ? liveReady : testReady) ? ` - <span style="color:var(--accent)">keys missing, card checkout will fail until they are added</span>` : ""}.</p></div>
<div class="panel" id="pp"><h3>PayPal + Debit / Credit cards (money goes to your PayPal)</h3><form id="ppf">
<label class="check"><input type="checkbox" name="paypal_enabled" ${S.paypal_enabled ? "checked" : ""}> <b>Accept PayPal and Debit / Credit cards through PayPal</b> - customers can pay with a PayPal account or with any card (no PayPal account needed)</label>
<div class="row2" style="margin-top:10px"><label class="f"><span>PayPal mode</span><select class="in" name="paypal_mode"><option value="test" ${S.paypal_mode !== "live" ? "selected" : ""}>Sandbox / test (no real money)</option><option value="live" ${S.paypal_mode === "live" ? "selected" : ""}>Live (real payments)</option></select></label><div></div></div>
<div class="g2">${["test", "live"].map((m) => `<div><h4 style="margin:6px 0">${m === "live" ? "Live" : "Sandbox"} app keys</h4>
<label class="f"><span>Client ID</span><input class="in" name="cid_${m}" value="${esc(S["paypal_client_id_" + m] || "")}" autocomplete="off"></label>
<label class="f"><span>Secret ${st("paypal_secret_" + m)}</span><input class="in" name="sec_${m}" type="password" autocomplete="off" placeholder="leave empty to keep"></label></div>`).join("")}</div>
<button class="btn">Save PayPal settings</button></form>
<p class="small muted" style="margin-top:10px">Current status: PayPal ${S.paypal_enabled ? `<b>ON</b> in <b>${S.paypal_mode === "live" ? "LIVE" : "SANDBOX"}</b> mode` : "<b>OFF</b>"}.</p>
<ol style="padding-left:18px;font-size:14px;line-height:1.9;margin-top:8px">
<li>Log in at <a href="https://developer.paypal.com/dashboard/applications" target="_blank"><u>developer.paypal.com</u></a> with your PayPal <b>Business</b> account (the account that should receive the money).</li>
<li>Apps &amp; Credentials → <b>Sandbox</b> → Create App → copy the Client ID and Secret into the Sandbox boxes, turn PayPal on in Sandbox mode and place a test order with a sandbox buyer account.</li>
<li>Switch the toggle to <b>Live</b> → Create App → copy the live Client ID and Secret into the Live boxes → set PayPal mode to Live.</li>
<li>Deploy the Edge Function <code>paypal-order</code> (see SETUP.md) with "Verify JWT" OFF.</li></ol></div>
  <div class="g2">
  ${["test", "live"].map((m) => `<div class="panel"><h3>Stripe ${m} keys</h3><form data-keys="${m}">
    <label class="f"><span>Publishable key (pk_${m}_…)</span><input class="in" name="pk" value="${esc(S["stripe_publishable_key_" + m] || "")}" autocomplete="off"></label>
    <label class="f"><span>Secret key (sk_${m}_…) ${st("stripe_secret_" + m)}</span><input class="in" name="sk" type="password" autocomplete="off" placeholder="leave empty to keep"></label>
    <label class="f"><span>Webhook signing secret (whsec_…) ${st("stripe_webhook_" + m)}</span><input class="in" name="wh" type="password" autocomplete="off" placeholder="leave empty to keep"></label>
    <button class="btn sm">Save ${m} keys</button></form></div>`).join("")}</div>
  <div class="panel"><h3>How to connect Stripe</h3><ol style="padding-left:18px;font-size:14px;line-height:1.9">
    <li>Create or open your Stripe account at <a href="https://dashboard.stripe.com" target="_blank"><u>dashboard.stripe.com</u></a> (Stripe must support the country where your business and bank account are registered).</li>
    <li>Developers → API keys: copy the publishable and secret keys into the boxes above (start with <b>test</b> keys).</li>
    <li>Developers → Webhooks → Add endpoint: <code style="background:#f2f2f2;padding:2px 6px;word-break:break-all">${esc(wh)}</code> <button class="btn sm outline" id="cpwh" type="button">Copy</button></li>
    <li>Select events: <code>checkout.session.completed</code>, <code>checkout.session.async_payment_succeeded</code>, <code>checkout.session.async_payment_failed</code>, <code>checkout.session.expired</code>, <code>charge.refunded</code>.</li>
    <li>Copy the endpoint's signing secret (whsec_…) into the webhook box above.</li>
    <li>Tick "Card payments", keep mode on Test, place a test order with card <code>4242 4242 4242 4242</code>, and check it shows as Paid in Orders.</li>
    <li>When Stripe activates your account, repeat steps 2-5 in live mode, enter the live keys, then switch Mode to Live.</li></ol>
    <p class="small muted">Secret keys are stored in a locked database table that the website and the API cannot read; only the payment server functions use them. Card numbers never touch this store - customers pay on Stripe's secure page.</p></div>`;
  $("#cpwh").onclick = () => { navigator.clipboard.writeText(wh); toast("Webhook URL copied"); };
$("#ppf").onsubmit = (e) => { e.preventDefault(); const f = e.target; guard(async () => {
const up = { paypal_mode: f.paypal_mode.value === "live" ? "live" : "test", paypal_client_id_test: f.cid_test.value.trim() || null, paypal_client_id_live: f.cid_live.value.trim() || null };
for (const m of ["test", "live"]) { const sv = f["sec_" + m].value.trim(); if (sv) await must(sb.rpc("admin_set_secret", { p_key: "paypal_secret_" + m, p_value: sv })); }
const sec2 = Object.fromEntries((await must(sb.rpc("admin_secret_status"))).map((x) => [x.key, x]));
const md = up.paypal_mode;
up.paypal_enabled = f.paypal_enabled.checked;
if (up.paypal_enabled && (!up["paypal_client_id_" + md] || !sec2["paypal_secret_" + md]?.is_set)) throw new Error(`Add the PayPal ${md === "live" ? "Live" : "Sandbox"} Client ID and Secret before turning PayPal on in that mode`);
await must(sb.from("settings").update(up).eq("id", 1));
toast("PayPal settings saved"); route();
}, f.querySelector("button")); };
  $("#pm").onsubmit = (e) => { e.preventDefault(); const f = e.target; guard(async () => {
    if (f.payment_mode.value === "live" && !liveReady) throw new Error("Add all live keys before switching to live mode");
    await must(sb.from("settings").update({ card_enabled: f.card_enabled.checked, cod_enabled: f.cod_enabled.checked, payment_provider: f.payment_provider.value,
      payment_mode: f.payment_mode.value, payment_fee_percent: Number(f.payment_fee_percent.value) || 0, payment_fee_fixed: Number(f.payment_fee_fixed.value) || 0 }).eq("id", 1));
    toast("Saved"); route();
  }, f.querySelector("button")); };
  $$("[data-keys]").forEach((f) => f.onsubmit = (e) => { e.preventDefault(); const m = f.dataset.keys; guard(async () => {
    const pk = f.pk.value.trim(), sk = f.sk.value.trim(), wh2 = f.wh.value.trim();
    if (pk && !pk.startsWith(`pk_${m}_`)) throw new Error(`Publishable key should start with pk_${m}_`);
    if (sk && !(sk.startsWith(`sk_${m}_`) || sk.startsWith(`rk_${m}_`))) throw new Error(`Secret key should start with sk_${m}_`);
    if (wh2 && !wh2.startsWith("whsec_")) throw new Error("Webhook secret should start with whsec_");
    await must(sb.from("settings").update({ ["stripe_publishable_key_" + m]: pk || null }).eq("id", 1));
    if (sk) await must(sb.rpc("admin_set_secret", { p_key: "stripe_secret_" + m, p_value: sk }));
    if (wh2) await must(sb.rpc("admin_set_secret", { p_key: "stripe_webhook_" + m, p_value: wh2 }));
    toast(`${m} keys saved`); route();
  }, f.querySelector("button")); });
};

boot();

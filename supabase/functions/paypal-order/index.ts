// SoleStreet - PayPal checkout: PayPal account + Debit/Credit card (through PayPal).
// The money goes straight to the PayPal Business account whose REST app keys are saved in Admin -> Payments.
// Deploy as Edge Function "paypal-order" with "Verify JWT" turned OFF
// (the order's secret access token is checked here instead).
// Orders are marked Paid ONLY after PayPal confirms the capture on the server, with the amount checked against the order.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

async function secret(key: string): Promise<string | null> {
  const { data } = await db.from("secret_settings").select("value").eq("key", key).maybeSingle();
  return data?.value ?? null;
}

// ---------- order confirmation email (same template as stripe-webhook) ----------
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
async function sendConfirmation(orderId: string) {
  const resend = await secret("resend_api_key");
  const { data: s } = await db.from("settings").select("*").eq("id", 1).single();
  if (!resend || !s?.email_from) return;
  const claimed = await db.rpc("mark_confirmation_sent", { p_order_id: orderId });
  if (!claimed.data) return; // already sent
  const { data: o } = await db.from("orders").select("*").eq("id", orderId).single();
  const { data: items } = await db.from("order_items").select("*").eq("order_id", orderId);
  const money = (n: number) => `${s.currency_symbol}${Number(n).toFixed(2)}`;
  const rows = (items || []).map((i) => `<tr><td style="padding:8px 0">${esc(i.title)}<br><small style="color:#666">${esc([i.color, i.size && "Size " + i.size].filter(Boolean).join(" · "))} × ${i.quantity}</small></td><td align="right">${money(i.line_total)}</td></tr>`).join("");
  const link = `${String(s.site_url).replace(/\/+$/, "")}/order.html?id=${o.id}&t=${o.access_token}`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#111">
<h2 style="text-transform:uppercase">${esc(s.store_name)}</h2>
<p>Hi ${esc(o.full_name)},</p><p>Thank you for your order <b>${esc(o.order_number)}</b>. Your payment has been received.</p>
<table width="100%" style="border-collapse:collapse;border-top:1px solid #eee">${rows}
<tr><td style="padding-top:8px">Subtotal</td><td align="right">${money(o.subtotal)}</td></tr>
${Number(o.discount) > 0 ? `<tr><td>Discount</td><td align="right">-${money(o.discount)}</td></tr>` : ""}
<tr><td>Shipping</td><td align="right">${Number(o.shipping_fee) ? money(o.shipping_fee) : "Free"}</td></tr>
${Number(o.tax) > 0 && !o.tax_inclusive ? `<tr><td>${esc(s.tax_label)}</td><td align="right">${money(o.tax)}</td></tr>` : ""}
<tr><td><b>Total</b></td><td align="right"><b>${money(o.total)}</b></td></tr></table>
<p><b>Delivery to:</b><br>${esc(o.full_name)}<br>${esc(o.address_line1)}${o.address_line2 ? "<br>" + esc(o.address_line2) : ""}<br>${esc(o.city)} ${esc(o.postal_code)}<br>${esc(o.country)}</p>
<p><a href="${link}" style="background:#111;color:#fff;padding:12px 20px;text-decoration:none;display:inline-block">Track your order</a></p>
<p style="color:#666;font-size:12px">${esc(s.support_email ? "Questions? Reply to this email or contact " + s.support_email : "")}</p></div>`;
  const send = (rcpt: string[], subject: string, body: string) => fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resend}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: s.email_from, to: rcpt, subject, html: body, reply_to: s.support_email || undefined }),
  });
  await send([o.email], `Order confirmation ${o.order_number}`, html);
  if (s.admin_notify_email) await send([s.admin_notify_email], `New PayPal order ${o.order_number} - ${money(o.total)}`, html);
}

async function ppToken(base: string, clientId: string, sk: string): Promise<string> {
  const r = await fetch(`${base}/v1/oauth2/token`, {
    method: "POST",
    headers: { Authorization: "Basic " + btoa(`${clientId}:${sk}`), "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials",
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("PayPal login failed - check the PayPal Client ID and Secret in Admin -> Payments");
  return j.access_token;
}
const ppError = (j: any, fallback: string) => j?.details?.[0]?.description || j?.message || fallback;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const { action, order_id, access_token, paypal_order_id } = await req.json();
    if (!order_id || !access_token) return json({ error: "Missing order" }, 400);

    const { data: order } = await db.from("orders").select("*").eq("id", order_id).maybeSingle();
    if (!order || order.access_token !== access_token) return json({ error: "Order not found" }, 404);
    if (order.payment_method !== "paypal") return json({ error: "This order is not a PayPal order" }, 400);
    if (order.payment_status === "paid") return action === "capture" ? json({ status: "paid" }) : json({ error: "This order is already paid" }, 400);
    if (order.status === "cancelled") return json({ error: "This order was cancelled. Please place a new order." }, 400);

    const { data: s } = await db.from("settings").select("*").eq("id", 1).single();
    if (!s.paypal_enabled) return json({ error: "PayPal payments are not enabled" }, 400);
    const mode = s.paypal_mode === "live" ? "live" : "test";
    const clientId = s[`paypal_client_id_${mode}`];
    const sk = await secret(`paypal_secret_${mode}`);
    if (!clientId || !sk) return json({ error: `PayPal ${mode} keys are not configured yet` }, 503);
    const base = mode === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
    const H = { Authorization: `Bearer ${await ppToken(base, clientId, sk)}`, "Content-Type": "application/json" };
    const value = Number(order.total).toFixed(2);
    const currency = String(order.currency).toUpperCase();

    if (action === "create") {
      // Re-use an open PayPal order so a customer can never pay twice for one order.
      if (order.payment_session_id) {
        const ex = await fetch(`${base}/v2/checkout/orders/${order.payment_session_id}`, { headers: H });
        if (ex.ok) {
          const old = await ex.json();
          const amt = old.purchase_units?.[0]?.amount;
          if (old.status === "COMPLETED") return json({ error: "Payment for this order is already being processed" }, 400);
          if (["CREATED", "APPROVED", "PAYER_ACTION_REQUIRED", "SAVED"].includes(old.status) && amt?.value === value && amt?.currency_code === currency) return json({ id: old.id });
        }
      }
      const { data: items } = await db.from("order_items").select("title,quantity,size").eq("order_id", order.id);
      const desc = (items || []).map((i) => `${i.quantity} x ${i.title}${i.size ? " (size " + i.size + ")" : ""}`).join(", ");
      const r = await fetch(`${base}/v2/checkout/orders`, {
        method: "POST",
        headers: { ...H, "PayPal-Request-Id": crypto.randomUUID(), Prefer: "return=representation" },
        body: JSON.stringify({
          intent: "CAPTURE",
          purchase_units: [{
            reference_id: order.order_number,
            custom_id: order.id,
            invoice_id: `${order.order_number}-${String(order.id).slice(0, 8)}`,
            description: (desc || `${s.store_name} order ${order.order_number}`).slice(0, 127),
            amount: { currency_code: currency, value },
          }],
          application_context: { brand_name: String(s.store_name || "SoleStreet").slice(0, 127), shipping_preference: "NO_SHIPPING", user_action: "PAY_NOW" },
        }),
      });
      const po = await r.json().catch(() => ({}));
      if (!r.ok || !po.id) return json({ error: ppError(po, "PayPal could not start the payment") }, 502);
      await db.rpc("payment_attach_session", { p_order_id: order.id, p_session_id: po.id });
      return json({ id: po.id });
    }

    if (action === "capture") {
      if (!paypal_order_id || paypal_order_id !== order.payment_session_id) return json({ error: "This payment does not match your order. Please try again." }, 400);
      const r = await fetch(`${base}/v2/checkout/orders/${paypal_order_id}/capture`, {
        method: "POST",
        headers: { ...H, "PayPal-Request-Id": `capture-${paypal_order_id}`, Prefer: "return=representation" },
      });
      let po = await r.json().catch(() => ({}));
      if (!r.ok) {
        const issue = po?.details?.[0]?.issue;
        if (issue === "ORDER_ALREADY_CAPTURED") {
          const g = await fetch(`${base}/v2/checkout/orders/${paypal_order_id}`, { headers: H });
          po = await g.json().catch(() => ({}));
        } else {
          return json({ error: issue === "INSTRUMENT_DECLINED" ? "Your payment method was declined" : ppError(po, "Payment could not be completed"), code: issue }, 402);
        }
      }
      const cap = po.purchase_units?.[0]?.payments?.captures?.[0];
      if (!cap) return json({ error: "Payment could not be confirmed. Please contact us before trying again." }, 502);
      if (cap.status === "COMPLETED") {
        const f = cap.seller_receivable_breakdown?.paypal_fee;
        const fee = f && String(f.currency_code).toUpperCase() === String(cap.amount.currency_code).toUpperCase() ? Number(f.value) : null;
        const { data } = await db.rpc("payment_mark_paid", {
          p_order_id: order.id, p_session_id: paypal_order_id, p_intent_id: cap.id,
          p_amount_cents: Math.round(Number(cap.amount.value) * 100), p_currency: cap.amount.currency_code, p_fee: fee, p_livemode: mode === "live",
        });
        if (!data?.ok) return json({ error: `Payment received but it could not be matched to your order. Please contact us with order ${order.order_number}.` }, 409);
        if (!data.already) await sendConfirmation(order.id).catch((e) => console.error(e));
        return json({ status: "paid" });
      }
      if (cap.status === "PENDING") {
        await db.from("order_events").insert({ order_id: order.id, kind: "payment_pending", message: "PayPal payment is pending review by PayPal" });
        return json({ status: "pending" });
      }
      return json({ error: "Your payment method was declined", code: "INSTRUMENT_DECLINED" }, 402);
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: (e as Error).message || "Server error" }, 500);
  }
});

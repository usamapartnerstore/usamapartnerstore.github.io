// SoleStreet - Stripe webhook. Marks orders paid ONLY after Stripe's signed event is verified.
// Deploy as Edge Function "stripe-webhook" with "Verify JWT" turned OFF.
// In Stripe -> Developers -> Webhooks add endpoint:
//   https://<project-ref>.supabase.co/functions/v1/stripe-webhook
// Events: checkout.session.completed, checkout.session.async_payment_succeeded,
//         checkout.session.async_payment_failed, checkout.session.expired, charge.refunded
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

async function secret(key: string): Promise<string | null> {
  const { data } = await db.from("secret_settings").select("value").eq("key", key).maybeSingle();
  return data?.value ?? null;
}

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function verify(payload: string, header: string, whSecret: string): Promise<boolean> {
  const t = header.split(",").find((p) => p.startsWith("t="))?.slice(2);
  const sigs = header.split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  if (!t || !sigs.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false; // 5 minute tolerance
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(whSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return sigs.some((s) => timingSafeEqual(s, hex));
}

async function stripeGet(path: string, sk: string) {
  const r = await fetch(`https://api.stripe.com/v1/${path}`, { headers: { Authorization: `Bearer ${sk}` } });
  return r.ok ? await r.json() : null;
}

// ---------- order confirmation email (same template as send-order-email) ----------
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
  <p>Hi ${esc(o.full_name)},</p><p>Thank you for your order <b>${esc(o.order_number)}</b>. ${o.payment_method === "cod" ? "You will pay in cash when your order is delivered." : "Your payment has been received."}</p>
  <table width="100%" style="border-collapse:collapse;border-top:1px solid #eee">${rows}
  <tr><td style="padding-top:8px">Subtotal</td><td align="right">${money(o.subtotal)}</td></tr>
  ${Number(o.discount) > 0 ? `<tr><td>Discount</td><td align="right">-${money(o.discount)}</td></tr>` : ""}
  <tr><td>Shipping</td><td align="right">${Number(o.shipping_fee) ? money(o.shipping_fee) : "Free"}</td></tr>
  ${Number(o.tax) > 0 && !o.tax_inclusive ? `<tr><td>${esc(s.tax_label)}</td><td align="right">${money(o.tax)}</td></tr>` : ""}
  <tr><td><b>Total</b></td><td align="right"><b>${money(o.total)}</b></td></tr></table>
  <p><b>Delivery to:</b><br>${esc(o.full_name)}<br>${esc(o.address_line1)}${o.address_line2 ? "<br>" + esc(o.address_line2) : ""}<br>${esc(o.city)} ${esc(o.postal_code)}<br>${esc(o.country)}</p>
  <p><a href="${link}" style="background:#111;color:#fff;padding:12px 20px;text-decoration:none;display:inline-block">Track your order</a></p>
  <p style="color:#666;font-size:12px">${esc(s.support_email ? "Questions? Reply to this email or contact " + s.support_email : "")}</p></div>`;
  const to = [o.email];
  const send = (rcpt: string[], subject: string, body: string) => fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resend}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: s.email_from, to: rcpt, subject, html: body, reply_to: s.support_email || undefined }),
  });
  await send(to, `Order confirmation ${o.order_number}`, html);
  if (s.admin_notify_email) await send([s.admin_notify_email], `New order ${o.order_number} - ${money(o.total)}`, html);
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const payload = await req.text();
  const header = req.headers.get("stripe-signature") || "";

  const secrets = [await secret("stripe_webhook_test"), await secret("stripe_webhook_live")].filter(Boolean) as string[];
  let ok = false;
  for (const s of secrets) if (await verify(payload, header, s)) { ok = true; break; }
  if (!ok) return new Response("Invalid signature", { status: 400 });

  const event = JSON.parse(payload);
  const obj = event.data?.object || {};
  const sk = await secret(event.livemode ? "stripe_secret_live" : "stripe_secret_test");

  try {
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      const orderId = obj.metadata?.order_id || obj.client_reference_id;
      if (orderId && obj.payment_status === "paid") {
        let fee: number | null = null;
        if (sk && obj.payment_intent) {
          const pi = await stripeGet(`payment_intents/${obj.payment_intent}?expand[]=latest_charge.balance_transaction`, sk);
          const bt = pi?.latest_charge?.balance_transaction;
          // fee is reported in the account's settlement currency; store it only when it matches the order currency
          if (bt && typeof bt.fee === "number" && String(bt.currency).toLowerCase() === String(obj.currency).toLowerCase()) fee = bt.fee / 100;
        }
        const { data } = await db.rpc("payment_mark_paid", {
          p_order_id: orderId, p_session_id: obj.id, p_intent_id: obj.payment_intent,
          p_amount_cents: obj.amount_total, p_currency: obj.currency, p_fee: fee, p_livemode: !!event.livemode,
        });
        if (data?.ok && !data?.already) await sendConfirmation(orderId);
      }
    } else if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") {
      const orderId = obj.metadata?.order_id || obj.client_reference_id;
      if (orderId) await db.rpc("payment_mark_failed", {
        p_order_id: orderId, p_session_id: obj.id,
        p_reason: event.type === "checkout.session.expired" ? "Payment session expired - order cancelled" : "Payment failed",
      });
    } else if (event.type === "charge.refunded") {
      if (obj.payment_intent) await db.rpc("payment_mark_refunded", {
        p_intent_id: obj.payment_intent, p_full: obj.amount_refunded >= obj.amount,
      });
    }
  } catch (e) {
    console.error(e);
    return new Response("Handler error", { status: 500 }); // Stripe will retry
  }
  return new Response(JSON.stringify({ received: true }), { headers: { "Content-Type": "application/json" } });
});

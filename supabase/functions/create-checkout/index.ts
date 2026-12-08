// SoleStreet - create a Stripe Checkout Session for an order.
// Deploy as Edge Function "create-checkout" with "Verify JWT" turned OFF
// (the order's secret access token is checked here instead).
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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const { order_id, access_token } = await req.json();
    if (!order_id || !access_token) return json({ error: "Missing order" }, 400);

    const { data: order } = await db.from("orders").select("*").eq("id", order_id).maybeSingle();
    if (!order || order.access_token !== access_token) return json({ error: "Order not found" }, 404);
    if (order.payment_method !== "card") return json({ error: "This order is not a card order" }, 400);
    if (order.payment_status === "paid") return json({ error: "This order is already paid" }, 400);
    if (order.status === "cancelled") return json({ error: "This order was cancelled. Please place a new order." }, 400);

    const { data: s } = await db.from("settings").select("*").eq("id", 1).single();
    if (!s.card_enabled) return json({ error: "Card payments are not enabled" }, 400);
    const mode = s.payment_mode === "live" ? "live" : "test";
    const { data: secretRow } = await db.from("secret_settings").select("value").eq("key", `stripe_secret_${mode}`).maybeSingle();
    const { data: whRow } = await db.from("secret_settings").select("value").eq("key", `stripe_webhook_${mode}`).maybeSingle();
    const secret = secretRow?.value;
    if (!secret) return json({ error: `Stripe ${mode} secret key is not configured yet` }, 503);
    if (mode === "live" && !secret.startsWith("sk_live_") && !secret.startsWith("rk_live_"))
      return json({ error: "Live mode needs a live Stripe secret key" }, 503);
    if (!whRow?.value) return json({ error: `Stripe ${mode} webhook secret is not configured yet` }, 503);

    // Re-use an existing open session so a customer can never pay twice for one order.
    if (order.payment_session_id) {
      const ex = await fetch(`https://api.stripe.com/v1/checkout/sessions/${order.payment_session_id}`, {
        headers: { Authorization: `Bearer ${secret}` },
      });
      if (ex.ok) {
        const old = await ex.json();
        if (old.status === "open" && old.url) return json({ url: old.url });
        if (old.status === "complete") return json({ error: "Payment for this order is already being processed" }, 400);
      }
    }

    const site = String(s.site_url || "").replace(/\/+$/, "");
    const cents = Math.round(Number(order.total) * 100);
    const params = new URLSearchParams();
    params.set("mode", "payment");
    params.set("success_url", `${site}/order.html?id=${order.id}&t=${order.access_token}&paid=1`);
    params.set("cancel_url", `${site}/order.html?id=${order.id}&t=${order.access_token}&cancelled=1`);
    params.set("customer_email", order.email);
    params.set("client_reference_id", order.id);
    params.set("metadata[order_id]", order.id);
    params.set("metadata[order_number]", order.order_number);
    params.set("payment_intent_data[metadata][order_id]", order.id);
    params.set("payment_intent_data[metadata][order_number]", order.order_number);
    params.set("payment_intent_data[description]", `${s.store_name} order ${order.order_number}`);
    params.set("line_items[0][quantity]", "1");
    params.set("line_items[0][price_data][currency]", String(order.currency).toLowerCase());
    params.set("line_items[0][price_data][unit_amount]", String(cents));
    params.set("line_items[0][price_data][product_data][name]", `${s.store_name} order ${order.order_number}`);
    const { data: items } = await db.from("order_items").select("title,quantity,size,color").eq("order_id", order.id);
    const desc = (items || []).map((i) => `${i.quantity} x ${i.title}${i.size ? " (size " + i.size + ")" : ""}`).join(", ");
    if (desc) params.set("line_items[0][price_data][product_data][description]", desc.slice(0, 480));
    params.set("expires_at", String(Math.floor(Date.now() / 1000) + 60 * 60 * 2)); // 2 hours

    const r = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params,
    });
    const session = await r.json();
    if (!r.ok) return json({ error: session?.error?.message || "Stripe error" }, 502);

    await db.rpc("payment_attach_session", { p_order_id: order.id, p_session_id: session.id });
    return json({ url: session.url });
  } catch (e) {
    return json({ error: (e as Error).message || "Server error" }, 500);
  }
});

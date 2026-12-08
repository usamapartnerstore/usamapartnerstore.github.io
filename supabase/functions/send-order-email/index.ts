// SoleStreet - order emails via Resend (https://resend.com).
// Deploy as Edge Function "send-order-email" with "Verify JWT" turned OFF.
// type "confirmation": called by the checkout page for Cash-on-Delivery orders (needs order access token).
// type "status": called by the admin dashboard after a status change (needs a logged-in admin).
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
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const { order_id, access_token, type = "confirmation" } = await req.json();
    const { data: keyRow } = await db.from("secret_settings").select("value").eq("key", "resend_api_key").maybeSingle();
    const { data: s } = await db.from("settings").select("*").eq("id", 1).single();
    if (!keyRow?.value || !s?.email_from) return json({ sent: false, reason: "Email service is not configured" });

    const { data: o } = await db.from("orders").select("*").eq("id", order_id).maybeSingle();
    if (!o) return json({ error: "Order not found" }, 404);

    if (type === "status") {
      const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: u } = await db.auth.getUser(jwt);
      if (!u?.user) return json({ error: "Not logged in" }, 401);
      const { data: prof } = await db.from("profiles").select("role").eq("id", u.user.id).maybeSingle();
      if (prof?.role !== "admin") return json({ error: "Admins only" }, 403);
    } else {
      if (o.access_token !== access_token) return json({ error: "Order not found" }, 404);
      if (o.payment_method === "card") return json({ sent: false, reason: "Card orders are emailed after payment is confirmed" });
      const { data: claimed } = await db.rpc("mark_confirmation_sent", { p_order_id: o.id });
      if (!claimed) return json({ sent: false, reason: "Already sent" });
    }

    const { data: items } = await db.from("order_items").select("*").eq("order_id", o.id);
    const money = (n: number) => `${s.currency_symbol}${Number(n).toFixed(2)}`;
    const link = `${String(s.site_url).replace(/\/+$/, "")}/order.html?id=${o.id}&t=${o.access_token}`;
    const rows = (items || []).map((i) => `<tr><td style="padding:8px 0">${esc(i.title)}<br><small style="color:#666">${esc([i.color, i.size && "Size " + i.size].filter(Boolean).join(" · "))} × ${i.quantity}</small></td><td align="right">${money(i.line_total)}</td></tr>`).join("");

    const statusText: Record<string, string> = {
      processing: "is being prepared",
      shipped: "has been shipped",
      delivered: "has been delivered",
      cancelled: "has been cancelled",
      refunded: "has been refunded",
      paid: "payment has been received",
    };
    let subject: string, intro: string;
    if (type === "status") {
      subject = `Your order ${o.order_number} ${statusText[o.status] || "has been updated"}`;
      intro = `Your order <b>${esc(o.order_number)}</b> ${statusText[o.status] || "has been updated"}.`;
      if (o.status === "shipped" && o.tracking_number) {
        intro += `<br><br><b>Tracking:</b> ${esc(o.tracking_carrier || "")} ${esc(o.tracking_number)}` +
          (o.tracking_url ? `<br><a href="${esc(o.tracking_url)}">Track your parcel</a>` : "");
      }
    } else {
      subject = `Order confirmation ${o.order_number}`;
      intro = `Thank you for your order <b>${esc(o.order_number)}</b>. You will pay in cash when your order is delivered.`;
    }
    const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#111">
  <h2 style="text-transform:uppercase">${esc(s.store_name)}</h2><p>Hi ${esc(o.full_name)},</p><p>${intro}</p>
  <table width="100%" style="border-collapse:collapse;border-top:1px solid #eee">${rows}
  <tr><td style="padding-top:8px"><b>Total</b></td><td align="right"><b>${money(o.total)}</b></td></tr></table>
  <p><a href="${link}" style="background:#111;color:#fff;padding:12px 20px;text-decoration:none;display:inline-block">View your order</a></p>
  <p style="color:#666;font-size:12px">${esc(s.support_email ? "Questions? Contact " + s.support_email : "")}</p></div>`;

    const send = (to: string[], subj: string) => fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${keyRow.value}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: s.email_from, to, subject: subj, html, reply_to: s.support_email || undefined }),
    });
    const r = await send([o.email], subject);
    if (type !== "status" && s.admin_notify_email) await send([s.admin_notify_email], `New COD order ${o.order_number} - ${money(o.total)}`);
    if (!r.ok) return json({ sent: false, reason: (await r.json())?.message || "Email provider error" });
    return json({ sent: true });
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});

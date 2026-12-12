# SoleStreet — Full E-commerce Store: Setup Guide

## Architecture (sab free)
| Hissa | Service | Kaam |
|---|---|---|
| Website (frontend) | GitHub Pages — `usamapartnerstore.github.io` | Store, cart, checkout, account, `/admin` |
| Database + login + images | Supabase (free plan) | Products, orders, customers, suppliers, secure rules |
| Payment server | Supabase Edge Functions | Stripe Checkout + webhook (secret keys yahin rehti hain) |
| Card payments | Stripe Checkout | Card ka data kabhi aapke database mein nahi aata |
| Emails (optional) | Resend (3,000 emails/mahina free) | Order confirmation, shipping updates |

## Files
- `site/` → GitHub repo mein jayengi (index, shop, product, brands, cart, checkout, order, account, page, `admin/`, `assets/`)
- `supabase/schema.sql` → Supabase SQL Editor mein ek dafa chalani hai
- `supabase/functions/create-checkout`, `stripe-webhook`, `send-order-email` → Supabase Edge Functions

## Setup steps
1. **Supabase project** — supabase.com par "Continue with GitHub" se login karein → New project (naam: `solestreet`, region: apne customers ke qareeb, strong DB password apne paas save karein).
2. **Database** — SQL Editor → New query → `schema.sql` ka poora content paste → Run. (Isse 15 brands aur 8 categories ban jati hain; koi fake product/order nahi.)
3. **Auth settings** — Authentication → URL Configuration → Site URL: `https://usamapartnerstore.github.io`, Redirect URLs mein `https://usamapartnerstore.github.io/**` add karein.
4. **Edge Functions** — Edge Functions → Deploy new function → "Via Editor": teeno functions banayein (`create-checkout`, `stripe-webhook`, `send-order-email`), har ek ka code paste karein, aur har function ki settings mein **"Verify JWT" OFF** karein (security function ke andar check hoti hai).
5. **Website config** — Project Settings → API: Project URL aur `anon`/publishable key `site/assets/config.js` mein daalein. **Service role / secret key kabhi is file mein na daalein.**
6. **Files upload** — `site/` ki saari files GitHub repo `usamapartnerstore.github.io` mein (purani `index.html` replace ho jayegi).
7. **Admin banana** — Store par `account.html` → Create account (apni email) → email confirm → `https://usamapartnerstore.github.io/admin/` par login → "Make me the admin" (yeh sirf ek dafa, pehle user ke liye kaam karta hai).
8. **Payments** — Admin → Payments: Stripe test keys + webhook secret daalein (wahan step-by-step guide hai), "Card payments" ON, test card `4242 4242 4242 4242` se test order. Live keys tab daalein jab Stripe aapka account approve kar de.
9. **Email (optional)** — Resend account → domain verify → Admin → Settings mein API key aur From address.

## Rozana kaam
- **Product add**: Admin → Products → Add product (images upload, sizes/colours, har size ka stock, price, "was" price, supplier cost/URL/SKU, Published).
- **Bulk import**: Admin → Import products (CSV/XML/feed URL, column matching, cost + markup % pricing, SKU se update).
- **Order process**: Admin → Orders → order kholein → supplier link se supplier par order karein → "Copy address for supplier" → supplier order number save → tracking number daal kar status "Shipped" (customer ko email chali jati hai agar email set hai).
- **Profit**: har order par selling price − supplier cost − payment fee − supplier shipping = estimated profit.

## Security jo bani hui hai
- Prices, stock, discount, shipping, tax aur total **server par** calculate hote hain (customer browser se price nahi badal sakta).
- Card order **sirf** Stripe ke signed webhook se "Paid" hota hai; admin bhi card order ko haath se Paid nahi kar sakta.
- Secret keys ek locked table mein hain jo website/API se parhi nahi ja sakti.
- Row Level Security: customer sirf apna data dekh sakta hai; supplier costs sirf admin ko dikhti hain.
- Supplier ko order "bhej diya" tab hi mark hota hai jab aap supplier ka order number daalein.


## PayPal + Debit/Credit card (paisa seedha aapke PayPal mein)
Customer checkout par **"PayPal or Debit / Credit card"** chunta hai → order page par PayPal ke buttons aate hain: **PayPal** (PayPal account se) aur **Debit or Credit Card** (bina PayPal account ke, koi bhi Visa / Mastercard / Amex). Saara paisa aapke PayPal Business account mein aata hai.

1. **Database update** — Supabase → SQL Editor → `supabase/schema.sql` ki poori file dobara paste karke **Run** karein (safe hai, purana data nahi mitata; PayPal ke columns aur rules add ho jate hain).
2. **Edge Function** — Edge Functions → Deploy new function → "Via Editor" → naam `paypal-order` → `supabase/functions/paypal-order/index.ts` ka code paste → Deploy → function settings mein **"Verify JWT" OFF**.
3. **PayPal keys** — developer.paypal.com par apne PayPal **Business** account se login → Apps & Credentials → **Sandbox** → Create App → Client ID aur Secret copy karein.
4. **Admin → Payments → PayPal** — Sandbox Client ID + Secret paste → mode "Sandbox" → "Accept PayPal…" tick → Save. Ek test order lagayein (sandbox buyer account se) aur Orders mein "Paid" check karein.
5. **Live** — developer.paypal.com par toggle **Live** → Create App → live Client ID + Secret Admin mein Live boxes mein daalein → mode **Live** → Save. Ab asli payments aapke PayPal balance mein aayengi.

Security: PayPal ka Secret locked table mein rehta hai (website use nahi parh sakti). Order sirf tab "Paid" hota hai jab server PayPal se capture confirm kar le aur amount order total se match ho. Refund PayPal se karein, phir Admin mein order ka Payment status "Refunded" kar dein.

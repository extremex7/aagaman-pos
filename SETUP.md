# Aagaman POS — setup guide

## What's in this folder

| Folder | What it is |
|---|---|
| `App.tsx`, `src/` | The iPad POS app (Expo / React Native) |
| `order-web/` | Customer ordering website: online pickup orders and QR table ordering, plus `qr-sheet.html` to print table QR codes |
| `supabase/schema.sql` | Database tables, security rules and the safe order function |
| `supabase/seed.sql` | The Aagaman menu (60 dishes) |
| `supabase/functions/send-receipt/` | Sends email (Resend) and SMS (Twilio) receipts |
| `tests/` | Automated checks for search, recent searches and orders |

## Updating to a new version
1. Stop the app in PowerShell (`Ctrl + C`).
2. Extract the new zip **into the same place** (Downloads) and choose **Replace the files in the destination**.
3. Run `npm.cmd install` (picks up any new building blocks), then `npx.cmd expo start`.

## 1. Run the demo on your iPad (no accounts needed)

On your laptop (needs Node.js 20+ from nodejs.org):

```
cd "$HOME\Downloads\aagaman-pos\aagaman-pos"
npm.cmd install
npx.cmd expo start
```
(On Windows PowerShell use `npm.cmd` / `npx.cmd`. Sign in with `npx.cmd expo login` and in Expo Go with the same account.)

1. Install **Expo Go** from the App Store on the iPad.
2. Make sure the iPad and laptop are on the **same Wi-Fi**.
3. Open the iPad **Camera** and scan the QR code shown in the laptop terminal.

The app opens in **DEMO MODE** on the **Floor plan**: seat tables, take orders with item options
(seat, course, spice, requests/allergies, add-ons, notes), send to kitchen, pay a table, receipts (simulated),
search with recent searches, staff info cards, and test orders from Uber Eats, DoorDash, QR tables and the
website all work without any accounts. Learn the menu and Table QR codes are in the ☰ menu.

> If the iPad can't connect (e.g. work/uni Wi-Fi), run `npx expo start --tunnel` instead.

## 2. Switch to LIVE mode (real database, real QR orders, real receipts)

### a) Supabase (database + live orders)
1. Create a free project at supabase.com → choose region **Sydney**.
2. SQL Editor → paste and run `supabase/schema.sql`, then `supabase/seed.sql`.
3. Authentication → Users → **Add user** → create a staff login (email + password).
4. Project Settings → API → copy the **Project URL** and **anon public key**.
5. Copy `.env.example` to `.env` and paste them in. Restart `npx expo start`.
   The app now shows a staff sign-in screen and the badge says **LIVE**.

### b) Customer ordering website + QR codes
1. Put the same URL and anon key into `order-web/config.js`.
2. Host the `order-web` folder (free options: Netlify Drop — drag the folder onto app.netlify.com/drop).
3. Put the site address into `.env` as `EXPO_PUBLIC_ORDER_SITE_URL` and restart.
4. Tables & QR screen now shows real QR codes. Print them from `https://<your-site>/qr-sheet.html`.

### c) Email + SMS receipts
1. Resend (resend.com) → create an API key. Until a domain is verified, Resend's test sender
   only delivers to **your own** Resend account email — use that for the demo.
2. Twilio trial (twilio.com) → note Account SID, Auth Token, and a sender number. Trial accounts
   can only text **verified** numbers — verify your Note 10's number.
3. Install the Supabase CLI and deploy:
   ```bash
   npx supabase login
   npx supabase link --project-ref <your-project-ref>
   npx supabase secrets set RESEND_API_KEY=... TWILIO_ACCOUNT_SID=... TWILIO_AUTH_TOKEN=... TWILIO_FROM=+61...
   npx supabase functions deploy send-receipt
   ```
   (The email/SMS wording lives in `supabase/functions/_shared/receiptTemplate.ts`; deploy picks it up automatically.)
4. Shop name, address, phone, ABN and the thank-you line on receipts come from ☰ → Printers & dockets → Business details.

Before going live, the demo shows a **preview** of the email or text after you tap Send, so you can show the client exactly what customers get.

## Upgrading an existing database (sync, offline & reports update)
Run `supabase/schema.sql` again in the SQL Editor (it is safe to re-run). It adds the shared tables
(`app_settings`, `staff`, `seatings`), lets iPads reserve order numbers for offline orders, and turns on live
updates for them. The first iPad that connects uploads its staff list, floor layout and printer settings;
every other iPad then uses those.

## Two iPads, two printers (bar + kitchen)
- Both iPads sign in with the same staff login and share everything through the database: orders, seated
  tables, staff & PINs, floor layout, printer and business settings, the options switch and item counts.
  Nothing is lost when the app restarts.
- ☰ → Printers & dockets: **Food** → kitchen printer's IP, **Drinks** → bar printer's IP. Set it once on either
  iPad. Any order taken on either iPad prints food in the kitchen and drinks at the bar.
- "Bills & receipts from this iPad print on" is chosen per iPad (e.g. both use the bar printer).
- Turn on "This iPad prints online & delivery orders" on **one** iPad only.

## When the internet drops
- The top-right badge turns red (**OFFLINE · n**) and a banner tells staff to carry on.
- Orders, payments, voids, seated tables etc. are saved on the iPad and dockets still print, because the
  printers are reached over the restaurant's own network (router and printers need power, not internet).
- Orders keep real order numbers (each iPad holds a stock of 20 to 40 numbers taken in advance).
- When the connection is back everything is sent automatically, in order (☰ → Sync shows what's waiting,
  "Sync now" forces it). Anything the database refuses is listed there instead of disappearing.
- While offline the two iPads can't see each other's new orders; they catch up as soon as the internet returns.
- A docket that fails to print (printer asleep, Wi-Fi blip) is retried automatically for about 4 minutes.

## Reports & order history (☰ → Reports & order history)
- **Day summary** (managers): net sales, total collected, payments by method, expected cash in the drawer,
  tips, GST, discounts, comps, voids, cancelled and still-unpaid orders, sales by type, category, top items,
  staff and hour. Step back through previous days. **Print day summary** prints it on the bill printer.
- **Order history** (all staff): every order for a day, searchable by order number, table (`t5`), name,
  phone or dish. Tap one to reprint or email the receipt; the 🍴 button reprints the kitchen docket.

## Day-to-day features
- **Card payments:** key the amount into the card terminal; tap **Approved** in the app only once the terminal shows APPROVED (or Declined / cancel to go back). Each part of a split bill is saved as soon as it's taken.
- **Move items / Move table:** tap a table → ⇄ Move items (pick dishes and how many, then the new table) or ↦ Move table (everything to a free table). Logged in the activity log.
- **☰ → Menu items:** add or edit dishes, prices, options, categories and dietary codes (manager), or switch a dish off when it's sold out (any staff). Sold-out dishes grey out on the register and are hidden from online/QR ordering.
- **Item counts (☰ → Menu items → Count):** set how many of a dish are left tonight. Counts go down with every order (in-store, QR, website, delivery), tiles show "N left", the dish turns sold out by itself at 0, and voids put it back. The website refuses orders for more than what's left.
- **☰ → Edit floor layout** (or "Edit floor" in the bottom bar): drag tables and landmarks, change table numbers, seats and shapes, add landmarks like Bar or Toilets.

## Printers & dockets (☰ → Printers & dockets)
- Stations: **Kitchen** (everything not sent elsewhere), **Tandoor** (From the Flames, Naan & Roti), **Bar** (Drinks), **Counter** (bills & receipts). Change which categories go where in each station.
- Dockets: new order, add-on, void, moved table, online/delivery orders, table bill, receipt/tax invoice. Preview them all under "Docket designs".
- Without a printer everything goes to **Recent dockets** (preview). To connect an **Epson ePOS network printer** (TM-m30II/III, TM-T88VI/VII…): same network as the iPad, fixed IP, then Edit station → Epson network printer → IP → Test.
- Only one iPad should have "This iPad prints online & delivery orders" on.

## Staff sign-in & permissions
- The app opens on **Who's working?** — tap a name, enter a 4-digit PIN. Demo PINs: Rupesh (Manager) 1234, Sita 1111, Liam 2222. Change them in ☰ → Staff & permissions.
- **Staff** can take orders, send to kitchen, take payment, send receipts and look up order history.
- **Void, comp, discount, cancel/reject orders, clearing an unpaid table, editing the floor plan, managing staff, settings, the activity log and the day summary** need a **Manager**. If staff try one, a manager types their PIN on the spot to approve.
- Every void, comp, discount and cancellation is written to the **activity log** with who did it, who approved it and the reason.
- PINs are stored as salted SHA-256 hashes; 5 wrong PINs locks that person out for 30 seconds.
- The staff list is shared between iPads through the database. Permissions are still checked in the app; the next step is per-staff server checks.

## Security notes (worth mentioning to the client)
- Customers can only **read the menu** and **place orders** through `place_online_order()`, which
  looks up prices in the database, so nobody can change prices from their browser.
- Only signed-in staff can see or change orders (Row Level Security).
- Receipts can only be sent by signed-in staff; the email/SMS keys live on the server, never on the iPad.
- Marketing opt-in is **unticked by default** (Spam Act 2003).
- The activity log in the database can be added to but not edited or deleted from the app.

## Still to confirm with Aagaman
- Which of the two website price lists is current (app uses the higher one).
- What the menu codes (G, D, N, V, S, SE, I, A) mean, and real spice levels/allergens.
- Drinks menu, logo, brand colours, ABN for tax invoices.

## Useful commands
```bash
npm test               # run the logic tests
npm run seed           # regenerate supabase/seed.sql after editing src/data/menu.json
npx tsc --noEmit       # type-check
```

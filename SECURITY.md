# Aagaman POS — security overview

## What is already in place
| Area | Control |
|---|---|
| Staff access | 4-digit PIN per person, stored as a salted SHA-256 hash (never the PIN). 5 wrong PINs → 30 s lockout. Lock / switch user anytime. |
| Permissions | Two roles (Staff, Manager). Void, comp, discount, cancel, clearing unpaid tables, editing menu/floor/staff/settings need a Manager; staff get an on-the-spot manager-PIN approval. |
| Accountability | Activity log of every void, comp, discount, cancellation, transfer, menu change — who did it, who approved, why, how much. In the database the log is **insert-only** (no edit/delete from the app). |
| Database | Supabase Row Level Security. Customers (website/QR) can only read the menu and place orders through `place_online_order()`, which looks up **prices and item counts on the server** and limits quantities and text lengths. Only signed-in staff can read or change orders. |
| Secrets | The app only holds the public "anon" key. Email/SMS keys and the service key live only in the server function. `.env` is excluded from git. |
| Receipts | Sent by the server, only for signed-in staff. Marketing opt-in is unticked by default (Spam Act 2003). |
| Payments | No card numbers ever touch the app — card payments go through a certified terminal, which keeps PCI DSS scope small. |
| Transport | App ↔ Supabase is HTTPS/TLS. |

## Known gaps to close before going live
1. **One shared database login per iPad.** Staff PIN hashes are now stored in the `staff` table (readable only by the signed-in staff login, never by website customers). Staff roles are checked inside the app. A determined person with the iPad could bypass them.
   → Move staff to the database; verify PINs in a server function that issues a per-staff token; enforce void/discount rules in RLS.
2. **4-digit PINs.** Fine for speed at the counter, but weak if someone copied the iPad's storage.
   → Server-side PIN checks with rate limiting; slower hashing (PBKDF2); store hashes in the iOS Keychain (expo-secure-store).
3. **iPad hardening.** Device passcode + auto-lock, Guided Access (or MDM) so the POS can't be exited, Find My enabled, iPadOS kept updated.
4. **Printers on the network.** Epson ePOS printing is plain HTTP on the local network with no password.
   → Put iPads and printers on a **staff-only network/VLAN**, keep customer Wi-Fi isolated, fixed printer IPs, change the printer admin password, turn off unused printer services.
5. **QR table links are guessable** (`?table=5`). Someone outside could send an order to a table.
   → Signed table tokens in the QR codes, rate limiting / captcha on the ordering site, staff accept QR orders before the kitchen starts.
6. **Customer data (emails, phone numbers).** Add a privacy notice on the ordering site, a retention period (e.g. delete contact details after 12 months unless they opted in), and restrict exports.
7. **Backups & updates.** Supabase Pro daily backups; app updates through EAS; dependency updates monthly.

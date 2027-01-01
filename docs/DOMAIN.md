# Domain: cargo carried in travelers' baggage

A tenant books flight tickets for travelers between any two countries and ships customers' goods (clothes, shoes, food, cosmetics, paper) in the baggage allowance. Cargo only, not generic.

## Entities (all tenant-scoped with RLS)
- Reference: `countries` (global, seeded), `categories`, `airlines`, `baggage_types` (editable; seeded per tenant with big, medium, cabin, backpack).
- People: `customers` (optional own price list) with `customer_phones` and `customer_addresses`; `travelers` (not app users) with `traveler_phones`.
- Travel: `flights`, `tickets` (one-way = 1 leg, round-trip = 2), `ticket_legs`, `ticket_leg_baggage`.
- Goods bought and resold: `products` (the company's list), `stock_lots` and `stock_losses` (goods without a customer yet), `orders`, `order_lines` and `order_returns` (selling that stock).
- Shipments: `shipments` (one customer, exactly one ticket leg, never split), `shipment_items`, `shipment_goods`, `shipment_assignees`, `shipment_status_history`.
- Money: `price_lists` / `price_list_versions` / `price_list_items`, `invoices`, `invoice_lines`, `payments`, `costs`, `exchange_rates`.
- Collaboration: `attachments`, `chat_messages`, `chat_reads`.

## Roles
Four roles per company: **owner**, **admin**, **editor**, **customer**. Abilities live in `src/common/permissions/types/ability.types.ts`.
- **Owner and admin**: the whole system (team, settings, master data, shipments, flights, pricing, payments, costs, profit). Only an owner creates admins; nobody modifies an owner; an admin cannot modify another admin.
- **Editor** (staff): read and write **flights** and the **shipments they are assigned to**; **read-only** customers, travelers and reference data (needed to fill in forms). Sees the price and payment status on a shipment, but never costs, profit, price lists or payment management. No team or settings.
- **Customer** (portal): linked to exactly one customer record. Sees only **their own shipments**, **upcoming flights**, and **previous flights that carry their shipments**. Sees the price and payment status of their own shipments, but no master data, costs, profit, price lists or other customers. Every customer query is filtered by the linked customer id in the service, not only in the UI.
- **Granting**: team invitations grant admin or editor only. The customer role is granted by inviting from a customer record (phase 2), which sets the link. A customer login cannot have its role switched; it can be suspended or removed.

## Rules
- **Allowance** is in pieces per leg and bag type: `pieces_total`, `pieces_mine`, `max_weight_kg`, `empty_weight_kg` (empty weight entered per leg). Leg capacity kg = sum(`pieces_mine` x (max - empty)). Overbooking warns, never blocks.
- **Ticket agreement**: `paid_share` of ticket cost plus `pieces_mine` per leg.
- **Status**: drafted, prepared, on way, arrived, ready to deliver, delivered. Any transition allowed (including backwards); every change recorded with user and time. Separate `payment_status`: unpaid, partial, paid (derived from payments).
- **Pricing**: per kg or per unit, optionally route-specific. Customer list overrides the tenant default. Versions are immutable with an effective date. Price is resolved and frozen into `invoice_lines` at the first payment; items and weights lock then. Later list changes never alter invoices.
- **Currency**: tenant `base_currency` (default EGP, changeable). Rates are entered by the user only. A conversion always needs an explicit user-confirmed rate; the API rejects a conversion with no rate. Money rows store original amount and currency, the confirmed rate, base currency and base amount.
- **Profit** per ticket = shipment revenue on its legs - own share of ticket cost - costs on the ticket and its shipments - what resold goods cost. Visible to owner/admin only.
- **Chat** is internal only. Realtime via Socket.IO (WebSocket): token in the `auth` payload, rooms `tenant:{id}` and `shipment:{id}`, typing indicators (ephemeral), read receipts via `shipment_read_state`. Writes go through REST; events are emitted after commit.
- **Files**: S3-compatible API (RustFS in dev, S3 or R2 in prod), private bucket, presigned URLs, keys prefixed with `tenant_id`.

## Master data (phase 2)
- **Archive, never delete**: every master record has `archived_at`. Lists hide archived rows unless asked; references from old shipments, tickets and prices keep working. Archived records cannot be picked in new forms. Archiving can be undone.
- **Countries**: global table (no `tenant_id`), seeded by a migration with ISO 3166-1 alpha-2 code, names in en/ar/tr and a default currency. Read-only for tenants.
- **Baggage types**: fully editable per tenant (name, optional default max and empty weight). New tenants are seeded with big, medium, cabin and backpack. Names are unique among active rows.
- **Categories and airlines**: per tenant, name unique among active rows. Airlines may carry an IATA code.
- **Customers**: name, optional notes and optional price list (set in phase 5). Many phones and many addresses, exactly one default of each once any exist. Phone: number, label, optional WhatsApp flag. Address: label, country, city, line, notes.
- **Travelers**: name, passport or ID note (optional), notes. Many phones, exactly one default once any exist. Travelers are not app users and have no login.
- **Defaults**: a partial unique index allows one `is_default` row per parent. Phones and addresses are edited as part of the customer or traveler: sending the list replaces it, leaving it out keeps it. The first row becomes the default when none is marked; more than one marked is rejected (`INVALID_DEFAULT`).
- **Customer portal**: an owner or admin invites from the customer record (`POST /customers/:id/portal-invite`). The invitation and the resulting membership carry `customer_id`; one login and one open invitation per customer. Customer records show `portal`: none, invited or active.
- **Baggage types** are seeded by a database trigger on new tenants (and a one-time insert for existing ones).
- **Access**: see Roles (editors read, owner and admin write). Lists are paginated, searchable and sorted by a whitelist, with indexes on `(tenant_id, name)` and `(tenant_id, archived_at)`. Every change is audit-logged.
- **Frontend**: a page per entity on `DataTable` with create and edit dialogs and an archived filter. Customer and traveler forms edit their phones and addresses inline with a default marker. en, ar and tr.

## Build order
1. Invitations, tenant settings. 2. Master data. 3. Flights, tickets, legs, capacity. 4. Shipments. 5. Exchange rates, pricing, invoices, payments. 6. Attachments, messages, realtime. 7. Costs and profit reports. Frontend follows each backend slice.

## Flights and tickets (phase 3)
- **Flight**: shared record (airline, number, origin and destination as country + city + optional IATA airport code, departure, arrival). Ticket legs point to it. No airports table. Unique among active flights: airline + number + departure.
- **Times** are the airport's wall-clock time as printed on the ticket (`YYYY-MM-DDTHH:mm`, no time zone). "Upcoming" and "past" are therefore only accurate to a few hours.
- **Ticket**: one traveler, one leg (one-way) or two (round trip), optional booking reference. A traveler has at most one seat per flight. Legs keep their id when edited, because shipments ride on a leg.
- **Baggage per leg and type**: total pieces, our pieces, max and empty weight. Capacity = sum(our pieces x (max - empty)). Flight totals ignore archived tickets.
- **Ticket money**: cost in minor units with currency, and our paid share: an amount in the same currency, never more than the cost. Visible and editable by owner and admin only. Conversion to base currency arrives in phase 5.
- **Cancellation**: archive the flight or ticket; delays are edits. From phase 4, archiving one that carries shipments is blocked.
- **Customer portal** flight lists arrive with shipments (phase 4).

## Shipments and customer portal (phase 4)
- **Shipment**: one customer, one ticket leg (required from creation), a per-company `number`, item lines (category, description, quantity, weight of the line in kg), staff notes. It can be moved to another leg or customer.
- **One per ticket leg**: a customer has at most one non-archived shipment per ticket leg (`CUSTOMER_ALREADY_ON_LEG`); several customers share a leg, and a customer may ride several travelers or legs of one flight. This also covers restoring a shipment.
- **Assignees**: any number of active team members per shipment (`shipment_assignees`). An editor reaches only the shipments they are on, with their price, files, chat, live messages and dashboard counts; any other answers `SHIPMENT_NOT_FOUND`. Owner and admin reach all of them, assigned or not. Whoever can open a shipment can change its assignees; an editor is always put on the ones they create. Removing a member takes them off. The rule lives in `visibleShipments` / `visibleShipmentsSql` (`src/common/permissions/utils`), not in RLS: numbering, leg load and the one-per-leg rule must count shipments the caller cannot see.
- **Bulk change** (`PATCH /shipments/bulk`): one status and/or one assignee change (`add`, or `replace`, which with nobody clears them) for up to 100 shipments, all or none. Any the caller cannot open answers `SHIPMENT_NOT_FOUND`. History and audit are written per shipment, only for those that really changed.
- **Filters** (`GET /shipments`): flight, traveler, status, payment status, assignee (or nobody), and flight departure day (airport date, both ends included). Lists are comma-separated; values of one filter are alternatives, separate filters all apply. Flight, traveler and day must match the **same** leg, so a round trip is not found by its other flight. Filters only narrow what the caller may already see.
- **Delivery**: one of the customer's addresses and phones, **copied** onto the shipment. Later edits to the customer do not change it.
- **Status** changes go through `PATCH /shipments/:id/status` and are recorded in `shipment_status_history` (append-only). `payment_status` stays `unpaid` until payments exist (phase 5).
- **Load**: weight of the non-archived shipments on a leg. Shown against capacity; overbooking warns, never blocks.
- **Guards**: a flight or ticket carrying shipments cannot be archived (`FLIGHT_HAS_SHIPMENTS`, `TICKET_HAS_SHIPMENTS`); a leg referenced by any shipment cannot be removed (`LEG_HAS_SHIPMENTS`). A shipment cannot be created, moved or unarchived onto an archived ticket or flight.
- **Portal** (`/portal/*`, customer role only): own shipments and their status history, all upcoming flights, and past flights that carried their goods. No traveler, capacity, staff notes or staff names.

## Pricing and payments (phase 5)
- **Price lists**: a name and one fixed currency; at most one is the company default, and a customer may have their own. Versions are immutable, with an effective date; the newest one already in force applies.
- **Prices**: per category, per kg or per unit, optionally for one route (origin and destination country). A price without a category covers every other category.
- **Which price**: the customer's list first, then the default list (only if in the same currency). Within a list: category on the route, category anywhere, catch-all on the route, catch-all.
- **By hand**: before the first payment, owner and admin may set the price of a category on a shipment and add discounts or fees. Kept in the currency the shipment was priced in, unless another is named (a chat that agreed on a price in its own currency).
- **Freezing**: the first payment creates a numbered invoice. Items, weights, customer and price are then fixed (`SHIPMENT_PRICE_LOCKED`); the leg can still change. A shipment with payments cannot be archived.
- **Payments**: any supported currency. The person confirms a rate towards the invoice currency and the base currency; nothing is applied unasked, and confirmed rates are remembered as suggestions. A converted payment within 0.5% over the balance settles it; beyond that it is rejected (`OVERPAYMENT`).
- **Voiding**: payments are voided with a reason, never deleted. When none is left the invoice is voided and the price unlocks.
- **On lists**: `GET /shipments` gives each shipment's `price`, the same total as its price page (items, goods, discounts and fees); null while something has no price.
- **Status**: `payment_status` is derived from live payments.
- **Access**: owner and admin manage lists and payments. Editors and the customer see a shipment's lines, total, paid and balance.
- **Deferred**: converting ticket costs to the base currency moves to phase 7, where profit needs it.

## Goods bought and resold
- **Products** (`/products`): a name and, optionally, the usual cost, selling price and weight of one piece. Each is counted in whole pieces or in kg (`unit`), and then cost and price are of one kg. They only fill in a new line; editing or archiving one never changes a shipment. Owner and admin edit; editors read them without the cost.
- **Lines** (`shipment_goods`) are for a known customer and never touch the stock. They keep their own copy of the unit; goods in kg weigh their quantity. Product, quantity, price of one piece, cost of one piece in any currency, and an optional weight of the whole line. The weight counts towards the leg's load and is never charged per kg.
- **Currency**: a shipment has one. Its goods set it (`goods_currency`), before the price lists; prices entered by hand must be in the same one (`GOODS_CURRENCY_MISMATCH`). Items by kg are then priced only from lists in that currency.
- **Cost**: in another currency than the company's it needs a confirmed rate, kept on the line. Only `/shipments/:id/goods-costs` returns costs, to owner and admin. An editor who saves the goods keeps the costs that are there, and their new lines have none.
- **First payment**: the lines are copied to the invoice and locked like items. The cost can still be corrected.
- **Reports**: the cost counts from the first payment, together with the revenue. A line without one leaves the trip incomplete (`NO_GOODS_COST`).

## Stock
- **Lots** (`stock_lots`, `/stock`): goods bought before anyone ordered them, with the cost (required) and a suggested price of one piece or kg. Owner and admin only.
- **On a ticket leg** a lot starts on the way and its weight counts towards the leg's load. Confirming its arrival records what is missing as a loss. A ticket, flight or leg with live lots cannot be archived or removed.
- **Without a ticket** (stock from before the system was used) a lot is here from the start.
- **Losses** (`stock_losses`): expired, damaged or missing. What is left is the quantity minus the live losses and what orders hold, always computed (`StockLedgerService`). The lot's row is locked while it changes, so the same goods are never taken twice.
- **Weight here** (`GET /stock/weight`): what arrived and is left of all lots. Pieces weigh their share of the lot's weight; pieces without one are counted apart (`unweighedPieces`).
- **Products here** (`GET /stock/products`): the same goods by product, with the quantity left and the lowest and highest cost and suggested price of its lots, per currency.
- **Mistakes**: figures can be corrected, but not below what is already lost or sold. Losses and lots are archived, never deleted; a lot with losses or sales cannot be.
- **From a shipment** (`POST /shipments/:id/goods/:goodsId/to-stock`): goods entered in a shipment before anyone bought them become a lot on the same ticket leg, all or part of the line. Payments must be voided first and the cost must be known. The lot is as old as the shipment, has arrived if the shipment had, and suggests the line's price. A shipment left with no goods, items or costs is archived. Items have neither a product nor a cost, so they cannot be moved.
- **Ticket** (`PUT /stock/:id/ticket`): stock can be put on a ticket later, or on another one. Its earlier sales and losses follow it in the reports, because these find the ticket through the lot.
- **Reports**: see Costs and profit reports.

## Orders
- **Order** (`/orders`): stock sold to a saved customer, with a per-company number and one currency. Owner and admin only. It says nothing about delivery.
- **Lines**: each takes from one lot at a price of one piece or kg, so every sale is known by its ticket. The form suggests the oldest stock first (stock without a ticket before any other) and the person may change it. Only stock that arrived can be sold.
- **Taking**: the goods leave the stock when the order is saved, paid or not. An order is locked before its lots, and lots always in the same order, so orders wait for each other instead of failing.
- **Payments** belong to a shipment and its invoice, or to an order. An order has no invoice: its lines keep the prices. The first payment locks goods and prices (`ORDER_LOCKED`); voiding all of them unlocks it.
- **Returns** (`POST /orders/:id/returns`): all or part, back to the stock or as a loss of the lot, asked each time. They lower the total. One entered by mistake can be removed while the goods are still there; an order that ever had one can no longer be edited.
- **Cancelled** is an order with nothing left in it; cancelling returns everything.
- **Refunds** (`POST /orders/:id/refunds`) record money given back, never more than was paid beyond the total. A payment cannot be voided while refunds rest on it (`ORDER_HAS_REFUNDS`).
- **Status** is derived (`OrderLedgerService.settle`): unpaid, partial, paid or cancelled.

## WhatsApp import

- Owners and admins upload an exported chat (.zip). The backend only reads it: messages, files, contact cards, amounts and Trip.com itineraries, by fixed rules with no AI.
- The person answers what needs deciding (traveler, flight, each amount, what we pay, our pieces), then edits a preview. Only then are records created, through the same endpoints as the forms.
- Imported messages keep their sender's name and time (`chat_messages.author_name`), once per ticket or shipment. The person importing says which team member each sender is, if any; a matched message is that member's (`author_mapped`) and stays marked as imported. Exports have no time zone, so times are read as the importer's.
- **Shipments**: the export also gives pieces, weight and charges. The flight must already exist. A customer's existing shipment on it gets only the files and chat.

## Attachments, chat and live updates (phase 6)
- **Attachments**: JPG, PNG, WebP or PDF up to 10 MB, 50 per record, on a shipment, ticket, traveler or payment. Removing one deletes it for good, in storage and in the database. Turning or cropping a picture uploads an edited copy (made in the browser) and deletes the old one. A file is listed only after storage confirms its size.
- **Ticket files**: each belongs to one flight of the ticket (`ticket_leg_id`), 50 per flight; without one named it goes to the first. `POST /attachments/move` puts them under another flight of the same ticket. Removing a flight from the ticket moves its files to the one that stays.
- **Who**: shipment and ticket files are for owner, admin and editor (a booking PDF may show the fare); traveler files (passports) and payment slips are owner and admin only.
- **Customer**: sees only shipment files marked shared, hidden by default.
- **Profile pictures**: each person sets their own (`/profile/avatar`), one per account for every company, stored under `users/<user id>/`. The team sees it in a shipment's assignee circles.
- **Sharing pictures**: staff send a shipment's pictures through the device's own share menu (WhatsApp and others). A ticket leg offers those of all its shipments, and the shipments page those of the filtered ones, grouped by shipment, from `GET /attachments/shipment-pictures` (same filters as `GET /shipments`).
- **Chat**: staff only, one per shipment and one per ticket, messages are never edited or deleted, but one can be moved to the notes. Unread counts and "seen by" come from `chat_reads`.
- **Notes** (`/shipments/:id/notes`, `/tickets/:id/notes`): what the staff keeps in view, each with its author. A note is a `chat_messages` row with `is_note`, so a message moved there (`from-chat`) keeps its author, time and files, leaves the conversation and the unread counts, and can go back (`to-chat`). `moved_by` says who moved it. Anyone who can open the record adds and moves; people remove their own notes, owner and admin any (archived). `note:changed` carries only ids. The `notes` text of the shipment and ticket forms keeps its author in `notes_by` and is shown with them. Customers get none.
- **Live**: new messages, typing, read receipts and shipment changes. A shipment's messages, typing and receipts reach only those who may open it; `shipment:changed` carries only an id and goes to the whole team, as does `shipments:changed`, sent once with every id after a bulk change. Events go through Redis pub/sub so several instances work. A socket lasts as long as its access token and drops when its session is revoked. Customers get none.
- **Production**: set the `S3_*` variables, allow the frontend origin to `GET` and `PUT` in the bucket's CORS rules, and set the frontend's `NEXT_PUBLIC_SOCKET_URL` to the backend's public URL.
- **Not yet**: clean-up of uploads that were started and never finished.

## Costs and profit reports (phase 7)
- **Access**: owner and admin only.
- **Costs**: extra spending recorded on a ticket or on one shipment (label, amount, currency). Archived, never deleted. No flight or general expenses. **On a shipment** the customer pays them on top of the price: each is a line of its own (label and amount) on the price page, for the customer and editors too, and part of the total, the balance and the payment status. They are never copied to the invoice, so they stay open after a payment: a new one can turn paid into partial, and one the customer already paid cannot be removed (`COST_ALREADY_PAID`). A cost in another currency than the price needs a confirmed rate towards it (`priceRate`). Only owner and admin add, remove or list them. They follow the shipment to another ticket.
- **Rates**: a ticket cost or other cost in another currency needs a confirmed rate when saved. After the base currency changes, older amounts are flagged until saved again.
- **Revenue**: the whole invoice and the costs charged on top of it once a first payment exists, with the collected amount beside it. An invoice in another currency is converted at the amount-weighted rate of its own payments. Shipments without a payment are shown as estimates and not counted.
- **Profit** per trip (ticket) = revenue on its legs - our share of the ticket - its other costs - the costs of its shipments - the cost of its resold goods - the cost of its stock that was sold or lost. The costs of a shipment are in the revenue at the same amount, from the first payment on, so they never change the profit. A trip with no cost, no share entered or a missing rate has no profit and is left out of monthly totals. Archived tickets are not reported.
- **Month**: the month of the outbound departure. A round trip counts once.
- **Stock**: an order counts whole from its first payment, each line for the ticket of its lot, and so does what those goods cost. Losses are a cost at once. What is neither lost nor in a paid order is `stockOpenCosts`, shown beside the profit and never in it: while there is any, the trip is not final (`stockOpen`). An order in another currency is worth the money kept, plus what is still open at the weighted rate of its payments. Shares are cut from running totals, so they always add up (`stock-query.ts`). Goods for a known customer (`goodsRevenue`, `goodsCosts`) stay apart from stock.
- **Stock without a ticket** has a profit of its own (`GET /reports/stock`): sales by the month of the order's first payment, losses by the month they were recorded. It is in no trip and in no month of the trips.
- **Dashboard**: what unpaid and partly paid orders still owe, per currency (`orders`), and what is in stock right now (`stock`: weight, cost, and worth at the suggested prices per currency; lots without a price are counted in `unpriced`). Both for owner and admin only.

## Phase 8: hardening and launch
- Security headers on both apps (Helmet; a content security policy on the frontend).
- The frontend redirects a role away from screens it has no menu item for. The API still decides.
- `/health` (process) and `/health/ready` (database, Redis, storage); JSON logs in production.
- One-server deployment with Docker, backups and restore: `docs/DEPLOYMENT.md`.
- Browser tests of the main screens live in the frontend repository (`pnpm test:e2e`).
- Not included: transactional audit, email retries, a migration lock, cleanup of unfinished uploads.

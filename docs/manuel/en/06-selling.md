# Selling at the till

## The day at the till

1. **Open the till**: Till sessions → Open, declaring the opening float.
2. **Serve** each customer (below). Money leaves the drawer during the day? Record it with **Cash in / out**: GestiMarket asks what it is for.
3. **Close the till** in the evening: count the cash, GestiMarket computes the difference. The day's Z report is numbered and can no longer be changed. The WhatsApp button on the Z report line prepares the **till summary** for the owner (without the margin).

**Who can sell?** Everyone: cashier, manager and administrator. An owner working alone sells with their own account: **Till** menu, then **Open the till**. Everyone has their own till: the float, the difference and the Z report are in their name. The administrator account also shows margins and settings: log out before leaving the device to someone else.

## Serving a customer

1. **Scan** the items: barcode scanner, phone camera (camera button), or tap the tiles. Type `3*code` to add 3 items at once.
2. **Customer** (optional): F4. Required for a sale on the customer account.
3. **Take payment**: F9. Choose the payment method. “Partial payment” combines several methods (cash + Orange Money…).
4. **Receipt**: print it or send it by WhatsApp, then “New sale”.

| Key | Action |
|---|---|
| F2 | Search a product |
| F4 | Choose the customer |
| F8 | Tickets on hold |
| F9 or F12 | Take payment |
| Ctrl + K | Where is this product? (everywhere) |

## Receipt by WhatsApp

At the end of the sale, **Send by WhatsApp** prepares the receipt as a message: items, total, payment, change. The same button is in the **sales history**, on **returns** and on **credit notes** (with the credit note code).

- Check the customer's number, then **Open WhatsApp**. The message is ready: **press Send yourself**. GestiMarket does not know whether the message was sent.
- Walk-in customer: type their number. It is **not kept**, unless you tick **Create their customer record with this number**. Left empty, you choose the contact in WhatsApp.
- The message goes from the WhatsApp open on the device (phone, or WhatsApp on the PC), with no charge from GestiMarket.
- A very long receipt is shortened (“… and 12 more item(s)”); the total is always there.

## Item without a sheet (free item)

An item is not registered in GestiMarket yet? Sell it anyway:
- the **Free item** button (package + icon) next to the search, or **Sell without a sheet** when the search finds nothing;
- scanning an **unknown barcode** opens the window directly, keeping the code;
- type the **name** (optional: “Miscellaneous item”), the **price** and the **quantity**.

The receipt and the customer display show the typed name. There is **no stock movement**, VAT is the shop's default rate and the margin is not counted. Each free item is written to the **activity log**.

The manager finds these items in **Products → To register** to create their sheet (name, price and barcode already filled in) or ignore them. In Settings → Security, free items can be allowed for everyone, require a manager's or the administrator's **PIN**, or be disabled.

## Mobile payments

Orange Money, Moov Money, Sarali, Wave… are set up in Settings → Payments. The merchant QR code is shown on the customer display: the customer scans and pays, the cashier enters the reference received by SMS.

**PI-SPI (BCEAO)**: the instant payment system of every bank and every wallet in the WAEMU (Orange Money, Moov Money, Sama Money, banks…).
- In Settings → Payments → Other operators, add **PI-SPI (toutes banques)** and enter the shop's **PI-SPI alias** (36 characters). It is in your bank or wallet app: PI-SPI → Account details. You can also paste the text of your PI-SPI QR code.
- At the till, GestiMarket shows a **QR code with the exact amount and the sale reference**, also on the customer display. The customer scans it with their app, and the amount is already filled in.
- Check that the payment has arrived on the shop's phone, then confirm the sale. The sale reference is kept with the payment.
- **Print the counter QR code** gives a fixed QR code: the customer enters the amount themselves.
- PI-SPI works in CFA francs (XOF).

## Discounts and controls

- A discount above the threshold (5% by default) is approved with a **manager's PIN**.
- Removing an item or clearing the ticket can require a PIN (Settings → Security).
- The same ticket sent twice (network drop) is recorded only once.

## Other tills

The “Other tills” button shows colleagues' tickets live. A customer can be **taken over** on another till (with the PIN).

## Returns and credit notes

Sales history or Returns & credit notes: choose the sale, the returned items, then the refund: cash, **credit note** (numbered voucher, payable at the till) or on the customer's account. A damaged item is not put back in stock.

**In the figures**: the dashboard and the reports deduct a return **on the day the item is given back**, like the Z report. The revenue shown is therefore **net**; sales before returns and money given back are shown next to it. In sales by cashier, the return is deducted from the person who made the sale. An item returned damaged is a loss: its cost stays counted (“Items returned damaged”).

Up to version 0.45, returns were not deducted from the reports. An old month with returns therefore shows a **lower** figure today than before: this is the correct figure.

## Advance orders

Birthday cake, catering platter, party meal: the customer orders today and picks up later. Menu **Advance orders**, or at the till the **Make it an order** button (calendar, next to “Hold”), which takes over the cart.
- Choose the **customer** (or create them with their WhatsApp phone), the **pickup date and time**, and delivery with the address if needed.
- Add the **products**, or a **custom item** with a typed price. Each line can have a note (“write Happy birthday”, “no chili”). Add the **description** and a **photo of the model**.
- The **price is fixed** when ordering: if it changes before pickup, the order keeps its price.
- The **deposit** (cash or mobile payment) goes into the till and the Z report of the day it is received. It stays reserved for the order: it does not pay off a customer's debt. A deposit can also be added later.

Print the **order form** for the customer and the **preparation sheet** (without prices, with the photo) for the bakehouse or kitchen; **Preparation list** adds up the quantities of the orders shown. When the order is done, mark it **Ready**; **Notify** opens WhatsApp with a message ready for the customer.

The Today, Tomorrow, Upcoming, Late and Ready tabs sort the orders. The dashboard reminds you of them, and at the till the **Orders** button shows how many are to be picked up today or are late.

**Pickup**: at the till, **Orders** button, then **Pick up** on the order. The sale uses the order's prices, deducts the deposit, and the cashier collects the rest (cash with change, mobile payment, or on the customer's account). If the deposit is more than the total, the surplus stays as funds on the customer's account. Cancelling that sale puts the order back to “Ready”.

**Cancellation**: the reason is required. If there is a deposit, choose: **left on the customer's account** (they spend it at the till), **refunded** (cash from the till or mobile payment) or **kept by the shop** (compensation counted in sales). Refunding or keeping needs the PIN of a manager or the administrator.

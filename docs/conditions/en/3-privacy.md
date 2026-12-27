# Personal data

Version 2026-12-16, completed on 2026-12-21, 2026-12-22 (trial requests on the website or on WhatsApp, point 2), 2026-12-23 (Shop assistant, point 9), 2026-12-26 (WhatsApp messages from Eden Dev, points 2 to 4) and 2026-12-27 (trial questionnaire sent with your consent, points 2 and 4) · Publisher: Eden Dev, Bamako (Mali) · WhatsApp +223 97 12 62 02 · edendev.gestimarket@gmail.com · Translation: the French version prevails.

## 1. Who is responsible for what

- **The shop** is responsible for the data it records in GestiMarket: customers, debts, sales, staff. This data stays on its devices; Eden Dev has no access to it. The only exceptions, chosen by the owner: the connection to Claude or ChatGPT (point 8) and the Shop assistant (point 9).
- **Eden Dev** is responsible only for the data sent to its online services (point 2).

## 2. Data received by Eden Dev, and why

| Data | Why |
|---|---|
| Account e-mail and password (the password is kept encrypted by Supabase; Eden Dev cannot read it) | Sign-in, password recovery |
| Shop: name, owner's name, phone, country, city, address, type of business | Licence, billing, support |
| Device identifier (computed, no personal data), PC name, GestiMarket version | Link the licence to the device, know the installed version |
| Payments: plan, amount, method, transaction reference, payer's number | Activate and follow the subscription |
| Account WhatsApp number, if chosen | Sign-in, sending codes on WhatsApp |
| WhatsApp messages sent to GestiMarket's number: number and time of the last message, GestiMarket messages not delivered (never the message text) | Send a code only if the person wrote within 24 hours, as WhatsApp requires |
| Messages sent by Eden Dev on WhatsApp to the number of the card buyer or of the trial request (trial request received, voucher card, payment or download link, cancellation): number, text, time and delivery | Inform you about your trial request or your order |
| Trial questionnaire sent by Eden Dev on WhatsApp, only if you agreed to receive it: number, name, time, delivery and your answer (“Commencer”, start, or “Non merci”, no thanks) | Prepare your trial, and stop writing to you if you refuse |
| Version of the terms accepted when the account was created | Proof of acceptance |
| Server station address (if the mobile app or the Internet address is enabled) | Open the shop remotely |
| Free trial request made on the website (gestimarket.shop/en/trial) or on WhatsApp (the word TRIAL to +223 97 12 62 02): name, role, phone numbers, e-mail, shop, country, city, district, answers to the questionnaire about the shop, name typed or given to accept the terms, accepted versions and date, a fingerprint of the IP address for the website (never the address itself); on WhatsApp, the answers of a request not yet finished, kept while it is being finished | Prepare and follow up the trial, prove agreement to the terms, limit abusive submissions |
| Crash reports: error message, screen, device type, version, without any business data (can be turned off: Settings → Security) | Fix errors |
| Account log: sign-up, sign-ins (date, IP address, device type, sign-in method), password and e-mail changes, codes requested, wrong passwords or codes typed in GestiMarket (never the password or code itself) | Account security: spot hacking and warn the shop, help with sign-in problems |
| Connection to Claude or ChatGPT, if turned on: time of each question asked by the assistant, for the account (never the question or the answer) | Limit the number of questions (120 per hour) |
| Shop assistant, if turned on: date, type and status of each request, credits and cost; top-ups (price, method, reference, payer's number). Never the text, the photos or the answers | Count the credits, set limits, confirm top-ups |
| Direct payment (CinetPay): amount, reference and status of the payment at CinetPay (never the card number or PIN, typed at CinetPay) | Activate the subscription automatically |

Eden Dev never keeps sales, products, stock, customers, debts or PIN codes. If the owner turns on the connection to Claude or ChatGPT, or the Shop assistant, the information needed for a request passes through Eden Dev's services without being kept there (points 8 and 9).

## 3. Where this data is

At Supabase, in Ireland (European Union). Traffic to the shop's Internet address goes through Cloudflare; help videos and updates are downloaded from GitHub. Codes and messages sent on WhatsApp go through Meta (WhatsApp Business Platform). Direct payment goes through CinetPay. The gateway for Claude and ChatGPT (mcp.gestimarket.shop) goes through Cloudflare and Supabase. The Shop assistant goes through Supabase, then Anthropic (United States). These providers apply their own security rules.

## 4. How long

Account and payment data is kept while the account exists, then for the period required by law for accounting records. Crash reports are kept for 12 months. The time of questions asked from Claude or ChatGPT is erased after one hour. The record of Shop assistant requests is kept for 12 months. WhatsApp message records (time of the last message, messages not delivered) are erased 30 days after the last activity. Messages sent by Eden Dev on WhatsApp are erased after 90 days; if you answer “Non merci” (no thanks) to the trial questionnaire, your number and the date of this refusal are kept, only so that it is not sent to you again. The account log (sign-ins, IP addresses, devices) is kept for 6 months, then erased automatically. A trial request is kept for 12 months, then erased automatically, unless the trial leads to a subscription: it is then kept for as long as the shop subscribes; the IP address fingerprint is erased after 7 days. The answers of a request started on WhatsApp but not finished are erased 7 days after the last message, or at once if you write STOP.

## 5. Your rights

You can ask to see, correct or delete your account data, by WhatsApp (+223 97 12 62 02) or by e-mail (edendev.gestimarket@gmail.com). Deleting the account ends the licence; the shop's data stays on your devices. You can also contact Mali's personal data protection authority (APDP).

## 6. Your customers' data

If you record your customers' names, phone numbers or debts:

- tell them about it and why (credit, loyalty);
- record only what is necessary;
- correct or remove their data when they ask (customer record, then archive).

## 7. Security

- PIN codes are kept encrypted.
- Backups can be protected by a password.
- The shop's Internet address uses HTTPS.
- Every important action is logged in the activity log.
- Account sign-ins are monitored: Eden Dev is alerted to repeated password or code attempts, or to an e-mail change followed by a sign-in from a new device, and can warn you.

On the shop network, use a password-protected Wi-Fi: exchanges between the tills and the shop server are not encrypted there yet.

## 8. Connection to Claude and ChatGPT

- **Off at first**, included in the PRO and BUSINESS plans. The owner turns it on in GestiMarket (Settings → Network & mobile → Connection to Claude and ChatGPT) and chooses what the assistant can see: sales, stock and products, customers, orders, tills.
- **Connection**: the assistant (Claude, ChatGPT…) asks for consent on gestimarket.shop/autoriser/, with the shop's GestiMarket account. Only the account that owns the shop is accepted.
- **Read-only**: the assistant cannot sell, change or delete anything.
- **Path of a question**: the assistant → Eden Dev's gateway (mcp.gestimarket.shop) → the shop's server device, which checks the account, the setting and the categories before answering. The gateway keeps neither the questions nor the answers. The server device must be on, with Internet access running.
- **Customers**: their name and amounts only, never their phone number or address.
- **Assistant's publisher**: the figures asked for go to the publisher of the chosen assistant (Anthropic for Claude, OpenAI for ChatGPT…), which handles them under its own rules. Only turn on the assistant if you accept them.
- **Record**: each question is written in the shop's activity log.
- **Cutting access**: untick the box and save (immediate effect), then remove the connector in the assistant.

## 9. Shop assistant

- **Off at first**. The owner turns it on in Settings → Shop assistant, after accepting these rules, and chooses who uses it (managers, cashiers).
- **It is an artificial intelligence**: Claude, from the American company Anthropic. It can make mistakes: the person checks and confirms each proposal. The assistant cannot take a payment, cancel, refund or delete anything.
- **Path of a request**: the shop's server device → Eden Dev's service (Supabase) → Anthropic, then back.
- **What is sent**: the text typed, the photos attached, the person's role and the type of business, and only the product sheets or totals needed for the answer. For a cashier, never cost prices or margins.
- **What is never sent**: PIN codes, customers' names, phone numbers and debts, the shop's database. Do not type this information in a request, and do not photograph people, identity documents or bank cards.
- **Retention**: Eden Dev keeps the number and type of requests, not their content. Anthropic may keep a request for up to 30 days for security, and does not use it to train its models. The conversation is kept for one hour in the server device's memory, then erased.
- **Record**: each proposal is written in the shop's activity log, with the person's name.
- **Turning off the assistant**: Settings → Shop assistant (immediate effect). Free help, searched on the server device, sends nothing over the Internet.

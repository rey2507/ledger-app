# Project specification

## Purpose

A simple, voice-first ledger for Indian shopkeepers, with AI support. Users manage their records without relying on someone else.

## In scope for v1 (later phases)

- Phone-number login (OTP or Truecaller, with email as an optional backup)
- Contacts with roles (customer, supplier, distributor, stockist, other)
- Cash and credit sales
- Walk-in sales
- Purchases
- Collections and supplier payments with partial payments
- Outstanding balances with separate "owes you" and "you owe" views
- City-wise activity from known city data only
- Voice entry that creates a draft for confirmation
- Language switching at any time

## Languages

The architecture supports all 22 scheduled Indian languages. Each is released only after native-speaker testing. Default for early testing: English, Hindi, Bengali (to be confirmed).

## Open product questions

- The first five languages for an initial test group are not finalized; the current candidate set is English, Hindi, and Bengali.
- Email as an optional login backup is not finalized.
- The test group and its native-speaker validation plan are not finalized.
- The GST starting point remains to be confirmed and requires CA review.

## Later phases

- Upload-based import of statements and exports (6a)
- Account Aggregator bank data after legal review (6b)
- Official business WhatsApp API if wanted (6c)
- GST in stages (starting point: tax-ready records, to be confirmed)

## Out of scope

- Automatic reading of personal WhatsApp chats
- Automatic bank or UPI fetching without consent
- Inventory
- Payroll
- Multi-country support
- Native apps
- Family or staff access

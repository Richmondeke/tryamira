# Real estate WhatsApp desk: going live

1. **Back up the database**, then run `20261227000000_security_fix.sql` and then `20261228000000_real_estate_whatsapp.sql` from `supabase/migrations`. See `docs/security-fix.md` for the first one.
2. Set these on the server: `META_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` (any random text), `AMIRA_ENCRYPTION_KEY` (32+ random characters, never change it), `GEMINI_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and `RESEND_API_KEY` for hot-lead emails.
3. Deploy, then try **Test Chat** with real listings. It needs no WhatsApp number.
4. In Meta for Developers, add WhatsApp to your app. Set the webhook to `https://<your domain>/api/webhooks/whatsapp` with the same verify token, and subscribe to `messages`.
5. In Amira, open **Agency & WhatsApp** and paste the phone number ID, business account ID and a permanent token.

## Demo number for ads

Use a separate Amira account and a separate WhatsApp number. In **Agency & WhatsApp**, tick the demo box and add who talks to agencies. Then press **Add sample listings** on the Listings page. Agency owners are passed to that person; everyone else gets the buyer experience.

Not in this version: phone calls to leads, Instagram, message templates (needed to write to a lead after 24 hours), white-label.

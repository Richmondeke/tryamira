# Security fix: what to do

**Before you deploy**, set these on the server, or the matching feature stops working:

| Name | For |
| --- | --- |
| `VAPI_WEBHOOK_SECRET` | Any long random text. Put the same value in Vapi as the server URL secret. |
| `AMIRA_API_SECRET_KEY` | Any long random text. The only key `/api/v1` accepts. |
| `CRON_SECRET` | Any long random text. Vercel sends it to the daily job by itself. |
| `KORAPAY_SECRET_KEY`, `FLUTTERWAVE_SECRET_HASH` | Payment webhooks are refused without them. |

**Database:** run `supabase/migrations/20261227000000_security_fix.sql` in Supabase, SQL Editor.

**Check it worked:** this should return no rows.

```sql
select tablename, policyname from pg_policies
where schemaname = 'public' and policyname like 'Allow authenticated full access%';
```

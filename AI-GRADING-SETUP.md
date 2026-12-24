# CAMPUS360 AI Grading — GitHub Pages + Supabase

The hosted grading system no longer requires Render or a separate Python web server. GitHub Pages serves the existing frontend; Supabase Auth protects the Admin/Lecturer actions; Supabase Postgres stores marks; Supabase Storage stores optional result attachments; and a Supabase Edge Function calls the configured Gemini API.

## Features

- Lecturer and Admin AI grading suggestions.
- Bulk class-result extraction from CSV, TXT, JSON, PDF, and XLSX files.
- Preview before publishing, or one-step extract and publish.
- Persistent grading records in Supabase Postgres.
- Secure result attachments in a private Supabase Storage bucket.
- Student result visibility through RLS using the student's USN, rendered in the existing Student Portal results section.
- No Render service, Render disk, SQLite hosted database, or exposed AI key.

## One-time Supabase setup

1. Open the existing Supabase project used by `supabase-config.js`.
2. In **SQL Editor**, run `supabase/migrations/20261224_campus360_grading.sql`.
3. Install the Supabase CLI and sign in:

   ```bash
   npm install -g supabase
   supabase login
   ```

4. From the repository root, link the project and deploy the Edge Function:

   ```bash
   supabase link --project-ref gdecgfdgyimtkxwciart
   supabase functions deploy campus360-ai --use-api
   ```

5. Ensure the Edge Function can use the project publishable key, then create a Gemini API key in Google AI Studio and store it as a Supabase Function secret. The publishable key is public but should be set in the function environment if the project does not expose `SUPABASE_ANON_KEY` by default. Never paste the Gemini key into a website file or commit it to Git:

   ```bash
   supabase secrets set SUPABASE_PUBLISHABLE_KEY=YOUR_SUPABASE_PUBLISHABLE_KEY
   supabase secrets set GEMINI_API_KEY=YOUR_PRIVATE_GEMINI_API_KEY
   ```

   Optional model override:

   ```bash
   supabase secrets set GEMINI_MODEL=gemini-3.5-flash-lite
   ```

   Provider/model availability and free-tier quotas can change. Check the current Google AI Studio API limits before relying on the free tier.

## Free-plan and AI-provider limits

The hosting design can run without Render. Supabase currently lists a Free plan with 500 MB database, 1 GB file storage, 50,000 monthly active users, and 500,000 Edge Function invocations. Free projects may be paused after one week of inactivity, so this is suitable for a low-traffic/free deployment but is not an uptime guarantee. Check the live Supabase limits before relying on it.

The Gemini API is a separate provider. The `gemini-3.5-flash-lite` model is currently listed as an available model, but access to Gemini's free API tier is not guaranteed for every Google project/account. Check Google AI Studio's project tier before assuming AI requests will be free. Do not enable billing unless you approve possible API charges.

## Security

- The Edge Function validates the signed-in Supabase user and checks that their `profiles` row is active and has role `admin` or `lecturer`.
- Database access uses the signed-in user's JWT and RLS policies; no service-role key is used by the browser or function.
- Students can read only marks whose USN matches their active profile's `student_id`.
- The result-file bucket is private; downloads use short-lived signed URLs.
- AI API credentials belong only in Supabase Function secrets.

## Hosting

Keep the existing GitHub Pages deployment. The site URL remains:

https://devsum1614-source.github.io/campus360/

After merging the code changes, GitHub Pages will publish the frontend update. Supabase SQL migration and Edge Function deployment are separate one-time steps and must be completed before AI grading works.

## Notes

- AI output is a suggestion. Lecturers/Admins must review and approve marks before publishing.
- Gemini API free-tier availability, quotas, and model IDs are controlled by Google and are not guaranteed by CAMPUS360.
- Legacy `grading_server.py` remains in the repository for local development/reference only; the hosted frontend no longer calls the Render URL.

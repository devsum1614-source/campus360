# CAMPUS360 AI Grading & Bulk Class Result Publisher (`g4f-working`)

The grading API stores lecturer/admin-approved marks in SQLite (use a persistent Render disk for hosted deployments) and uses `g4f` (`g4f-working`) providers (`AgentTools/auto`, `Cloudflare/llama-3.3-70b`, `Cloudflare/gpt-oss-20b`, etc.) with automatic fallback—no Ollama installation and no paid API keys required.

## Features

1. **AI Bulk Class Result Publisher** (`POST /api/results/bulk-ai` & `POST /api/marks/bulk`)
   - Upload a single class result file (**CSV, Excel `.xlsx`, PDF, TXT, or JSON**) containing all students' marks.
   - `g4f` AI extracts every student's USN, student name, subject, assessment, score, max score, and remarks, validates each score, computes standing (`>= 80%` Distinction, `>= 60%` Good, `< 60%` Needs Focus), and publishes each result directly to the student it belongs to.
   - Supports 1-click **AI Extract & Publish to All Students** or 2-step **Preview AI Extraction First** -> **Publish All to Students**.
2. **Single-Response AI Grading Assistant** (`POST /api/grade/suggest`)
   - Suggests a score and evidence-based feedback from a rubric and student response for lecturer/admin review before publishing.
3. **Student Portal Visibility**
   - Every published result (score, standing, AI-assisted review feedback, and any attached marks card) immediately appears in the **Student Portal -> Marks & Results** tab filtered to that student's USN.

## Setup

1. Install Python 3.10 or later.
2. Install dependencies:

   ```powershell
   pip install g4f openpyxl pypdf
   ```

3. For local development, start the grading API (`127.0.0.1:3001`):

   ```powershell
   python grading_server.py
   ```

4. Start the main CAMPUS360 server (`127.0.0.1:5000`):

   ```powershell
   python campus360_server.py
   ```

5. Open `http://127.0.0.1:5000/campus360-lecturer-portal.html`, `http://127.0.0.1:5000/campus360-admin-portal.html`, or `http://127.0.0.1:5000/campus360-student-profile.html`.

Optional environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `CAMPUS360_GRADING_PORT` | `3001` | Grading API port |
| `CAMPUS360_GRADING_DB` | `campus360-grading.sqlite3` | SQLite results database path |
| `CAMPUS360_G4F_WORKING` | `g4f_working/working_results.txt` | Verified zero-auth `provider|model|text` list |
| `CAMPUS360_G4F_TIMEOUT` | `25` | Per-provider timeout in seconds before fallback |


## Render deployment (Admin + Lecturer, any network)

A Render Blueprint is included at `render.yaml`. Connect this repository to Render and create the service from that Blueprint (or create a Python Web Service manually).

Required Render environment variables:
- `SUPABASE_URL`: your Supabase project URL (same project used by `supabase-config.js`).
- `SUPABASE_ANON_KEY`: the Supabase publishable/anon key used by the frontend (never use a service-role key here).
- `CAMPUS360_ALLOWED_ORIGINS`: comma-separated exact frontend origins, e.g. `https://devsum1614-source.github.io`. Add any custom domain origin exactly as it appears in the browser.

The Blueprint creates a persistent disk mounted at `/var/data` for the SQLite marks database. Keep the disk attached to the service to avoid losing published marks on redeploys. The API binds to Render's `PORT` and `0.0.0.0`.

The Admin and Lecturer grading page sends the signed-in Supabase access token to the API. The API verifies that token with Supabase Auth and checks the user's active profile role on every protected request. Only active `admin` and `lecturer` profiles are allowed. The public `/api/health` endpoint is used by Render's health check.

After deploying, set `window.CAMPUS360_GRADING_API_URL` before `grading-portal.js` if your Render service has a different hostname from `https://campus360-grading.onrender.com`.

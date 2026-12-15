# CAMPUS360 local AI grading

The grading API stores lecturer/admin-approved marks in a local SQLite database and asks a local Ollama model for suggestions. Student response text is sent only to the Ollama service configured on the same machine; this feature does not use a paid or hosted AI API.

## Setup

1. Install Python 3.10 or later.
2. Install Ollama from [ollama.com](https://ollama.com/) and start its local service.
3. Pull a model, for example:

   ```powershell
   ollama pull llama3.2
   ```

4. In this folder, start the grading API:

   ```powershell
   python grading_server.py
   ```

5. In a second terminal in this folder, serve the portal pages over localhost:

   ```powershell
   python -m http.server 5500
   ```

6. Open the Lecturer or Admin portal at `http://localhost:5500/campus360-lecturer-portal.html` or `http://localhost:5500/campus360-admin-portal.html` and use **AI Grading**. The API listens only on `127.0.0.1:3001`; its database is created as `campus360-grading.sqlite3` beside the server on first start.

Optional environment settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Local Ollama endpoint |
| `OLLAMA_MODEL` | `llama3.2` | Model name already pulled in Ollama |
| `CAMPUS360_GRADING_PORT` | `3001` | Grading API port |
| `CAMPUS360_GRADING_DB` | `campus360-grading.sqlite3` beside the server | SQLite database path |

Use `/api/health` on port 3001 to see whether Ollama is reachable. If it is unavailable, manual grading and result publishing still work; AI suggestions show a setup error.

## Review and results

AI output is only a recommendation. A lecturer or admin must review and explicitly publish the score. The API validates the score range and computes standing using the existing portal thresholds (80% for Distinction, 60% for Good, otherwise Needs Focus); model-generated totals or standing are ignored. Results are upserted by student USN, subject code, and assessment.

The current portal data has no rubric model and assignment submissions expose file paths rather than response text. The grading form therefore accepts a rubric and response text directly. Existing manual result-file attachments are retained in SQLite and served only through the local grading API.

## Deployment limitation

This folder does not contain the existing authentication/database backends, so the new service is loopback-only and suitable for local development, not a shared production deployment. Before exposing it to a network, integrate it with CAMPUS360's authenticated backend and role authorization rather than relying on browser-side portal controls.

The SQLite file contains student identifiers, marks, feedback, and any attached result files. Keep it private, back it up according to institutional policy, and exclude it from source control.

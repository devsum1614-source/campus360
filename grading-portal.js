(function () {
  'use strict';

  const role = document.body.dataset.portalRole;
  const getSupabase = () => {
    const client = window.Campus360Supabase && window.Campus360Supabase.getClient();
    if (!client) throw new Error("Supabase is not configured. Refresh and sign in again.");
    return client;
  };
  const EDGE_FUNCTION = "campus360-ai";
  let adminAiSuggestion = false;
  let lecturerSuggestionContext = null;
  let adminSuggestionContext = null;
  let cachedMarks = [];
  let bulkExtractedByRole = { lecturer: [], admin: [] };

  function toMark(row) {
    return {
      id: row.id, usn: row.usn, studentName: row.student_name || "",
      subject: row.subject, subject_name: row.subject_name || "",
      test_type: row.assessment, assessment: row.assessment,
      score: Number(row.score), max_score: Number(row.max_score),
      standing: row.standing, feedback: row.feedback || "",
      approvedBy: row.approved_by || "", aiAssisted: Boolean(row.ai_assisted),
      file_name: row.file_name || "", file_path: row.file_path || "",
      createdAt: row.created_at
    };
  }
  async function request(path, options) {
    const opts = Object.assign({ method: "GET" }, options || {});
    const method = String(opts.method || "GET").toUpperCase();
    const client = getSupabase();
    const { data: sessionData, error: sessionError } = await client.auth.getSession();
    if (sessionError || !sessionData.session) throw new Error("Your Campus360 session has expired. Please sign in again.");
    const body = opts.body ? JSON.parse(opts.body) : {};
    if (path === "/health") {
      const { data, error } = await client.functions.invoke(EDGE_FUNCTION, { body: { action: "health", role } });
      if (error) throw new Error(error.message || "AI function is unavailable.");
      return data;
    }
    if (path === "/grade/suggest" || path === "/results/bulk-ai") {
      const action = path === "/grade/suggest" ? "grade-suggest" : "bulk-extract";
      const { data, error } = await client.functions.invoke(EDGE_FUNCTION, {
        body: Object.assign({}, body, { action, role })
      });
      if (error) throw new Error(error.message || "AI request failed.");
      if (data && data.error) throw new Error(data.error);
      return data;
    }
    if (path === "/marks" && method === "GET") {
      const url = new URLSearchParams(path.split("?")[1] || "");
      let query = client.from("marks").select("*").order("created_at", { ascending: false });
      const search = url.get("search");
      if (search) query = query.or(`usn.ilike.%${search}%,subject.ilike.%${search}%`);
      const { data, error } = await query;
      if (error) throw error;
      return { marks: (data || []).map(toMark) };
    }
    if (path === "/marks" && method === "POST") {
      if (body.approved !== true) throw new Error("Review the mark and confirm approval before publishing.");
      let filePath = "";
      if (body.fileData && body.fileName) {
        const bytes = Uint8Array.from(atob(body.fileData), c => c.charCodeAt(0));
        filePath = `${String(body.usn || "").toUpperCase()}/${crypto.randomUUID()}_${String(body.fileName).replace(/[^a-zA-Z0-9._-]/g, "_")}`;
        const { error: uploadError } = await client.storage.from("campus360-results").upload(filePath, new Blob([bytes]), { upsert: true });
        if (uploadError) throw uploadError;
      }
      const row = {
        usn: String(body.usn || "").trim().toUpperCase(),
        student_name: body.studentName || "", subject: String(body.subject || "").trim().toUpperCase(),
        subject_name: body.subjectName || "", assessment: body.assessment || "",
        score: Number(body.score), max_score: Number(body.maxScore),
        standing: body.standing && body.standing !== "Auto" ? body.standing : (Number(body.score) / Number(body.maxScore) >= .8 ? "Distinction" : Number(body.score) / Number(body.maxScore) >= .6 ? "Good" : "Needs Focus"),
        feedback: body.feedback || "", approved_by: body.approvedBy || role,
        ai_assisted: body.aiAssisted === true, file_name: body.fileName || "", file_path: filePath
      };
      const { data, error } = await client.from("marks").upsert(row, { onConflict: "usn,subject,assessment" }).select("*").single();
      if (error) throw error;
      return { mark: toMark(data) };
    }
    if (path === "/marks/bulk" && method === "POST") {
      if (body.approved !== true || !Array.isArray(body.results) || !body.results.length) throw new Error("Confirm approval and provide student results.");
      const rows = body.results.map(r => ({
        usn: String(r.usn || "").trim().toUpperCase(), student_name: r.studentName || "",
        subject: String(r.subject || "").trim().toUpperCase(), subject_name: r.subjectName || "",
        assessment: r.assessment || "", score: Number(r.score), max_score: Number(r.maxScore),
        standing: r.standing || (Number(r.score) / Number(r.maxScore) >= .8 ? "Distinction" : Number(r.score) / Number(r.maxScore) >= .6 ? "Good" : "Needs Focus"),
        feedback: r.feedback || "", approved_by: body.approvedBy || role, ai_assisted: r.aiAssisted !== false
      }));
      const { data, error } = await client.from("marks").upsert(rows, { onConflict: "usn,subject,assessment" }).select("*");
      if (error) throw error;
      return { ok: true, publishedCount: data.length, marks: data.map(toMark) };
    }
    const deleteMatch = path.match(/^\/marks\/(\d+)$/);
    if (deleteMatch && method === "DELETE") {
      const { error } = await client.from("marks").delete().eq("id", Number(deleteMatch[1]));
      if (error) throw error;
      return { deleted: true };
    }
    throw new Error("Unsupported grading operation.");
  }
  const role = document.body.dataset.portalRole;
  let adminAiSuggestion = false;
  let lecturerSuggestionContext = null;
  let adminSuggestionContext = null;
  let cachedMarks = [];
  let bulkExtractedByRole = { lecturer: [], admin: [] };

  function setStatus(id, message, healthy) {
    const element = document.getElementById(id);
    if (!element) return;
    element.textContent = message;
    element.className = healthy ? 'pill-ok' : 'mini-badge';
  }

  async function getAccessToken() {
    const client = window.Campus360Supabase && window.Campus360Supabase.getClient();
    if (!client) throw new Error("Campus360 sign-in is unavailable. Refresh and sign in again.");
    const { data, error } = await client.auth.getSession();
    if (error || !data || !data.session || !data.session.access_token) {
      throw new Error("Your Campus360 session has expired. Please sign in again.");
    }
    return data.session.access_token;
  }

  async function request(path, options) {
    const opts = Object.assign({}, options || {});
    const headers = new Headers(opts.headers || {});
    headers.set("Authorization", `Bearer ${await getAccessToken()}`);
    opts.headers = headers;
    const response = await fetch(`${API_BASE}${path}`, opts);
    let data;
    try { data = await response.json(); }
    catch (_) { throw new Error('The grading service returned an unreadable response.'); }
    if (!response.ok) throw new Error(data.error || `Grading service error (${response.status}).`);
    return data;
  }

  function jsonOptions(method, payload) {
    return {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    };
  }

  function getApprover(roleName) {
    try {
      const key = roleName === 'lecturer'
        ? 'campus360-lecturer-portal-clean-v1'
        : 'campus360-admin-portal-clean-v1';
      const state = JSON.parse(localStorage.getItem(key) || '{}');
      const identity = roleName === 'lecturer' ? state.faculty : state.admin;
      return identity && (identity.fullName || identity.staffId || identity.username) || roleName;
    } catch (_) {
      return roleName;
    }
  }

  async function publishMark(payload) {
    return request('/marks', jsonOptions('POST', Object.assign({}, payload, {
      approved: true,
      approvedBy: payload.approvedBy || getApprover(payload.role)
    })));
  }

  async function refreshMarks() {
    const result = await request('/marks');
    cachedMarks = Array.isArray(result.marks) ? result.marks : [];
    if (role === 'lecturer' && window.replaceMarksFromDatabase) {
      window.replaceMarksFromDatabase(cachedMarks);
    }
    if (role === 'admin') renderAdminMarks();
    return cachedMarks;
  }

  function fileUrl(id) {
    return `${API_BASE}/marks/${encodeURIComponent(id)}/file`;
  }

  function addCell(row, value) {
    const cell = document.createElement('td');
    cell.textContent = value == null || value === '' ? '—' : String(value);
    row.appendChild(cell);
    return cell;
  }

  function renderAdminMarks() {
    const body = document.getElementById('adminMarksTable');
    if (!body) return;
    const query = (document.getElementById('adminMarksSearch').value || '').trim().toLowerCase();
    const marks = cachedMarks.filter((mark) => !query
      || String(mark.usn).toLowerCase().includes(query)
      || String(mark.subject).toLowerCase().includes(query));
    document.getElementById('adminMarksCount').textContent = `${marks.length} Result${marks.length === 1 ? '' : 's'}`;
    body.replaceChildren();
    if (!marks.length) {
      const row = body.insertRow();
      const cell = row.insertCell();
      cell.colSpan = 6;
      cell.textContent = 'No published results found.';
      cell.style.textAlign = 'center';
      cell.style.padding = '22px';
      return;
    }
    marks.forEach((mark) => {
      const row = body.insertRow();
      addCell(row, `${mark.usn}${mark.studentName ? ` — ${mark.studentName}` : ''}`);
      addCell(row, `${mark.subject}${mark.subject_name ? ` — ${mark.subject_name}` : ''} / ${mark.assessment || mark.test_type}`);
      addCell(row, `${mark.score} / ${mark.max_score}`);
      addCell(row, mark.standing);
      addCell(row, mark.approvedBy);
      const fileCell = row.insertCell();
      if (mark.file_name) {
        const link = document.createElement('a');
        link.className = 'btn-glass btn-sm';
        link.href = fileUrl(mark.id);
        link.textContent = mark.file_name;
        link.download = mark.file_name;
        link.addEventListener("click", async (event) => {
          event.preventDefault();
          try {
            const client = getSupabase();
            const { data, error } = await client.storage.from("campus360-results").createSignedUrl(mark.file_path, 60);
            if (error || !data?.signedUrl) throw new Error(error?.message || "Could not create a secure download link.");
            const response = await fetch(data.signedUrl);
            if (!response.ok) throw new Error(`Download failed (${response.status}).`);
            const blob = await response.blob();
            const objectUrl = URL.createObjectURL(blob);
            const download = document.createElement("a");
            download.href = objectUrl;
            download.download = mark.file_name;
            document.body.appendChild(download);
            download.click();
            download.remove();
            URL.revokeObjectURL(objectUrl);
          } catch (error) {
            setStatus("adminGradingStatus", error.message, false);
          }
        });
        fileCell.appendChild(link);
      } else {
        fileCell.textContent = '—';
      }
    });
  }

  function lecturerPayload() {
    return {
      role: 'lecturer',
      usn: document.getElementById('markUsn').value.trim().toUpperCase(),
      subject: document.getElementById('markSub').value.trim().toUpperCase(),
      subjectName: document.getElementById('markSubName').value.trim(),
      assessment: document.getElementById('markType').value,
      maxScore: Number(document.getElementById('markMaxScore').value || 30),
    };
  }

  function lecturerContext() {
    return JSON.stringify(Object.assign(lecturerPayload(), {
      rubric: document.getElementById('lecturerRubric').value,
      response: document.getElementById('lecturerResponse').value.trim()
    }));
  }

  function adminContext() {
    return JSON.stringify({
      usn: document.getElementById('adminGradeUsn').value.trim().toUpperCase(),
      studentName: document.getElementById('adminGradeStudentName').value.trim(),
      subject: document.getElementById('adminGradeSubject').value.trim().toUpperCase(),
      subjectName: document.getElementById('adminGradeSubjectName').value.trim(),
      assessment: document.getElementById('adminGradeAssessment').value.trim(),
      maxScore: Number(document.getElementById('adminGradeMaxScore').value),
      rubric: document.getElementById('adminGradeRubric').value,
      response: document.getElementById('adminGradeResponse').value.trim()
    });
  }

  async function suggestLecturer() {
    const responseText = document.getElementById('lecturerResponse').value.trim();
    if (!responseText) {
      setStatus('lecturerGradingStatus', 'Enter student response text first.', false);
      return;
    }
    lecturerSuggestionContext = null;
    document.getElementById('markScore').value = '';
    document.getElementById('markFeedback').value = '';
    document.getElementById('markAiAssisted').value = 'false';
    const button = document.querySelector('#panel-3 button[onclick*="suggestLecturer"]');
    if (button) button.disabled = true;
    setStatus('lecturerGradingStatus', 'Generating AI grading suggestion…', false);
    try {
      const result = await request('/grade/suggest', jsonOptions('POST', Object.assign(lecturerPayload(), {
        rubric: document.getElementById('lecturerRubric').value,
        response: responseText
      })));
      const suggestion = result.suggestion;
      document.getElementById('markScore').value = suggestion.score;
      document.getElementById('markStatus').value = 'Auto';
      document.getElementById('markFeedback').value = suggestion.feedback;
      document.getElementById('markAiAssisted').value = 'true';
      lecturerSuggestionContext = lecturerContext();
      const summary = document.getElementById('lecturerSuggestion');
      summary.hidden = false;
      summary.textContent = `Suggested ${suggestion.score}/${lecturerPayload().maxScore} • ${suggestion.standing}. Review the score and feedback in the result form, then publish when ready.`;
      setStatus('lecturerGradingStatus', `Suggestion ready (${result.model})`, true);
    } catch (error) {
      setStatus('lecturerGradingStatus', error.message, false);
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function suggestAdmin() {
    const responseText = document.getElementById('adminGradeResponse').value.trim();
    if (!responseText) {
      setStatus('adminGradingStatus', 'Enter student response text first.', false);
      return;
    }
    adminAiSuggestion = false;
    adminSuggestionContext = null;
    document.getElementById('adminGradeScore').value = '';
    document.getElementById('adminGradeFeedback').value = '';
    const button = document.getElementById('adminSuggestGradeBtn');
    button.disabled = true;
    setStatus('adminGradingStatus', 'Generating AI grading suggestion…', false);
    try {
      const result = await request('/grade/suggest', jsonOptions('POST', {
        role: 'admin',
        approvedBy: getApprover('admin'),
        usn: document.getElementById('adminGradeUsn').value.trim().toUpperCase(),
        studentName: document.getElementById('adminGradeStudentName').value.trim(),
        subject: document.getElementById('adminGradeSubject').value.trim().toUpperCase(),
        subjectName: document.getElementById('adminGradeSubjectName').value.trim(),
        assessment: document.getElementById('adminGradeAssessment').value.trim(),
        maxScore: Number(document.getElementById('adminGradeMaxScore').value),
        rubric: document.getElementById('adminGradeRubric').value,
        response: responseText
      }));
      document.getElementById('adminGradeScore').value = result.suggestion.score;
      document.getElementById('adminGradeFeedback').value = result.suggestion.feedback;
      adminAiSuggestion = true;
      adminSuggestionContext = adminContext();
      setStatus('adminGradingStatus', `Suggestion ready (${result.model}) • ${result.suggestion.standing}`, true);
    } catch (error) {
      setStatus('adminGradingStatus', error.message, false);
    } finally {
      button.disabled = false;
    }
  }

  async function publishAdminMark() {
    if (adminAiSuggestion && adminSuggestionContext !== adminContext()) {
      adminAiSuggestion = false;
      adminSuggestionContext = null;
      document.getElementById('adminGradeScore').value = '';
      document.getElementById('adminGradeFeedback').value = '';
      setStatus('adminGradingStatus', 'Assessment details changed. Generate a fresh suggestion or enter a score manually.', false);
      return;
    }
    const payload = {
      role: 'admin',
      usn: document.getElementById('adminGradeUsn').value.trim().toUpperCase(),
      studentName: document.getElementById('adminGradeStudentName').value.trim(),
      subject: document.getElementById('adminGradeSubject').value.trim().toUpperCase(),
      subjectName: document.getElementById('adminGradeSubjectName').value.trim(),
      assessment: document.getElementById('adminGradeAssessment').value.trim(),
      maxScore: Number(document.getElementById('adminGradeMaxScore').value),
      score: Number(document.getElementById('adminGradeScore').value),
      feedback: document.getElementById('adminGradeFeedback').value.trim(),
      aiAssisted: adminAiSuggestion
    };
    const button = document.getElementById('adminPublishGradeBtn');
    button.disabled = true;
    try {
      await publishMark(payload);
      document.getElementById('adminGradeScore').value = '';
      document.getElementById('adminGradeFeedback').value = '';
      adminAiSuggestion = false;
      adminSuggestionContext = null;
      setStatus('adminGradingStatus', 'Approved and saved to the results database.', true);
      try {
        await refreshMarks();
      } catch (error) {
        setStatus('adminGradingStatus', `Result saved, but the list could not refresh: ${error.message}`, false);
      }
    } catch (error) {
      setStatus('adminGradingStatus', `Result not saved: ${error.message}`, false);
    } finally {
      button.disabled = false;
    }
  }

  async function deleteMark(id) {
    await request(`/marks/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const str = String(reader.result || '');
        const idx = str.indexOf(',');
        resolve(idx >= 0 ? str.slice(idx + 1) : str);
      };
      reader.onerror = () => reject(new Error('Could not read the selected file.'));
      reader.readAsDataURL(file);
    });
  }

  function renderBulkPreview(roleName, rows, published) {
    const prefix = roleName === 'lecturer' ? 'lecturerBulk' : 'adminBulk';
    const wrap = document.getElementById(`${prefix}PreviewWrap`);
    const body = document.getElementById(`${prefix}PreviewBody`);
    const countEl = document.getElementById(`${prefix}PreviewCount`);
    const pubBtn = document.getElementById(`${prefix}PublishBtn`);
    if (!wrap || !body) return;
    wrap.hidden = false;
    if (countEl) {
      countEl.textContent = published
        ? `${rows.length} Student Result${rows.length === 1 ? '' : 's'} Published`
        : `${rows.length} Student Result${rows.length === 1 ? '' : 's'} Extracted`;
    }
    if (pubBtn) pubBtn.hidden = Boolean(published || !rows.length);
    body.replaceChildren();
    rows.forEach((item) => {
      const tr = body.insertRow();
      addCell(tr, item.usn);
      addCell(tr, item.studentName || '—');
      addCell(tr, `${item.subject}${item.subjectName ? ` — ${item.subjectName}` : ''}`);
      addCell(tr, item.assessment);
      addCell(tr, `${item.score} / ${item.maxScore}`);
      addCell(tr, item.standing);
      addCell(tr, item.feedback || '—');
    });
  }

  async function processBulkResultFile(roleName, autoPublish) {
    const prefix = roleName === 'lecturer' ? 'lecturerBulk' : 'adminBulk';
    const fileInput = document.getElementById(`${prefix}File`);
    const statusId = `${prefix}Status`;
    const file = fileInput && fileInput.files && fileInput.files[0];
    if (!file) {
      setStatus(statusId, 'Choose a class result file (CSV, XLSX, PDF, TXT, or JSON) first.', false);
      return;
    }
    const extractBtn = document.getElementById(`${prefix}ExtractBtn`);
    const autoBtn = document.getElementById(`${prefix}AutoPublishBtn`);
    if (extractBtn) extractBtn.disabled = true;
    if (autoBtn) autoBtn.disabled = true;
    setStatus(statusId, autoPublish
      ? `Analyzing "${file.name}" with AI and publishing to all students…`
      : `Analyzing "${file.name}" with AI…`, false);

    try {
      const fileData = await readFileAsBase64(file);
      const payload = {
        role: roleName,
        approvedBy: getApprover(roleName),
        fileName: file.name,
        fileData,
        defaultSubject: (document.getElementById(`${prefix}Subject`)?.value || '').trim().toUpperCase(),
        defaultSubjectName: (document.getElementById(`${prefix}SubjectName`)?.value || '').trim(),
        defaultAssessment: (document.getElementById(`${prefix}Assessment`)?.value || 'IA1').trim(),
        defaultMaxScore: Number(document.getElementById(`${prefix}MaxScore`)?.value || 30),
        autoPublish: Boolean(autoPublish)
      };
      const res = await request('/results/bulk-ai', jsonOptions('POST', payload));
      const rows = Array.isArray(res.results) ? res.results : [];
      bulkExtractedByRole[roleName] = rows;
      renderBulkPreview(roleName, rows, Boolean(res.published));
      if (res.published) {
        await refreshMarks();
        setStatus(
          statusId,
          `Published ${res.publishedCount} student result${res.publishedCount === 1 ? '' : 's'} to their respective student portals (${res.model}).`,
          true
        );
      } else {
        setStatus(
          statusId,
          `Extracted ${res.extractedCount} student result${res.extractedCount === 1 ? '' : 's'} (${res.model}). Review below and click Publish All.`,
          true
        );
      }
    } catch (error) {
      setStatus(statusId, error.message, false);
    } finally {
      if (extractBtn) extractBtn.disabled = false;
      if (autoBtn) autoBtn.disabled = false;
    }
  }

  async function publishBulkPreview(roleName) {
    const prefix = roleName === 'lecturer' ? 'lecturerBulk' : 'adminBulk';
    const statusId = `${prefix}Status`;
    const rows = bulkExtractedByRole[roleName] || [];
    if (!rows.length) {
      setStatus(statusId, 'No extracted results to publish.', false);
      return;
    }
    const pubBtn = document.getElementById(`${prefix}PublishBtn`);
    if (pubBtn) pubBtn.disabled = true;
    try {
      const res = await request('/marks/bulk', jsonOptions('POST', {
        role: roleName,
        approved: true,
        approvedBy: getApprover(roleName),
        results: rows
      }));
      await refreshMarks();
      renderBulkPreview(roleName, rows, true);
      setStatus(
        statusId,
        `Published ${res.publishedCount} student result${res.publishedCount === 1 ? '' : 's'} to all matched students.`,
        true
      );
    } catch (error) {
      setStatus(statusId, error.message, false);
    } finally {
      if (pubBtn) pubBtn.disabled = false;
    }
  }

  window.Campus360Grading = {
    publishMark,
    refreshMarks,
    deleteMark,
    fileUrl,
    suggestLecturer,
    processBulkResultFile,
    publishBulkPreview
  };

  function initialize() {
    if (role === 'lecturer') {
      const publishButton = document.querySelector('#panel-3 button[onclick="saveMarks()"]');
      if (publishButton) publishButton.textContent = 'Review & Publish Student Result';
      ['markUsn', 'markSub', 'markSubName', 'markType', 'markMaxScore', 'lecturerRubric', 'lecturerResponse'].forEach((id) => {
        const input = document.getElementById(id);
        input.addEventListener('input', () => {
          if (lecturerSuggestionContext !== null && lecturerSuggestionContext !== lecturerContext()) {
            lecturerSuggestionContext = null;
            document.getElementById('markScore').value = '';
            document.getElementById('markFeedback').value = '';
            document.getElementById('markAiAssisted').value = 'false';
            setStatus('lecturerGradingStatus', 'Assessment details changed. Generate a fresh suggestion or enter a score manually.', false);
          }
        });
      });
    } else if (role === 'admin') {
      document.getElementById('adminSuggestGradeBtn').addEventListener('click', suggestAdmin);
      document.getElementById('adminPublishGradeBtn').addEventListener('click', publishAdminMark);
      document.getElementById('adminMarksSearch').addEventListener('input', renderAdminMarks);
      ['adminGradeUsn', 'adminGradeStudentName', 'adminGradeSubject', 'adminGradeSubjectName', 'adminGradeAssessment', 'adminGradeMaxScore', 'adminGradeRubric', 'adminGradeResponse'].forEach((id) => {
        document.getElementById(id).addEventListener('input', () => {
          if (adminSuggestionContext !== null && adminSuggestionContext !== adminContext()) {
            adminAiSuggestion = false;
            adminSuggestionContext = null;
            document.getElementById('adminGradeScore').value = '';
            document.getElementById('adminGradeFeedback').value = '';
            setStatus('adminGradingStatus', 'Assessment details changed. Generate a fresh suggestion or enter a score manually.', false);
          }
        });
      });
    }

    request('/health').then((health) => {
      const statusId = role === 'lecturer' ? 'lecturerGradingStatus' : 'adminGradingStatus';
      const bulkStatusId = role === 'lecturer' ? 'lecturerBulkStatus' : 'adminBulkStatus';
      const ready = Boolean(health.aiAvailable || health.ollamaAvailable);
      if (ready) {
        setStatus(statusId, `AI ready (${health.model})`, true);
        setStatus(bulkStatusId, `g4f AI ready (${health.model})`, true);
      } else {
        setStatus(statusId, `AI is unavailable. Configure the Supabase GEMINI_API_KEY secret; manual grading is still available.`, false);
        setStatus(bulkStatusId, `AI is unavailable. Configure the Supabase GEMINI_API_KEY secret.`, false);
      }
    }).catch((error) => {
      const statusId = role === 'lecturer' ? 'lecturerGradingStatus' : 'adminGradingStatus';
      const bulkStatusId = role === 'lecturer' ? 'lecturerBulkStatus' : 'adminBulkStatus';
      setStatus(statusId, `Grading API unavailable: ${error.message}`, false);
      setStatus(bulkStatusId, `Grading API unavailable: ${error.message}`, false);
    });

    refreshMarks().catch((error) => {
      if (role === 'lecturer') {
        setStatus('lecturerGradingStatus', `Results database unavailable: ${error.message}`, false);
      } else {
        setStatus('adminGradingStatus', `Results database unavailable: ${error.message}`, false);
        const body = document.getElementById('adminMarksTable');
        const row = body.insertRow();
        const cell = row.insertCell();
        cell.colSpan = 6;
        cell.textContent = `Could not load published results: ${error.message}`;
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize);
  } else {
    initialize();
  }
})();

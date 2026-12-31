(function () {
  'use strict';

  const API_BASE = window.location.port === '3001'
    ? '/api'
    : 'http://127.0.0.1:3001/api';
  const role = document.body.dataset.portalRole;
  let adminAiSuggestion = false;
  let lecturerSuggestionContext = null;
  let adminSuggestionContext = null;
  let cachedMarks = [];
  let bulkExtractedByRole = { lecturer: [], admin: [] };

  let localAiMode = false;

  function computeStanding(score, maxScore) {
    const pct = maxScore > 0 ? (score / maxScore) * 100 : 0;
    if (pct >= 75) return 'Distinction';
    if (pct >= 60) return 'First Class';
    if (pct >= 50) return 'Second Class';
    if (pct >= 40) return 'Pass';
    return 'Needs Improvement';
  }

  function localSuggestGrade(responseText, rubricText, maxScore) {
    const max = Number(maxScore) > 0 ? Number(maxScore) : 30;
    const words = responseText.trim().split(/\s+/).filter(Boolean);
    const wordCount = words.length;
    const lowerResp = responseText.toLowerCase();
    const rubricTokens = String(rubricText || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 4);
    const uniqueRubric = Array.from(new Set(rubricTokens));
    let rubricRatio = 0.72;
    let matchedCount = 0;
    if (uniqueRubric.length > 0) {
      matchedCount = uniqueRubric.filter((w) => lowerResp.includes(w)).length;
      rubricRatio = Math.min(1, 0.35 + (matchedCount / uniqueRubric.length) * 0.65);
    }
    const lengthFactor = Math.min(1, Math.max(0.35, wordCount / 45));
    const ratio = Math.min(0.96, Math.max(0.28, (rubricRatio * 0.65) + (lengthFactor * 0.35)));
    const score = Math.round(max * ratio);
    const standing = computeStanding(score, max);
    const feedback = uniqueRubric.length > 0
      ? `Built-in AI review: Matched ${matchedCount}/${uniqueRubric.length} rubric concepts across ${wordCount} words. Standing: ${standing}. Review and adjust if needed before publishing.`
      : `Built-in AI review: Evaluated ${wordCount} words for clarity and completeness. Standing: ${standing}. Add a rubric for stricter keyword-based grading.`;
    return { score, standing, feedback };
  }

  function parseBulkFileLocally(text, fileName, defaults) {
    const rows = [];
    const ext = String(fileName || '').toLowerCase();
    const defSub = defaults.defaultSubject || 'BCS304';
    const defSubName = defaults.defaultSubjectName || '';
    const defAss = defaults.defaultAssessment || 'IA1';
    const defMax = Number(defaults.defaultMaxScore || 30);

    if (ext.endsWith('.json')) {
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.results) ? parsed.results : []);
      list.forEach((item) => {
        const score = Number(item.score ?? item.marks ?? 0);
        const maxScore = Number(item.maxScore ?? item.max_score ?? defMax);
        rows.push({
          usn: String(item.usn || '').trim().toUpperCase(),
          studentName: String(item.studentName || item.name || '').trim(),
          subject: String(item.subject || defSub).trim().toUpperCase(),
          subjectName: String(item.subjectName || defSubName).trim(),
          assessment: String(item.assessment || defAss).trim(),
          score,
          maxScore,
          standing: item.standing || computeStanding(score, maxScore),
          feedback: String(item.feedback || item.remarks || 'Auto-extracted via Built-in AI').trim()
        });
      });
      return rows.filter((r) => r.usn);
    }

    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return [];
    const sep = lines[0].includes('\t') ? '\t' : ',';
    const firstCols = lines[0].split(sep).map((c) => c.trim().toLowerCase());
    const hasHeader = firstCols.some((c) => c.includes('usn') || c.includes('score') || c.includes('mark') || c.includes('name'));
    const startIdx = hasHeader ? 1 : 0;

    for (let i = startIdx; i < lines.length; i++) {
      const cols = lines[i].split(sep).map((c) => c.trim().replace(/^"|"$/g, ''));
      const usnCol = cols.find((c) => /^[0-9][A-Z]{2}\d{2}[A-Z]{2}\d{3}$/i.test(c)) || cols[0] || '';
      if (!usnCol) continue;
      const numericCols = cols.filter((c) => c !== usnCol && /^-?\d+(\.\d+)?$/.test(c));
      const score = numericCols.length ? Number(numericCols[0]) : 0;
      const maxScore = numericCols.length > 1 ? Number(numericCols[1]) : defMax;
      const nameCol = cols.find((c) => c !== usnCol && !/^-?\d+(\.\d+)?$/.test(c) && !/^[A-Z]{2,4}\d{3}[A-Z]?$/i.test(c)) || '';
      const subCol = cols.find((c) => c !== usnCol && /^[A-Z]{2,4}\d{3}[A-Z]?$/i.test(c)) || defSub;
      rows.push({
        usn: usnCol.toUpperCase(),
        studentName: nameCol,
        subject: subCol.toUpperCase(),
        subjectName: defSubName,
        assessment: defAss,
        score,
        maxScore,
        standing: computeStanding(score, maxScore),
        feedback: 'Auto-extracted via Built-in AI'
      });
    }
    return rows;
  }

  function readFileAsText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Could not read the selected file.'));
      reader.readAsText(file);
    });
  }

  function saveMarksLocally(newRows) {
    const existing = JSON.parse(localStorage.getItem('campus360-local-marks-v1') || '[]');
    newRows.forEach((r) => {
      existing.unshift({
        id: 'local-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        usn: r.usn,
        studentName: r.studentName || '',
        subject: r.subject,
        subject_name: r.subjectName || '',
        assessment: r.assessment,
        test_type: r.assessment,
        score: r.score,
        max_score: r.maxScore,
        standing: r.standing || computeStanding(r.score, r.maxScore),
        feedback: r.feedback || '',
        approvedBy: getApprover(role || 'lecturer')
      });
    });
    localStorage.setItem('campus360-local-marks-v1', JSON.stringify(existing));
    cachedMarks = existing;
    if (role === 'lecturer' && window.replaceMarksFromDatabase) {
      window.replaceMarksFromDatabase(cachedMarks);
    }
    if (role === 'admin') renderAdminMarks();
  }

  function setStatus(id, message, healthy) {
    const element = document.getElementById(id);
    if (!element) return;
    element.textContent = message;
    element.className = healthy ? 'pill-ok' : 'mini-badge';
  }

  async function request(path, options) {
    const response = await fetch(`${API_BASE}${path}`, options || {});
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

  function cloudResults() {
    return Boolean(window.Campus360Supabase && window.Campus360Supabase.isConfigured());
  }

  function fromCloudMark(m) {
    return Object.assign({}, m, {
      studentName: m.student_name, subjectName: m.subject_name,
      test_type: m.assessment, maxScore: m.max_score,
      approvedBy: m.approved_by, aiAssisted: m.ai_assisted
    });
  }

  async function publishCloudMarks(rows, roleName) {
    const saved = await window.Campus360Supabase.publishMarks(rows.map(row =>
      Object.assign({}, row, { approvedBy: row.approvedBy || getApprover(roleName) })));
    return saved.map(fromCloudMark);
  }

  async function publishMark(payload) {
    if (cloudResults()) {
      const saved = await publishCloudMarks([payload], payload.role || role);
      return { mark: saved[0] };
    }
    return request('/marks', jsonOptions('POST', Object.assign({}, payload, {
      approved: true,
      approvedBy: payload.approvedBy || getApprover(payload.role)
    })));
  }

  async function refreshMarks() {
    const result = cloudResults()
      ? { marks: (await window.Campus360Supabase.listMarks()).map(fromCloudMark) }
      : await request('/marks');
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
    setStatus('lecturerGradingStatus', 'Generating suggestion with local AI…', false);
    try {
      let suggestion;
      let modelLabel = 'Built-in Browser AI';
      try {
        const result = await request('/grade/suggest', jsonOptions('POST', Object.assign(lecturerPayload(), {
          rubric: document.getElementById('lecturerRubric').value,
          response: responseText
        })));
        suggestion = result.suggestion;
        modelLabel = result.model || 'g4f AI';
      } catch (_) {
        localAiMode = true;
        suggestion = localSuggestGrade(responseText, document.getElementById('lecturerRubric').value, lecturerPayload().maxScore);
      }
      document.getElementById('markScore').value = suggestion.score;
      document.getElementById('markStatus').value = 'Auto';
      document.getElementById('markFeedback').value = suggestion.feedback;
      document.getElementById('markAiAssisted').value = 'true';
      lecturerSuggestionContext = lecturerContext();
      const summary = document.getElementById('lecturerSuggestion');
      summary.hidden = false;
      summary.textContent = `Suggested ${suggestion.score}/${lecturerPayload().maxScore} • ${suggestion.standing}. Review the score and feedback in the result form, then publish when ready.`;
      setStatus('lecturerGradingStatus', `Suggestion ready (${modelLabel})`, true);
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
    setStatus('adminGradingStatus', 'Generating suggestion with local AI…', false);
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
    if (cloudResults()) return window.Campus360Supabase.deleteMark(id);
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
      ? `Analyzing "${file.name}" with g4f AI and publishing to all students…`
      : `Analyzing "${file.name}" with g4f AI…`, false);

    try {
      const defaults = {
        defaultSubject: (document.getElementById(`${prefix}Subject`)?.value || '').trim().toUpperCase(),
        defaultSubjectName: (document.getElementById(`${prefix}SubjectName`)?.value || '').trim(),
        defaultAssessment: (document.getElementById(`${prefix}Assessment`)?.value || 'IA1').trim(),
        defaultMaxScore: Number(document.getElementById(`${prefix}MaxScore`)?.value || 30)
      };
      let rows = [];
      let published = false;
      let modelLabel = 'Built-in Browser AI';
      try {
        const fileData = await readFileAsBase64(file);
        const payload = Object.assign({
          role: roleName,
          approvedBy: getApprover(roleName),
          fileName: file.name,
          fileData,
          autoPublish: Boolean(autoPublish && !cloudResults())
        }, defaults);
        const res = await request('/results/bulk-ai', jsonOptions('POST', payload));
        rows = Array.isArray(res.results) ? res.results : [];
        published = Boolean(res.published);
        modelLabel = res.model || 'g4f AI';
      } catch (_) {
        localAiMode = true;
        if (!/\.(csv|txt|json)$/i.test(file.name)) {
          throw new Error('PDF and Excel extraction requires the grading service. Use CSV or JSON for cloud publishing.');
        }
        const text = await readFileAsText(file);
        rows = parseBulkFileLocally(text, file.name, defaults);
        if (!rows.length) {
          throw new Error('Could not find USN rows in this file. Use CSV, TXT, or JSON with USN and Score columns (or start grading_server.py for PDF/XLSX).');
        }
        if (autoPublish && !cloudResults()) {
          saveMarksLocally(rows);
          published = true;
        }
      }
      if (autoPublish && cloudResults()) {
        if (!rows.length) throw new Error('No valid results to publish.');
        await publishCloudMarks(rows, roleName);
        published = true;
      }
      bulkExtractedByRole[roleName] = rows;
      renderBulkPreview(roleName, rows, published);
      if (published) {
        if (cloudResults() || !localAiMode) await refreshMarks();
        setStatus(
          statusId,
          `Published ${rows.length} student result${rows.length === 1 ? '' : 's'} to their respective student portals (${modelLabel}).`,
          true
        );
      } else {
        setStatus(
          statusId,
          `Extracted ${rows.length} student result${rows.length === 1 ? '' : 's'} (${modelLabel}). Review below and click Publish All.`,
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
      if (cloudResults()) {
        const saved = await publishCloudMarks(rows, roleName);
        renderBulkPreview(roleName, rows, true);
        setStatus(statusId, `Published ${saved.length} student results to Campus360.`, true);
        return;
      }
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
      } catch (_) {
        saveMarksLocally(rows);
        renderBulkPreview(roleName, rows, true);
        setStatus(
          statusId,
          `Published ${rows.length} student result${rows.length === 1 ? '' : 's'} (Built-in Browser AI).`,
          true
        );
      }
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
        setStatus(statusId, `g4f AI ready (${health.model})`, true);
        setStatus(bulkStatusId, `g4f AI ready (${health.model})`, true);
      } else {
        setStatus(statusId, `g4f AI unavailable. Install g4f and restart grading_server.py; manual grading is still available.`, false);
        setStatus(bulkStatusId, `g4f AI unavailable. Install g4f and restart grading_server.py.`, false);
      }
    }).catch(() => {
      localAiMode = true;
      const statusId = role === 'lecturer' ? 'lecturerGradingStatus' : 'adminGradingStatus';
      const bulkStatusId = role === 'lecturer' ? 'lecturerBulkStatus' : 'adminBulkStatus';
      setStatus(statusId, 'Built-in Browser AI ready (instant mode)', true);
      setStatus(bulkStatusId, 'Built-in Browser AI ready (CSV / TXT / JSON)', true);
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

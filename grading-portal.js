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
    await request(`/marks/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  window.Campus360Grading = {
    publishMark,
    refreshMarks,
    deleteMark,
    fileUrl,
    suggestLecturer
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
      if (health.ollamaAvailable) {
        setStatus(statusId, `Local AI ready (${health.model})`, true);
      } else {
        setStatus(statusId, `Ollama not running. Start Ollama and pull ${health.model}; manual grading is still available.`, false);
      }
    }).catch((error) => {
      const statusId = role === 'lecturer' ? 'lecturerGradingStatus' : 'adminGradingStatus';
      setStatus(statusId, `Grading API unavailable: ${error.message}`, false);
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

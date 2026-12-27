/**
 * CAMPUS360 – Shared Supabase Configuration & Client Helper
 *
 * 1. Create a project at https://supabase.com/dashboard
 * 2. Run supabase-schema.sql in the Supabase SQL Editor
 * 3. Paste your Project URL and Publishable / Anon Key below
 */
(function (global) {
  const SUPABASE_URL = 'https://gdecgfdgyimtkxwciart.supabase.co';
  const SUPABASE_ANON_KEY = 'sb_publishable_Q-mHtkG4AmgsGDEwyIbrdg_7iEHjKdN';

  let _client = null;

  function isConfigured() {
    return (
      Boolean(SUPABASE_URL && SUPABASE_ANON_KEY) &&
      !SUPABASE_URL.includes('YOUR_SUPABASE') &&
      !SUPABASE_ANON_KEY.includes('YOUR_SUPABASE') &&
      typeof global.supabase !== 'undefined'
    );
  }

  function getClient() {
    if (!isConfigured()) return null;
    if (!_client) {
      _client = global.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    }
    return _client;
  }

  async function signIn(email, password, expectedRole) {
    const sb = getClient();
    if (!sb) return { ok: false, unconfigured: true, message: 'Supabase not configured yet.' };

    let resolvedEmail = String(email || '').trim();
    // Allow students/faculty to sign in with USN or Staff ID by resolving to their email
    if (resolvedEmail && !resolvedEmail.includes('@')) {
      const upper = resolvedEmail.toUpperCase();
      try {
        const { data: match } = await sb
          .from('profiles')
          .select('email')
          .or(`student_id.ilike.${upper},username.ilike.${upper},staff_id.ilike.${upper}`)
          .limit(1)
          .maybeSingle();
        if (match && match.email) resolvedEmail = match.email;
      } catch (_) {}
    }

    const { data, error } = await sb.auth.signInWithPassword({ email: resolvedEmail, password });
    if (error || !data.user) {
      return { ok: false, message: (error && error.message) || 'Invalid email or password.' };
    }

    const { data: profile, error: profErr } = await sb
      .from('profiles')
      .select('*')
      .eq('id', data.user.id)
      .single();

    if (profErr || !profile) {
      await sb.auth.signOut();
      return { ok: false, message: 'No Campus360 profile found for this account.' };
    }
    if (!profile.is_active) {
      await sb.auth.signOut();
      return { ok: false, message: 'This account has been deactivated by the Admin.' };
    }
    if (expectedRole && profile.role !== expectedRole) {
      await sb.auth.signOut();
      return { ok: false, message: `This account is registered as "${profile.role}", not "${expectedRole}".` };
    }

    return { ok: true, user: data.user, session: data.session, profile };
  }

  async function signOut() {
    const sb = getClient();
    if (sb) await sb.auth.signOut();
  }

  async function getSessionProfile() {
    const sb = getClient();
    if (!sb) return null;
    const { data: { session } } = await sb.auth.getSession();
    if (!session || !session.user) return null;
    const { data: profile } = await sb
      .from('profiles')
      .select('*')
      .eq('id', session.user.id)
      .single();
    if (profile && profile.role === 'student' && profile.is_active) scheduleStudentResultsHydration();
    return profile || null;
  }

  // Admin: List all users (students, lecturers, admins)
  async function listUsers() {
    const sb = getClient();
    if (!sb) return null;
    const { data, error } = await sb
      .from('profiles')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  }

  // Admin: Create Student or Lecturer account (uses isolated secondary client so Admin stays signed in)
  async function createUserAccount(payload) {
    const sb = getClient();
    if (!sb) return null;

    const { data: { session } } = await sb.auth.getSession();
    if (!session || !session.user) {
      throw new Error('Admin session expired or not signed in. Please log in via campus360-login.html?role=admin first.');
    }

    // Secondary non-persisting client prevents overwriting Admin's active session
    const tempClient = global.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    const { data: signUpData, error: signUpErr } = await tempClient.auth.signUp({
      email: payload.email,
      password: payload.password
    });
    if (signUpErr || !signUpData.user) {
      throw new Error((signUpErr && signUpErr.message) || 'Failed to create auth user.');
    }

    const row = {
      id: signUpData.user.id,
      full_name: payload.fullName,
      username: payload.username,
      email: payload.email,
      role: payload.role,
      department: payload.department || '',
      student_id: payload.studentId || '',
      staff_id: payload.staffId || '',
      semester: payload.semester || '',
      section: payload.section || '',
      is_active: true
    };

    const { data: inserted, error: profErr } = await sb
      .from('profiles')
      .insert(row)
      .select()
      .single();
    if (profErr) throw profErr;

    await sb.from('audit_logs').insert({
      actor_id: (await sb.auth.getUser()).data.user?.id || null,
      action: `Created ${payload.role} account: ${payload.username} (${payload.email})`
    });

    return inserted;
  }

  async function updateUserAccount(id, payload) {
    const sb = getClient();
    if (!sb) return null;
    const { data, error } = await sb
      .from('profiles')
      .update({
        full_name: payload.fullName,
        username: payload.username,
        email: payload.email,
        role: payload.role,
        department: payload.department || '',
        student_id: payload.studentId || '',
        staff_id: payload.staffId || '',
        semester: payload.semester || '',
        section: payload.section || ''
      })
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  async function toggleUserStatus(id, isActive) {
    const sb = getClient();
    if (!sb) return null;
    const { data, error } = await sb
      .from('profiles')
      .update({ is_active: isActive })
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  // VTU-Circle Materials (Notes)
  async function listMaterials() {
    const sb = getClient();
    if (!sb) return null;
    const { data, error } = await sb
      .from('materials')
      .select('*')
      .order('id', { ascending: true });
    if (error) throw error;
    if (document.getElementById('publishedResultsList')) {
      window.setTimeout(() => { hydrateStudentResults(); }, 0);
    }
    return data || [];
  }

  async function publishMaterial(item, file) {
    const sb = getClient();
    if (!sb) return null;

    let externalUrl = item.externalUrl || '';
    let filePath = item.file_path || '';

    if (file) {
      const safeName = `${Date.now()}_${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      const storagePath = `${item.branch}/${item.semester}/${item.subject}/${safeName}`;
      const { error: upErr } = await sb.storage
        .from('campus360-notes')
        .upload(storagePath, file, { upsert: true });
      if (upErr) throw upErr;
      const { data: pub } = sb.storage.from('campus360-notes').getPublicUrl(storagePath);
      externalUrl = pub?.publicUrl || externalUrl;
      filePath = file.name;
    }

    const user = (await sb.auth.getUser()).data.user;
    const { data, error } = await sb
      .from('materials')
      .insert({
        uploaded_by: user ? user.id : null,
        branch: item.branch,
        scheme: item.scheme,
        semester: String(item.sem),
        subject_code: item.subject,
        subject_name: item.subjectName,
        module: item.module,
        doc_type: item.doc_type,
        title: item.title,
        summary: item.summary || '',
        file_path: filePath,
        external_url: externalUrl,
        file_size: item.size || '',
        faculty_name: item.faculty || 'Faculty'
      })
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  async function removeMaterial(id) {
    const sb = getClient();
    if (!sb) return null;
    const { error } = await sb.from('materials').delete().eq('id', id);
    if (error) throw error;
  }

  // Hydrate the existing student results widgets from Supabase without changing the page layout.
  async function hydrateStudentResults() {
    const list = document.getElementById('publishedResultsList');
    if (!list) return;
    try {
      const profile = await getSessionProfile();
      if (!profile || profile.role !== 'student' || !profile.is_active) return;
      const marks = await listStudentMarks(profile.student_id || '');
      const badge = document.getElementById('publishedResultsBadge');
      if (badge) badge.textContent = `${marks.length} Published`;
      list.replaceChildren();
      if (!marks.length) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        const heading = document.createElement('strong');
        heading.textContent = 'No detailed test feedback published yet';
        empty.append(heading, document.createTextNode('When your lecturer or admin publishes graded test results, scores and feedback will appear here.'));
        list.appendChild(empty);
      } else {
        marks.forEach((mark) => {
          const item = document.createElement('div');
          item.className = 'list-item';
          const main = document.createElement('div');
          const heading = document.createElement('h4');
          heading.textContent = `${mark.subject}${mark.subject_name ? ' — ' + mark.subject_name : ''} • ${mark.assessment || 'Assessment'}`;
          const score = document.createElement('p');
          score.textContent = `Score: ${mark.score} / ${mark.max_score} • Approved by ${mark.approvedBy}${mark.aiAssisted ? ' • AI-Assisted Review' : ''}`;
          main.append(heading, score);
          if (mark.feedback) {
            const feedback = document.createElement('p');
            feedback.style.marginTop = '6px';
            feedback.style.color = 'var(--ink-700)';
            feedback.textContent = `Feedback: ${mark.feedback}`;
            main.appendChild(feedback);
          }
          const actions = document.createElement('div');
          actions.style.display = 'flex';
          actions.style.gap = '8px';
          actions.style.alignItems = 'center';
          actions.style.flexWrap = 'wrap';
          const standing = document.createElement('span');
          standing.className = 'pill-ok';
          standing.textContent = mark.standing || 'Published';
          actions.appendChild(standing);
          if (mark.file_name && mark.file_path) {
            const link = document.createElement('a');
            link.className = 'btn-glass btn-sm';
            link.href = '#';
            link.textContent = mark.file_name;
            link.addEventListener('click', async (event) => {
              event.preventDefault();
              try {
                const url = await createResultFileUrl(mark.file_path);
                if (!url) throw new Error('Could not create a secure file link.');
                const download = document.createElement('a');
                download.href = url;
                download.download = mark.file_name;
                download.rel = 'noopener';
                document.body.appendChild(download);
                download.click();
                download.remove();
              } catch (error) {
                const message = document.getElementById('toast');
                if (message) {
                  message.textContent = error.message || 'Could not download the result file.';
                  message.classList.add('visible');
                }
              }
            });
            actions.appendChild(link);
          }
          item.append(main, actions);
          list.appendChild(item);
        });
      }

      const grouped = new Map();
      const semesterRows = [];
      marks.forEach((mark) => {
        const type = String(mark.assessment || '').toLowerCase();
        if (type.includes('semester')) {
          semesterRows.push(mark);
          return;
        }
        const code = String(mark.subject || 'SUBJ').toUpperCase();
        if (!grouped.has(code)) grouped.set(code, {
          code, subject: mark.subject_name || code,
          ia1: '—', ia2: '—', ia3: '—', assign: '—',
          score: 0, max: 0, grade: mark.standing || 'Pass'
        });
        const entry = grouped.get(code);
        const scoreText = `${mark.score}/${mark.max_score}`;
        if (type === 'ia1' || type === 'ia-1') entry.ia1 = scoreText;
        else if (type === 'ia2' || type === 'ia-2') entry.ia2 = scoreText;
        else if (type === 'ia3' || type === 'ia-3') entry.ia3 = scoreText;
        else entry.assign = `${mark.assessment}: ${scoreText}`;
        entry.score += Number(mark.score || 0);
        entry.max += Number(mark.max_score || 0);
        entry.grade = mark.standing || entry.grade;
      });
      const body = document.getElementById('internalMarksBody');
      if (body) {
        body.replaceChildren();
        const rows = Array.from(grouped.values());
        if (!rows.length) {
          const tr = body.insertRow();
          const td = tr.insertCell();
          td.colSpan = 8;
          td.style.textAlign = 'center';
          td.style.padding = '22px';
          td.textContent = 'No internal assessment marks published yet. Marks entered by your subject lecturers will appear here.';
        } else {
          rows.forEach((entry) => {
            const tr = body.insertRow();
            [entry.code, entry.subject, entry.ia1, entry.ia2, entry.ia3, entry.assign, `${entry.score}/${entry.max}`, entry.grade].forEach((value) => {
              const td = tr.insertCell();
              td.textContent = String(value);
            });
          });
        }
      }
      const semesterBody = document.getElementById('semesterResultsBody');
      if (semesterBody && semesterRows.length) {
        semesterBody.replaceChildren();
        semesterRows.forEach((mark) => {
          const tr = semesterBody.insertRow();
          const percentage = mark.max_score ? `${Math.round((Number(mark.score) / Number(mark.max_score)) * 100)}%` : '—';
          [
            mark.subject_name || mark.subject || 'Semester',
            mark.createdAt ? String(mark.createdAt).slice(0, 4) : 'Current',
            mark.max_score || '—',
            mark.score,
            percentage,
            mark.standing || 'Pass'
          ].forEach((value) => {
            const td = tr.insertCell();
            td.textContent = String(value);
          });
        });
      }
    } catch (error) {
      console.warn('CAMPUS360 student marks could not be loaded from Supabase:', error);
    }
  }

  function scheduleStudentResultsHydration() {
    if (!document.getElementById('publishedResultsList')) return;
    window.setTimeout(() => { hydrateStudentResults(); }, 1500);
  }

  // Student portal: published assessment results, protected by marks-table RLS.
  async function listStudentMarks(studentId) {
    const sb = getClient();
    if (!sb) return [];
    let query = sb.from('marks').select('*').order('created_at', { ascending: false });
    if (studentId) query = query.eq('usn', String(studentId).trim().toUpperCase());
    const { data, error } = await query;
    if (error) throw error;
    return (data || []).map((r) => ({
      id: r.id, usn: r.usn, studentName: r.student_name || '',
      subject: r.subject, subject_name: r.subject_name || '',
      test_type: r.assessment, assessment: r.assessment,
      score: Number(r.score), max_score: Number(r.max_score),
      standing: r.standing, feedback: r.feedback || '',
      approvedBy: r.approved_by || 'Faculty', aiAssisted: Boolean(r.ai_assisted),
      file_name: r.file_name || '', file_path: r.file_path || '',
      approvedAt: r.created_at, createdAt: r.created_at
    }));
  }

  async function createResultFileUrl(filePath) {
    const sb = getClient();
    if (!sb || !filePath) return null;
    const { data, error } = await sb.storage.from('campus360-results').createSignedUrl(filePath, 60);
    if (error) throw error;
    return data?.signedUrl || null;
  }

  // Render student marks from Supabase independently of the legacy Python API.
  async function renderStudentGradesFromSupabase() {
    const list = document.getElementById('publishedResultsList');
    const marksBody = document.getElementById('internalMarksBody');
    const semesterBody = document.getElementById('semesterResultsBody');
    if (!list && !marksBody && !semesterBody) return;
    try {
      const profile = await getSessionProfile();
      if (!profile || profile.role !== 'student' || profile.is_active !== true) return;
      const marks = await listStudentMarks(profile.student_id || '');
      const ia = new Map();
      const semesters = [];
      marks.forEach((m) => {
        const type = String(m.assessment || '').toLowerCase();
        if (type.includes('semester')) {
          semesters.push(m);
          return;
        }
        const code = String(m.subject || 'SUBJ').toUpperCase();
        if (!ia.has(code)) ia.set(code, { code, subject: m.subject_name || code, ia1:'—', ia2:'—', ia3:'—', assign:'—', score:0, max:0, grade:m.standing || '—' });
        const row = ia.get(code);
        const value = `${m.score}/${m.max_score}`;
        if (type === 'ia1' || type === 'ia-1') row.ia1 = value;
        else if (type === 'ia2' || type === 'ia-2') row.ia2 = value;
        else if (type === 'ia3' || type === 'ia-3') row.ia3 = value;
        else row.assign = `${m.assessment}: ${value}`;
        row.score += Number(m.score || 0);
        row.max += Number(m.max_score || 0);
        row.grade = m.standing || row.grade;
      });
      if (marksBody) {
        marksBody.replaceChildren();
        if (!ia.size) {
          const tr = marksBody.insertRow(); const td = tr.insertCell();
          td.colSpan = 8; td.textContent = 'No internal assessment results published yet.';
        } else {
          ia.forEach((m) => {
            const tr = marksBody.insertRow();
            [m.code,m.subject,m.ia1,m.ia2,m.ia3,m.assign,`${m.score}/${m.max}`,m.grade].forEach((v) => { const td = tr.insertCell(); td.textContent = String(v); });
          });
        }
      }
      if (semesterBody) {
        semesterBody.replaceChildren();
        if (!semesters.length) {
          const tr = semesterBody.insertRow(); const td = tr.insertCell();
          td.colSpan = 6; td.textContent = 'No semester examination results published yet.';
        } else semesters.forEach((m) => {
          const tr = semesterBody.insertRow();
          const pct = m.max_score ? `${Math.round(Number(m.score) / Number(m.max_score) * 100)}%` : '—';
          [m.subject_name || m.subject, String(m.createdAt || '').slice(0,4) || 'Current', m.max_score, m.score, pct, m.standing].forEach((v) => { const td = tr.insertCell(); td.textContent = String(v ?? '—'); });
        });
      }
      if (list) {
        list.replaceChildren();
        const badge = document.getElementById('publishedResultsBadge');
        if (badge) badge.textContent = `${marks.length} Published`;
        if (!marks.length) {
          const empty = document.createElement('div'); empty.className = 'empty-state'; empty.textContent = 'No published test results yet.'; list.appendChild(empty);
        } else marks.forEach((m) => {
          const card = document.createElement('div'); card.className = 'list-row';
          const main = document.createElement('div'); main.className = 'list-row-main';
          const heading = document.createElement('h3'); heading.textContent = `${m.subject_name || m.subject} · ${m.assessment}`;
          const details = document.createElement('p'); details.textContent = `Score: ${m.score}/${m.max_score} · Approved by ${m.approvedBy || 'Faculty'}`;
          main.append(heading, details);
          if (m.feedback) { const feedback = document.createElement('p'); feedback.textContent = `Feedback: ${m.feedback}`; main.appendChild(feedback); }
          const side = document.createElement('div'); side.style.display = 'flex'; side.style.gap = '8px'; side.style.alignItems = 'center';
          const status = document.createElement('span'); status.className = 'pill-ok'; status.textContent = m.standing || 'Published'; side.appendChild(status);
          if (m.file_name && m.file_path) {
            const link = document.createElement('a'); link.className = 'btn-glass btn-sm'; link.href = '#'; link.textContent = m.file_name;
            link.addEventListener('click', async (event) => {
              event.preventDefault();
              try {
                const url = await createResultFileUrl(m.file_path);
                if (url) global.open(url, '_blank', 'noopener');
              } catch (error) { console.error('CAMPUS360 result download failed:', error); }
            });
            side.appendChild(link);
          }
          card.append(main, side); list.appendChild(card);
        });
      }
    } catch (error) {
      console.warn('CAMPUS360 student results could not be loaded:', error);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { renderStudentGradesFromSupabase(); });
  } else {
    renderStudentGradesFromSupabase();
  }

  global.Campus360Supabase = {
    isConfigured,
    getClient,
    signIn,
    signOut,
    getSessionProfile,
    listUsers,
    createUserAccount,
    updateUserAccount,
    toggleUserStatus,
    listMaterials,
    publishMaterial,
    removeMaterial,
    listStudentMarks,
    createResultFileUrl
  };
})(window);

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

  const _clients = {};

  function detectPortalRole(explicitRole) {
    if (explicitRole) return String(explicitRole).toLowerCase();
    const bodyRole = document.body && document.body.dataset && document.body.dataset.portalRole;
    if (bodyRole) return String(bodyRole).toLowerCase();
    const p = (window.location && window.location.pathname || '').toLowerCase();
    if (p.includes('/admin') || p.includes('admin-portal')) return 'admin';
    if (p.includes('lecturer-portal')) return 'lecturer';
    if (p.includes('student-profile')) return 'student';
    return 'default';
  }

  function isConfigured() {
    return (
      Boolean(SUPABASE_URL && SUPABASE_ANON_KEY) &&
      !SUPABASE_URL.includes('YOUR_SUPABASE') &&
      !SUPABASE_ANON_KEY.includes('YOUR_SUPABASE') &&
      typeof global.supabase !== 'undefined'
    );
  }

  function getClient(explicitRole) {
    if (!isConfigured()) return null;
    const roleKey = detectPortalRole(explicitRole);
    if (!_clients[roleKey]) {
      _clients[roleKey] = global.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: { storageKey: `campus360-sb-${roleKey}` }
      });
    }
    return _clients[roleKey];
  }

  async function signIn(email, password, expectedRole) {
    const sb = getClient(expectedRole);
    if (!sb) return { ok: false, unconfigured: true, message: 'Supabase not configured yet.' };

    let resolvedEmail = String(email || '').trim();
    // Allow students/faculty to sign in with USN or Staff ID by resolving to their email
    if (resolvedEmail && !resolvedEmail.includes('@')) {
      const upper = resolvedEmail.toUpperCase();
      try {
        // 1. Try SECURITY DEFINER RPC (works even when anon cannot read profiles table)
        const { data: rpcEmail } = await sb.rpc('resolve_login_email', { identifier: upper });
        if (rpcEmail) {
          resolvedEmail = rpcEmail;
        } else {
          // 2. Fallback direct query
          const { data: match } = await sb
            .from('profiles')
            .select('email')
            .or(`student_id.ilike.${upper},username.ilike.${upper},staff_id.ilike.${upper}`)
            .limit(1)
            .maybeSingle();
          if (match && match.email) resolvedEmail = match.email;
        }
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

    // Audit log is best-effort — only admin can write to audit_logs (RLS).
    // Don't fail account creation if the audit log insert is denied.
    try {
      await sb.from('audit_logs').insert({
        actor_id: (await sb.auth.getUser()).data.user?.id || null,
        action: `Created ${payload.role} account: ${payload.username} (${payload.email})`
      });
    } catch (_) {}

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

  // Global Broadcasts: Announcements, Events & Timetable (synced to all users)
  const NOTICE_PREFIX = 'CAMPUS360_NOTICE_V1:';

  function normalizeAnnouncement(row) {
    if (!row) return row;
    let body = String(row.body || row.message || '');
    let metadata = {};
    if (body.startsWith(NOTICE_PREFIX)) {
      try {
        const decoded = JSON.parse(body.slice(NOTICE_PREFIX.length));
        if (decoded && typeof decoded.text === 'string') {
          body = decoded.text;
          metadata = decoded;
        }
      } catch (_) {}
    }
    return Object.assign({}, row, {
      body, message: body,
      target_section: row.target_section || metadata.target_section || 'All',
      authority: row.authority || metadata.authority || 'Campus360'
    });
  }

  async function listAnnouncements() {
    const sb = getClient();
    if (!sb) throw new Error('Cloud announcement service unavailable');
    const { data, error } = await sb.from('announcements').select('*').order('created_at', { ascending: false });
    if (error) throw error;
    return (data || []).map(normalizeAnnouncement);
  }

  async function publishAnnouncement(item) {
    const sb = getClient();
    if (!sb) throw new Error('Cloud announcement service unavailable');
    const { data: sessionData, error: sessionError } = await sb.auth.getUser();
    if (sessionError) throw sessionError;
    if (!sessionData.user) throw new Error('Please sign in again before publishing');
    const body = String(item.body || item.message || '');
    const base = {
      created_by: sessionData.user.id, title: item.title,
      category: item.category || 'circular', body
    };
    const target = item.target_section || 'All';
    const authority = item.authority || 'Campus360';
    let result = await sb.from('announcements').insert(Object.assign({}, base, {
      target_section: target, message: body, authority
    })).select().single();
    // Older installations have only the base announcement columns.
    if (result.error && (result.error.code === 'PGRST204' || result.error.code === '42703') &&
        /target_section|message|authority/i.test(result.error.message || '')) {
      result = await sb.from('announcements').insert(Object.assign({}, base, {
        body: NOTICE_PREFIX + JSON.stringify({ text: body, target_section: target, authority })
      })).select().single();
    }
    if (result.error) throw result.error;
    if (!result.data) throw new Error('Announcement was not saved');
    return normalizeAnnouncement(result.data);
  }

  async function deleteAnnouncement(id) {
    const sb = getClient();
    if (!sb) throw new Error('Cloud announcement service unavailable');
    const { data, error } = await sb.from('announcements').delete().eq('id', id).select('id');
    if (error) throw error;
    if (!data || !data.length) throw new Error('No shared announcement was deleted. Refresh and check your lecturer account.');
    return data[0];
  }

  async function listEvents() {
    const sb = getClient();
    if (!sb) return null;
    const { data, error } = await sb.from('events').select('*').order('event_date', { ascending: true });
    if (error) throw error;
    return data || [];
  }
  async function publishEvent(item) {
    const sb = getClient();
    if (!sb) return null;
    const user = (await sb.auth.getUser()).data.user;
    const { data, error } = await sb.from('events').insert({
      created_by: user ? user.id : null,
      title: item.title,
      event_date: item.event_date,
      venue: item.venue || '',
      category: item.category || 'Campus Event'
    }).select().single();
    if (error) throw error;
    return data;
  }
  async function deleteEvent(id) {
    const sb = getClient();
    if (!sb) return null;
    await sb.from('events').delete().eq('id', id);
  }

  async function listTimetable() {
    const sb = getClient();
    if (!sb) return null;
    const { data, error } = await sb.from('timetable').select('*').order('id', { ascending: true });
    if (error) throw error;
    return data || [];
  }
  async function publishTimetableSlot(item) {
    const sb = getClient();
    if (!sb) return null;
    const user = (await sb.auth.getUser()).data.user;
    const { data, error } = await sb.from('timetable').insert({
      created_by: user ? user.id : null,
      day: item.day,
      time: item.time,
      subject: item.subject,
      faculty: item.faculty || 'Faculty',
      room: item.room || '',
      branch: item.branch || 'All'
    }).select().single();
    if (error) throw error;
    return data;
  }
  async function deleteTimetableSlot(id) {
    const sb = getClient();
    if (!sb) return null;
    await sb.from('timetable').delete().eq('id', id);
  }
  async function updateTimetableSlot(id, item) {
    const sb = getClient();
    if (!sb) return null;
    const { data, error } = await sb.from('timetable').update({
      day: item.day,
      time: item.time,
      subject: item.subject,
      faculty: item.faculty || 'Faculty',
      room: item.room || '',
      branch: item.branch || 'All'
    }).eq('id', id).select().single();
    if (error) throw error;
    return data;
  }

  // Lecturers Directory (for Student Ask-a-Question subject/lecturer picker)
  async function listLecturers() {
    const sb = getClient();
    if (!sb) return null;
    const { data, error } = await sb
      .from('profiles')
      .select('id, full_name, staff_id, department, section, email')
      .eq('role', 'lecturer')
      .eq('is_active', true)
      .order('full_name', { ascending: true });
    if (error) throw error;
    return data || [];
  }

  // Class Queries (Student -> Lecturer & Lecturer Reply -> Student)
  async function listQueries() {
    const sb = getClient();
    if (!sb) return null;
    const { data, error } = await sb
      .from('queries')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  }
  async function submitQuery(item) {
    const sb = getClient();
    if (!sb) return null;
    const user = (await sb.auth.getUser()).data.user;
    const { data, error } = await sb
      .from('queries')
      .insert({
        student_id: user ? user.id : null,
        usn: item.usn || '',
        subject: item.subject || 'General',
        question: item.question
      })
      .select()
      .single();
    if (error) throw error;
    return data;
  }
  async function replyQuery(id, replyText) {
    const sb = getClient();
    if (!sb) return null;
    const user = (await sb.auth.getUser()).data.user;
    const { data, error } = await sb
      .from('queries')
      .update({
        reply: replyText,
        replied_by: user ? user.id : null,
        replied_at: new Date().toISOString()
      })
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  // Subscribe to live profile changes (for instant Admin Portal auto-updates)
  function subscribeToProfiles(onChange) {
    const sb = getClient();
    if (!sb || typeof onChange !== 'function') return null;
    try {
      return sb
        .channel('campus360-profiles-sync')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, function (payload) {
          try { onChange(payload); } catch (_) {}
        })
        .subscribe();
    } catch (_) {
      return null;
    }
  }

  // Published assessment results are shared through the marks table.
  async function listMarks(usn) {
    const sb = getClient();
    if (!sb) throw new Error('Cloud results service unavailable');
    let query = sb.from('marks').select('*').order('created_at', { ascending: false });
    if (usn) query = query.eq('usn', String(usn).trim().toUpperCase());
    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  }

  async function publishMarks(rows) {
    const sb = getClient();
    if (!sb) throw new Error('Cloud results service unavailable');
    const records = [];
    for (const row of rows) {
      const usn = String(row.usn || '').trim().toUpperCase();
      const subject = String(row.subject || '').trim().toUpperCase();
      const assessment = String(row.assessment || '').trim();
      const score = Number(row.score);
      const max = Number(row.maxScore ?? row.max_score);
      if (!usn || !subject || !assessment || row.score == null || row.score === '' ||
          !Number.isFinite(score) || !Number.isFinite(max) || max <= 0 || score < 0 || score > max) {
        throw new Error('Invalid USN, subject, assessment or marks');
      }
      records.push({
        usn, subject, assessment, score, max_score: max,
        student_name: String(row.studentName || row.student_name || ''),
        subject_name: String(row.subjectName || row.subject_name || ''),
        standing: String(row.standing || ''),
        feedback: String(row.feedback || ''),
        approved_by: String(row.approvedBy || row.approved_by || ''),
        ai_assisted: Boolean(row.aiAssisted || row.ai_assisted),
        file_name: String(row.fileName || ''),
        file_path: ''
      });
    }
    const keys = records.map(r => [r.usn, r.subject, r.assessment].join('|'));
    if (new Set(keys).size !== keys.length) throw new Error('Duplicate student, subject and assessment in batch');
    const { data: existing, error: lookupError } = await sb.from('marks')
      .select('usn,subject,assessment,file_name,file_path').in('usn', [...new Set(records.map(r => r.usn))]);
    if (lookupError) throw lookupError;
    const oldFiles = new Map((existing || []).map(r => [[r.usn, r.subject, r.assessment].join('|'), r]));
    records.forEach(r => {
      const old = oldFiles.get([r.usn, r.subject, r.assessment].join('|'));
      if (old) { r.file_name = old.file_name || ''; r.file_path = old.file_path || ''; }
    });
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row.fileData || !row.fileName) continue;
      const bytes = Uint8Array.from(atob(row.fileData), c => c.charCodeAt(0));
      const safeName = String(row.fileName).replace(/[^a-zA-Z0-9._-]/g, '_');
      const path = records[i].usn + '/' + Date.now() + '-' + Math.random().toString(36).slice(2) + '-' + safeName;
      const { error } = await sb.storage.from('campus360-results').upload(path, bytes);
      if (error) throw error;
      records[i].file_path = path;
      records[i].file_name = String(row.fileName);
    }
    const { data, error } = await sb.from('marks')
      .upsert(records, { onConflict: 'usn,subject,assessment' }).select();
    if (error) throw error;
    return data || [];
  }

  async function deleteMark(id) {
    const sb = getClient();
    if (!sb) throw new Error('Cloud results service unavailable');
    const { data, error } = await sb.from('marks').delete().eq('id', id).select('id');
    if (error) throw error;
    if (!data || !data.length) throw new Error('Result was not deleted');
  }

  async function resultFileUrl(path) {
    const sb = getClient();
    if (!sb || !path) throw new Error('Result file unavailable');
    const { data, error } = await sb.storage.from('campus360-results').createSignedUrl(path, 60);
    if (error) throw error;
    return data.signedUrl;
  }

  global.Campus360Supabase = {
    isConfigured,
    getClient,
    listMarks,
    publishMarks,
    deleteMark,
    resultFileUrl,
    signIn,
    signOut,
    getSessionProfile,
    listUsers,
    createUserAccount,
    updateUserAccount,
    toggleUserStatus,
    subscribeToProfiles,
    listMaterials,
    publishMaterial,
    removeMaterial,
    listAnnouncements,
    publishAnnouncement,
    deleteAnnouncement,
    listEvents,
    publishEvent,
    deleteEvent,
    listTimetable,
    publishTimetableSlot,
    updateTimetableSlot,
    deleteTimetableSlot,
    listLecturers,
    listQueries,
    submitQuery,
    replyQuery
  };
})(window);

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

    const { data, error } = await sb.auth.signInWithPassword({ email, password });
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

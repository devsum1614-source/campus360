-- ============================================================================
-- CAMPUS360 – Supabase PostgreSQL Schema, RLS Policies & Storage Bucket
-- Run this entire script in your Supabase Dashboard -> SQL Editor -> New Query
-- ============================================================================

-- 1. Profiles (extends auth.users; Admin manages roles & active status)
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null,
  username text not null unique,
  email text not null unique,
  role text not null check (role in ('admin', 'lecturer', 'student')),
  department text default '',
  student_id text default '',
  staff_id text default '',
  semester text default '',
  section text default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists idx_profiles_role on public.profiles (role);
create index if not exists idx_profiles_student_id on public.profiles (student_id) where student_id <> '';
create index if not exists idx_profiles_staff_id on public.profiles (staff_id) where staff_id <> '';

-- 2. Departments
create table if not exists public.departments (
  id bigint generated always as identity primary key,
  name text not null unique,
  hod_name text default '',
  created_at timestamptz not null default now()
);

-- 3. VTU-Circle Style Study Materials & Notes
create table if not exists public.materials (
  id bigint generated always as identity primary key,
  uploaded_by uuid references public.profiles (id) on delete set null,
  branch text not null default 'CSE-ISE',
  scheme text not null default '2022 Scheme',
  semester text not null default '3',
  subject_code text not null,
  subject_name text not null,
  module text not null default 'Module 1',
  doc_type text not null default 'Notes',
  title text not null,
  summary text default '',
  file_path text default '',
  external_url text default '',
  file_size text default '',
  faculty_name text default '',
  created_at timestamptz not null default now()
);

create index if not exists idx_materials_hierarchy
  on public.materials (branch, scheme, semester, subject_code);

-- 4. Assignments
create table if not exists public.assignments (
  id bigint generated always as identity primary key,
  created_by uuid references public.profiles (id) on delete set null,
  subject_code text not null,
  title text not null,
  due_date date,
  semester text default '',
  created_at timestamptz not null default now()
);

-- 5. Announcements
create table if not exists public.announcements (
  id bigint generated always as identity primary key,
  created_by uuid references public.profiles (id) on delete set null,
  title text not null,
  category text not null default 'circular',
  body text not null,
  created_at timestamptz not null default now()
);

-- 6. Student Queries
create table if not exists public.queries (
  id bigint generated always as identity primary key,
  student_id uuid references public.profiles (id) on delete cascade,
  usn text default '',
  subject text not null,
  question text not null,
  reply text default '',
  replied_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  replied_at timestamptz
);

create index if not exists idx_queries_student_id on public.queries (student_id);

-- 7. Admin Audit Logs
create table if not exists public.audit_logs (
  id bigint generated always as identity primary key,
  actor_id uuid references public.profiles (id) on delete set null,
  action text not null,
  created_at timestamptz not null default now()
);

-- ============================================================================
-- Helper Function (runs as invoker, checks public.profiles safely)
-- ============================================================================
create or replace function public.is_admin()
returns boolean
language sql
stable
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid())
      and p.role = 'admin'
      and p.is_active = true
  );
$$;

create or replace function public.is_lecturer_or_admin()
returns boolean
language sql
stable
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid())
      and p.role in ('admin', 'lecturer')
      and p.is_active = true
  );
$$;

-- ============================================================================
-- Enable Row-Level Security (RLS) on ALL tables
-- ============================================================================
alter table public.profiles enable row level security;
alter table public.departments enable row level security;
alter table public.materials enable row level security;
alter table public.assignments enable row level security;
alter table public.announcements enable row level security;
alter table public.queries enable row level security;
alter table public.audit_logs enable row level security;

-- PROFILES policies
create policy "Profiles: users can read own or admin reads all"
  on public.profiles for select
  to authenticated
  using (id = (select auth.uid()) or public.is_admin() or public.is_lecturer_or_admin());

create policy "Profiles: admin can insert"
  on public.profiles for insert
  to authenticated
  with check (public.is_admin() or id = (select auth.uid()));

create policy "Profiles: admin can update all, user can update own basic fields"
  on public.profiles for update
  to authenticated
  using (public.is_admin() or id = (select auth.uid()))
  with check (public.is_admin() or id = (select auth.uid()));

create policy "Profiles: admin can delete"
  on public.profiles for delete
  to authenticated
  using (public.is_admin());

-- DEPARTMENTS policies
create policy "Departments: authenticated read"
  on public.departments for select
  to authenticated
  using (true);

create policy "Departments: admin manage"
  on public.departments for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- MATERIALS (Notes) policies
create policy "Materials: authenticated read"
  on public.materials for select
  to authenticated
  using (true);

create policy "Materials: lecturer or admin insert"
  on public.materials for insert
  to authenticated
  with check (public.is_lecturer_or_admin());

create policy "Materials: owner lecturer or admin update"
  on public.materials for update
  to authenticated
  using (uploaded_by = (select auth.uid()) or public.is_admin())
  with check (uploaded_by = (select auth.uid()) or public.is_admin());

create policy "Materials: owner lecturer or admin delete"
  on public.materials for delete
  to authenticated
  using (uploaded_by = (select auth.uid()) or public.is_admin());

-- ASSIGNMENTS policies
create policy "Assignments: authenticated read"
  on public.assignments for select
  to authenticated
  using (true);

create policy "Assignments: lecturer or admin manage"
  on public.assignments for all
  to authenticated
  using (public.is_lecturer_or_admin())
  with check (public.is_lecturer_or_admin());

-- ANNOUNCEMENTS policies
create policy "Announcements: authenticated read"
  on public.announcements for select
  to authenticated
  using (true);

create policy "Announcements: lecturer or admin manage"
  on public.announcements for all
  to authenticated
  using (public.is_lecturer_or_admin())
  with check (public.is_lecturer_or_admin());

-- QUERIES policies
create policy "Queries: student reads own, lecturer/admin reads all"
  on public.queries for select
  to authenticated
  using (student_id = (select auth.uid()) or public.is_lecturer_or_admin());

create policy "Queries: student inserts own"
  on public.queries for insert
  to authenticated
  with check (student_id = (select auth.uid()));

create policy "Queries: lecturer or admin replies"
  on public.queries for update
  to authenticated
  using (public.is_lecturer_or_admin())
  with check (public.is_lecturer_or_admin());

-- AUDIT LOGS policies
create policy "Audit logs: admin read and insert"
  on public.audit_logs for select
  to authenticated
  using (public.is_admin());

create policy "Audit logs: admin insert"
  on public.audit_logs for insert
  to authenticated
  with check (public.is_admin());

-- ============================================================================
-- Storage Bucket for Study Notes PDFs / PPTs / DOCX
-- ============================================================================
insert into storage.buckets (id, name, public)
values ('campus360-notes', 'campus360-notes', true)
on conflict (id) do nothing;

create policy "Notes Bucket: authenticated read"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'campus360-notes');

create policy "Notes Bucket: lecturer or admin upload"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'campus360-notes' and public.is_lecturer_or_admin());

create policy "Notes Bucket: lecturer or admin update"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'campus360-notes' and public.is_lecturer_or_admin())
  with check (bucket_id = 'campus360-notes' and public.is_lecturer_or_admin());

create policy "Notes Bucket: lecturer or admin delete"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'campus360-notes' and public.is_lecturer_or_admin());

-- Grant Data API privileges to authenticated users (RLS still enforces row-level access)
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- ============================================================================
-- USN / Staff ID Login Resolver & Lecturer Student-Account Insert Policy
-- ============================================================================
create or replace function public.resolve_login_email(identifier text)
returns text
language sql
security definer
set search_path = public
as $$
  select email
  from public.profiles
  where upper(student_id) = upper(identifier)
     or upper(staff_id)   = upper(identifier)
     or upper(username)   = upper(identifier)
  limit 1;
$$;

grant execute on function public.resolve_login_email(text) to anon, authenticated;

drop policy if exists "Profiles: lecturer can insert students" on public.profiles;
create policy "Profiles: lecturer can insert students"
  on public.profiles
  for insert
  to authenticated
  with check (
    role = 'student'
    and exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.role in ('admin', 'lecturer')
    )
  );

-- ============================================================================
-- Global Events & Timetable Tables (visible to all Students, Lecturers, Admins)
-- ============================================================================
create table if not exists public.events (
  id bigserial primary key,
  created_by uuid references public.profiles(id) on delete set null,
  title text not null,
  event_date text not null,
  venue text default '',
  category text default 'Campus Event',
  created_at timestamptz not null default now()
);

create table if not exists public.timetable (
  id bigserial primary key,
  created_by uuid references public.profiles(id) on delete set null,
  day text not null,
  time text not null,
  subject text not null,
  faculty text default 'Faculty',
  room text default '',
  branch text default 'All',
  created_at timestamptz not null default now()
);

alter table public.events enable row level security;
alter table public.timetable enable row level security;

drop policy if exists "Events: authenticated read" on public.events;
create policy "Events: authenticated read" on public.events for select to authenticated using (true);
drop policy if exists "Events: lecturer or admin manage" on public.events;
create policy "Events: lecturer or admin manage" on public.events for all to authenticated
  using (public.is_lecturer_or_admin()) with check (public.is_lecturer_or_admin());

drop policy if exists "Timetable: authenticated read" on public.timetable;
create policy "Timetable: authenticated read" on public.timetable for select to authenticated using (true);
drop policy if exists "Timetable: lecturer or admin manage" on public.timetable;
create policy "Timetable: lecturer or admin manage" on public.timetable for all to authenticated
  using (public.is_lecturer_or_admin()) with check (public.is_lecturer_or_admin());

grant select, insert, update, delete on public.events, public.timetable to authenticated;
grant usage, select on all sequences in schema public to authenticated;

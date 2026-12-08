-- NBB School Portal - Complete Supabase Schema
-- Safe to run in Supabase SQL Editor (idempotent updates on top of your initial script)

-- 1. Ensure teachers table supports teacher, manager, and admin roles + 'off' status
create table if not exists public.teachers (
  user_id uuid references auth.users on delete cascade primary key,
  teacher_name text not null,
  role text not null default 'teacher',
  status text not null default 'off',
  left_at timestamptz,
  note text default '',
  updated_at timestamptz default now()
);

alter table public.teachers drop constraint if exists teachers_role_check;
alter table public.teachers add constraint teachers_role_check
  check (role in ('teacher', 'manager', 'admin'));

alter table public.teachers drop constraint if exists teachers_status_check;
alter table public.teachers add constraint teachers_status_check
  check (status in ('working', 'left', 'absent', 'off'));

-- 2. Attendance logs (records exact timestamp + GPS distance for start/end work & absences)
create table if not exists public.attendance_logs (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users on delete cascade not null,
  teacher_name text not null,
  action text not null,
  note text default '',
  latitude double precision,
  longitude double precision,
  distance_meters integer,
  recorded_at timestamptz default now()
);

alter table public.attendance_logs drop constraint if exists attendance_logs_action_check;
alter table public.attendance_logs add constraint attendance_logs_action_check
  check (action in ('working', 'left', 'absent', 'off'));

alter table public.attendance_logs add column if not exists latitude double precision;
alter table public.attendance_logs add column if not exists longitude double precision;
alter table public.attendance_logs add column if not exists distance_meters integer;

-- 3. Planned absences (calendar dates when a teacher will be absent)
create table if not exists public.planned_absences (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users on delete cascade not null,
  teacher_name text not null,
  absence_date date not null,
  reason text default '',
  created_at timestamptz default now(),
  unique (user_id, absence_date)
);

-- 4. School settings (single row for school name & 500m geofence coordinates)
create table if not exists public.school_settings (
  id integer primary key default 1 check (id = 1),
  school_name text not null default 'NBB School',
  latitude double precision default 13.853897804820654,
  longitude double precision default 100.82308815358549,
  radius_meters integer not null default 1000,
  updated_at timestamptz default now()
);

insert into public.school_settings (id, school_name, latitude, longitude, radius_meters)
values (1, 'NBB School', 13.853897804820654, 100.82308815358549, 1000)
on conflict (id) do update set
  latitude = excluded.latitude,
  longitude = excluded.longitude,
  radius_meters = excluded.radius_meters,
  updated_at = now();

-- 5. Seed public.teachers for existing auth.users that don't have a row yet
insert into public.teachers (user_id, teacher_name, role, status)
select
  u.id,
  coalesce(nullif(u.raw_user_meta_data->>'full_name', ''), split_part(u.email, '@', 1)),
  'teacher',
  'off'
from auth.users u
on conflict (user_id) do nothing;

-- 6. Row-Level Security (RLS)
alter table public.teachers enable row level security;
alter table public.attendance_logs enable row level security;
alter table public.planned_absences enable row level security;
alter table public.school_settings enable row level security;

create or replace function public.is_admin()
returns boolean as $$
  select exists (
    select 1 from public.teachers where user_id = auth.uid() and role = 'admin'
  );
$$ language sql security definer;

-- Teachers policies
drop policy if exists "View all teachers" on public.teachers;
create policy "View all teachers" on public.teachers
  for select using (auth.role() = 'authenticated');

drop policy if exists "Update own or admin updates all" on public.teachers;
create policy "Update own or admin updates all" on public.teachers
  for update using (auth.uid() = user_id or public.is_admin());

drop policy if exists "Only admin inserts or deletes teachers" on public.teachers;
create policy "Only admin inserts or deletes teachers" on public.teachers
  for all using (public.is_admin())
  with check (public.is_admin());

-- Attendance logs policies
drop policy if exists "Read logs" on public.attendance_logs;
create policy "Read logs" on public.attendance_logs
  for select using (auth.role() = 'authenticated');

drop policy if exists "Insert own log" on public.attendance_logs;
create policy "Insert own log" on public.attendance_logs
  for insert with check (auth.uid() = user_id or public.is_admin());

-- Planned absences policies
drop policy if exists "View all planned absences" on public.planned_absences;
create policy "View all planned absences" on public.planned_absences
  for select using (auth.role() = 'authenticated');

drop policy if exists "Manage own planned absences" on public.planned_absences;
create policy "Manage own planned absences" on public.planned_absences
  for all using (auth.uid() = user_id or public.is_admin())
  with check (auth.uid() = user_id or public.is_admin());

-- School settings policies
drop policy if exists "View school settings" on public.school_settings;
create policy "View school settings" on public.school_settings
  for select using (auth.role() = 'authenticated');

drop policy if exists "Admin updates school settings" on public.school_settings;
create policy "Admin updates school settings" on public.school_settings
  for all using (public.is_admin())
  with check (public.is_admin());

-- 7. Enable Realtime safely
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'teachers'
  ) then
    alter publication supabase_realtime add table public.teachers;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'attendance_logs'
  ) then
    alter publication supabase_realtime add table public.attendance_logs;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'planned_absences'
  ) then
    alter publication supabase_realtime add table public.planned_absences;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'school_settings'
  ) then
    alter publication supabase_realtime add table public.school_settings;
  end if;
end $$;

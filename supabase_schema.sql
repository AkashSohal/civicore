-- CIVICFIX AI - Supabase PostgreSQL Schema
-- Run this in Supabase SQL Editor (Project > SQL Editor > New query)
-- This schema supports the Flask backend (service-role key) and protects data with RLS.

create extension if not exists pgcrypto;

-- =========================
-- USERS (admin/staff auth)
-- =========================
create table if not exists public.users (
    id bigint generated always as identity primary key,
    username text not null unique,
    name text,
    email text,
    password_hash text not null,
    role text not null default 'admin' check (role in ('admin', 'staff')),
    created_at timestamptz not null default now()
);

-- Additive columns required by the CivicFix AI data model (safe for existing deployments).
alter table public.users add column if not exists name text;
alter table public.users add column if not exists email text;

-- =========================
-- MAIN ISSUES
-- =========================
create table if not exists public.main_issues (
    id bigint generated always as identity primary key,
    issue_id text not null unique,
    category text not null,
    title text not null,
    description text not null,
    location_name text not null,
    latitude double precision,
    longitude double precision,
    status text not null default 'Pending' check (status in ('Pending', 'In Progress', 'Resolved', 'Merged')),
    severity text not null default 'Medium' check (severity in ('Low', 'Medium', 'High', 'Critical')),
    safety_impact text not null default 'Medium' check (safety_impact in ('Low', 'Medium', 'High', 'Critical')),
    priority_score numeric(6,2) not null default 0,
    priority_label text not null default 'Low' check (priority_label in ('Low', 'Medium', 'High', 'Critical')),
    report_count integer not null default 1 check (report_count >= 0),
    representative_complaint_id text,
    admin_notes text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    status_updated_at timestamptz
);

create index if not exists idx_main_issues_status on public.main_issues(status);
create index if not exists idx_main_issues_priority on public.main_issues(priority_score desc);
create index if not exists idx_main_issues_category on public.main_issues(category);

-- =========================
-- COMPLAINTS
-- =========================
create table if not exists public.complaints (
    id bigint generated always as identity primary key,
    complaint_id text not null unique,
    citizen_name text not null,
    mobile_number text,
    category text not null,
    description text not null,
    location_name text not null,
    latitude double precision,
    longitude double precision,
    status text not null default 'Pending' check (status in ('Pending', 'In Progress', 'Resolved')),
    priority text not null default 'Normal',
    image_paths jsonb not null default '[]'::jsonb, -- Supabase Storage object paths (up to 5)
    created_at timestamptz not null default now(),
    status_updated_at timestamptz,
    latest_update_note text,
    issue_id text references public.main_issues(issue_id) on delete set null,
    main_issue_id text references public.main_issues(issue_id) on delete set null,
    severity text,
    safety_impact text,
    priority_score numeric(6,2),
    updated_at timestamptz not null default now()
);

-- Additive columns for existing deployments
alter table public.complaints add column if not exists main_issue_id text;
alter table public.complaints add column if not exists severity text;
alter table public.complaints add column if not exists safety_impact text;
alter table public.complaints add column if not exists priority_score numeric(6,2);
alter table public.complaints add column if not exists updated_at timestamptz not null default now();

create index if not exists idx_complaints_issue_id on public.complaints(issue_id);
create index if not exists idx_complaints_main_issue_id on public.complaints(main_issue_id);
create index if not exists idx_complaints_created_at on public.complaints(created_at desc);
create index if not exists idx_complaints_category on public.complaints(category);
create index if not exists idx_complaints_status on public.complaints(status);

-- Add FK from main_issues.representative_complaint_id (complaints now exists)
do $$
begin
    if not exists (
        select 1 from pg_constraint where conname = 'fk_main_issues_representative_complaint'
    ) then
        alter table public.main_issues
            add constraint fk_main_issues_representative_complaint
            foreign key (representative_complaint_id)
            references public.complaints(complaint_id)
            on delete set null;
    end if;
end $$;

-- =========================
-- ISSUE-COMPLAINT LINK TABLE
-- (preserves relationship between complaints and main issues; supports duplicate grouping)
-- =========================
create table if not exists public.issue_complaint_links (
    id bigint generated always as identity primary key,
    issue_id text not null references public.main_issues(issue_id) on delete cascade,
    complaint_id text not null references public.complaints(complaint_id) on delete cascade,
    relation_type text not null default 'Primary' check (relation_type in ('Primary', 'Confirmed Duplicate', 'Related')),
    linked_at timestamptz not null default now(),
    unique (issue_id, complaint_id)
);

create index if not exists idx_issue_links_issue_id on public.issue_complaint_links(issue_id);
create index if not exists idx_issue_links_complaint_id on public.issue_complaint_links(complaint_id);

-- =========================
-- DUPLICATE MATCHES
-- =========================
create table if not exists public.duplicate_matches (
    id bigint generated always as identity primary key,
    source_complaint_id text not null references public.complaints(complaint_id) on delete cascade,
    source_issue_id text not null references public.main_issues(issue_id) on delete cascade,
    target_issue_id text not null references public.main_issues(issue_id) on delete cascade,
    category_score numeric(6,2) not null default 0,
    location_score numeric(6,2) not null default 0,
    description_score numeric(6,2) not null default 0,
    distance_meters numeric(10,2),
    combined_score numeric(6,2) not null default 0,
    classification text not null,
    status text not null default 'Pending' check (status in ('Pending', 'Confirmed', 'Rejected')),
    created_at timestamptz not null default now(),
    reviewed_at timestamptz
);

create index if not exists idx_duplicate_matches_status on public.duplicate_matches(status);
create index if not exists idx_duplicate_matches_target on public.duplicate_matches(target_issue_id);
create index if not exists idx_duplicate_matches_source_complaint on public.duplicate_matches(source_complaint_id);

-- =========================
-- ISSUE UPDATES (status/admin update log)
-- =========================
create table if not exists public.issue_updates (
    id bigint generated always as identity primary key,
    issue_id text references public.main_issues(issue_id) on delete cascade,
    complaint_id text references public.complaints(complaint_id) on delete set null,
    old_status text,
    new_status text not null,
    note text,
    updated_by text not null default 'admin',
    updated_at timestamptz not null default now()
);

create index if not exists idx_issue_updates_issue_id on public.issue_updates(issue_id, updated_at desc);

-- =========================
-- UPDATED_AT TRIGGER HELPER
-- =========================
create or replace function public.set_updated_at()
returns trigger as $$
begin
    new.updated_at = now();
    return new;
end;
$$ language plpgsql;

drop trigger if exists trg_main_issues_updated_at on public.main_issues;
create trigger trg_main_issues_updated_at
before update on public.main_issues
for each row execute function public.set_updated_at();

drop trigger if exists trg_complaints_updated_at on public.complaints;
create trigger trg_complaints_updated_at
before update on public.complaints
for each row execute function public.set_updated_at();

-- =========================
-- ROW LEVEL SECURITY (RLS)
-- =========================
-- The Flask backend uses the Supabase service-role key (server-side only).
-- Service role bypasses RLS. We enable RLS and DO NOT create permissive anon policies,
-- so direct client access using anon/public keys is denied by default.

alter table public.users enable row level security;
alter table public.complaints enable row level security;
alter table public.main_issues enable row level security;
alter table public.issue_complaint_links enable row level security;
alter table public.duplicate_matches enable row level security;
alter table public.issue_updates enable row level security;

-- Explicit deny-all policies for clarity (RLS enabled with no permissive policies already denies).
drop policy if exists "deny_all_users" on public.users;
create policy "deny_all_users" on public.users for all using (false) with check (false);

drop policy if exists "deny_all_complaints" on public.complaints;
create policy "deny_all_complaints" on public.complaints for all using (false) with check (false);

drop policy if exists "deny_all_main_issues" on public.main_issues;
create policy "deny_all_main_issues" on public.main_issues for all using (false) with check (false);

drop policy if exists "deny_all_issue_complaint_links" on public.issue_complaint_links;
create policy "deny_all_issue_complaint_links" on public.issue_complaint_links for all using (false) with check (false);

drop policy if exists "deny_all_duplicate_matches" on public.duplicate_matches;
create policy "deny_all_duplicate_matches" on public.duplicate_matches for all using (false) with check (false);

drop policy if exists "deny_all_issue_updates" on public.issue_updates;
create policy "deny_all_issue_updates" on public.issue_updates for all using (false) with check (false);

-- =========================
-- STORAGE BUCKET (run in SQL editor; also can be created via UI)
-- =========================
-- Create private bucket for complaint images.
insert into storage.buckets (id, name, public)
values ('civicfix-images', 'civicfix-images', false)
on conflict (id) do nothing;

-- Storage RLS: deny anon/public access; backend uses service-role key.
-- (Storage RLS is enabled by default in Supabase projects.)
drop policy if exists "deny_public_read_civicfix_images" on storage.objects;
create policy "deny_public_read_civicfix_images"
on storage.objects for select
to anon
using (false);

drop policy if exists "deny_public_insert_civicfix_images" on storage.objects;
create policy "deny_public_insert_civicfix_images"
on storage.objects for insert
to anon
with check (false);

drop policy if exists "deny_public_update_civicfix_images" on storage.objects;
create policy "deny_public_update_civicfix_images"
on storage.objects for update
to anon
using (false);

drop policy if exists "deny_public_delete_civicfix_images" on storage.objects;
create policy "deny_public_delete_civicfix_images"
on storage.objects for delete
to anon
using (false);

-- NOTES:
-- 1) Use SUPABASE service-role key ONLY in Flask backend (.env), never in frontend.
-- 2) The app stores image storage paths in complaints.image_paths and generates signed URLs server-side.
-- 3) If you prefer public images for demo simplicity, set bucket public=true and adjust read policy intentionally.

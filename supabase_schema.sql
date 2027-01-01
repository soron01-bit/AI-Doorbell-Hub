-- Complete Supabase Schema for AI Doorbell Hub
-- Run in Supabase Dashboard -> SQL Editor

create extension if not exists pgcrypto;
create extension if not exists vector with schema extensions;

create table if not exists public.registered_users (
    id uuid primary key default gen_random_uuid(),
    full_name text not null,
    relation text default 'Family',
    phone text,
    email text,
    notes text,
    is_active boolean not null default true,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create table if not exists public.face_profiles (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references public.registered_users(id) on delete cascade,
    photo_code text not null unique,
    photo_url text,
    model_engine text not null default 'sface'
        check (model_engine in ('sface', 'faceapi')),
    embedding extensions.vector(128) not null,
    created_at timestamptz not null default now()
);

create index if not exists idx_face_profiles_embedding
    on public.face_profiles
    using hnsw (embedding extensions.vector_cosine_ops);

create index if not exists idx_face_profiles_user_id
    on public.face_profiles(user_id);

create table if not exists public.doorbell_logs (
    id uuid primary key default gen_random_uuid(),
    event_type text not null check (event_type in ('registered', 'unknown', 'manual')),
    matched_user_id uuid references public.registered_users(id) on delete set null,
    matched_face_id uuid references public.face_profiles(id) on delete set null,
    matched_photo_code text,
    visitor_name text not null,
    similarity_score double precision not null default 0,
    threshold_used double precision not null default 0.36,
    is_matched boolean not null default false,
    justification text not null,
    snapshot_url text,
    created_at timestamptz not null default now()
);

create index if not exists idx_doorbell_logs_created_at
    on public.doorbell_logs(created_at desc);

create or replace function public.match_face (
    query_embedding extensions.vector(128),
    match_threshold double precision default 0.36,
    target_engine text default 'sface',
    match_count integer default 1
)
returns table (
    face_id uuid,
    user_id uuid,
    full_name text,
    relation text,
    photo_code text,
    photo_url text,
    similarity double precision
)
language sql
stable
as $$
    select
        fp.id as face_id,
        ru.id as user_id,
        ru.full_name,
        ru.relation,
        fp.photo_code,
        fp.photo_url,
        (1 - (fp.embedding <=> query_embedding))::double precision as similarity
    from public.face_profiles fp
    join public.registered_users ru on ru.id = fp.user_id
    where ru.is_active = true
      and fp.model_engine = target_engine
      and (1 - (fp.embedding <=> query_embedding)) >= match_threshold
    order by fp.embedding <=> query_embedding asc
    limit match_count;
$$;

alter table public.registered_users enable row level security;
alter table public.face_profiles enable row level security;
alter table public.doorbell_logs enable row level security;

drop policy if exists "Authenticated access on registered_users" on public.registered_users;
create policy "Authenticated access on registered_users"
    on public.registered_users for all
    to authenticated
    using (true)
    with check (true);

drop policy if exists "Authenticated access on face_profiles" on public.face_profiles;
create policy "Authenticated access on face_profiles"
    on public.face_profiles for all
    to authenticated
    using (true)
    with check (true);

drop policy if exists "Authenticated access on doorbell_logs" on public.doorbell_logs;
create policy "Authenticated access on doorbell_logs"
    on public.doorbell_logs for all
    to authenticated
    using (true)
    with check (true);

-- Required privileges for service_role (backend) & authenticated roles
grant usage on schema public, extensions to postgres, anon, authenticated, service_role;
grant all privileges on table public.registered_users, public.face_profiles, public.doorbell_logs to postgres, service_role, authenticated;
grant execute on function public.match_face(extensions.vector, double precision, text, integer) to postgres, service_role, authenticated;


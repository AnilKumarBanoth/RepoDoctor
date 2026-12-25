-- RepoDoctor PostgreSQL / Supabase Schema
-- Run this in your Supabase SQL Editor

create extension if not exists "pgcrypto";

-- Users & encrypted GitHub OAuth tokens (never exposed to frontend)
create table if not exists public.rd_users (
  id uuid primary key default gen_random_uuid(),
  github_id bigint unique not null,
  login text not null,
  name text,
  avatar_url text,
  encrypted_github_token text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Repository scans
create table if not exists public.rd_scans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.rd_users(id) on delete cascade,
  repo_full_name text not null,
  repo_url text not null,
  default_branch text not null default 'main',
  commit_sha text,
  status text not null check (status in ('queued', 'cloning', 'detecting', 'static_analysis', 'ai_analysis', 'completed', 'failed')),
  detected_languages jsonb not null default '[]'::jsonb,
  detected_frameworks jsonb not null default '[]'::jsonb,
  tool_reports jsonb not null default '[]'::jsonb,
  summary text,
  error_message text,
  sandbox_mode text not null default 'docker',
  duration_ms integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_rd_scans_user_created on public.rd_scans(user_id, created_at desc);

-- Discovered issues & suggested diffs
create table if not exists public.rd_issues (
  id uuid primary key default gen_random_uuid(),
  scan_id uuid not null references public.rd_scans(id) on delete cascade,
  file_path text not null,
  line_number integer not null default 1,
  severity text not null check (severity in ('critical', 'high', 'medium', 'low', 'info')),
  category text not null default 'bug',
  source text not null check (source in ('claude', 'eslint', 'bandit', 'semgrep', 'npm-audit', 'pip-audit')),
  title text not null,
  explanation text not null,
  suggested_diff text not null default '',
  rule_id text,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'rejected')),
  created_at timestamptz not null default now()
);

create index if not exists idx_rd_issues_scan on public.rd_issues(scan_id);

-- Step 2: 3D dependency graph cache
create table if not exists public.rd_dependency_graphs (
  scan_id uuid primary key references public.rd_scans(id) on delete cascade,
  nodes jsonb not null default '[]'::jsonb,
  links jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

-- Step 3: Sandbox test runs
create table if not exists public.rd_test_runs (
  id uuid primary key default gen_random_uuid(),
  scan_id uuid not null references public.rd_scans(id) on delete cascade,
  status text not null check (status in ('running', 'passed', 'failed', 'error')),
  generated_tests boolean not null default false,
  logs text not null default '',
  results jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

-- Step 4: Created Pull Requests
create table if not exists public.rd_pull_requests (
  id uuid primary key default gen_random_uuid(),
  scan_id uuid not null references public.rd_scans(id) on delete cascade,
  branch_name text not null,
  pr_number integer,
  pr_url text not null,
  commit_sha text,
  created_at timestamptz not null default now()
);

-- Per-user sliding-window rate limits
create table if not exists public.rd_rate_limits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.rd_users(id) on delete cascade,
  action text not null default 'scan',
  created_at timestamptz not null default now()
);

create index if not exists idx_rd_rate_limits_lookup on public.rd_rate_limits(user_id, action, created_at desc);

-- Enable Row Level Security (only service_role bypasses RLS from Next.js server)
alter table public.rd_users enable row level security;
alter table public.rd_scans enable row level security;
alter table public.rd_issues enable row level security;
alter table public.rd_dependency_graphs enable row level security;
alter table public.rd_test_runs enable row level security;
alter table public.rd_pull_requests enable row level security;
alter table public.rd_rate_limits enable row level security;

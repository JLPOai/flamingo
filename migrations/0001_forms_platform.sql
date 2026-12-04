-- PRINCIPLES.md sha256: 02b5383a5e6f1cbba7f1defe650e152a021e7387124df41243299b738920e6c1
-- ============================================================================
-- 0001 Â· Forms platform schema (JotForm replacement), Technical Plan v1.2 Â§4.
--
-- Lives in its own schema `forms`, so it cannot collide with other tables in a
-- shared Supabase project. Server-side / service-role access only: RLS is ON and
-- FORCED for every table and there are NO policies, so anon/authenticated are
-- denied. Idempotent: safe to re-run.
-- ============================================================================

create schema if not exists forms;

create table if not exists forms.sites (
  id               text primary key,
  name             text not null,
  domain           text,
  allowed_origins  text[] not null default '{}',
  is_active        boolean not null default true,
  created_at       timestamptz not null default now()
);

-- Keys are stored as hashes only; the plaintext is shown once at creation.
create table if not exists forms.api_keys (
  id          uuid primary key default gen_random_uuid(),
  site_id     text not null references forms.sites(id),
  key_hash    text not null unique,
  type        text not null check (type in ('secret', 'publishable')),
  created_at  timestamptz not null default now(),
  revoked_at  timestamptz
);

create table if not exists forms.forms (
  id               text primary key,
  site_id          text not null references forms.sites(id),
  title            text not null,
  current_version  int  not null default 1,
  recipients       text[] not null default '{}',   -- per form, set by the configurer (Q24)
  is_active        boolean not null default true,
  created_at       timestamptz not null default now()
);

-- Immutable: an edit is a new row, never an update.
create table if not exists forms.form_versions (
  form_id     text not null references forms.forms(id),
  version     int  not null,
  schema      jsonb not null,
  created_at  timestamptz not null default now(),
  primary key (form_id, version)
);

create table if not exists forms.submissions (
  id                uuid primary key default gen_random_uuid(),
  site_id           text not null references forms.sites(id),
  form_id           text not null,
  form_version      int  not null,
  submission_token  uuid unique,                    -- client idempotency (double tap = one lead)
  answers           jsonb not null,
  metadata          jsonb not null default '{}',
  source            text not null default 'live',   -- 'live' | 'jotform_import'
  external_id       text,                           -- JotForm submission id on import
  created_at        timestamptz not null default now(),
  deleted_at        timestamptz,
  foreign key (form_id, form_version) references forms.form_versions(form_id, version),
  unique (source, external_id)
);
create index if not exists submissions_answers_gin on forms.submissions using gin (answers);
create index if not exists submissions_site_form_created
  on forms.submissions (site_id, form_id, created_at desc);

create table if not exists forms.outbox_events (
  id               uuid primary key default gen_random_uuid(),
  submission_id    uuid not null references forms.submissions(id),
  type             text not null,
  status           text not null default 'PENDING' check (status in ('PENDING', 'SENT', 'DEAD')),
  attempts         int  not null default 0,
  next_attempt_at  timestamptz not null default now(),
  last_error_code  text,
  created_at       timestamptz not null default now()
);
create index if not exists outbox_due on forms.outbox_events (status, next_attempt_at);

create table if not exists forms.rate_limits (
  site_id       text not null,
  ip_hash       text not null,                      -- salted hash, never the raw IP
  window_start  timestamptz not null,
  count         int not null default 0,
  primary key (site_id, ip_hash, window_start)
);

-- Append-only: who viewed or exported what.
create table if not exists forms.audit_log (
  id      uuid primary key default gen_random_uuid(),
  actor   text not null,
  action  text not null check (action in ('view', 'export', 'delete')),
  target  text not null,
  at      timestamptz not null default now()
);

create or replace function forms.immutable() returns trigger language plpgsql as $$
begin raise exception '% on forms.% is not allowed', tg_op, tg_table_name; end $$;

drop trigger if exists form_versions_immutable on forms.form_versions;
create trigger form_versions_immutable before update or delete on forms.form_versions
  for each row execute function forms.immutable();
drop trigger if exists audit_log_immutable on forms.audit_log;
create trigger audit_log_immutable before update or delete on forms.audit_log
  for each row execute function forms.immutable();

-- RLS on every table, no policies.
do $$ declare t text; begin
  foreach t in array array['sites','api_keys','forms','form_versions','submissions',
                           'outbox_events','rate_limits','audit_log'] loop
    execute format('alter table forms.%I enable row level security', t);
    execute format('alter table forms.%I force row level security', t);
  end loop;
end $$;

-- Nothing granted to the browser roles (they exist on Supabase).
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on schema forms from anon';
    execute 'revoke all on all tables in schema forms from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on schema forms from authenticated';
    execute 'revoke all on all tables in schema forms from authenticated';
  end if;
end $$;

-- ---------- seed: JurisLPO site + contact form v1 ---------------------------
-- allowed_origins and recipients are placeholders to be set by Gopal/Ritu (D-8, Q30).
insert into forms.sites (id, name, domain, allowed_origins, is_active)
values ('jurislpo',     'Juris LPO',    null, '{}', true),
       ('crossventura', 'CrossVentura', null, '{}', false)
on conflict (id) do nothing;

insert into forms.forms (id, site_id, title, current_version, recipients)
values ('contact', 'jurislpo', 'Contact', 1, '{}')
on conflict (id) do nothing;

-- All five fields optional: the JotForm history has no required fields (Q32).
-- captcha: false here ON PURPOSE. The JurisLPO site verifies the visitor's reCAPTCHA itself and calls
-- this API server-to-server with a secret key. Google tokens are single-use, so a second check here
-- would always fail. A form reached directly from a browser (publishable key) sets captcha: true.
insert into forms.form_versions (form_id, version, schema)
values ('contact', 1, '{
  "captcha": false,
  "fields": [
    {"key": "full_name", "type": "text",     "required": false, "max": 200},
    {"key": "email",     "type": "email",    "required": false, "max": 320},
    {"key": "phone",     "type": "text",     "required": false, "max": 50},
    {"key": "country",   "type": "text",     "required": false, "max": 100},
    {"key": "message",   "type": "textarea", "required": false, "max": 5000},
    {"key": "page_url",  "type": "text",     "required": false, "max": 500}
  ]
}'::jsonb)
on conflict do nothing;


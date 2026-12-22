-- BlogIDE Supabase schema (spec §4.2)
-- Run this in the Supabase SQL editor (or via supabase db push).
-- Safe to re-run on an existing project (IF NOT EXISTS / additive alters).

create extension if not exists pgcrypto;

-- Auth itself is handled by Supabase Auth (email/password).

create table if not exists beta_codes (
  code text primary key,
  created_at timestamptz default now(),
  redeemed_by uuid references auth.users(id) on delete set null,
  redeemed_at timestamptz
);

create table if not exists user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  github_repo text,              -- optional one-way backup: "owner/repo"
  github_branch text default 'main',
  github_path text,              -- default prefix in the repo (e.g. content/essays)
  github_maps jsonb not null default '[]'::jsonb, -- folder/document → repo/path
  -- NOTE: GitHub token and Anthropic key are NOT stored here (spec §8).
  editor_prefs jsonb default '{}',
  used_bytes bigint not null default 0,
  quota_bytes bigint not null default 10485760,
  plan text not null default 'free',
  stripe_customer_id text,
  stripe_subscription_id text,
  stripe_subscription_status text,
  stripe_cancel_at timestamptz,
  updated_at timestamptz default now()
);

-- Additive columns for projects created before M3.
alter table user_settings add column if not exists used_bytes bigint not null default 0;
alter table user_settings add column if not exists quota_bytes bigint not null default 10485760;
alter table user_settings alter column quota_bytes set default 10485760;
-- Legacy free defaults: 200 MiB → 20 MiB → 10 MiB.
update user_settings set quota_bytes = 10485760 where quota_bytes = 209715200;
update user_settings
set quota_bytes = 10485760
where quota_bytes = 20971520 and coalesce(plan, 'free') = 'free';
alter table user_settings add column if not exists plan text not null default 'free';
alter table user_settings add column if not exists stripe_customer_id text;
alter table user_settings add column if not exists stripe_subscription_id text;
alter table user_settings add column if not exists stripe_subscription_status text;
alter table user_settings add column if not exists stripe_cancel_at timestamptz;
alter table user_settings add column if not exists github_path text;
alter table user_settings add column if not exists github_maps jsonb not null default '[]'::jsonb;
alter table user_settings add column if not exists capture_state jsonb not null default '{}'::jsonb;
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'user_settings_plan_check'
  ) then
    alter table user_settings
      add constraint user_settings_plan_check
      check (plan in ('free', 'pro'));
  end if;
end $$;
-- Deleting an account takes its settings along. A used signup code stays
-- used: redeemed_at is kept, only the link to the person goes.
alter table user_settings drop constraint if exists user_settings_user_id_fkey;
alter table user_settings add constraint user_settings_user_id_fkey
  foreign key (user_id) references auth.users(id) on delete cascade;
update beta_codes set redeemed_at = now()
where redeemed_by is not null and redeemed_at is null;
alter table beta_codes drop constraint if exists beta_codes_redeemed_by_fkey;
alter table beta_codes add constraint beta_codes_redeemed_by_fkey
  foreign key (redeemed_by) references auth.users(id) on delete set null;

create unique index if not exists user_settings_stripe_customer_id_uidx
  on user_settings (stripe_customer_id)
  where stripe_customer_id is not null;
create unique index if not exists user_settings_stripe_subscription_id_uidx
  on user_settings (stripe_subscription_id)
  where stripe_subscription_id is not null;

create table if not exists user_secrets (
  user_id uuid primary key references auth.users(id) on delete cascade,
  ciphertext text not null,
  updated_at timestamptz not null default now()
);

create table if not exists workspace_nodes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  parent_id uuid references workspace_nodes(id) on delete cascade,
  kind text not null check (kind in ('folder', 'document', 'link')),
  name text not null,
  position integer not null default 0,
  url text,
  pinned boolean not null default false,
  system_key text,
  color text,
  conflict_of uuid
    constraint workspace_nodes_conflict_of_fkey
    references workspace_nodes(id) on delete set null,
  conflict_base_version bigint,
  conflict_key text,
  conflict_created_at timestamptz,
  conflict_resolved_at timestamptz,
  conflict_resolution text
    constraint workspace_nodes_conflict_resolution_check
    check (
      conflict_resolution is null
      or conflict_resolution in ('keep_cloud', 'use_mine', 'keep_both')
    ),
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- Additive for projects created before Trash support.
alter table workspace_nodes add column if not exists system_key text;
alter table workspace_nodes add column if not exists color text;
alter table workspace_nodes add column if not exists conflict_of uuid;
alter table workspace_nodes add column if not exists conflict_base_version bigint;
alter table workspace_nodes add column if not exists conflict_key text;
alter table workspace_nodes add column if not exists conflict_created_at timestamptz;
alter table workspace_nodes add column if not exists conflict_resolved_at timestamptz;
alter table workspace_nodes add column if not exists conflict_resolution text;
alter table workspace_nodes add column if not exists name_enc bytea;
alter table workspace_nodes add column if not exists url_enc bytea;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.workspace_nodes'::regclass
      and conname = 'workspace_nodes_conflict_of_fkey'
  ) then
    alter table workspace_nodes
      add constraint workspace_nodes_conflict_of_fkey
      foreign key (conflict_of) references workspace_nodes(id) on delete set null;
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.workspace_nodes'::regclass
      and conname = 'workspace_nodes_conflict_resolution_check'
  ) then
    alter table workspace_nodes
      add constraint workspace_nodes_conflict_resolution_check
      check (
        conflict_resolution is null
        or conflict_resolution in ('keep_cloud', 'use_mine', 'keep_both')
      );
  end if;
end $$;

create unique index if not exists workspace_nodes_user_system_key_uidx
  on workspace_nodes (user_id, system_key)
  where system_key is not null;

create index if not exists workspace_nodes_user_parent_idx
  on workspace_nodes (user_id, parent_id, position);

-- Link legacy conflict copies only when their original is unambiguous.
do $$
declare
  candidate record;
  parsed_at timestamptz;
begin
  for candidate in
    select
      copy_node.id as copy_id,
      matched.origin_id,
      (name_match.parts)[2] as timestamp_text
    from workspace_nodes copy_node
    cross join lateral regexp_match(
      copy_node.name,
      '^(.*) \(conflict ([0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{2})\)\.md$'
    ) as name_match(parts)
    cross join lateral (
      select (array_agg(sibling.id))[1] as origin_id, count(*) as sibling_count
      from workspace_nodes sibling
      where sibling.user_id = copy_node.user_id
        and sibling.parent_id is not distinct from copy_node.parent_id
        and sibling.kind = 'document'
        and sibling.id <> copy_node.id
        and sibling.name = (name_match.parts)[1] || '.md'
    ) matched
    where copy_node.kind = 'document'
      and copy_node.conflict_of is null
      and copy_node.conflict_key is null
      and copy_node.conflict_resolved_at is null
      and matched.sibling_count = 1
  loop
    begin
      parsed_at := make_timestamptz(
        substring(candidate.timestamp_text from 1 for 4)::integer,
        substring(candidate.timestamp_text from 6 for 2)::integer,
        substring(candidate.timestamp_text from 9 for 2)::integer,
        substring(candidate.timestamp_text from 12 for 2)::integer,
        substring(candidate.timestamp_text from 15 for 2)::integer,
        substring(candidate.timestamp_text from 18 for 2)::double precision,
        'UTC'
      );
    exception when datetime_field_overflow or invalid_datetime_format then
      continue;
    end;

    update workspace_nodes
    set
      conflict_of = candidate.origin_id,
      conflict_key = 'legacy:' || md5(candidate.copy_id::text),
      conflict_created_at = parsed_at
    where id = candidate.copy_id
      and conflict_of is null
      and conflict_key is null;
  end loop;
end $$;

create unique index if not exists workspace_nodes_unresolved_conflict_key_uidx
  on workspace_nodes (user_id, conflict_of, conflict_key)
  where conflict_of is not null
    and conflict_key is not null
    and conflict_resolved_at is null;

create table if not exists documents (
  node_id uuid primary key references workspace_nodes(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  markdown text not null default '',
  status text,
  version bigint not null default 1,
  size_bytes bigint not null default 0,
  ciphertext bytea,
  enc smallint not null default 0,
  updated_at timestamptz default now()
);

alter table documents add column if not exists ciphertext bytea;
alter table documents add column if not exists enc smallint not null default 0;

create index if not exists documents_user_idx on documents (user_id);

-- Snapshot of each replaced document version (last 20 kept per document).
-- Written only by definer RPCs; excluded from quota accounting.
create table if not exists document_revisions (
  node_id uuid not null references workspace_nodes(id) on delete cascade,
  version bigint not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  markdown text not null,
  ciphertext bytea,
  enc smallint not null default 0,
  created_at timestamptz not null default now(),
  primary key (node_id, version)
);

alter table document_revisions add column if not exists ciphertext bytea;
alter table document_revisions add column if not exists enc smallint not null default 0;

create index if not exists document_revisions_user_idx
  on document_revisions (user_id);

-- Drop obsolete stub from M1 if present.
drop table if exists doc_index;

-- Row Level Security -------------------------------------------------------

alter table beta_codes enable row level security;
alter table user_settings enable row level security;
alter table user_secrets enable row level security;
alter table workspace_nodes enable row level security;
alter table documents enable row level security;
alter table document_revisions enable row level security;

-- beta_codes / user_secrets: no client policies (service-role API only).
revoke all on table user_secrets from public, anon, authenticated;

drop policy if exists "user_settings owner select" on user_settings;
drop policy if exists "user_settings owner insert" on user_settings;
drop policy if exists "user_settings owner update" on user_settings;
drop policy if exists "user_settings owner delete" on user_settings;
create policy "user_settings owner select" on user_settings
  for select using (auth.uid() = user_id);
create policy "user_settings owner insert" on user_settings
  for insert with check (auth.uid() = user_id);
create policy "user_settings owner update" on user_settings
  for update using (auth.uid() = user_id);
create policy "user_settings owner delete" on user_settings
  for delete using (auth.uid() = user_id);

drop policy if exists "workspace_nodes owner select" on workspace_nodes;
drop policy if exists "workspace_nodes owner insert" on workspace_nodes;
drop policy if exists "workspace_nodes owner update" on workspace_nodes;
drop policy if exists "workspace_nodes owner delete" on workspace_nodes;
create policy "workspace_nodes owner select" on workspace_nodes
  for select using (auth.uid() = user_id);
create policy "workspace_nodes owner insert" on workspace_nodes
  for insert with check (auth.uid() = user_id);
create policy "workspace_nodes owner update" on workspace_nodes
  for update using (auth.uid() = user_id);
create policy "workspace_nodes owner delete" on workspace_nodes
  for delete using (auth.uid() = user_id);

drop policy if exists "documents owner select" on documents;
drop policy if exists "documents owner insert" on documents;
drop policy if exists "documents owner update" on documents;
drop policy if exists "documents owner delete" on documents;
create policy "documents owner select" on documents
  for select using (auth.uid() = user_id);
create policy "documents owner insert" on documents
  for insert with check (auth.uid() = user_id);
create policy "documents owner update" on documents
  for update using (auth.uid() = user_id);
create policy "documents owner delete" on documents
  for delete using (auth.uid() = user_id);

drop policy if exists "document_revisions owner select" on document_revisions;
create policy "document_revisions owner select" on document_revisions
  for select using (auth.uid() = user_id);
-- No insert/update/delete policies: revisions are written only by definer RPCs.

-- Grants: RLS scopes rows, but these grants force writes that carry
-- invariants (versioning, quota, tree integrity) through the RPCs below.
revoke all on document_revisions from anon, authenticated;
grant select on document_revisions to authenticated;

revoke insert, update, delete on documents from anon, authenticated;

revoke insert, update on user_settings from anon, authenticated;
grant insert (
  user_id,
  github_repo,
  github_branch,
  github_path,
  github_maps,
  editor_prefs,
  capture_state,
  updated_at
)
  on user_settings to authenticated;
grant update (
  user_id,
  github_repo,
  github_branch,
  github_path,
  github_maps,
  editor_prefs,
  capture_state,
  updated_at
)
  on user_settings to authenticated;

revoke insert, update, delete on workspace_nodes from anon, authenticated;
grant update (name, url, pinned, color, updated_at)
  on workspace_nodes to authenticated;

create table if not exists user_vault (
  user_id uuid primary key references auth.users(id) on delete cascade,
  node_id uuid not null references workspace_nodes(id) on delete cascade,
  dek_wrapped_pass bytea not null,
  kdf text not null default 'pbkdf2-sha256',
  kdf_params jsonb not null default '{"iterations":600000}'::jsonb,
  salt_pass bytea not null,
  dek_wrapped_recovery bytea not null,
  salt_recovery bytea not null,
  verifier bytea not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table user_vault enable row level security;
drop policy if exists "user_vault owner select" on user_vault;
create policy "user_vault owner select" on user_vault
  for select using (auth.uid() = user_id);
revoke all on user_vault from public, anon, authenticated;
grant select on user_vault to authenticated;

-- Helpers ------------------------------------------------------------------

create or replace function public.utf8_bytes(p_text text)
returns bigint
language sql
immutable
as $$
  select octet_length(convert_to(coalesce(p_text, ''), 'UTF8'))::bigint;
$$;

create or replace function public.recompute_used_bytes(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update user_settings
  set
    used_bytes = coalesce((
      select sum(size_bytes)::bigint from documents where user_id = p_user_id
    ), 0)
    + coalesce((
      select sum(byte_size)::bigint from user_assets where user_id = p_user_id
    ), 0),
    updated_at = now()
  where user_id = p_user_id;
end;
$$;

-- Bootstrap default IDE tree for the current user.
-- First sign-in: seed a starter Files tree (essays/, drafts/, welcome.md,
-- scratchpad.md) plus Notes and Trash.
-- Later boots: keep system sections (Notes, Trash) and a Notes channel if
-- the inbox has none. Never recreate starter folders or essays by name.
create or replace function public.ensure_default_workspace()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  is_fresh boolean;
  essays_id uuid;
  drafts_id uuid;
  scratch_id uuid;
  welcome_id uuid;
  inbox_id uuid;
  notes_id uuid;
  trash_id uuid;
  scratch_md text := $md$---
title: Scratchpad
status: draft
---
# Scratchpad

Scraps and half-formed thoughts. This is a regular essay. Rename, move, or trash it like any other file.
$md$;
  notes_md text := $md$---
title: General
status: draft
---

$md$;
  welcome_md text := $md$---
title: Welcome to BlogIDE
subtitle: A quick tour of your writing workspace
author:
date:
description:
tags:
canonical:
---

BlogIDE is a local-first writing IDE for essays that publish as clean markdown. Everything you type autosaves to this browser instantly and syncs to the cloud a moment later. Watch the check mark next to your avatar.

This page is a regular essay. So is the pinned scratchpad.md next to it. Rename, move, unpin, or trash any starter file or folder whenever you want. Notes and Trash stay as system sections.

## The panels

The **Files** panel (left) is your workspace tree. Hover a folder for quick-create buttons, or use New document to import `.md` / `.txt` / `.docx` (Word needs Pandoc on the server). Right-click (or the ⋯ kebab) for rename, move, pin, color, Trash, and optional GitHub map or push. Pinned items stay at the top. Changing an essay title also renames its file. Pop out any document to keep it floating while you write.

Every panel tab can be dragged between the left and right docks, popped out into a floating window, or closed. Reopen them from the panels menu in the header.

## Writing

The editor is rich text over pure markdown. Switch to **View raw markdown** from the ⋯ menu (or Ctrl+backslash) any time; nothing is lost in either direction. Title and subtitle sit above the essay; **Essay metadata** (the info control beside them) holds author, date, tags, and any extra frontmatter.

The **Outline** rail (left edge) tracks headings and live writing stats: words, reading time, characters. The **Footnotes** rail (right edge) collects every footnote beside the essay; collapse it when you want a clean page. Insert footnotes with Ctrl+Shift+F. Hover a note to preview, pin or drag a card to keep it on screen, and restore deleted notes from the bottom of the rail.

A few constructs you can try right here:

- Bullet one
- Bullet two

```ts
const greeting = "hello, BlogIDE";
```

---

| Feature | Shortcut |
| --- | --- |
| Footnote | Ctrl+Shift+F |
| Link | Ctrl+K |
| Find | Ctrl+F |
| Markdown split | Ctrl+backslash |

Inline math works too: $x^2$.

Press **?** when you are not typing for the shortcut cheatsheet.

## Tools

The toolbar has more than formatting:

- **Find** (magnifying glass / Ctrl+F) searches the essay and footnote bodies. Regex and headings-only scopes live in the panel.
- **Cleanup** (broom) is a pinnable panel: Import (fix pasted footnotes), Text, Punctuation (Chicago/MLA dashes, smart quotes), and Publish (copy for Substack/Medium plus a link/image check).
- **Cc** converts case. **Cite** inserts a citation from BibTeX. **Ω** inserts special characters into the essay, title, or find field.
- **Essay settings** (⋯) turns writing check on or off for this essay. Harper runs on-device for English spelling and grammar.

## Research while you write

Paste a link and hover it for a live page preview, then Open, Pin, or save it to the **Library**. Pin a PDF from Library to float it over the workspace while you quote. Images paste or drag straight in; they are compressed and uploaded automatically. Select a figure to add alt text or a caption.

## Share and backup

⋯ → **Preview in new tab** shows publication-style HTML. **Copy all text** copies markdown; **Copy for** Substack or Medium pastes platform-specific footnote HTML. Download `.md`, or Word when Pandoc is installed. **Export all (.zip)** in the Files panel bundles your workspace and owned images. Optional GitHub backup (Account settings; the PAT stays on this device) is a one-way push. Supabase stays the source of truth.

## Notes

The **Notes** panel is a capture stream for notes-to-self: type a thought and it lands timestamped in a channel (default `general`). Manage channels from the Notes panel toolbar. On your phone, BlogIDE opens straight into capture mode.

## Optional AI

Paste an Anthropic or OpenAI key in Account settings (it stays on this device). The AI panel can critique, tighten, retitle, or expand a selection, then Apply a rewrite as a diff.

## Safety net

Every cloud save keeps the previous version. **Version history** in the ⋯ menu lists the last 20 snapshots of each essay with one-click restore. Deletes go to the Trash first. If two devices edit at once, BlogIDE keeps a conflict copy rather than dropping either version.

Happy writing.
$md$;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;

  select not exists (
    select 1 from workspace_nodes where user_id = uid
  ) into is_fresh;

  insert into user_settings (user_id)
  values (uid)
  on conflict (user_id) do nothing;

  -- Starter folders exist only for a brand-new account. After that they
  -- are ordinary folders: trashing or renaming them must not mint twins.
  if is_fresh then
    insert into workspace_nodes (user_id, parent_id, kind, name, position)
    values (uid, null, 'folder', 'essays', 0)
    returning id into essays_id;

    insert into workspace_nodes (user_id, parent_id, kind, name, position)
    values (uid, null, 'folder', 'drafts', 1)
    returning id into drafts_id;
  end if;

  select id into scratch_id
  from workspace_nodes
  where user_id = uid and system_key = 'scratchpad'
  limit 1;

  if scratch_id is null then
    -- Claim a legacy pinned root scratchpad.md from before system_key
    -- existed. Unpinned or nested files with that name are left alone.
    select id into scratch_id
    from workspace_nodes
    where user_id = uid and parent_id is null and kind = 'document'
      and pinned = true
      and lower(name) = 'scratchpad.md'
    order by created_at asc
    limit 1;

    if scratch_id is not null then
      update workspace_nodes
      set system_key = 'scratchpad'
      where id = scratch_id;
    end if;
  end if;

  -- Seed once for brand-new workspaces. Deleting it is permanent.
  if scratch_id is null and is_fresh then
    insert into workspace_nodes (user_id, parent_id, kind, name, position, pinned, system_key)
    values (uid, null, 'document', 'scratchpad.md', 2, true, 'scratchpad')
    returning id into scratch_id;

    insert into documents (node_id, user_id, markdown, status, version, size_bytes)
    values (
      scratch_id,
      uid,
      scratch_md,
      'draft',
      1,
      public.utf8_bytes(scratch_md)
    );
  end if;

  -- Fresh users get a deletable feature tour (never re-created afterwards).
  if is_fresh then
    insert into workspace_nodes (user_id, parent_id, kind, name, position)
    values (uid, null, 'document', 'welcome.md', 3)
    returning id into welcome_id;

    insert into documents (node_id, user_id, markdown, status, version, size_bytes)
    values (
      welcome_id,
      uid,
      welcome_md,
      'draft',
      1,
      public.utf8_bytes(welcome_md)
    );
  end if;

  select id into inbox_id
  from workspace_nodes
  where user_id = uid and system_key = 'inbox'
  limit 1;

  if inbox_id is null then
    insert into workspace_nodes (user_id, parent_id, kind, name, position, system_key)
    values (uid, null, 'folder', 'Notes', 90, 'inbox')
    returning id into inbox_id;
  end if;

  select id into notes_id
  from workspace_nodes
  where user_id = uid and parent_id = inbox_id and kind = 'document'
  order by position asc, created_at asc
  limit 1;

  if notes_id is null then
    insert into workspace_nodes (user_id, parent_id, kind, name, position)
    values (uid, inbox_id, 'document', 'general.md', 0)
    returning id into notes_id;

    insert into documents (node_id, user_id, markdown, status, version, size_bytes)
    values (
      notes_id,
      uid,
      notes_md,
      'draft',
      1,
      public.utf8_bytes(notes_md)
    );
  end if;

  select id into trash_id
  from workspace_nodes
  where user_id = uid and system_key = 'trash'
  limit 1;

  if trash_id is null then
    insert into workspace_nodes (user_id, parent_id, kind, name, position, system_key)
    values (uid, null, 'folder', 'Trash', 100, 'trash')
    returning id into trash_id;
  end if;

  perform public.recompute_used_bytes(uid);

  return jsonb_build_object(
    'essaysId', essays_id,
    'draftsId', drafts_id,
    'scratchpadId', scratch_id,
    'inboxId', inbox_id,
    'notesChannelId', notes_id,
    'trashId', trash_id
  );
end;
$$;

revoke all on function public.ensure_default_workspace() from public;
grant execute on function public.ensure_default_workspace() to authenticated;

-- Create a folder, document, or link under the current user.
drop function if exists public.create_workspace_node(text, text, uuid, text, text);
create or replace function public.create_workspace_node(
  p_kind text,
  p_name text,
  p_parent_id uuid default null,
  p_markdown text default '',
  p_url text default null,
  p_name_enc bytea default null,
  p_url_enc bytea default null,
  p_ciphertext bytea default null,
  p_enc smallint default 0
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  new_id uuid;
  next_pos integer;
  md text := coalesce(p_markdown, '');
  bytes bigint;
  settings user_settings%rowtype;
  store_name text;
  store_url text;
  store_enc smallint := coalesce(p_enc, 0);
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  if p_kind not in ('folder', 'document', 'link') then
    raise exception 'Invalid kind';
  end if;
  if p_parent_id is not null and not exists (
    select 1 from workspace_nodes
    where id = p_parent_id and user_id = uid and kind = 'folder'
  ) then
    raise exception 'Invalid parent';
  end if;

  select * into settings from user_settings where user_id = uid;
  if not found then
    insert into user_settings (user_id) values (uid)
    returning * into settings;
  end if;

  if p_kind = 'document' then
    if store_enc = 1 then
      if p_ciphertext is null then
        raise exception 'Ciphertext required';
      end if;
      bytes := pg_catalog.octet_length(p_ciphertext)::bigint;
      md := '';
    else
      bytes := public.utf8_bytes(md);
    end if;
    if settings.used_bytes + bytes > settings.quota_bytes then
      raise exception 'Quota exceeded';
    end if;
  end if;

  store_name := case when p_name_enc is not null then 'encrypted' else p_name end;
  store_url := case when p_url_enc is not null then null else p_url end;

  select coalesce(max(position), -1) + 1 into next_pos
  from workspace_nodes
  where user_id = uid and parent_id is not distinct from p_parent_id;

  insert into workspace_nodes (
    user_id, parent_id, kind, name, position, url, name_enc, url_enc
  )
  values (
    uid, p_parent_id, p_kind, store_name, next_pos, store_url, p_name_enc, p_url_enc
  )
  returning id into new_id;

  if p_kind = 'document' then
    insert into documents (
      node_id, user_id, markdown, version, size_bytes, ciphertext, enc
    )
    values (
      new_id, uid, md, 1, bytes,
      case when store_enc = 1 then p_ciphertext else null end,
      store_enc
    );
    perform public.recompute_used_bytes(uid);
  end if;

  return new_id;
end;
$$;

revoke all on function public.create_workspace_node(text, text, uuid, text, text, bytea, bytea, bytea, smallint) from public;
grant execute on function public.create_workspace_node(text, text, uuid, text, text, bytea, bytea, bytea, smallint) to authenticated;

-- Optimistic document save with quota accounting.
drop function if exists public.save_document(uuid, text, bigint);
create or replace function public.save_document(
  p_node_id uuid,
  p_markdown text,
  p_base_version bigint,
  p_ciphertext bytea default null,
  p_enc smallint default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  doc documents%rowtype;
  new_bytes bigint;
  delta bigint;
  settings user_settings%rowtype;
  new_version bigint;
  store_markdown text;
  store_cipher bytea;
  store_enc smallint;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;

  select * into doc
  from documents
  where node_id = p_node_id and user_id = uid
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if doc.version <> p_base_version then
    return jsonb_build_object(
      'ok', false,
      'reason', 'conflict',
      'remoteVersion', doc.version,
      'remoteMarkdown', case when doc.enc = 1 then '' else doc.markdown end,
      'remoteEnc', doc.enc,
      'remoteCiphertext', encode(doc.ciphertext, 'hex')
    );
  end if;

  select * into settings from user_settings where user_id = uid for update;
  if not found then
    insert into user_settings (user_id) values (uid)
    returning * into settings;
  end if;

  store_enc := coalesce(p_enc, 0);
  if store_enc = 1 then
    if p_ciphertext is null then
      return jsonb_build_object('ok', false, 'reason', 'invalid_input');
    end if;
    store_markdown := '';
    store_cipher := p_ciphertext;
    new_bytes := pg_catalog.octet_length(p_ciphertext)::bigint;
  else
    store_markdown := coalesce(p_markdown, '');
    store_cipher := null;
    new_bytes := public.utf8_bytes(store_markdown);
  end if;

  delta := new_bytes - doc.size_bytes;
  if settings.used_bytes + delta > settings.quota_bytes then
    return jsonb_build_object('ok', false, 'reason', 'quota');
  end if;

  new_version := doc.version + 1;

  insert into document_revisions (node_id, version, user_id, markdown, ciphertext, enc)
  values (p_node_id, doc.version, uid, doc.markdown, doc.ciphertext, doc.enc)
  on conflict (node_id, version) do nothing;

  delete from document_revisions
  where node_id = p_node_id and version <= doc.version - 20;

  update documents
  set
    markdown = store_markdown,
    ciphertext = store_cipher,
    enc = store_enc,
    version = new_version,
    size_bytes = new_bytes,
    updated_at = now()
  where node_id = p_node_id and user_id = uid;

  update workspace_nodes
  set updated_at = now()
  where id = p_node_id and user_id = uid;

  update user_settings
  set
    used_bytes = used_bytes + delta,
    updated_at = now()
  where user_id = uid;

  return jsonb_build_object(
    'ok', true,
    'version', new_version,
    'sizeBytes', new_bytes
  );
end;
$$;

revoke all on function public.save_document(uuid, text, bigint, bytea, smallint) from public;
grant execute on function public.save_document(uuid, text, bigint, bytea, smallint) to authenticated;

-- Restore a snapshot through save_document (quota + versioning + a snapshot
-- of the current content before it is replaced).
create or replace function public.restore_document_revision(
  p_node_id uuid,
  p_version bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  cur_version bigint;
  rev_markdown text;
  rev_cipher bytea;
  rev_enc smallint;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;

  select version into cur_version
  from documents
  where node_id = p_node_id and user_id = uid;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select markdown, ciphertext, enc
    into rev_markdown, rev_cipher, rev_enc
  from document_revisions
  where node_id = p_node_id and user_id = uid and version = p_version;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'revision_not_found');
  end if;

  return public.save_document(
    p_node_id,
    coalesce(rev_markdown, ''),
    cur_version,
    rev_cipher,
    coalesce(rev_enc, 0)::smallint
  );
end;
$$;

revoke all on function public.restore_document_revision(uuid, bigint) from public;
grant execute on function public.restore_document_revision(uuid, bigint) to authenticated;

-- Move a node under a new parent (or to workspace root).
create or replace function public.move_workspace_node(
  p_node_id uuid,
  p_parent_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  node workspace_nodes%rowtype;
  next_pos integer;
  walk uuid;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;

  select * into node
  from workspace_nodes
  where id = p_node_id and user_id = uid
  for update;

  if not found then
    raise exception 'Node not found';
  end if;

  if node.system_key in ('trash', 'inbox', 'vault') then
    raise exception 'Cannot move a system item';
  end if;

  if p_parent_id is not null then
    if not exists (
      select 1 from workspace_nodes
      where id = p_parent_id and user_id = uid and kind = 'folder'
    ) then
      raise exception 'Invalid parent';
    end if;

    -- Reject cycles: parent cannot be the node or one of its descendants.
    if p_parent_id = p_node_id then
      raise exception 'Cannot move a folder into itself';
    end if;

    walk := p_parent_id;
    while walk is not null loop
      if walk = p_node_id then
        raise exception 'Cannot move a folder into its descendant';
      end if;
      select parent_id into walk
      from workspace_nodes
      where id = walk and user_id = uid;
    end loop;
  end if;

  select coalesce(max(position), -1) + 1 into next_pos
  from workspace_nodes
  where user_id = uid and parent_id is not distinct from p_parent_id;

  update workspace_nodes
  set
    parent_id = p_parent_id,
    position = next_pos,
    updated_at = now()
  where id = p_node_id and user_id = uid;
end;
$$;

revoke all on function public.move_workspace_node(uuid, uuid) from public;
grant execute on function public.move_workspace_node(uuid, uuid) to authenticated;

-- Permanently delete a node (cascades children + documents) and recompute quota.
create or replace function public.delete_workspace_node(p_node_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  node workspace_nodes%rowtype;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;

  select * into node
  from workspace_nodes
  where id = p_node_id and user_id = uid
  for update;

  if not found then
    raise exception 'Node not found';
  end if;

  if node.system_key in ('trash', 'inbox', 'vault') then
    raise exception 'Cannot delete a system item';
  end if;

  delete from workspace_nodes
  where id = p_node_id and user_id = uid;

  perform public.recompute_used_bytes(uid);
end;
$$;

revoke all on function public.delete_workspace_node(uuid) from public;
grant execute on function public.delete_workspace_node(uuid) to authenticated;

-- Create an idempotent local-markdown conflict copy beside its cloud original.
create or replace function public.create_document_conflict_copy(
  p_origin_id uuid,
  p_base_version bigint,
  p_markdown text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  origin_node public.workspace_nodes%rowtype;
  settings public.user_settings%rowtype;
  copy_id uuid;
  copy_key text;
  copy_bytes bigint;
  copy_name text;
  next_pos integer;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;

  if p_origin_id is null or p_base_version is null or p_base_version < 1
    or p_markdown is null then
    return jsonb_build_object('ok', false, 'reason', 'invalid_input');
  end if;

  copy_key := pg_catalog.md5(
    p_origin_id::text || chr(31) || p_base_version::text || chr(31) || p_markdown
  );

  insert into public.user_settings (user_id)
  values (uid)
  on conflict (user_id) do nothing;

  select * into settings
  from public.user_settings
  where user_id = uid
  for update;

  select node.* into origin_node
  from public.workspace_nodes node
  where node.id = p_origin_id
    and node.user_id = uid
    and node.kind = 'document'
    and exists (
      select 1
      from public.documents document
      where document.node_id = node.id
        and document.user_id = uid
    )
  for key share;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select id into copy_id
  from public.workspace_nodes
  where user_id = uid
    and conflict_of = p_origin_id
    and conflict_key = copy_key
    and conflict_resolved_at is null
  limit 1;

  if found then
    return jsonb_build_object('ok', true, 'copyId', copy_id, 'created', false);
  end if;

  copy_bytes := public.utf8_bytes(p_markdown);
  if settings.used_bytes + copy_bytes > settings.quota_bytes then
    return jsonb_build_object('ok', false, 'reason', 'quota');
  end if;

  select coalesce(max(position), -1) + 1 into next_pos
  from public.workspace_nodes
  where user_id = uid
    and parent_id is not distinct from origin_node.parent_id;

  copy_name :=
    regexp_replace(origin_node.name, '\.md$', '', 'i')
    || ' (conflict '
    || to_char(statement_timestamp() at time zone 'UTC', 'YYYY-MM-DD-HH24-MI-SS')
    || ').md';

  begin
    insert into public.workspace_nodes (
      user_id,
      parent_id,
      kind,
      name,
      position,
      conflict_of,
      conflict_base_version,
      conflict_key,
      conflict_created_at
    )
    values (
      uid,
      origin_node.parent_id,
      'document',
      copy_name,
      next_pos,
      p_origin_id,
      p_base_version,
      copy_key,
      statement_timestamp()
    )
    returning id into copy_id;
  exception when unique_violation then
    select id into copy_id
    from public.workspace_nodes
    where user_id = uid
      and conflict_of = p_origin_id
      and conflict_key = copy_key
      and conflict_resolved_at is null
    limit 1;

    if found then
      return jsonb_build_object('ok', true, 'copyId', copy_id, 'created', false);
    end if;
    raise;
  end;

  insert into public.documents (
    node_id,
    user_id,
    markdown,
    version,
    size_bytes
  )
  values (copy_id, uid, p_markdown, 1, copy_bytes);

  update public.user_settings
  set
    used_bytes = used_bytes + copy_bytes,
    updated_at = statement_timestamp()
  where user_id = uid;

  return jsonb_build_object('ok', true, 'copyId', copy_id, 'created', true);
end;
$$;

revoke all on function public.create_document_conflict_copy(uuid, bigint, text) from public;
revoke all on function public.create_document_conflict_copy(uuid, bigint, text) from anon;
grant execute on function public.create_document_conflict_copy(uuid, bigint, text) to authenticated;

-- Resolve a conflict without discarding either body. Replaced cloud content is
-- retained in revisions, and discarded conflict copies are recoverable in Trash.
create or replace function public.resolve_document_conflict(
  p_copy_id uuid,
  p_resolution text,
  p_expected_origin_version bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  copy_node public.workspace_nodes%rowtype;
  copy_document public.documents%rowtype;
  origin_document public.documents%rowtype;
  save_result jsonb;
  trash_id uuid;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;

  if p_resolution is null
    or p_resolution not in ('keep_cloud', 'use_mine', 'keep_both') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_resolution');
  end if;

  if p_resolution = 'use_mine' and p_expected_origin_version is null then
    return jsonb_build_object('ok', false, 'reason', 'expected_version_required');
  end if;

  select * into copy_document
  from public.documents
  where node_id = p_copy_id
    and user_id = uid
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select * into copy_node
  from public.workspace_nodes
  where id = p_copy_id
    and user_id = uid
    and kind = 'document'
  for update;

  if not found or copy_node.conflict_of is null then
    return jsonb_build_object('ok', false, 'reason', 'not_conflict_copy');
  end if;

  if copy_node.conflict_resolved_at is not null
    or copy_node.conflict_resolution is not null then
    return jsonb_build_object('ok', false, 'reason', 'already_resolved');
  end if;

  select document.* into origin_document
  from public.documents document
  where document.node_id = copy_node.conflict_of
    and document.user_id = uid
    and exists (
      select 1
      from public.workspace_nodes origin
      where origin.id = document.node_id
        and origin.user_id = uid
        and origin.kind = 'document'
    )
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'origin_not_found');
  end if;

  if p_resolution in ('keep_cloud', 'use_mine') then
    select id into trash_id
    from public.workspace_nodes
    where user_id = uid
      and system_key = 'trash'
      and kind = 'folder'
    limit 1;

    if trash_id is null then
      insert into public.workspace_nodes (
        user_id,
        parent_id,
        kind,
        name,
        position,
        system_key
      )
      values (uid, null, 'folder', 'Trash', 100, 'trash')
      on conflict (user_id, system_key) where system_key is not null do nothing;

      select id into trash_id
      from public.workspace_nodes
      where user_id = uid
        and system_key = 'trash'
        and kind = 'folder'
      limit 1;
    end if;

    if trash_id is null then
      return jsonb_build_object('ok', false, 'reason', 'trash_unavailable');
    end if;
  end if;

  if p_resolution = 'use_mine' then
    save_result := public.save_document(
      copy_node.conflict_of,
      copy_document.markdown,
      p_expected_origin_version
    );

    if not coalesce((save_result ->> 'ok')::boolean, false) then
      return save_result || jsonb_build_object('copyId', p_copy_id);
    end if;

    perform public.move_workspace_node(p_copy_id, trash_id);

    update public.workspace_nodes
    set
      conflict_resolution = p_resolution,
      conflict_resolved_at = statement_timestamp(),
      updated_at = statement_timestamp()
    where id = p_copy_id
      and user_id = uid;

    return save_result || jsonb_build_object(
      'copyId', p_copy_id,
      'originId', copy_node.conflict_of,
      'resolution', p_resolution
    );
  end if;

  if p_resolution = 'keep_cloud' then
    perform public.move_workspace_node(p_copy_id, trash_id);
  end if;

  update public.workspace_nodes
  set
    conflict_resolution = p_resolution,
    conflict_resolved_at = statement_timestamp(),
    updated_at = statement_timestamp()
  where id = p_copy_id
    and user_id = uid;

  return jsonb_build_object(
    'ok', true,
    'copyId', p_copy_id,
    'originId', copy_node.conflict_of,
    'resolution', p_resolution,
    'version', origin_document.version
  );
end;
$$;

revoke all on function public.resolve_document_conflict(uuid, text, bigint) from public;
revoke all on function public.resolve_document_conflict(uuid, text, bigint) from anon;
grant execute on function public.resolve_document_conflict(uuid, text, bigint) to authenticated;

-- Assets bucket (migrations 20260717153000, 20260723220000, 20260915163000) --
-- Essay images and Library PDFs. Private: reads go through signed URLs, and
-- each user may only touch objects under their own user-id prefix.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'assets',
  'assets',
  false,
  5242880, -- 5 MiB
  array['image/webp', 'image/jpeg', 'image/png', 'image/gif', 'application/pdf']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "assets_select_own" on storage.objects;
drop policy if exists "assets_insert_own" on storage.objects;
drop policy if exists "assets_update_own" on storage.objects;
drop policy if exists "assets_delete_own" on storage.objects;

create policy "assets_select_own"
  on storage.objects for select to authenticated
  using (bucket_id = 'assets' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "assets_insert_own"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'assets' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "assets_update_own"
  on storage.objects for update to authenticated
  using (bucket_id = 'assets' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "assets_delete_own"
  on storage.objects for delete to authenticated
  using (bucket_id = 'assets' and (storage.foldername(name))[1] = auth.uid()::text);

-- Storage inventory + Library (see migration 20260723220000_*) --------------

create table if not exists user_assets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  path text not null,
  byte_size bigint not null check (byte_size >= 0),
  content_type text not null default 'application/octet-stream',
  kind text not null check (kind in ('essay_image', 'library_pdf')),
  node_id uuid references workspace_nodes(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (user_id, path)
);

create index if not exists user_assets_user_id_idx on user_assets (user_id);

alter table user_assets enable row level security;
drop policy if exists "user_assets owner select" on user_assets;
create policy "user_assets owner select" on user_assets
  for select using (auth.uid() = user_id);
revoke insert, update, delete on user_assets from anon, authenticated;
grant select on user_assets to authenticated;

create table if not exists library_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('pdf', 'link', 'bibtex')),
  title text not null,
  url text,
  asset_path text,
  byte_size bigint not null default 0 check (byte_size >= 0),
  bibtex text,
  cite_key text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Existing projects that created library_items before BibTeX rows.
alter table library_items drop constraint if exists library_items_kind_check;
alter table library_items add constraint library_items_kind_check
  check (kind in ('pdf', 'link', 'bibtex'));
alter table library_items add column if not exists bibtex text;
alter table library_items add column if not exists cite_key text;

create index if not exists library_items_user_id_idx on library_items (user_id);
create unique index if not exists library_items_user_link_url_uidx
  on library_items (user_id, url)
  where kind = 'link' and url is not null;
create unique index if not exists library_items_user_bibtex_key_uidx
  on library_items (user_id, cite_key)
  where kind = 'bibtex' and cite_key is not null;

alter table library_items enable row level security;
drop policy if exists "library_items owner select" on library_items;
drop policy if exists "library_items owner insert" on library_items;
drop policy if exists "library_items owner update" on library_items;
drop policy if exists "library_items owner delete" on library_items;
create policy "library_items owner select" on library_items
  for select using (auth.uid() = user_id);
create policy "library_items owner insert" on library_items
  for insert with check (auth.uid() = user_id);
create policy "library_items owner update" on library_items
  for update using (auth.uid() = user_id);
create policy "library_items owner delete" on library_items
  for delete using (auth.uid() = user_id);
grant select, insert, update, delete on library_items to authenticated;

create or replace function public.register_user_asset(
  p_path text,
  p_byte_size bigint,
  p_content_type text,
  p_kind text,
  p_node_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  settings user_settings%rowtype;
  prefix text;
  old_bytes bigint := 0;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  if p_path is null or length(trim(p_path)) = 0 then
    raise exception 'path required';
  end if;
  if p_byte_size is null or p_byte_size < 0 then
    raise exception 'byte_size must be >= 0';
  end if;
  if p_kind not in ('essay_image', 'library_pdf') then
    raise exception 'invalid kind';
  end if;
  prefix := uid::text || '/';
  if position(prefix in p_path) <> 1 then
    raise exception 'path must be under the user prefix';
  end if;

  insert into user_settings (user_id)
  values (uid)
  on conflict (user_id) do nothing;

  select * into settings from user_settings where user_id = uid for update;

  select byte_size into old_bytes
  from user_assets where user_id = uid and path = p_path;
  old_bytes := coalesce(old_bytes, 0);

  if settings.used_bytes - old_bytes + p_byte_size > settings.quota_bytes then
    return jsonb_build_object('ok', false, 'reason', 'quota');
  end if;

  insert into user_assets (user_id, path, byte_size, content_type, kind, node_id)
  values (
    uid, p_path, p_byte_size,
    coalesce(nullif(trim(p_content_type), ''), 'application/octet-stream'),
    p_kind, p_node_id
  )
  on conflict (user_id, path) do update
  set
    byte_size = excluded.byte_size,
    content_type = excluded.content_type,
    kind = excluded.kind,
    node_id = coalesce(excluded.node_id, user_assets.node_id);

  perform public.recompute_used_bytes(uid);
  return jsonb_build_object('ok', true, 'path', p_path);
end;
$$;

revoke all on function public.register_user_asset(text, bigint, text, text, uuid) from public;
grant execute on function public.register_user_asset(text, bigint, text, text, uuid) to authenticated;

create or replace function public.release_asset_path(p_path text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  removed bigint := 0;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;

  delete from user_assets
  where user_id = uid and path = p_path
  returning byte_size into removed;

  if removed is null then
    return jsonb_build_object('ok', true, 'released', 0);
  end if;

  perform public.recompute_used_bytes(uid);
  return jsonb_build_object('ok', true, 'released', removed);
end;
$$;

revoke all on function public.release_asset_path(text) from public;
grant execute on function public.release_asset_path(text) to authenticated;

-- Vault RPCs (also in 20260915163000_vault_and_private_assets.sql)
drop function if exists public.create_document_conflict_copy(uuid, bigint, text);

create or replace function public.create_document_conflict_copy(
  p_origin_id uuid,
  p_base_version bigint,
  p_markdown text,
  p_conflict_key text default null,
  p_ciphertext bytea default null,
  p_enc smallint default 0,
  p_name_enc bytea default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  origin_node public.workspace_nodes%rowtype;
  settings public.user_settings%rowtype;
  copy_id uuid;
  copy_key text;
  copy_bytes bigint;
  copy_name text;
  next_pos integer;
  store_enc smallint := coalesce(p_enc, 0);
  store_markdown text;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;

  if p_origin_id is null or p_base_version is null or p_base_version < 1 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_input');
  end if;

  if store_enc = 1 then
    if p_ciphertext is null or p_conflict_key is null then
      return jsonb_build_object('ok', false, 'reason', 'invalid_input');
    end if;
    store_markdown := '';
    copy_bytes := pg_catalog.octet_length(p_ciphertext)::bigint;
    copy_key := p_conflict_key;
  else
    if p_markdown is null then
      return jsonb_build_object('ok', false, 'reason', 'invalid_input');
    end if;
    store_markdown := p_markdown;
    copy_bytes := public.utf8_bytes(p_markdown);
    copy_key := coalesce(
      nullif(p_conflict_key, ''),
      pg_catalog.md5(
        p_origin_id::text || chr(31) || p_base_version::text || chr(31) || p_markdown
      )
    );
  end if;

  insert into public.user_settings (user_id)
  values (uid)
  on conflict (user_id) do nothing;

  select * into settings
  from public.user_settings
  where user_id = uid
  for update;

  select node.* into origin_node
  from public.workspace_nodes node
  where node.id = p_origin_id
    and node.user_id = uid
    and node.kind = 'document'
    and exists (
      select 1
      from public.documents document
      where document.node_id = node.id
        and document.user_id = uid
    )
  for key share;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select id into copy_id
  from public.workspace_nodes
  where user_id = uid
    and conflict_of = p_origin_id
    and conflict_key = copy_key
    and conflict_resolved_at is null
  limit 1;

  if found then
    return jsonb_build_object('ok', true, 'copyId', copy_id, 'created', false);
  end if;

  if settings.used_bytes + copy_bytes > settings.quota_bytes then
    return jsonb_build_object('ok', false, 'reason', 'quota');
  end if;

  select coalesce(max(position), -1) + 1 into next_pos
  from public.workspace_nodes
  where user_id = uid
    and parent_id is not distinct from origin_node.parent_id;

  copy_name :=
    case when p_name_enc is not null then 'encrypted'
    else
      regexp_replace(origin_node.name, '\.md$', '', 'i')
      || ' (conflict '
      || to_char(statement_timestamp() at time zone 'UTC', 'YYYY-MM-DD-HH24-MI-SS')
      || ').md'
    end;

  begin
    insert into public.workspace_nodes (
      user_id,
      parent_id,
      kind,
      name,
      position,
      name_enc,
      conflict_of,
      conflict_base_version,
      conflict_key,
      conflict_created_at
    )
    values (
      uid,
      origin_node.parent_id,
      'document',
      copy_name,
      next_pos,
      p_name_enc,
      p_origin_id,
      p_base_version,
      copy_key,
      statement_timestamp()
    )
    returning id into copy_id;
  exception when unique_violation then
    select id into copy_id
    from public.workspace_nodes
    where user_id = uid
      and conflict_of = p_origin_id
      and conflict_key = copy_key
      and conflict_resolved_at is null
    limit 1;

    if found then
      return jsonb_build_object('ok', true, 'copyId', copy_id, 'created', false);
    end if;
    raise;
  end;

  insert into public.documents (
    node_id,
    user_id,
    markdown,
    version,
    size_bytes,
    ciphertext,
    enc
  )
  values (
    copy_id, uid, store_markdown, 1, copy_bytes,
    case when store_enc = 1 then p_ciphertext else null end,
    store_enc
  );

  update public.user_settings
  set
    used_bytes = used_bytes + copy_bytes,
    updated_at = statement_timestamp()
  where user_id = uid;

  return jsonb_build_object('ok', true, 'copyId', copy_id, 'created', true);
end;
$$;

revoke all on function public.create_document_conflict_copy(uuid, bigint, text, text, bytea, smallint, bytea) from public;
revoke all on function public.create_document_conflict_copy(uuid, bigint, text, text, bytea, smallint, bytea) from anon;
grant execute on function public.create_document_conflict_copy(uuid, bigint, text, text, bytea, smallint, bytea) to authenticated;

create or replace function public.create_vault(
  p_dek_wrapped_pass bytea,
  p_salt_pass bytea,
  p_dek_wrapped_recovery bytea,
  p_salt_recovery bytea,
  p_verifier bytea,
  p_kdf text default 'pbkdf2-sha256',
  p_kdf_params jsonb default '{"iterations":600000}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  vault_id uuid;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;

  if exists (select 1 from user_vault where user_id = uid) then
    return jsonb_build_object('ok', false, 'reason', 'exists');
  end if;

  select id into vault_id
  from workspace_nodes
  where user_id = uid and system_key = 'vault'
  limit 1;

  if vault_id is null then
    insert into workspace_nodes (
      user_id, parent_id, kind, name, position, system_key
    )
    values (uid, null, 'folder', 'Vault', 80, 'vault')
    returning id into vault_id;
  end if;

  insert into user_vault (
    user_id,
    node_id,
    dek_wrapped_pass,
    kdf,
    kdf_params,
    salt_pass,
    dek_wrapped_recovery,
    salt_recovery,
    verifier
  )
  values (
    uid,
    vault_id,
    p_dek_wrapped_pass,
    coalesce(nullif(p_kdf, ''), 'pbkdf2-sha256'),
    coalesce(p_kdf_params, '{"iterations":600000}'::jsonb),
    p_salt_pass,
    p_dek_wrapped_recovery,
    p_salt_recovery,
    p_verifier
  );

  return jsonb_build_object('ok', true, 'nodeId', vault_id);
end;
$$;

revoke all on function public.create_vault(bytea, bytea, bytea, bytea, bytea, text, jsonb) from public;
grant execute on function public.create_vault(bytea, bytea, bytea, bytea, bytea, text, jsonb) to authenticated;

create or replace function public.update_vault_wraps(
  p_dek_wrapped_pass bytea,
  p_salt_pass bytea,
  p_dek_wrapped_recovery bytea default null,
  p_salt_recovery bytea default null,
  p_kdf text default null,
  p_kdf_params jsonb default null,
  p_verifier bytea default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  if p_dek_wrapped_pass is null or p_salt_pass is null then
    raise exception 'Passphrase wrap is required';
  end if;

  update user_vault
  set
    dek_wrapped_pass = p_dek_wrapped_pass,
    salt_pass = p_salt_pass,
    dek_wrapped_recovery = coalesce(p_dek_wrapped_recovery, dek_wrapped_recovery),
    salt_recovery = coalesce(p_salt_recovery, salt_recovery),
    kdf = coalesce(nullif(p_kdf, ''), kdf),
    kdf_params = coalesce(p_kdf_params, kdf_params),
    verifier = coalesce(p_verifier, verifier),
    updated_at = now()
  where user_id = uid;

  if not found then
    raise exception 'Vault not found';
  end if;
end;
$$;

revoke all on function public.update_vault_wraps(bytea, bytea, bytea, bytea, text, jsonb, bytea) from public;
grant execute on function public.update_vault_wraps(bytea, bytea, bytea, bytea, text, jsonb, bytea) to authenticated;

create or replace function public.purge_document_revisions(p_node_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  if not exists (
    select 1 from workspace_nodes
    where id = p_node_id and user_id = uid
  ) then
    raise exception 'Node not found';
  end if;
  delete from document_revisions
  where node_id = p_node_id and user_id = uid;
end;
$$;

revoke all on function public.purge_document_revisions(uuid) from public;
grant execute on function public.purge_document_revisions(uuid) to authenticated;

create or replace function public.set_workspace_node_enc(
  p_node_id uuid,
  p_name text,
  p_name_enc bytea default null,
  p_url text default null,
  p_url_enc bytea default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  node workspace_nodes%rowtype;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;

  select * into node
  from workspace_nodes
  where id = p_node_id and user_id = uid
  for update;

  if not found then
    raise exception 'Node not found';
  end if;
  if node.system_key in ('trash', 'inbox', 'vault') then
    raise exception 'Cannot rename a system item';
  end if;

  update workspace_nodes
  set
    name = coalesce(nullif(p_name, ''), name),
    name_enc = p_name_enc,
    url = p_url,
    url_enc = p_url_enc,
    updated_at = now()
  where id = p_node_id and user_id = uid;
end;
$$;

revoke all on function public.set_workspace_node_enc(uuid, text, bytea, text, bytea) from public;
grant execute on function public.set_workspace_node_enc(uuid, text, bytea, text, bytea) to authenticated;

create or replace function public.delete_vault()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  vault_id uuid;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;

  select node_id into vault_id from user_vault where user_id = uid;
  if vault_id is null then
    select id into vault_id
    from workspace_nodes
    where user_id = uid and system_key = 'vault'
    limit 1;
  end if;
  if vault_id is null then
    return;
  end if;

  if exists (
    select 1 from workspace_nodes
    where parent_id = vault_id and user_id = uid
  ) then
    raise exception 'Vault is not empty';
  end if;

  delete from user_vault where user_id = uid;
  delete from workspace_nodes where id = vault_id and user_id = uid;
end;
$$;

revoke all on function public.delete_vault() from public;
grant execute on function public.delete_vault() to authenticated;

-- Seed example (run manually): insert into beta_codes (code) values ('WRITE-2026');

-- Collaborative sharing (mirrors migrations/20260930180000_document_shares.sql)
-- Collaborative sharing, phase 1: per-person share links.
--
-- A share grants one invitee (by email) a role on one essay. The link
-- carries a random token; the first signed-in account whose email matches
-- claims the share, and from then on only that account can use it.
-- Signup does not verify email ownership (accounts are created with
-- email_confirm), so the token — not the email — is the secret.
--
-- Invitees never read `documents` directly. They go through
-- open_shared_document, which checks the share, refuses vault and
-- trashed essays, and returns the markdown.

create table if not exists document_shares (
  id uuid primary key default gen_random_uuid(),
  node_id uuid not null references workspace_nodes(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  grantee_email text not null,
  grantee_id uuid references auth.users(id) on delete set null,
  role text not null default 'commenter',
  token text not null default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_opened_at timestamptz,
  constraint document_shares_role_check
    check (role in ('viewer', 'commenter', 'suggester')),
  constraint document_shares_email_check
    check (
      grantee_email = lower(btrim(grantee_email))
      and grantee_email ~ '^[^@\s]+@[^@\s]+$'
    ),
  constraint document_shares_node_email_key unique (node_id, grantee_email),
  constraint document_shares_token_key unique (token)
);

create index if not exists document_shares_owner_idx
  on document_shares (owner_id, node_id);
create index if not exists document_shares_grantee_idx
  on document_shares (grantee_id)
  where grantee_id is not null;

alter table document_shares enable row level security;

drop policy if exists "document_shares owner select" on document_shares;
create policy "document_shares owner select" on document_shares
  for select using (auth.uid() = owner_id);

-- Writes go through the RPCs below (ownership, vault, and cap checks).
revoke all on document_shares from anon, authenticated;
grant select on document_shares to authenticated;

-- True when the node sits anywhere under the user's Trash section.
create or replace function public.node_in_trash(p_node_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  with recursive up as (
    select id, parent_id, system_key
    from workspace_nodes
    where id = p_node_id
    union all
    select w.id, w.parent_id, w.system_key
    from workspace_nodes w
    join up on w.id = up.parent_id
  )
  select exists (select 1 from up where system_key = 'trash');
$$;

revoke all on function public.node_in_trash(uuid) from public, anon, authenticated;

-- Display name for share lists and the viewer header (never the password
-- or other metadata).
create or replace function public.user_display_name(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
    nullif(btrim(u.raw_user_meta_data ->> 'name'), ''),
    nullif(btrim(u.raw_user_meta_data ->> 'display_name'), ''),
    split_part(u.email, '@', 1)
  )
  from auth.users u
  where u.id = p_user_id;
$$;

revoke all on function public.user_display_name(uuid) from public, anon, authenticated;

create or replace function public.share_document(
  p_node_id uuid,
  p_email text,
  p_role text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  email_norm text := lower(btrim(coalesce(p_email, '')));
  owner_email text;
  doc_enc smallint;
  share_count integer;
  saved document_shares;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  if p_role not in ('viewer', 'commenter', 'suggester') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_role');
  end if;
  if email_norm !~ '^[^@\s]+@[^@\s]+$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_email');
  end if;

  select d.enc into doc_enc
  from documents d
  join workspace_nodes n on n.id = d.node_id
  where d.node_id = p_node_id
    and d.user_id = uid
    and n.kind = 'document';
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if doc_enc <> 0 then
    return jsonb_build_object('ok', false, 'reason', 'vault');
  end if;
  if public.node_in_trash(p_node_id) then
    return jsonb_build_object('ok', false, 'reason', 'trashed');
  end if;

  select lower(email) into owner_email from auth.users where id = uid;
  if owner_email = email_norm then
    return jsonb_build_object('ok', false, 'reason', 'self');
  end if;

  select count(*) into share_count
  from document_shares
  where node_id = p_node_id and grantee_email <> email_norm;
  if share_count >= 50 then
    return jsonb_build_object('ok', false, 'reason', 'too_many');
  end if;

  insert into document_shares (node_id, owner_id, grantee_email, role)
  values (p_node_id, uid, email_norm, p_role)
  on conflict (node_id, grantee_email)
  do update set role = excluded.role, updated_at = now()
  returning * into saved;

  return jsonb_build_object('ok', true, 'id', saved.id, 'token', saved.token);
end;
$$;

revoke all on function public.share_document(uuid, text, text) from public;
grant execute on function public.share_document(uuid, text, text) to authenticated;

create or replace function public.update_document_share(
  p_share_id uuid,
  p_role text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  if p_role not in ('viewer', 'commenter', 'suggester') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_role');
  end if;
  update document_shares
  set role = p_role, updated_at = now()
  where id = p_share_id and owner_id = uid;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.update_document_share(uuid, text) from public;
grant execute on function public.update_document_share(uuid, text) to authenticated;

-- Owner removes a share, or an invitee leaves one they claimed.
create or replace function public.revoke_document_share(p_share_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  delete from document_shares
  where id = p_share_id and (owner_id = uid or grantee_id = uid);
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.revoke_document_share(uuid) from public;
grant execute on function public.revoke_document_share(uuid) to authenticated;

-- Fresh token: old links stop working (e.g. a forwarded invite).
create or replace function public.reset_document_share_link(p_share_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  next_token text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  update document_shares
  set token = next_token, grantee_id = null, updated_at = now()
  where id = p_share_id and owner_id = uid;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'token', next_token);
end;
$$;

revoke all on function public.reset_document_share_link(uuid) from public;
grant execute on function public.reset_document_share_link(uuid) to authenticated;

-- Invitee opens a share link. Claims an unclaimed share for the signed-in
-- account when its email matches; afterwards only that account may use it.
create or replace function public.open_shared_document(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  my_email text;
  share document_shares;
  doc documents;
  node_name text;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;

  select * into share from document_shares where token = p_token;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if share.owner_id = uid then
    return jsonb_build_object('ok', false, 'reason', 'owner', 'node_id', share.node_id);
  end if;

  if share.grantee_id is null then
    select lower(email) into my_email from auth.users where id = uid;
    if my_email is distinct from share.grantee_email then
      return jsonb_build_object(
        'ok', false,
        'reason', 'wrong_account',
        'invited_email', share.grantee_email
      );
    end if;
    update document_shares set grantee_id = uid where id = share.id;
  elsif share.grantee_id <> uid then
    return jsonb_build_object('ok', false, 'reason', 'claimed');
  end if;

  select * into doc
  from documents
  where node_id = share.node_id and user_id = share.owner_id;
  if not found or public.node_in_trash(share.node_id) then
    return jsonb_build_object('ok', false, 'reason', 'unavailable');
  end if;
  if doc.enc <> 0 then
    return jsonb_build_object('ok', false, 'reason', 'unavailable');
  end if;

  select name into node_name from workspace_nodes where id = share.node_id;

  update document_shares set last_opened_at = now() where id = share.id;

  return jsonb_build_object(
    'ok', true,
    'share_id', share.id,
    'node_id', share.node_id,
    'role', share.role,
    'name', node_name,
    'markdown', doc.markdown,
    'version', doc.version,
    'updated_at', doc.updated_at,
    'owner_id', share.owner_id,
    'owner_name', public.user_display_name(share.owner_id)
  );
end;
$$;

revoke all on function public.open_shared_document(text) from public;
grant execute on function public.open_shared_document(text) to authenticated;

-- Essays shared with the signed-in account (claimed shares only).
create or replace function public.list_shared_with_me()
returns table (
  share_id uuid,
  token text,
  node_id uuid,
  role text,
  name text,
  owner_name text,
  updated_at timestamptz,
  last_opened_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    s.id,
    s.token,
    s.node_id,
    s.role,
    n.name,
    public.user_display_name(s.owner_id),
    d.updated_at,
    s.last_opened_at
  from document_shares s
  join workspace_nodes n on n.id = s.node_id
  join documents d on d.node_id = s.node_id
  where s.grantee_id = auth.uid()
    and d.enc = 0
    and not public.node_in_trash(s.node_id)
  order by d.updated_at desc nulls last;
$$;

revoke all on function public.list_shared_with_me() from public;
grant execute on function public.list_shared_with_me() to authenticated;

-- Signup route (service role): may this email skip the beta code because it
-- holds an unclaimed invite with this token?
create or replace function public.share_invite_allows_signup(
  p_token text,
  p_email text
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from document_shares
    where token = p_token
      and grantee_id is null
      and grantee_email = lower(btrim(p_email))
  );
$$;

revoke all on function public.share_invite_allows_signup(text, text) from public, anon, authenticated;

-- Collaborative sharing, phase 2: comment threads on shared essays.
--
-- Comments live beside the essay, never in its markdown. A thread root
-- carries a text-quote anchor (see lib/comments/anchors.ts); replies point
-- at their root through thread_id. Everything goes through the definer RPCs
-- below, which accept the owner or a claimed share. Viewers can read
-- threads; commenters and suggesters can also write. Vault and trashed
-- essays are refused, same as open_shared_document.

create table if not exists document_comments (
  id uuid primary key default gen_random_uuid(),
  node_id uuid not null references workspace_nodes(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  thread_id uuid references document_comments(id) on delete cascade,
  kind text not null default 'comment',
  anchor jsonb,
  body text not null,
  suggestion jsonb,
  status text not null default 'open',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references auth.users(id) on delete set null,
  constraint document_comments_kind_check
    check (kind in ('comment', 'suggestion')),
  constraint document_comments_status_check
    check (status in ('open', 'resolved', 'accepted', 'rejected')),
  constraint document_comments_body_check
    check (char_length(body) between 1 and 5000),
  constraint document_comments_root_anchor_check
    check ((thread_id is null) = (anchor is not null))
);

-- Suggested edits: a thread root with kind = 'suggestion'. Its anchor quotes
-- the words to change and suggestion->>'insert' holds the words to put there.
-- The body is the suggester's optional note, so it may be empty.
alter table document_comments drop constraint if exists document_comments_body_check;
alter table document_comments add constraint document_comments_body_check
  check (
    char_length(body) <= 5000
    and (char_length(body) >= 1 or kind = 'suggestion')
  );
alter table document_comments drop constraint if exists document_comments_suggestion_check;
alter table document_comments add constraint document_comments_suggestion_check
  check (
    (kind = 'suggestion') = (suggestion is not null)
    and (kind <> 'suggestion' or thread_id is null)
  );

create index if not exists document_comments_node_idx
  on document_comments (node_id, created_at);
create index if not exists document_comments_thread_idx
  on document_comments (thread_id)
  where thread_id is not null;

alter table document_comments enable row level security;

drop policy if exists "document_comments owner select" on document_comments;
create policy "document_comments owner select" on document_comments
  for select using (auth.uid() = owner_id);

-- Writes (and invitee reads) go through the RPCs below.
revoke all on document_comments from anon, authenticated;
grant select on document_comments to authenticated;

-- The caller's access to an essay's comments: 'owner', the claimed share's
-- role, or null. Vault, trashed, and missing essays give null.
create or replace function public.document_comment_access(p_node_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  doc_owner uuid;
  doc_enc smallint;
  share_role text;
begin
  if uid is null then
    return null;
  end if;
  select d.user_id, d.enc into doc_owner, doc_enc
  from documents d
  where d.node_id = p_node_id;
  if not found or doc_enc <> 0 or public.node_in_trash(p_node_id) then
    return null;
  end if;
  if doc_owner = uid then
    return 'owner';
  end if;
  select s.role into share_role
  from document_shares s
  where s.node_id = p_node_id and s.grantee_id = uid;
  return share_role;
end;
$$;

revoke all on function public.document_comment_access(uuid) from public, anon, authenticated;

-- Anchor shape check (the client builds anchors; the server only bounds
-- them so a row can't carry arbitrary payloads).
create or replace function public.document_comment_anchor_ok(p_anchor jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select
    jsonb_typeof(p_anchor) = 'object'
    and p_anchor ->> 'scope' in ('body', 'footnote')
    and (
      p_anchor ->> 'scope' = 'body'
      or char_length(coalesce(p_anchor ->> 'footnoteId', '')) between 1 and 200
    )
    and char_length(coalesce(p_anchor ->> 'quote', '')) between 1 and 2000
    and char_length(coalesce(p_anchor ->> 'prefix', '')) <= 200
    and char_length(coalesce(p_anchor ->> 'suffix', '')) <= 200
    and jsonb_typeof(coalesce(p_anchor -> 'hint', '0'::jsonb)) = 'number'
    and pg_column_size(p_anchor) <= 8192;
$$;

revoke all on function public.document_comment_anchor_ok(jsonb) from public, anon, authenticated;

create or replace function public.list_document_comments(p_node_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  access text := public.document_comment_access(p_node_id);
  rows jsonb;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if access is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'thread_id', c.thread_id,
    'author_id', c.author_id,
    'author_name', public.user_display_name(c.author_id),
    'kind', c.kind,
    'anchor', c.anchor,
    'body', c.body,
    'suggestion', c.suggestion,
    'status', c.status,
    'created_at', c.created_at,
    'updated_at', c.updated_at,
    'resolved_at', c.resolved_at,
    'resolved_by', c.resolved_by
  ) order by c.created_at, c.id), '[]'::jsonb)
  into rows
  from document_comments c
  where c.node_id = p_node_id;

  return jsonb_build_object(
    'ok', true,
    'access', access,
    'me', auth.uid(),
    'comments', rows
  );
end;
$$;

revoke all on function public.list_document_comments(uuid) from public;
grant execute on function public.list_document_comments(uuid) to authenticated;

create or replace function public.add_document_comment(
  p_node_id uuid,
  p_anchor jsonb,
  p_body text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  access text := public.document_comment_access(p_node_id);
  body_trim text := btrim(coalesce(p_body, ''));
  doc_owner uuid;
  thread_count integer;
  saved document_comments;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  if access is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if access not in ('owner', 'commenter', 'suggester') then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;
  if char_length(body_trim) not between 1 and 5000 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_body');
  end if;
  if not public.document_comment_anchor_ok(p_anchor) then
    return jsonb_build_object('ok', false, 'reason', 'invalid_anchor');
  end if;

  select count(*) into thread_count
  from document_comments
  where node_id = p_node_id and thread_id is null;
  if thread_count >= 500 then
    return jsonb_build_object('ok', false, 'reason', 'too_many');
  end if;

  select user_id into doc_owner from documents where node_id = p_node_id;

  insert into document_comments (node_id, owner_id, author_id, anchor, body)
  values (p_node_id, doc_owner, uid, p_anchor, body_trim)
  returning * into saved;

  return jsonb_build_object('ok', true, 'id', saved.id, 'created_at', saved.created_at);
end;
$$;

revoke all on function public.add_document_comment(uuid, jsonb, text) from public;
grant execute on function public.add_document_comment(uuid, jsonb, text) to authenticated;

create or replace function public.reply_to_comment(
  p_thread_id uuid,
  p_body text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  root document_comments;
  access text;
  body_trim text := btrim(coalesce(p_body, ''));
  reply_count integer;
  saved document_comments;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  select * into root
  from document_comments
  where id = p_thread_id and thread_id is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  access := public.document_comment_access(root.node_id);
  if access is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if access not in ('owner', 'commenter', 'suggester') then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;
  if char_length(body_trim) not between 1 and 5000 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_body');
  end if;

  select count(*) into reply_count
  from document_comments
  where thread_id = p_thread_id;
  if reply_count >= 200 then
    return jsonb_build_object('ok', false, 'reason', 'too_many');
  end if;

  insert into document_comments (node_id, owner_id, author_id, thread_id, body)
  values (root.node_id, root.owner_id, uid, root.id, body_trim)
  returning * into saved;

  update document_comments set updated_at = now() where id = root.id;

  return jsonb_build_object('ok', true, 'id', saved.id, 'created_at', saved.created_at);
end;
$$;

revoke all on function public.reply_to_comment(uuid, text) from public;
grant execute on function public.reply_to_comment(uuid, text) to authenticated;

-- Authors edit their own words while they still have write access.
create or replace function public.edit_comment(
  p_comment_id uuid,
  p_body text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  target document_comments;
  access text;
  body_trim text := btrim(coalesce(p_body, ''));
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  select * into target from document_comments where id = p_comment_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  access := public.document_comment_access(target.node_id);
  if access is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if target.author_id <> uid
    or access not in ('owner', 'commenter', 'suggester') then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;
  if char_length(body_trim) not between 1 and 5000 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_body');
  end if;
  update document_comments
  set body = body_trim, updated_at = now()
  where id = p_comment_id;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.edit_comment(uuid, text) from public;
grant execute on function public.edit_comment(uuid, text) to authenticated;

-- Authors delete their own comment. Deleting a thread root removes its
-- replies (thread_id cascades).
create or replace function public.delete_comment(p_comment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  target document_comments;
  access text;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  select * into target from document_comments where id = p_comment_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  access := public.document_comment_access(target.node_id);
  if access is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if target.author_id <> uid
    or access not in ('owner', 'commenter', 'suggester') then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;
  delete from document_comments where id = p_comment_id;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.delete_comment(uuid) from public;
grant execute on function public.delete_comment(uuid) to authenticated;

-- Resolve or reopen a thread: the essay owner, or the thread's author while
-- they still have write access.
create or replace function public.set_thread_status(
  p_thread_id uuid,
  p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  root document_comments;
  access text;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  if p_status not in ('open', 'resolved') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_status');
  end if;
  select * into root
  from document_comments
  where id = p_thread_id and thread_id is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  -- Suggestions are accepted or rejected (set_suggestion_status).
  if root.kind = 'suggestion' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_status');
  end if;
  access := public.document_comment_access(root.node_id);
  if access is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if not (
    access = 'owner'
    or (root.author_id = uid and access in ('commenter', 'suggester'))
  ) then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;
  update document_comments
  set status = p_status,
      resolved_at = case when p_status = 'resolved' then now() else null end,
      resolved_by = case when p_status = 'resolved' then uid else null end,
      updated_at = now()
  where id = p_thread_id;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.set_thread_status(uuid, text) from public;
grant execute on function public.set_thread_status(uuid, text) to authenticated;

-- Propose replacing the anchored words. Only suggesters and the owner; the
-- essay itself never changes here (the owner's editor applies the edit).
create or replace function public.add_document_suggestion(
  p_node_id uuid,
  p_anchor jsonb,
  p_insert text,
  p_note text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  access text := public.document_comment_access(p_node_id);
  insert_text text := coalesce(p_insert, '');
  note_trim text := btrim(coalesce(p_note, ''));
  doc_owner uuid;
  thread_count integer;
  saved document_comments;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  if access is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if access not in ('owner', 'suggester') then
    return jsonb_build_object('ok', false, 'reason', 'suggest_forbidden');
  end if;
  -- is not true: a malformed anchor can make the check null.
  if public.document_comment_anchor_ok(p_anchor) is not true then
    return jsonb_build_object('ok', false, 'reason', 'invalid_anchor');
  end if;
  if char_length(insert_text) > 5000
    or insert_text ~ '[\n\r]'
    or insert_text = p_anchor ->> 'quote'
    or p_anchor ->> 'quote' ~ '[\n\r]' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_suggestion');
  end if;
  if char_length(note_trim) > 5000 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_body');
  end if;

  select count(*) into thread_count
  from document_comments
  where node_id = p_node_id and thread_id is null;
  if thread_count >= 500 then
    return jsonb_build_object('ok', false, 'reason', 'too_many');
  end if;

  select user_id into doc_owner from documents where node_id = p_node_id;

  insert into document_comments (
    node_id, owner_id, author_id, kind, anchor, body, suggestion
  )
  values (
    p_node_id, doc_owner, uid, 'suggestion', p_anchor, note_trim,
    jsonb_build_object('insert', insert_text)
  )
  returning * into saved;

  return jsonb_build_object('ok', true, 'id', saved.id, 'created_at', saved.created_at);
end;
$$;

revoke all on function public.add_document_suggestion(uuid, jsonb, text, text) from public, anon;
grant execute on function public.add_document_suggestion(uuid, jsonb, text, text) to authenticated;

-- The owner accepts, rejects or reopens a suggestion. p_expected guards
-- against two tabs accepting (and applying) the same edit twice.
create or replace function public.set_suggestion_status(
  p_thread_id uuid,
  p_status text,
  p_expected text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  root document_comments;
  access text;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  if p_status not in ('open', 'accepted', 'rejected') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_status');
  end if;
  select * into root
  from document_comments
  where id = p_thread_id and thread_id is null and kind = 'suggestion'
  for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  access := public.document_comment_access(root.node_id);
  if access is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if access <> 'owner' then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;
  if root.status is distinct from p_expected then
    return jsonb_build_object('ok', false, 'reason', 'already_decided');
  end if;
  update document_comments
  set status = p_status,
      resolved_at = case when p_status = 'open' then null else now() end,
      resolved_by = case when p_status = 'open' then null else uid end,
      updated_at = now()
  where id = p_thread_id;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.set_suggestion_status(uuid, text, text) from public, anon;
grant execute on function public.set_suggestion_status(uuid, text, text) to authenticated;

-- People whose names and photos a participant may see on this essay: the
-- owner, everyone with a claimed share, and every comment author. Empty
-- for callers without access. The avatar route signs photos only for these.
create or replace function public.document_comment_participants(p_node_id uuid)
returns table (user_id uuid, display_name text)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if public.document_comment_access(p_node_id) is null then
    return;
  end if;
  return query
  with people as (
    select d.user_id as id from documents d where d.node_id = p_node_id
    union
    select s.grantee_id from document_shares s
    where s.node_id = p_node_id and s.grantee_id is not null
    union
    select c.author_id from document_comments c where c.node_id = p_node_id
  )
  select p.id, public.user_display_name(p.id) from people p;
end;
$$;

revoke all on function public.document_comment_participants(uuid) from public;
grant execute on function public.document_comment_participants(uuid) to authenticated;

-- Find text across the caller's own essays. Runs as the caller, so row-level
-- security applies. Encrypted bodies are skipped: the server can't read them,
-- and the browser searches those itself while the vault is unlocked. Curly
-- and straight quotes match each other, and formatting characters are ignored
-- so *early* spring is found as "early spring".
create or replace function public.search_documents(p_query text)
returns table (node_id uuid, hits integer, excerpt text)
language sql
stable
security invoker
set search_path = public
as $$
  -- translate() maps the four curly quotes and drops the other characters.
  select
    d.node_id,
    ((char_length(d.folded) - char_length(replace(d.folded, q.needle, '')))
      / char_length(q.needle))::integer,
    substring(d.plain from greatest(1, d.at - 90) for 260)
  from (
    select translate(lower(btrim(p_query)), '‘’“”*_`~\', '''''""') as needle
  ) q
  cross join lateral (
    select
      doc.node_id,
      doc.updated_at,
      doc.plain,
      doc.folded,
      strpos(doc.folded, q.needle) as at
    from (
      select
        documents.node_id,
        documents.updated_at,
        translate(documents.markdown, '*_`~\', '') as plain,
        translate(lower(documents.markdown), '‘’“”*_`~\', '''''""') as folded
      from documents
      where documents.user_id = auth.uid() and coalesce(documents.enc, 0) = 0
    ) doc
  ) d
  where char_length(q.needle) between 2 and 200 and d.at > 0
  order by d.updated_at desc
  limit 100;
$$;

revoke all on function public.search_documents(text) from public, anon;
grant execute on function public.search_documents(text) to authenticated;

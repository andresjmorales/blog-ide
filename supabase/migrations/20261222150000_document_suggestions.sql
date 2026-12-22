-- Suggested edits on shared essays (the "Can suggest" role).
--
-- The document_comments table has carried kind, suggestion and the
-- accepted/rejected statuses since comments shipped; this adds the RPCs that
-- write them. Additive and safe to re-run.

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

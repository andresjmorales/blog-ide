-- Search the text of every essay (Files -> Search).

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

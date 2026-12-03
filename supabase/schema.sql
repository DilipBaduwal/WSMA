create table if not exists public.watchlist_items (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  media_type text not null check (media_type in ('movie', 'tv')),
  media_id bigint not null check (media_id > 0),
  title text not null,
  poster_url text,
  release_date text,
  genres text[] not null default '{}',
  created_at timestamptz not null default now(),
  primary key (user_id, media_type, media_id)
);

alter table public.watchlist_items enable row level security;

drop policy if exists "Users manage their own watchlist" on public.watchlist_items;
create policy "Users manage their own watchlist"
  on public.watchlist_items
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

revoke all on public.watchlist_items from public, anon, authenticated;
grant select, insert, update, delete on public.watchlist_items to authenticated;

create table if not exists public.community_votes (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  media_type text not null check (media_type in ('movie', 'tv')),
  media_id bigint not null check (media_id > 0),
  verdict text not null check (verdict in ('watch', 'skip')),
  updated_at timestamptz not null default now(),
  primary key (user_id, media_type, media_id)
);

create index if not exists community_votes_title_idx
  on public.community_votes (media_type, media_id);

alter table public.community_votes enable row level security;

drop policy if exists "Users manage their own votes" on public.community_votes;
create policy "Users manage their own votes"
  on public.community_votes
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

revoke all on public.community_votes from public, anon, authenticated;

create or replace function public.get_community_vote_summary(
  p_media_type text,
  p_media_id bigint
)
returns table (
  watch integer,
  skip integer,
  total integer,
  viewer_vote text
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    count(*) filter (where votes.verdict = 'watch')::integer,
    count(*) filter (where votes.verdict = 'skip')::integer,
    count(*)::integer,
    (
      select own_vote.verdict
      from public.community_votes as own_vote
      where own_vote.user_id = auth.uid()
        and own_vote.media_type = p_media_type
        and own_vote.media_id = p_media_id
    )
  from public.community_votes as votes
  where votes.media_type = p_media_type
    and votes.media_id = p_media_id;
$$;

create or replace function public.cast_community_vote(
  p_media_type text,
  p_media_id bigint,
  p_verdict text
)
returns table (
  watch integer,
  skip integer,
  total integer,
  viewer_vote text
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  caller_id uuid := auth.uid();
begin
  if caller_id is null then
    raise exception 'Sign in to vote';
  end if;
  if p_media_type is null
    or p_media_type not in ('movie', 'tv')
    or p_media_id is null
    or p_media_id <= 0
    or p_verdict is null
    or p_verdict not in ('watch', 'skip') then
    raise exception 'Invalid vote';
  end if;

  insert into public.community_votes (user_id, media_type, media_id, verdict)
  values (caller_id, p_media_type, p_media_id, p_verdict)
  on conflict (user_id, media_type, media_id)
  do update set verdict = excluded.verdict, updated_at = now();

  return query
    select *
    from public.get_community_vote_summary(p_media_type, p_media_id);
end;
$$;

revoke all on function public.get_community_vote_summary(text, bigint) from public;
revoke all on function public.cast_community_vote(text, bigint, text) from public;
grant execute on function public.get_community_vote_summary(text, bigint) to anon, authenticated;
grant execute on function public.cast_community_vote(text, bigint, text) to authenticated;

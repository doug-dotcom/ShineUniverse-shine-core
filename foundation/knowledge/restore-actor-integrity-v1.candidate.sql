-- GO07 repair: session identity is a write-time authorization rule, not a historical row invariant.
-- Preserve every existing RLS policy, role grant, trigger and static CHECK.
begin;
set local role ske_owner;
set local search_path=pg_catalog,knowledge;
create function knowledge.guard_historical_actor() returns trigger language plpgsql security invoker set search_path=pg_catalog,knowledge as $$
declare i int;expected text;
begin
 if tg_nargs=0 or tg_nargs%2<>0 then raise exception 'invalid actor guard';end if;
 for i in 0..tg_nargs-1 by 2 loop
  expected:=case tg_argv[i+1] when 'session_user' then session_user::text when 'current_user' then current_user::text else null end;
  if expected is null or to_jsonb(new)->>tg_argv[i] is distinct from expected then raise exception 'historical actor write denied' using errcode='23514';end if;
 end loop;return new;
end $$;
do $$
declare r record;n int:=0;col text;actor text;
begin
 -- Exact recognized single-column identity checks only. Unknown expressions abort.
 for r in select c.relname,k.conname,pg_get_expr(k.conbin,k.conrelid) expr from pg_constraint k join pg_class c on c.oid=k.conrelid join pg_namespace s on s.oid=c.relnamespace where s.nspname='knowledge' and k.contype='c' and pg_get_expr(k.conbin,k.conrelid) ~* '(session_user|current_user)' order by c.relname,k.conname loop
  col:=substring(lower(r.expr) from '^\(([a-z_]+) = (?:session_user|current_user)\)$');
  actor:=substring(lower(r.expr) from '(session_user|current_user)');
  if col is null or actor is null or not ((col in ('principal','author_session','reviewer_session','issuer','reviewer','issued_by') and actor='session_user') or (col='executor_role' and actor='current_user')) then raise exception 'unrecognized identity check: %',r.expr;end if;
  execute format('create trigger %I before insert or update on knowledge.%I for each row execute function knowledge.guard_historical_actor(%L,%L)','restore_actor_'||col,r.relname,col,actor);
  execute format('alter table knowledge.%I drop constraint %I',r.relname,r.conname);n:=n+1;
 end loop;
 if n<>20 then raise exception 'expected 20 actor constraints, got %',n;end if;
end $$;
revoke all on function knowledge.guard_historical_actor() from public,anon,authenticated,service_role,ske_read;
grant execute on function knowledge.guard_historical_actor() to ske_queue,ske_ingest,ske_review,ske_graph_admin,ske_revoke,ske_graph,ske_doom_store;
reset role;
commit;

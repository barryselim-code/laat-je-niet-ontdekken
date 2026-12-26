-- Nagebootste Supabase-omgeving voor de tests: rollen, auth.uid(), http_get en pg_net.
-- Alleen voor een lege testdatabase; nooit op Supabase uitvoeren.
do $$ declare r text; begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if not exists (select 1 from pg_roles where rolname = r) then execute format('create role %I nologin', r); end if;
  end loop;
end $$;
-- Zelfde tijdslimieten als live
alter role anon set statement_timeout = '3s';
alter role authenticated set statement_timeout = '8s';

create schema extensions;
create schema auth;
grant usage on schema extensions, auth to anon, authenticated, service_role;
create function auth.uid() returns uuid language sql stable as $$
  select (nullif(current_setting('request.jwt.claims', true), '')::json ->> 'sub')::uuid
$$;

-- http_get geeft terug wat de test in nep.web klaarzet
create schema nep;
create table nep.web (status int not null, content text not null);
create function extensions.http_get(p_url text, out status int, out content text) language sql security definer as $$
  select status, content from nep.web limit 1
$$;

-- net.http_post schrijft pushberichten weg in plaats van ze te versturen
create schema net;
create table nep.push (nr serial primary key, body jsonb not null, headers jsonb);
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}',
                              timeout_milliseconds int default 5000) returns bigint language sql security definer as $$
  insert into nep.push (body, headers) values (body, headers) returning nr::bigint
$$;

-- =====================================================================
-- Laat je niet ontdekken! – Supabase-database
-- Plak dit hele bestand in Supabase > SQL Editor > New query > Run.
-- Opnieuw uitvoeren is veilig: bestaande missies en sleutels blijven staan.
--
-- Geheimhouding:
--  * Missies staan in het schema "geheim", dat niet via de app-API bereikbaar is,
--    en de teksten zijn versleuteld (pgcrypto). Open die tabellen nooit.
--  * Spelers kunnen alleen via de functies hieronder bij hun eigen missie.
--  * Realtime stuurt alleen statussen, nooit missieteksten.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- Geheim schema: missies, woorden, sleutels
-- ---------------------------------------------------------------------
create schema if not exists geheim;
revoke all on schema geheim from public;
revoke all on schema geheim from anon, authenticated;

create table if not exists geheim.config (
  sleutel text primary key,
  waarde  text not null
);
insert into geheim.config values ('sleutel', encode(extensions.gen_random_bytes(32), 'hex'))
  on conflict do nothing;
insert into geheim.config values ('beheer_token', encode(extensions.gen_random_bytes(9), 'hex'))
  on conflict do nothing;
-- Pincode van de testomgeving: willekeurig en alleen in de database (deze repo is openbaar).
-- Bekijken of wijzigen: SQL Editor, geheim.config, sleutel 'test_pin' (4 cijfers).
insert into geheim.config values ('test_pin', lpad((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint % 10000)::text, 4, '0'))
  on conflict do nothing;

create table if not exists geheim.missies (
  id            text primary key,
  tekst_enc     bytea not null,
  uitleg_enc    bytea,
  categorie     text not null default 'overig',
  soort         text not null default 'praten',
  familie       text,
  moeilijkheid  int  not null default 2 check (moeilijkheid between 1 and 3),
  thema         text not null default 'algemeen',
  doelwit       boolean not null default false,
  heeft_woord   boolean not null default false,
  vereist       text[] not null default '{}',
  leeftijd      text not null default 'iedereen',
  getal_min     int not null default 2,
  getal_max     int not null default 5,
  geimporteerd  timestamptz not null default now()
);

create table if not exists geheim.woorden (
  id        bigserial primary key,
  woord_enc bytea not null
);
alter table geheim.woorden add column if not exists thema text not null default 'algemeen';

revoke all on all tables in schema geheim from public, anon, authenticated;

create or replace function geheim.sleutel() returns text
language sql stable as $$ select waarde from geheim.config where sleutel = 'sleutel' $$;

create or replace function geheim.versleutel(t text) returns bytea
language sql stable as $$
  -- willekeurige sleutel, dus geen trage sleutel-rekking nodig
  select case when t is null then null else extensions.pgp_sym_encrypt(t, geheim.sleutel(), 's2k-mode=1, cipher-algo=aes128') end
$$;

-- soort (voor de spelopties) volgt uit de categorie
create or replace function geheim.soort_van(p_categorie text) returns text
language sql immutable set search_path = public as $$
  select case when p_categorie in ('beïnvloeden', 'beinvloeden') then 'sturen'
              when p_categorie in ('gedrag', 'tafel') then 'doen'
              else 'praten' end
$$;

create or replace function geheim.ontsleutel(b bytea) returns text
language sql stable as $$
  select case when b is null then null else extensions.pgp_sym_decrypt(b, geheim.sleutel()) end
$$;

-- ---------------------------------------------------------------------
-- Openbare tabellen (alleen lezen via RLS, schrijven alleen via functies)
-- ---------------------------------------------------------------------
create table if not exists public.sessies (
  id             uuid primary key default gen_random_uuid(),
  code           text not null unique,
  naam           text not null,
  thema          text not null default 'kerst',
  moeilijkheid   text not null default 'gemengd' check (moeilijkheid in ('makkelijk','gemengd','moeilijk')),
  context        text[] not null default '{}',
  soorten        text[] not null default '{praten,sturen,doen}',
  punten_aan     boolean not null default true,
  status         text not null default 'lobby' check (status in ('lobby','spel','onthulling','einde','geannuleerd')),
  host_id        uuid,
  gestart_op     timestamptz,
  beeindigd_op   timestamptz,
  onthul_volgorde uuid[] not null default '{}',
  onthul_index   int not null default 0,
  onthul_stap    text not null default 'naam' check (onthul_stap in ('naam','missie')),
  host_melding   text,
  aangemaakt     timestamptz not null default now(),
  verloopt       timestamptz not null default now() + interval '3 days',
  ronde          int not null default 1,          -- W12: nog een ronde met dezelfde spelers
  gebruikte_missies text[] not null default '{}'  -- W12: al uitgedeeld in eerdere rondes
);
alter table public.sessies add column if not exists ronde int not null default 1;
alter table public.sessies add column if not exists gebruikte_missies text[] not null default '{}';
-- Testmodus (alleen via maak_testsessie, met pincode): nepspelers, nepmissies en wisselen van perspectief
alter table public.sessies add column if not exists test boolean not null default false;
alter table public.sessies add column if not exists test_eigenaar uuid;
alter table public.sessies add column if not exists test_als uuid;

create table if not exists public.spelers (
  id                   uuid primary key default gen_random_uuid(),
  sessie_id            uuid not null references public.sessies(id) on delete cascade,
  user_id              uuid not null,
  naam                 text not null,
  volgnr               int  not null,
  ontmaskerd           boolean not null default false,
  ontmaskerd_op        timestamptz,
  verwijderd           boolean not null default false,
  punten_beschuldiging int not null default 0,
  missie_punten        int,
  missie_gehaald       boolean,
  eindscore            int,
  opdrachten_geflikt   int not null default 0,      -- W7: aantal geflikte opdrachten
  aangemaakt           timestamptz not null default now()
);
alter table public.spelers add column if not exists opdrachten_geflikt int not null default 0;
alter table public.spelers add column if not exists geslacht text check (geslacht in ('m', 'v'));   -- voor 'hij/zij'
alter table public.spelers add column if not exists avatar int check (avatar between 0 and 19);
create index if not exists spelers_sessie on public.spelers(sessie_id);
create index if not exists spelers_user on public.spelers(user_id);
create unique index if not exists spelers_naam_uniek on public.spelers(sessie_id, lower(naam)) where not verwijderd;

create table if not exists public.toewijzingen (
  speler_id         uuid primary key references public.spelers(id) on delete cascade,
  sessie_id         uuid not null references public.sessies(id) on delete cascade,
  missie_id         text not null,
  moeilijkheid      int  not null default 2,
  categorie         text,
  tekst_enc         bytea not null,
  uitleg_enc        bytea,
  doelwit_id        uuid,
  gewisseld         text[] not null default '{}',
  joker_gebruikt    boolean not null default false,
  joker_extra       boolean not null default false,
  gratis_wissel     boolean not null default false,
  eerste_toewijzing timestamptz not null default now(),
  toegewezen_op     timestamptz not null default now(),
  voltooid_op       timestamptz,
  getuigen          uuid[] not null default '{}'   -- W2: meerdere getuigen
);
alter table public.toewijzingen add column if not exists getuigen uuid[] not null default '{}';
alter table public.toewijzingen add column if not exists woord_enc bytea;  -- ingevuld {woord}, apart getoond in het dossier
alter table public.toewijzingen drop column if exists getuige_id;

-- W7: geflikte opdrachten waarna de speler een nieuwe pakte. Kunnen niet meer betrapt worden.
create table if not exists public.afgeronde_opdrachten (
  id            uuid primary key default gen_random_uuid(),
  speler_id     uuid not null references public.spelers(id) on delete cascade,
  sessie_id     uuid not null references public.sessies(id) on delete cascade,
  missie_id     text not null,
  tekst_enc     bytea not null,
  toegewezen_op timestamptz not null,
  voltooid_op   timestamptz not null,
  getuigen      uuid[] not null default '{}',
  punten        int not null
);
create index if not exists afgeronde_sessie on public.afgeronde_opdrachten(sessie_id);
create index if not exists toewijzingen_sessie on public.toewijzingen(sessie_id);

create table if not exists public.beschuldigingen (
  id                     uuid primary key default gen_random_uuid(),
  sessie_id              uuid not null references public.sessies(id) on delete cascade,
  beschuldigde_id        uuid not null references public.spelers(id) on delete cascade,
  eerste_beschuldiger_id uuid references public.spelers(id) on delete set null,
  aangemaakt             timestamptz not null default now(),
  laatste_meedoen        timestamptz not null default now(),
  status                 text not null default 'open' check (status in ('open','toegegeven','afgewezen','vervallen')),
  door_host              boolean not null default false,
  afgerond_op            timestamptz,
  herinnerd_op           timestamptz,             -- W5: laatste trilherinnering
  missie_id              text,                    -- op welke opdracht betrapt (voor 'toch raak')
  toch_raak              boolean not null default false  -- host: "Mooi niet!" was toch raak
);
alter table public.beschuldigingen add column if not exists herinnerd_op timestamptz;
alter table public.beschuldigingen add column if not exists missie_id text;
alter table public.beschuldigingen add column if not exists toch_raak boolean not null default false;
create index if not exists beschuldigingen_sessie on public.beschuldigingen(sessie_id);
create unique index if not exists een_open_per_speler on public.beschuldigingen(beschuldigde_id) where status = 'open';

create table if not exists public.deelnames (
  beschuldiging_id uuid not null references public.beschuldigingen(id) on delete cascade,
  speler_id        uuid not null references public.spelers(id) on delete cascade,
  sessie_id        uuid not null references public.sessies(id) on delete cascade,
  rol              text not null check (rol in ('eerste','meedoener')),
  tijdstip         timestamptz not null default now(),
  punten           int not null default 0,
  primary key (beschuldiging_id, speler_id)
);
create index if not exists deelnames_sessie on public.deelnames(sessie_id);


create table if not exists public.overnames (
  id             uuid primary key default gen_random_uuid(),
  sessie_id      uuid not null references public.sessies(id) on delete cascade,
  speler_id      uuid not null references public.spelers(id) on delete cascade,
  nieuwe_user_id uuid not null,
  status         text not null default 'open' check (status in ('open','goed','geweigerd')),
  aangemaakt     timestamptz not null default now()
);
create index if not exists overnames_sessie on public.overnames(sessie_id);

-- W4: pushmeldingen (Web Push). Alleen via functies te lezen/schrijven.
create table if not exists public.push_abonnementen (
  endpoint   text primary key,
  speler_id  uuid not null references public.spelers(id) on delete cascade,
  sessie_id  uuid not null references public.sessies(id) on delete cascade,
  p256dh     text not null,
  auth       text not null,
  aangemaakt timestamptz not null default now()
);
create index if not exists push_sessie on public.push_abonnementen(sessie_id);

-- Aanwezigheid (hartslag) staat apart, zodat hij geen realtime-ruis geeft.
create table if not exists public.aanwezig (
  speler_id     uuid primary key references public.spelers(id) on delete cascade,
  laatst_gezien timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Toegang
-- ---------------------------------------------------------------------
-- Feedbackronde 2 (15 nov): doorspelen na betrapt, Kan niet, joker met strafpunt, beperkingen
alter table public.spelers add column if not exists opdracht_status text not null default 'actief'
  check (opdracht_status in ('actief', 'wacht', 'klaar'));   -- wacht = 1 minuut na betrapt; klaar = geen opdracht meer (laatste 10 min)
alter table public.spelers add column if not exists punten_joker int not null default 0;
alter table public.spelers add column if not exists jokers_gebruikt int not null default 0;
alter table public.toewijzingen add column if not exists wacht_tot timestamptz;
alter table public.afgeronde_opdrachten add column if not exists uitkomst text not null default 'geflikt'
  check (uitkomst in ('geflikt', 'betrapt', 'kan_niet', 'niet_af', 'gelogen'));
alter table public.afgeronde_opdrachten add column if not exists uitkomst_orig text;
alter table public.afgeronde_opdrachten add column if not exists punten_orig int;
alter table public.afgeronde_opdrachten add column if not exists reden text;      -- Kan niet: ontbreekt / kan_niet / beperking
alter table public.afgeronde_opdrachten add column if not exists oordeel text;    -- host bij de onthulling: terecht / onterecht
alter table public.afgeronde_opdrachten add column if not exists beschuldiging_id uuid;
-- 'gewisseld': via Andere opdracht overgeslagen, ook te zien bij de onthulling (26 dec)
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.afgeronde_opdrachten'::regclass and pg_get_constraintdef(oid) like '%gewisseld%') then
    alter table public.afgeronde_opdrachten drop constraint if exists afgeronde_opdrachten_uitkomst_check;
    alter table public.afgeronde_opdrachten add constraint afgeronde_opdrachten_uitkomst_check
      check (uitkomst in ('geflikt', 'betrapt', 'gelogen', 'kan_niet', 'niet_af', 'gewisseld'));
  end if;
end $$;
alter table public.spelers add column if not exists gereed boolean not null default false;   -- opstartscherm in de lobby doorlopen
alter table public.spelers add column if not exists uitleg_klaar boolean not null default false;   -- W22: uitleg uit, wacht op de rest
alter table public.sessies add column if not exists eetstijl text not null default 'gewoon';      -- W31: gewoon, gourmet, gangen, buffet
alter table geheim.missies add column if not exists eetstijl text[] not null default '{}';        -- W31: leeg = bij elke eetstijl
alter table geheim.missies add column if not exists durf text not null default 'gewoon' check (durf in ('rustig', 'gewoon', 'gedurfd'));
-- Voor elke nieuwe opdracht kiest de speler Rustig, Gewoon of Gedurfd (26 dec). Een rij hier = deze speler moet nog kiezen.
-- Alleen de speler zelf hoort dat (mijn_missie); voor de tafel blijft opdracht_status gewoon 'actief'.
create table if not exists geheim.kiezers (
  speler_id uuid primary key references public.spelers(id) on delete cascade,
  durf      text check (durf in ('rustig', 'gewoon', 'gedurfd')),
  sinds     timestamptz not null default now()
);
revoke all on geheim.kiezers from public, anon, authenticated;
alter table public.sessies add column if not exists onthul_opdracht int not null default 0;
alter table public.sessies add column if not exists onthul_versie int not null default 0;
alter table geheim.missies add column if not exists beperking text[] not null default '{}';
-- Beperkingen per speler (W15): alleen de server leest ze, niet de andere spelers
create table if not exists public.profielen (
  speler_id   uuid primary key references public.spelers(id) on delete cascade,
  beperkingen text[] not null default '{}'
);
alter table public.profielen enable row level security;
revoke all on public.profielen from anon, authenticated;

create or replace function public.is_lid(p_sessie uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.spelers
                 where sessie_id = p_sessie and user_id = auth.uid() and not verwijderd)
$$;

alter table public.sessies         enable row level security;
alter table public.spelers         enable row level security;
alter table public.toewijzingen    enable row level security;
alter table public.beschuldigingen enable row level security;
alter table public.deelnames       enable row level security;
alter table public.overnames       enable row level security;
alter table public.aanwezig        enable row level security;
alter table public.afgeronde_opdrachten enable row level security;
alter table public.push_abonnementen    enable row level security;

drop policy if exists lid_leest on public.sessies;
create policy lid_leest on public.sessies for select to authenticated using (public.is_lid(id));
drop policy if exists lid_leest on public.spelers;
create policy lid_leest on public.spelers for select to authenticated using (public.is_lid(sessie_id));
drop policy if exists lid_leest on public.beschuldigingen;
create policy lid_leest on public.beschuldigingen for select to authenticated using (public.is_lid(sessie_id));
drop policy if exists lid_leest on public.deelnames;
create policy lid_leest on public.deelnames for select to authenticated using (public.is_lid(sessie_id));
drop policy if exists lid_leest on public.overnames;
create policy lid_leest on public.overnames for select to authenticated using (public.is_lid(sessie_id));
-- toewijzingen, afgeronde_opdrachten, push_abonnementen en aanwezig: geen policies = voor de app onleesbaar.

revoke insert, update, delete, truncate on public.sessies, public.spelers, public.toewijzingen,
  public.beschuldigingen, public.deelnames, public.overnames, public.aanwezig
  from anon, authenticated;
revoke select on public.toewijzingen, public.aanwezig from anon, authenticated;
revoke all on public.afgeronde_opdrachten, public.push_abonnementen from anon, authenticated;
-- Expliciet leesrecht (RLS bepaalt welke rijen); nieuwe projecten geven dit niet altijd automatisch.
grant usage on schema public to anon, authenticated;
grant select on public.sessies, public.spelers, public.beschuldigingen, public.deelnames,
  public.overnames to authenticated;
revoke select on public.sessies, public.spelers, public.beschuldigingen, public.deelnames,
  public.overnames from anon;

-- Realtime: alleen tabellen zonder missieteksten
do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  foreach t in array array['sessies','spelers','beschuldigingen','deelnames','overnames'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- Hulpfuncties (niet aanroepbaar door de app)
-- ---------------------------------------------------------------------
create or replace function geheim.opruimen() returns void
language sql security definer set search_path = public as $$
  delete from public.sessies where verloopt < now();
$$;

-- W11: punten op basis van hoe snel je je opdracht flikt (vanaf het ontvangen)
create or replace function geheim.tijdpunten(p_van timestamptz, p_tot timestamptz) returns int
language sql immutable set search_path = public as $$
  select case when p_tot is null or p_van is null then 0
              when floor(extract(epoch from p_tot - p_van) / 60) <= 10 then 10
              when floor(extract(epoch from p_tot - p_van) / 60) <= 20 then 8
              when floor(extract(epoch from p_tot - p_van) / 60) <= 30 then 6
              when floor(extract(epoch from p_tot - p_van) / 60) <= 40 then 5
              else 4 end
$$;

-- Seconden dat je aan je opdracht kon werken: de klok staat stil tijdens elke Betrapt!-discussie aan tafel
create or replace function geheim.speelsec(p_sessie uuid, p_van timestamptz, p_tot timestamptz) returns numeric
language sql stable security definer set search_path = public as $$
  select greatest(0, extract(epoch from (p_tot - p_van)) - coalesce((
    select sum(extract(epoch from upper(r) - lower(r)))
      from unnest((select range_agg(tstzrange(b.aangemaakt, greatest(b.aangemaakt, coalesce(b.afgerond_op, now()))))
                     from public.beschuldigingen b where b.sessie_id = p_sessie)
                  * tstzmultirange(tstzrange(p_van, greatest(p_van, p_tot)))) r), 0))
$$;
-- Punten voor een geflikte opdracht (puntentabel ronde 2): 0-5 min +8, 6-10 +7, 11-15 +6, 16-20 +5, later +4
create or replace function geheim.opdrachtpunten(p_sessie uuid, p_van timestamptz, p_tot timestamptz) returns int
language sql stable security definer set search_path = public as $$
  select case when q.s <= 300 then 8 when q.s <= 600 then 7 when q.s <= 900 then 6 when q.s <= 1200 then 5 else 4 end
    from (select geheim.speelsec(p_sessie, p_van, p_tot) as s) q
$$;
-- Laatste 10 minuten van de 45 (W18)
create or replace function geheim.laatste10(p_sessie uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select gestart_op <= now() - interval '35 minutes' from public.sessies where id = p_sessie), false)
$$;
-- Past een opdracht bij iemands beperkingen? (eten, drinken, reiken, bord, vlees, vis)
create or replace function geheim.past(p_bep text[], p_vereist text[], p_beperking text[]) returns boolean
language sql immutable set search_path = public as $$
  select not (('eten' = any(p_bep) and 'eten' = any(p_vereist)) or ('drinken' = any(p_bep) and 'drinken' = any(p_vereist))
           or ('reiken' = any(p_bep) and 'reiken' = any(p_beperking)) or ('bord' = any(p_bep) and 'bord-doelwit' = any(p_beperking))
           or ('vlees' = any(p_bep) and 'vlees' = any(p_beperking)) or ('vis' = any(p_bep) and 'vis' = any(p_beperking)))
$$;
create or replace function geheim.bep(p_speler uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce((select beperkingen from public.profielen where speler_id = p_speler), '{}')
$$;
-- Totaal van een speler: alle afgeronde opdrachten + betrappen + joker
create or replace function geheim.totaal(p_speler uuid) returns int
language sql stable security definer set search_path = public as $$
  select coalesce((select sum(punten) from public.afgeronde_opdrachten where speler_id = p_speler), 0)::int
       + coalesce((select punten_beschuldiging + punten_joker from public.spelers where id = p_speler), 0)
$$;
-- Huidige opdracht van een speler vastleggen met een uitkomst
create or replace function geheim.archiveer(p_speler uuid, p_uitkomst text, p_punten int, p_reden text default null, p_besch uuid default null)
returns void language sql security definer set search_path = public as $$
  insert into public.afgeronde_opdrachten (speler_id, sessie_id, missie_id, tekst_enc, toegewezen_op, voltooid_op, getuigen,
                                           punten, punten_orig, uitkomst, uitkomst_orig, reden, beschuldiging_id)
  select t.speler_id, t.sessie_id, t.missie_id, t.tekst_enc, t.toegewezen_op, now(), t.getuigen,
         p_punten, p_punten, p_uitkomst, p_uitkomst, p_reden, p_besch
    from public.toewijzingen t where t.speler_id = p_speler;
  -- Deze opdracht is klaar: bij de volgende is de eerste wissel weer gratis
  update public.toewijzingen set joker_gebruikt = false where speler_id = p_speler;
$$;
-- Opdracht geven in het niveau dat in geheim.kiezers staat. Opdrachten op: de vorige blijft gewoon tellen, er komt alleen geen nieuwe
create or replace function geheim.geef(p_speler uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform geheim.wijs_toe(p_speler);
exception when raise_exception then
  if sqlerrm <> 'pool_op' then raise; end if;
  delete from geheim.kiezers where speler_id = p_speler;
  update public.spelers set opdracht_status = 'klaar' where id = p_speler;
  update public.sessies set host_melding = 'De opdrachten zijn op. Niet iedereen kon een nieuwe opdracht krijgen.'
   where id = (select sessie_id from public.spelers where id = p_speler);
end $$;
-- De speler laten kiezen tussen Rustig, Gewoon en Gedurfd; de opdracht komt pas na de keuze (kies_durf).
-- Meteen een gewone opdracht zolang de missies geen niveaus hebben, en voor nepspelers in de testomgeving die de tester niet speelt.
create or replace function geheim.laat_kiezen(p_speler uuid) returns void
language plpgsql security definer set search_path = public as $$
declare sp public.spelers; s public.sessies;
begin
  select * into sp from public.spelers where id = p_speler;
  select * into s from public.sessies where id = sp.sessie_id;
  if not exists (select 1 from geheim.missies where durf <> 'gewoon')
     or (s.test and sp.user_id is distinct from s.test_eigenaar and sp.id is distinct from s.test_als) then
    perform geheim.geef(p_speler);
    return;
  end if;
  update public.spelers set opdracht_status = 'actief' where id = p_speler;
  update public.toewijzingen set wacht_tot = null where speler_id = p_speler;
  insert into geheim.kiezers (speler_id) values (p_speler) on conflict (speler_id) do update set durf = null, sinds = now();
end $$;
-- In de laatste 10 minuten komt er geen opdracht meer bij: wie dan nog niet koos, is klaar
create or replace function geheim.kiezen_voorbij(p_sessie uuid) returns void
language sql security definer set search_path = public as $$
  with weg as (delete from geheim.kiezers k using public.spelers x
                where x.id = k.speler_id and x.sessie_id = p_sessie and geheim.laatste10(p_sessie) returning k.speler_id)
  update public.spelers set opdracht_status = 'klaar' where id in (select speler_id from weg)
$$;
create or replace function geheim.eis_opdracht(p_speler uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if (select opdracht_status from public.spelers where id = p_speler) <> 'actief'
     or exists (select 1 from geheim.kiezers where speler_id = p_speler) then raise exception 'geen_opdracht'; end if;
end $$;
-- Wat de app na een keuze laat weten: welk niveau het werd (null bij een nepopdracht of als er geen opdracht meer kwam)
create or replace function geheim.gekregen(p_speler uuid, p_gevraagd text) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('gevraagd', p_gevraagd, 'durf', (
    select mi.durf from public.spelers x join public.toewijzingen t on t.speler_id = x.id join geheim.missies mi on mi.id = t.missie_id
     where x.id = p_speler and x.opdracht_status = 'actief'))
$$;
-- Na Geflikt! of Kan niet: meteen een nieuwe opdracht, behalve in de laatste 10 minuten (W18, W19)
create or replace function geheim.volgende(p_speler uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if geheim.laatste10((select sessie_id from public.spelers where id = p_speler)) then
    delete from geheim.kiezers where speler_id = p_speler;
    update public.spelers set opdracht_status = 'klaar' where id = p_speler;
  else
    perform geheim.laat_kiezen(p_speler);
  end if;
end $$;

-- W4/W5: pushmelding versturen via de Edge Function 'push' (pg_net). Zonder instellingen gebeurt er niets.
create or replace function geheim.push(p_sessie uuid, p_ontvangers uuid[], p_bericht jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_url text; v_geheim text;
begin
  if p_ontvangers is null or cardinality(p_ontvangers) = 0 then return; end if;
  select waarde into v_url from geheim.config where sleutel = 'push_url';
  select waarde into v_geheim from geheim.config where sleutel = 'push_geheim';
  if v_url is null or v_geheim is null or to_regproc('net.http_post') is null then return; end if;
  if not exists (select 1 from public.push_abonnementen where speler_id = any(p_ontvangers)) then return; end if;
  execute 'select net.http_post(url := $1, body := $2, headers := $3)'
    using v_url,
          jsonb_build_object('sessie_id', p_sessie, 'ontvangers', to_jsonb(p_ontvangers), 'bericht', p_bericht),
          jsonb_build_object('Content-Type', 'application/json', 'x-push-geheim', v_geheim);
exception when others then
  raise warning 'push mislukt: %', sqlerrm;  -- een melding mag het spel nooit blokkeren
end $$;

-- Sleutels voor de Edge Function 'push'; alleen de service-rol mag dit lezen.
create or replace function public.push_config()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(sleutel, waarde), '{}'::jsonb) from geheim.config
   where sleutel in ('push_geheim', 'vapid_public', 'vapid_private', 'vapid_subject')
$$;
revoke all on function public.push_config() from public, anon, authenticated;
grant execute on function public.push_config() to service_role;

create or replace function geheim.mij(p_sessie uuid) returns public.spelers
language plpgsql security definer set search_path = public as $$
declare v public.spelers; s public.sessies;
begin
  select * into s from public.sessies where id = p_sessie;
  if s.test and s.test_als is not null and s.test_eigenaar = auth.uid() then
    select * into v from public.spelers where id = s.test_als and sessie_id = p_sessie and not verwijderd;
    if found then return v; end if;
  end if;
  select * into v from public.spelers
   where sessie_id = p_sessie and user_id = auth.uid() and not verwijderd;
  if not found then raise exception 'geen_speler'; end if;
  return v;
end $$;

create or replace function geheim.sessie_lock(p_sessie uuid) returns public.sessies
language plpgsql security definer set search_path = public as $$
declare s public.sessies;
begin
  select * into s from public.sessies where id = p_sessie for update;
  if not found then raise exception 'sessie_onbekend'; end if;
  return s;
end $$;

create or replace function geheim.eis_host(p_sessie uuid) returns public.spelers
language plpgsql security definer set search_path = public as $$
declare v public.spelers; s public.sessies;
begin
  v := geheim.mij(p_sessie);
  select * into s from public.sessies where id = p_sessie;
  if s.host_id is distinct from v.id then raise exception 'niet_host'; end if;
  return v;
end $$;

create or replace function geheim.nieuwe_code() returns text
language plpgsql as $$
declare abc text := 'ABCDEFGHJKMNPQRSTUVWXYZ'; c text; i int;
begin
  loop
    c := '';
    for i in 1..4 loop
      c := c || substr(abc, 1 + floor(random() * length(abc))::int, 1);
    end loop;
    exit when not exists (select 1 from public.sessies where code = c);
  end loop;
  return c;
end $$;

-- Missie kiezen en invullen voor één speler. De sessie moet al vergrendeld zijn.
create or replace function geheim.wijs_toe(p_speler uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  sp public.spelers; s public.sessies; m geheim.missies;
  v_levels int[]; v_kids boolean; v_used text[]; v_fams text[]; v_fams_tafel text[]; v_oud_soort text;
  v_soepel text[]; v_doelwit uuid; v_doelwitnaam text; v_woord text; v_getal int;
  v_tekst text; v_uitleg text; v_oud public.toewijzingen; v_bep text[]; v_durf text;
begin
  select * into sp from public.spelers where id = p_speler;
  v_bep := geheim.bep(p_speler);
  update public.spelers set opdracht_status = 'actief' where id = p_speler;
  update public.toewijzingen set wacht_tot = null where speler_id = p_speler;
  select * into s from public.sessies where id = sp.sessie_id;
  select * into v_oud from public.toewijzingen where speler_id = p_speler;
  select durf into v_durf from geheim.kiezers where speler_id = p_speler;
  delete from geheim.kiezers where speler_id = p_speler;

  if s.test then
    -- Nepmissie: de echte missies blijven geheim, ook voor de tester
    v_getal := 1 + (select count(*) + coalesce(sum(cardinality(gewisseld)), 0) from public.toewijzingen where sessie_id = s.id)::int;
    select x.id, x.naam into v_doelwit, v_doelwitnaam from public.spelers x
     where x.sessie_id = s.id and x.id <> p_speler and not x.verwijderd order by random() limit 1;
    -- M1: elke nepopdracht is echt anders (andere soort en tekst), niet alleen een ander doelwit
    v_tekst := 'Testopdracht ' || v_getal || coalesce(' (' || v_durf || ')', '') || ': ' || (array[
      'zeg twee keer het woord "testwoord".',
      'laat ' || coalesce(v_doelwitnaam, 'iemand') || ' iets over het weer zeggen.',
      'leg je servet drie keer opnieuw neer.',
      'stel twee mensen een vraag over vakantie.',
      'laat iemand hardop lachen om een grap van jou.',
      'tik met je vinger op het glas van je buurman.'])[1 + (v_getal - 1) % 6];
    if (v_getal - 1) % 6 <> 1 then v_doelwit := null; end if;
    v_uitleg := 'Dit is een nepopdracht voor de testavond; geen echte opdracht.';
    if v_oud.speler_id is null then
      insert into public.toewijzingen (speler_id, sessie_id, missie_id, moeilijkheid, categorie, tekst_enc, uitleg_enc, doelwit_id, woord_enc)
      values (p_speler, s.id, 'test-' || v_getal, 1 + v_getal % 3, (array['gesprek','beïnvloeden','woord','gedrag','tafel'])[1 + v_getal % 5],
              geheim.versleutel(v_tekst), geheim.versleutel(v_uitleg), v_doelwit, geheim.versleutel(v_woord));
    else
      update public.toewijzingen
         set gewisseld = gewisseld || v_oud.missie_id, missie_id = 'test-' || v_getal, moeilijkheid = 1 + v_getal % 3,
             categorie = (array['gesprek','beïnvloeden','woord','gedrag','tafel'])[1 + v_getal % 5],
             tekst_enc = geheim.versleutel(v_tekst), uitleg_enc = geheim.versleutel(v_uitleg), doelwit_id = v_doelwit,
             woord_enc = null, toegewezen_op = now(), voltooid_op = null, getuigen = '{}'
       where speler_id = p_speler;
    end if;
    return;
  end if;

  v_levels := case s.moeilijkheid when 'makkelijk' then array[1,2]
                                  when 'moeilijk'  then array[2,3]
                                  else array[1,2,3] end;
  v_kids := 'kinderen' = any(s.context);

  select coalesce(array_agg(x), '{}') into v_used from (
    select t.missie_id as x from public.toewijzingen t where t.sessie_id = s.id
    union select unnest(t.gewisseld) from public.toewijzingen t where t.sessie_id = s.id
    union select a.missie_id from public.afgeronde_opdrachten a where a.sessie_id = s.id
    union select unnest(s.gebruikte_missies)                     -- W12: eerdere rondes
  ) q;
  -- Zelfde familie = variant van hetzelfde idee: niet twee keer bij dezelfde speler en niet bij twee spelers tegelijk
  select coalesce(array_agg(distinct mi.familie), '{}') into v_fams
    from geheim.missies mi
   where mi.familie is not null and mi.id in (
     select v_oud.missie_id union select unnest(v_oud.gewisseld)
     union select a.missie_id from public.afgeronde_opdrachten a where a.speler_id = p_speler
     union select t.missie_id from public.toewijzingen t join public.spelers x on x.id = t.speler_id
            where t.sessie_id = s.id and x.id <> p_speler and not x.verwijderd and x.opdracht_status = 'actief');
  select coalesce(array_agg(distinct mi.familie), '{}') into v_fams_tafel
    from geheim.missies mi where mi.id = any(v_used) and mi.familie is not null;

  -- M1: een andere opdracht is ook een ander soort opdracht (als de avond meer soorten heeft)
  select mi.soort into v_oud_soort from geheim.missies mi where mi.id = v_oud.missie_id;
  if cardinality(s.soorten) < 2 then v_oud_soort := null; end if;

  -- Onder "where" staan de eisen die nooit vervallen. De volgorde bepaalt de rest: wat bovenaan staat vervalt het laatst.
  with cat as (
    select t.categorie, count(*) c
      from public.toewijzingen t join public.spelers x on x.id = t.speler_id
     where t.sessie_id = s.id and t.speler_id <> p_speler and not x.verwijderd
     group by t.categorie
  )
  select mi.* into m
    from geheim.missies mi left join cat on cat.categorie = mi.categorie
   where not (mi.id = any(v_used))
     and (mi.leeftijd <> '18+' or not v_kids)
     and (mi.leeftijd <> 'kids' or v_kids)
     and mi.vereist <@ s.context
     and (cardinality(mi.eetstijl) = 0 or not ('eten' = any(s.context)) or s.eetstijl = any(mi.eetstijl))   -- W31
     and geheim.past(v_bep, mi.vereist, mi.beperking)          -- W15: beperkingen nooit versoepelen
     and (not mi.doelwit or exists (select 1 from public.spelers x
           where x.sessie_id = s.id and x.id <> p_speler and not x.verwijderd and geheim.past(geheim.bep(x.id), mi.vereist, mi.beperking)))
     and (not mi.heeft_woord or exists (select 1 from geheim.woorden))
   order by mi.thema not in (s.thema, 'algemeen'),
            not (mi.soort = any(s.soorten)),
            array_position(case v_durf when 'rustig' then array['rustig', 'gewoon', 'gedurfd']   -- keuze van de speler, anders het niveau ernaast
                                       when 'gedurfd' then array['gedurfd', 'gewoon', 'rustig']
                                       else array['gewoon', 'rustig', 'gedurfd'] end, mi.durf),
            not (mi.moeilijkheid = any(v_levels)),
            coalesce(mi.familie = any(v_fams), false),
            mi.thema <> s.thema,                               -- besluit 15 nov: algemeen pas als er geen passende kerstopdracht meer is
            coalesce(mi.soort = v_oud_soort, false),
            coalesce(mi.familie = any(v_fams_tafel), false),   -- liefst een idee dat nog niemand vanavond had
            coalesce(cat.c, 0), random()
   limit 1;

  if m.id is null then
    raise exception 'pool_op';
  end if;
  v_soepel := array_remove(array[
    case when not (m.moeilijkheid = any(v_levels)) then 'moeilijkheid' end,
    case when not (m.soort = any(s.soorten)) then 'soort' end,
    case when m.thema not in (s.thema, 'algemeen') then 'thema' end], null);
  if cardinality(v_soepel) > 0 then
    update public.sessies set host_melding = 'Er waren weinig opdrachten over, dus de filters zijn versoepeld (' || array_to_string(v_soepel, ', ') || ').'
     where id = s.id;
  end if;

  v_tekst := geheim.ontsleutel(m.tekst_enc);
  v_uitleg := geheim.ontsleutel(m.uitleg_enc);

  if m.doelwit then
    select x.id, x.naam into v_doelwit, v_doelwitnaam
      from public.spelers x
     where x.sessie_id = s.id and x.id <> p_speler and not x.verwijderd and geheim.past(geheim.bep(x.id), m.vereist, m.beperking)
     order by (select count(*) from public.toewijzingen t
                where t.sessie_id = s.id and t.doelwit_id = x.id and t.speler_id <> p_speler) >= 2,
              (select count(*) from public.toewijzingen t
                where t.sessie_id = s.id and t.doelwit_id = x.id and t.speler_id <> p_speler),
              random()
     limit 1;
    v_tekst := replace(v_tekst, '{doelwit}', v_doelwitnaam);
    v_uitleg := replace(v_uitleg, '{doelwit}', v_doelwitnaam);
  end if;

  if m.heeft_woord then
    -- woord uit de lijst van het thema van de missie (anders uit alle lijsten)
    select geheim.ontsleutel(w.woord_enc) into v_woord from geheim.woorden w
     order by (w.thema = m.thema) desc, random() limit 1;
    v_tekst := replace(v_tekst, '{woord}', v_woord);
    v_uitleg := replace(v_uitleg, '{woord}', v_woord);
  end if;

  v_getal := m.getal_min + floor(random() * (greatest(m.getal_max, m.getal_min) - m.getal_min + 1))::int;
  v_tekst := replace(v_tekst, '{getal}', v_getal::text);
  v_uitleg := replace(v_uitleg, '{getal}', v_getal::text);

  if v_oud.speler_id is null then
    insert into public.toewijzingen (speler_id, sessie_id, missie_id, moeilijkheid, categorie,
                                     tekst_enc, uitleg_enc, doelwit_id, woord_enc)
    values (p_speler, s.id, m.id, m.moeilijkheid, m.categorie,
            geheim.versleutel(v_tekst), geheim.versleutel(v_uitleg), v_doelwit, geheim.versleutel(v_woord));
  else
    update public.toewijzingen
       set gewisseld = gewisseld || v_oud.missie_id,
           missie_id = m.id, moeilijkheid = m.moeilijkheid, categorie = m.categorie,
           tekst_enc = geheim.versleutel(v_tekst), uitleg_enc = geheim.versleutel(v_uitleg),
           doelwit_id = v_doelwit, woord_enc = geheim.versleutel(v_woord),
           toegewezen_op = now(), voltooid_op = null, getuigen = '{}'
     where speler_id = p_speler;
  end if;
end $$;

-- Puntenstelsel voor betrappen (W11):
--  goed: wie Betrapt! riep +5, wie het ook zag +2
--  fout: wie het ook zag -1; wie Betrapt! riep -2, en elke volgende foute Betrapt! van dezelfde speler 1 meer (max -5)
create or replace function geheim.betrap_punten(p_rol text, p_goed boolean, p_speler uuid, p_sessie uuid, p_niet uuid)
returns int language sql immutable set search_path = public as $$
  select case when p_goed then case p_rol when 'eerste' then 6 else 2 end
              else case p_rol when 'eerste' then -3 else -2 end end
$$;

-- Beschuldiging afsluiten met punten
create or replace function geheim.sluit_beschuldiging(p_id uuid, p_toegeven boolean, p_door_host boolean)
returns void language plpgsql security definer set search_path = public as $$
declare b public.beschuldigingen;
begin
  select * into b from public.beschuldigingen where id = p_id for update;
  if b.status <> 'open' then raise exception 'al_afgerond'; end if;
  update public.deelnames set punten = geheim.betrap_punten(rol, p_toegeven, speler_id, sessie_id, p_id) where beschuldiging_id = p_id;
  update public.spelers x set punten_beschuldiging = x.punten_beschuldiging + d.punten
    from public.deelnames d where d.beschuldiging_id = p_id and d.speler_id = x.id;
  update public.beschuldigingen
     set status = case when p_toegeven then 'toegegeven' else 'afgewezen' end, door_host = p_door_host, afgerond_op = now()
   where id = p_id;
  if p_toegeven then
    -- W17: betrapt kost 5 punten; over een minuut een nieuwe opdracht
    perform geheim.archiveer(b.beschuldigde_id, 'betrapt', -5, null, b.id);
    update public.spelers set opdracht_status = 'wacht' where id = b.beschuldigde_id;
    update public.toewijzingen set wacht_tot = now() + interval '1 minute' where speler_id = b.beschuldigde_id;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Functies voor de app (RPC)
-- ---------------------------------------------------------------------
drop function if exists public.maak_sessie(text, text, text, text, text[], boolean);
create or replace function public.maak_sessie(p_naam text, p_host_naam text, p_thema text default 'kerst',
  p_moeilijkheid text default 'gemengd', p_context text[] default '{}', p_punten boolean default true,
  p_soorten text[] default null)
returns json language plpgsql security definer set search_path = public as $$
declare s public.sessies; v_speler uuid; v_naam text := left(trim(coalesce(p_host_naam, '')), 20);
        v_soorten text[] := array(select distinct x from unnest(coalesce(p_soorten, '{}')) x where x in ('praten', 'sturen', 'doen'));
begin
  if auth.uid() is null then raise exception 'niet_ingelogd'; end if;
  if v_naam = '' then raise exception 'naam_leeg'; end if;
  perform geheim.opruimen();
  if cardinality(v_soorten) = 0 then v_soorten := '{praten,sturen,doen}'; end if;  -- minstens één soort
  insert into public.sessies (code, naam, thema, moeilijkheid, context, punten_aan, soorten)
  values (geheim.nieuwe_code(), coalesce(nullif(left(trim(p_naam), 40), ''), 'Betrapt!'),
          coalesce(nullif(lower(p_thema), ''), 'kerst'), coalesce(p_moeilijkheid, 'gemengd'),
          coalesce(p_context, '{}'), coalesce(p_punten, true), v_soorten)
  returning * into s;
  insert into public.spelers (sessie_id, user_id, naam, volgnr)
  values (s.id, auth.uid(), v_naam, 1) returning id into v_speler;
  update public.sessies set host_id = v_speler where id = s.id;
  insert into public.aanwezig values (v_speler, now());
  return json_build_object('sessie_id', s.id, 'code', s.code, 'speler_id', v_speler);
end $$;

-- p_keuze: null (eerste poging), 'nieuw' (andere naam met nummer), 'overname' (ik ben die speler)
create or replace function public.join_sessie(p_code text, p_naam text, p_keuze text default null)
returns json language plpgsql security definer set search_path = public as $$
declare s public.sessies; v_bestaand public.spelers; v_naam text; v_basis text; v_n int; v_id uuid; v_ov uuid;
begin
  if auth.uid() is null then raise exception 'niet_ingelogd'; end if;
  perform geheim.opruimen();
  select * into s from public.sessies where code = upper(trim(p_code)) for update;
  if not found then raise exception 'code_onbekend'; end if;

  select * into v_bestaand from public.spelers
   where sessie_id = s.id and user_id = auth.uid() and not verwijderd;
  if found then
    return json_build_object('status', 'ok', 'sessie_id', s.id, 'speler_id', v_bestaand.id);
  end if;

  if s.status not in ('lobby', 'spel') then raise exception 'sessie_gesloten'; end if;

  v_basis := left(regexp_replace(trim(coalesce(p_naam, '')), '\s+', ' ', 'g'), 20);
  if v_basis = '' then raise exception 'naam_leeg'; end if;

  select * into v_bestaand from public.spelers
   where sessie_id = s.id and lower(naam) = lower(v_basis) and not verwijderd;
  if found then
    if p_keuze is null then
      return json_build_object('status', 'naam_bestaat', 'naam', v_bestaand.naam);
    elsif p_keuze = 'overname' then
      update public.overnames set status = 'geweigerd'
       where speler_id = v_bestaand.id and status = 'open' and nieuwe_user_id <> auth.uid();
      select id into v_ov from public.overnames
       where speler_id = v_bestaand.id and nieuwe_user_id = auth.uid() and status = 'open';
      if v_ov is null then
        insert into public.overnames (sessie_id, speler_id, nieuwe_user_id)
        values (s.id, v_bestaand.id, auth.uid()) returning id into v_ov;
      end if;
      return json_build_object('status', 'overname_aangevraagd', 'overname_id', v_ov);
    end if;
  end if;

  if (select count(*) from public.spelers where sessie_id = s.id and not verwijderd) >= 20 then
    raise exception 'sessie_vol';
  end if;

  v_naam := v_basis; v_n := 1;
  while exists (select 1 from public.spelers where sessie_id = s.id and lower(naam) = lower(v_naam) and not verwijderd) loop
    v_n := v_n + 1;
    v_naam := left(v_basis, 17) || ' ' || v_n;
  end loop;

  insert into public.spelers (sessie_id, user_id, naam, volgnr)
  values (s.id, auth.uid(), v_naam,
          (select coalesce(max(volgnr), 0) + 1 from public.spelers where sessie_id = s.id))
  returning id into v_id;
  insert into public.aanwezig values (v_id, now()) on conflict (speler_id) do update set laatst_gezien = now();

  if s.status = 'spel' and geheim.laatste10(s.id) then
    perform geheim.wijs_toe(v_id);      -- laat aangeschoven: nog één gewone opdracht, zonder keuze
  elsif s.status = 'spel' then
    perform geheim.laat_kiezen(v_id);
  end if;
  return json_build_object('status', 'ok', 'sessie_id', s.id, 'speler_id', v_id, 'naam', v_naam);
end $$;

-- Nieuw toestel vraagt of de host de overname al heeft bevestigd
create or replace function public.overname_check(p_overname uuid)
returns json language plpgsql security definer set search_path = public as $$
declare o public.overnames;
begin
  select * into o from public.overnames where id = p_overname and nieuwe_user_id = auth.uid();
  if not found then raise exception 'onbekend'; end if;
  return json_build_object('status', o.status, 'sessie_id', o.sessie_id, 'speler_id', o.speler_id);
end $$;

create or replace function public.host_overname(p_overname uuid, p_akkoord boolean)
returns void language plpgsql security definer set search_path = public as $$
declare o public.overnames;
begin
  select * into o from public.overnames where id = p_overname for update;
  if not found or o.status <> 'open' then raise exception 'onbekend'; end if;
  perform geheim.eis_host(o.sessie_id);
  if p_akkoord then
    update public.spelers set user_id = o.nieuwe_user_id where id = o.speler_id;
    update public.overnames set status = 'goed' where id = o.id;
  else
    update public.overnames set status = 'geweigerd' where id = o.id;
  end if;
end $$;

create or replace function public.start_spel(p_sessie uuid)
returns void language plpgsql security definer set search_path = public as $$
declare s public.sessies; r record;
begin
  perform geheim.eis_host(p_sessie);
  s := geheim.sessie_lock(p_sessie);
  if s.status <> 'lobby' then raise exception 'al_gestart'; end if;
  if (select count(*) from public.spelers where sessie_id = s.id and not verwijderd) < 3 then
    raise exception 'te_weinig_spelers';
  end if;
  if exists (select 1 from public.spelers where sessie_id = s.id and not verwijderd and not gereed) then
    raise exception 'niet_iedereen_gereed';
  end if;
  -- ronde 2: joker-tellers per ronde op nul (ook na Nog een ronde)
  update public.spelers set punten_joker = 0, jokers_gebruikt = 0, opdracht_status = 'actief',
         uitleg_klaar = (s.test and user_id is distinct from s.test_eigenaar)   -- nepspelers in de testomgeving zijn meteen klaar
   where sessie_id = s.id;
  -- W22: status spel zonder starttijd = iedereen leest de uitleg; opdrachten en klok pas als iedereen Gereed is
  update public.sessies set status = 'spel', gestart_op = null where id = s.id;
  perform geheim.probeer_start(s.id);
end $$;

-- W22: zodra iedereen de uitleg uit heeft: opdrachten uitdelen en de 45 minuten laten lopen, voor iedereen tegelijk
create or replace function geheim.probeer_start(p_sessie uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s public.sessies; r record;
begin
  select * into s from public.sessies where id = p_sessie for update;
  if not found or s.status <> 'spel' or s.gestart_op is not null then return; end if;
  if exists (select 1 from public.spelers where sessie_id = s.id and not verwijderd and not uitleg_klaar) then return; end if;
  for r in select id from public.spelers where sessie_id = s.id and not verwijderd order by random() loop
    perform geheim.laat_kiezen(r.id);
  end loop;
  update public.sessies set gestart_op = now() where id = s.id;
end $$;

create or replace function public.uitleg_gereed(p_sessie uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v public.spelers;
begin
  v := geheim.mij(p_sessie);
  perform geheim.sessie_lock(p_sessie);
  update public.spelers set uitleg_klaar = true where id = v.id;
  perform geheim.probeer_start(p_sessie);
end $$;

-- Host: niet langer wachten (iemand is weg of reageert niet)
create or replace function public.host_start_nu(p_sessie uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform geheim.eis_host(p_sessie);
  perform geheim.sessie_lock(p_sessie);
  update public.spelers set uitleg_klaar = true where sessie_id = p_sessie;
  perform geheim.probeer_start(p_sessie);
end $$;

-- W31: eetstijl van de avond (host, in de lobby)
create or replace function public.zet_eetstijl(p_sessie uuid, p_eetstijl text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform geheim.eis_host(p_sessie);
  if p_eetstijl not in ('gewoon', 'gourmet', 'gangen', 'buffet') then raise exception 'onbekende_eetstijl'; end if;
  update public.sessies set eetstijl = p_eetstijl where id = p_sessie and status = 'lobby';
end $$;

create or replace function public.mijn_missie(p_sessie uuid)
returns json language plpgsql security definer set search_path = public as $$
declare v public.spelers; t public.toewijzingen; l public.afgeronde_opdrachten; v_kiest boolean;
begin
  v := geheim.mij(p_sessie);
  if v.opdracht_status = 'wacht' then
    perform geheim.wacht_klaar(v.id);
  end if;
  perform geheim.kiezen_voorbij(p_sessie);
  select * into v from public.spelers where id = v.id;
  v_kiest := exists (select 1 from geheim.kiezers where speler_id = v.id);
  select * into t from public.toewijzingen where speler_id = v.id;
  select * into l from public.afgeronde_opdrachten where speler_id = v.id and uitkomst <> 'gewisseld' order by voltooid_op desc limit 1;
  -- Nog geen opdracht: de speler moet eerst kiezen, of kwam daar voor de laatste 10 minuten niet aan toe
  if v_kiest or t.speler_id is null then
    return json_build_object('heeft_missie', false, 'kiezen', v_kiest, 'status', v.opdracht_status, 'totaal', geheim.totaal(v.id),
      'laatste', case when l.id is null then null else json_build_object('uitkomst', l.uitkomst, 'punten', l.punten, 'op', l.voltooid_op) end);
  end if;
  return json_build_object(
    'heeft_missie', true,
    'status', v.opdracht_status,
    'wacht_tot', t.wacht_tot,
    'tekst', geheim.ontsleutel(t.tekst_enc),
    'uitleg', geheim.ontsleutel(t.uitleg_enc),
    'moeilijkheid', t.moeilijkheid,
    'categorie', t.categorie,
    'toegewezen_op', t.toegewezen_op,
    'pauze_sec', greatest(0, extract(epoch from now() - t.toegewezen_op) - geheim.speelsec(p_sessie, t.toegewezen_op, now())),
    'doelwit', (select x.naam from public.spelers x where x.id = t.doelwit_id),
    'woord', geheim.ontsleutel(t.woord_enc),
    'laatste', case when l.id is null then null else json_build_object('uitkomst', l.uitkomst, 'punten', l.punten, 'op', l.voltooid_op) end,
    'betrapt_door', case when l.uitkomst = 'betrapt' then (select json_build_object('naam', e.naam, 'op', b.afgerond_op)
                       from public.beschuldigingen b join public.spelers e on e.id = b.eerste_beschuldiger_id where b.id = l.beschuldiging_id) end,
    'totaal', geheim.totaal(v.id),
    'geflikt', (select count(*) from public.afgeronde_opdrachten a where a.speler_id = v.id and a.uitkomst = 'geflikt'),
    'joker_gratis', t.gratis_wissel or t.joker_extra or not t.joker_gebruikt,
    'jokers_gebruikt', v.jokers_gebruikt,
    'niveaus', exists (select 1 from geheim.missies where durf <> 'gewoon')
  );
end $$;

-- W21, aangepast 26 dec: bij elke nieuwe opdracht is de eerste wissel gratis, daarna -1 per wissel.
-- Een opdracht die je door wisselen kreeg telt niet als nieuwe opdracht. Niet in de laatste 10 minuten en niet tijdens een betrapping tegen jou
create or replace function public.wissel_opdracht(p_sessie uuid, p_durf text)
returns json language plpgsql security definer set search_path = public as $$
declare v public.spelers; t public.toewijzingen; s public.sessies; v_kost int := 0;
begin
  if p_durf not in ('rustig', 'gewoon', 'gedurfd') then raise exception 'ongeldige_keuze'; end if;
  v := geheim.mij(p_sessie);
  s := geheim.sessie_lock(p_sessie);
  if s.status <> 'spel' then raise exception 'spel_loopt_niet'; end if;
  perform geheim.eis_opdracht(v.id);
  if exists (select 1 from public.beschuldigingen where beschuldigde_id = v.id and status = 'open') then raise exception 'eerst_reageren'; end if;
  if geheim.laatste10(p_sessie) then raise exception 'laatste10'; end if;
  select * into t from public.toewijzingen where speler_id = v.id for update;
  if t.gratis_wissel then
    update public.toewijzingen set gratis_wissel = false where speler_id = v.id;
  elsif t.joker_extra then
    update public.toewijzingen set joker_extra = false where speler_id = v.id;
  else
    if t.joker_gebruikt then v_kost := -1; end if;
    update public.spelers set jokers_gebruikt = jokers_gebruikt + 1 where id = v.id;
    t.joker_gebruikt := true;
  end if;
  -- De overgeslagen opdracht telt mee in het dossier; het strafpunt staat daar ook bij
  perform geheim.archiveer(v.id, 'gewisseld', v_kost);
  update public.toewijzingen set joker_gebruikt = t.joker_gebruikt where speler_id = v.id;
  if p_durf is not null then insert into geheim.kiezers (speler_id, durf) values (v.id, p_durf); end if;
  perform geheim.wijs_toe(v.id);
  return geheim.gekregen(v.id, p_durf);
end $$;
-- Voor telefoons die nog op de vorige versie van de app draaien: wisselen zonder keuze
create or replace function public.gebruik_joker(p_sessie uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.wissel_opdracht(p_sessie, null);
end $$;

-- Rustig, Gewoon of Gedurfd gekozen: nu pas komt de opdracht en begint zijn klok
create or replace function public.kies_durf(p_sessie uuid, p_durf text)
returns json language plpgsql security definer set search_path = public as $$
declare v public.spelers; s public.sessies;
begin
  if p_durf is null or p_durf not in ('rustig', 'gewoon', 'gedurfd') then raise exception 'ongeldige_keuze'; end if;
  v := geheim.mij(p_sessie);
  s := geheim.sessie_lock(p_sessie);
  if s.status <> 'spel' or s.gestart_op is null then raise exception 'spel_loopt_niet'; end if;
  perform geheim.kiezen_voorbij(p_sessie);
  update geheim.kiezers set durf = p_durf where speler_id = v.id;
  if not found then return geheim.gekregen(v.id, null); end if;   -- al gekozen (dubbele tik) of te laat
  update public.toewijzingen set gratis_wissel = false where speler_id = v.id;   -- hoorde bij de vorige opdracht
  perform geheim.geef(v.id);
  return geheim.gekregen(v.id, p_durf);
end $$;

drop function if exists public.markeer_voltooid(uuid, uuid, boolean);
-- Geflikt!: met getuigen vastleggen en meteen een nieuwe opdracht (W7, W19)
create or replace function public.markeer_voltooid(p_sessie uuid, p_getuigen uuid[] default '{}', p_ongedaan boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare v public.spelers; s public.sessies; t public.toewijzingen;
begin
  v := geheim.mij(p_sessie);
  s := geheim.sessie_lock(p_sessie);
  if s.status <> 'spel' then raise exception 'spel_loopt_niet'; end if;
  if p_ongedaan then raise exception 'niet_meer'; end if;
  perform geheim.eis_opdracht(v.id);
  if exists (select 1 from public.beschuldigingen where beschuldigde_id = v.id and status = 'open') then raise exception 'eerst_reageren'; end if;
  if exists (select 1 from unnest(coalesce(p_getuigen, '{}')) g
              where not exists (select 1 from public.spelers x where x.id = g and x.sessie_id = p_sessie and x.id <> v.id)) then
    raise exception 'onbekende_speler';
  end if;
  update public.toewijzingen set getuigen = array(select distinct unnest(coalesce(p_getuigen, '{}'))) where speler_id = v.id
  returning * into t;
  perform geheim.archiveer(v.id, 'geflikt', geheim.opdrachtpunten(p_sessie, t.toegewezen_op, now()));
  update public.spelers set opdrachten_geflikt = opdrachten_geflikt + 1 where id = v.id;
  perform geheim.volgende(v.id);
end $$;

-- Kan niet (W21): reden kiezen, gratis een nieuwe opdracht; de host beoordeelt het bij de onthulling
create or replace function public.kan_niet(p_sessie uuid, p_reden text)
returns void language plpgsql security definer set search_path = public as $$
declare v public.spelers; s public.sessies;
begin
  v := geheim.mij(p_sessie);
  s := geheim.sessie_lock(p_sessie);
  if s.status <> 'spel' then raise exception 'spel_loopt_niet'; end if;
  if p_reden not in ('ontbreekt', 'kan_niet', 'beperking') then raise exception 'ongeldige_reden'; end if;
  perform geheim.eis_opdracht(v.id);
  if exists (select 1 from public.beschuldigingen where beschuldigde_id = v.id and status = 'open') then raise exception 'eerst_reageren'; end if;
  perform geheim.archiveer(v.id, 'kan_niet', 0, p_reden);   -- 'ontbreekt': opdracht is gebruikt, dus komt vanavond bij niemand meer
  perform geheim.volgende(v.id);
end $$;

-- W7: na Geflikt! een nieuwe opdracht pakken. De geflikte opdracht is dan veilig (niet meer te betrappen).
create or replace function public.nieuwe_opdracht(p_sessie uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  raise exception 'niet_meer';   -- sinds ronde 2 komt de nieuwe opdracht automatisch na Geflikt!
end $$;

-- Beschuldigen. Loopt er al een beschuldiging tegen deze speler, dan doe je mee.
create or replace function public.beschuldig(p_sessie uuid, p_beschuldigde uuid)
returns json language plpgsql security definer set search_path = public as $$
declare v public.spelers; s public.sessies; d public.spelers; b public.beschuldigingen;
begin
  v := geheim.mij(p_sessie);
  s := geheim.sessie_lock(p_sessie);
  if s.status <> 'spel' then raise exception 'spel_loopt_niet'; end if;
  select * into d from public.spelers where id = p_beschuldigde and sessie_id = p_sessie and not verwijderd;
  if not found then raise exception 'onbekende_speler'; end if;
  if d.id = v.id then raise exception 'jezelf'; end if;
  if s.gestart_op is null then raise exception 'spel_loopt_niet'; end if;
  perform geheim.eis_opdracht(d.id);

  -- W23: één betrapping tegelijk. Op dezelfde persoon drukken = Ik zag het ook!
  select * into b from public.beschuldigingen where sessie_id = p_sessie and status = 'open' limit 1;
  if found and b.beschuldigde_id <> d.id then raise exception 'betrapping_loopt'; end if;
  if found then
    if not exists (select 1 from public.deelnames where beschuldiging_id = b.id and speler_id = v.id) then
      insert into public.deelnames (beschuldiging_id, speler_id, sessie_id, rol)
      values (b.id, v.id, p_sessie, 'meedoener');
      update public.beschuldigingen set laatste_meedoen = now() where id = b.id;
    end if;
    return json_build_object('beschuldiging_id', b.id, 'rol', 'meedoener');
  end if;

  -- W23: pas een nieuwe betrapping als de uitslag van de vorige even in beeld is geweest
  if exists (select 1 from public.beschuldigingen where sessie_id = p_sessie and status in ('toegegeven', 'afgewezen')
              and afgerond_op > now() - interval '5 seconds') then raise exception 'even_wachten'; end if;
  insert into public.beschuldigingen (sessie_id, beschuldigde_id, eerste_beschuldiger_id, missie_id)
  values (p_sessie, d.id, v.id, (select t.missie_id from public.toewijzingen t where t.speler_id = d.id)) returning * into b;
  insert into public.deelnames (beschuldiging_id, speler_id, sessie_id, rol)
  values (b.id, v.id, p_sessie, 'eerste');
  -- W4: pushmelding naar de betrapte en naar de rest van de tafel
  perform geheim.push(p_sessie, array[d.id], jsonb_build_object(
    'titel', 'Je bent betrapt!', 'tekst', v.naam || ' betrapt je. Tik om te reageren.',
    'tag', 'betrapt-' || b.id, 'soort', 'betrapt'));
  perform geheim.push(p_sessie,
    array(select x.id from public.spelers x where x.sessie_id = p_sessie and not x.verwijderd and x.id not in (v.id, d.id)),
    jsonb_build_object('titel', 'Betrap!', 'tekst', v.naam || ' betrapt ' || d.naam || '! Zag jij het ook?',
                       'tag', 'betrap-' || b.id, 'soort', 'betrap'));
  return json_build_object('beschuldiging_id', b.id, 'rol', 'eerste');
end $$;

create or replace function public.meedoen(p_beschuldiging uuid)
returns void language plpgsql security definer set search_path = public as $$
declare b public.beschuldigingen; v public.spelers;
begin
  select * into b from public.beschuldigingen where id = p_beschuldiging;
  if not found then raise exception 'onbekend'; end if;
  v := geheim.mij(b.sessie_id);
  perform geheim.sessie_lock(b.sessie_id);
  select * into b from public.beschuldigingen where id = p_beschuldiging for update;
  if b.status <> 'open' then raise exception 'al_afgerond'; end if;
  if b.beschuldigde_id = v.id then raise exception 'jezelf'; end if;
  if exists (select 1 from public.deelnames where beschuldiging_id = b.id and speler_id = v.id) then
    return;
  end if;
  insert into public.deelnames (beschuldiging_id, speler_id, sessie_id, rol)
  values (b.id, v.id, b.sessie_id, 'meedoener');
  update public.beschuldigingen set laatste_meedoen = now() where id = b.id;
end $$;

create or replace function public.reageer(p_beschuldiging uuid, p_toegeven boolean)
returns void language plpgsql security definer set search_path = public as $$
declare b public.beschuldigingen; v public.spelers;
begin
  select * into b from public.beschuldigingen where id = p_beschuldiging;
  if not found then raise exception 'onbekend'; end if;
  v := geheim.mij(b.sessie_id);
  perform geheim.sessie_lock(b.sessie_id);
  select * into b from public.beschuldigingen where id = p_beschuldiging for update;
  if b.beschuldigde_id <> v.id then raise exception 'niet_beschuldigd'; end if;
  if b.status <> 'open' then raise exception 'al_afgerond'; end if;
  perform geheim.sluit_beschuldiging(b.id, p_toegeven, false);
end $$;

-- Beschuldigde reageert niet: host sluit na 2 minuten als afgewezen
create or replace function public.host_sluit_beschuldiging(p_beschuldiging uuid)
returns void language plpgsql security definer set search_path = public as $$
declare b public.beschuldigingen;
begin
  select * into b from public.beschuldigingen where id = p_beschuldiging;
  if not found then raise exception 'onbekend'; end if;
  perform geheim.eis_host(b.sessie_id);
  perform geheim.sessie_lock(b.sessie_id);
  select * into b from public.beschuldigingen where id = p_beschuldiging for update;
  if b.status <> 'open' then raise exception 'al_afgerond'; end if;
  if now() < b.laatste_meedoen + interval '2 minutes' then raise exception 'nog_wachten'; end if;
  perform geheim.sluit_beschuldiging(b.id, false, true);
end $$;

create or replace function geheim.echte_ik(p_sessie uuid) returns public.spelers
language plpgsql security definer set search_path = public as $$
declare v public.spelers;
begin
  select * into v from public.spelers
   where sessie_id = p_sessie and user_id = auth.uid() and not verwijderd;
  if not found then raise exception 'geen_speler'; end if;
  return v;
end $$;

create or replace function geheim.verwijder_speler(d public.spelers) returns void
language plpgsql security definer set search_path = public as $$
declare b record; v_volgende uuid;
begin
  update public.spelers set verwijderd = true where id = d.id;
  -- missies met hem als doelwit krijgen een gratis wissel
  update public.toewijzingen set gratis_wissel = true
   where sessie_id = d.sessie_id and doelwit_id = d.id and voltooid_op is null;
  -- beschuldigingen tegen hem vervallen
  update public.beschuldigingen set status = 'vervallen', afgerond_op = now()
   where beschuldigde_id = d.id and status = 'open';
  -- zijn deelname aan open beschuldigingen vervalt
  for b in select bb.id from public.beschuldigingen bb join public.deelnames dd on dd.beschuldiging_id = bb.id
            where bb.sessie_id = d.sessie_id and bb.status = 'open' and dd.speler_id = d.id loop
    delete from public.deelnames where beschuldiging_id = b.id and speler_id = d.id;
    select speler_id into v_volgende from public.deelnames where beschuldiging_id = b.id order by tijdstip limit 1;
    if v_volgende is null then
      update public.beschuldigingen set status = 'vervallen', afgerond_op = now() where id = b.id;
    else
      update public.deelnames set rol = 'eerste' where beschuldiging_id = b.id and speler_id = v_volgende;
      update public.beschuldigingen set eerste_beschuldiger_id = v_volgende where id = b.id;
    end if;
  end loop;
end $$;

create or replace function public.host_verwijder(p_speler uuid)
returns void language plpgsql security definer set search_path = public as $$
declare d public.spelers; s public.sessies;
begin
  select * into d from public.spelers where id = p_speler;
  if not found then raise exception 'onbekende_speler'; end if;
  perform geheim.eis_host(d.sessie_id);
  s := geheim.sessie_lock(d.sessie_id);
  if s.host_id = d.id then raise exception 'host_niet_verwijderen'; end if;
  perform geheim.verwijder_speler(d);
end $$;

create or replace function public.annuleer_sessie(p_sessie uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v public.spelers; s public.sessies;
begin
  v := geheim.echte_ik(p_sessie);
  s := geheim.sessie_lock(p_sessie);
  if s.host_id is distinct from v.id and s.test_eigenaar is distinct from auth.uid() then
    raise exception 'niet_host';
  end if;
  update public.sessies set status = 'geannuleerd', verloopt = now() + interval '3 minutes'
   where id = p_sessie;
end $$;

create or replace function public.verlaat_sessie(p_sessie uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v public.spelers; s public.sessies;
begin
  v := geheim.echte_ik(p_sessie);
  s := geheim.sessie_lock(p_sessie);
  if s.host_id = v.id then
    perform public.annuleer_sessie(p_sessie);
    return;
  end if;
  if s.status in ('lobby', 'einde', 'geannuleerd') then
    delete from public.spelers where id = v.id;
  else
    perform geheim.verwijder_speler(v);
  end if;
  -- de anderen laten verversen (een DELETE komt niet via het sessiefilter binnen)
  update public.sessies set test_als = case when test_als = v.id then null else test_als end where id = p_sessie;
end $$;

create or replace function public.host_extra_joker(p_speler uuid)
returns void language plpgsql security definer set search_path = public as $$
declare d public.spelers;
begin
  select * into d from public.spelers where id = p_speler;
  if not found then raise exception 'onbekende_speler'; end if;
  perform geheim.eis_host(d.sessie_id);
  update public.toewijzingen set joker_extra = true where speler_id = d.id;
end $$;

create or replace function public.host_melding_weg(p_sessie uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform geheim.eis_host(p_sessie);
  update public.sessies set host_melding = null where id = p_sessie;
end $$;

-- Testmodus: de eigenaar kiest als welke speler hij speelt (null = zichzelf)
create or replace function public.test_wissel(p_sessie uuid, p_speler uuid)
returns void language plpgsql security definer set search_path = public as $$
declare s public.sessies;
begin
  select * into s from public.sessies where id = p_sessie;
  if not found or not s.test or s.test_eigenaar is distinct from auth.uid() then raise exception 'geen_test'; end if;
  if p_speler is not null and not exists (select 1 from public.spelers where id = p_speler and sessie_id = p_sessie and not verwijderd) then
    raise exception 'onbekende_speler';
  end if;
  update public.sessies set test_als = case when p_speler = (select id from public.spelers where sessie_id = p_sessie and user_id = auth.uid() and not verwijderd) then null else p_speler end
   where id = p_sessie;
end $$;

-- Hartslag; neemt de hostrol over als de host 90 s weg is
create or replace function public.ping(p_sessie uuid)
returns json language plpgsql security definer set search_path = public as $$
declare v public.spelers; s public.sessies; v_host_gezien timestamptz; v_nieuw uuid;
begin
  perform geheim.opruimen();
  select * into s from public.sessies where id = p_sessie;
  if not found then return json_build_object('nu', now(), 'weg', true); end if;
  v := geheim.mij(p_sessie);
  insert into public.aanwezig values (v.id, now())
    on conflict (speler_id) do update set laatst_gezien = now();
  -- W8: na 45 minuten is het spel voorbij
  if s.status = 'spel' and s.gestart_op < now() - interval '45 minutes' then
    perform geheim.sessie_lock(p_sessie);
    perform geheim.beeindig(p_sessie);
  end if;
  if not s.test and s.status <> 'geannuleerd' and s.host_id is distinct from v.id then
    select laatst_gezien into v_host_gezien from public.aanwezig where speler_id = s.host_id;
    if v_host_gezien is null or v_host_gezien < now() - interval '90 seconds'
       or exists (select 1 from public.spelers where id = s.host_id and verwijderd) then
      select x.id into v_nieuw from public.spelers x join public.aanwezig a on a.speler_id = x.id
       where x.sessie_id = p_sessie and not x.verwijderd and x.id <> s.host_id
         and a.laatst_gezien > now() - interval '60 seconds'
       order by x.volgnr limit 1;
      if v_nieuw is not null then
        update public.sessies set host_id = v_nieuw where id = p_sessie and host_id = s.host_id;
      end if;
    end if;
  end if;
  return json_build_object('nu', now());
end $$;

-- Spel stoppen en naar de onthulling (host, 45 minuten voorbij, of iedereen betrapt)
create or replace function geheim.beeindig(p_sessie uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r record;
begin
  if not exists (select 1 from public.sessies where id = p_sessie and status = 'spel') then return; end if;
  update public.beschuldigingen set status = 'vervallen', afgerond_op = now() where sessie_id = p_sessie and status = 'open';
  -- W18: een opdracht die niet af is kost 3 punten
  for r in select x.id from public.spelers x join public.toewijzingen t on t.speler_id = x.id
            where x.sessie_id = p_sessie and not x.verwijderd and x.opdracht_status = 'actief'
              and not exists (select 1 from geheim.kiezers k where k.speler_id = x.id) loop
    perform geheim.archiveer(r.id, 'niet_af', -3);
  end loop;
  delete from geheim.kiezers where speler_id in (select id from public.spelers where sessie_id = p_sessie);
  update public.spelers set opdracht_status = 'klaar' where sessie_id = p_sessie and not verwijderd;
  update public.sessies
     set status = 'onthulling', beeindigd_op = now(), verloopt = now() + interval '24 hours',
         onthul_index = 0, onthul_stap = 'naam', onthul_opdracht = 0,
         onthul_volgorde = (select coalesce(array_agg(x.id order by random()), '{}')
                              from public.spelers x
                             where x.sessie_id = p_sessie and not x.verwijderd)
   where id = p_sessie and status = 'spel';
end $$;

create or replace function public.beeindig_spel(p_sessie uuid)
returns void language plpgsql security definer set search_path = public as $$
declare s public.sessies;
begin
  perform geheim.eis_host(p_sessie);
  s := geheim.sessie_lock(p_sessie);
  if s.status <> 'spel' then raise exception 'spel_loopt_niet'; end if;
  perform geheim.beeindig(p_sessie);
end $$;

-- ---------------------------------------------------------------------
-- Onthulling: per speler eerst de naam, dan de opdracht(en). Geen stemrondes meer (W9).
-- ---------------------------------------------------------------------
drop function if exists public.stem(uuid, uuid, text, uuid);
drop function if exists geheim.afgewezen_van(uuid);
drop table if exists public.stemrondes;
alter table public.sessies drop column if exists onthul_check;
alter table public.beschuldigingen drop column if exists alsnog;

create or replace function public.onthul_stap(p_sessie uuid, p_vooruit boolean default true)
returns void language plpgsql security definer set search_path = public as $$
declare s public.sessies; n int; k int;
  aantal constant text := 'select greatest(1, count(*))::int from public.afgeronde_opdrachten where speler_id = $1';
begin
  perform geheim.eis_host(p_sessie);
  s := geheim.sessie_lock(p_sessie);
  if s.status <> 'onthulling' then raise exception 'geen_onthulling'; end if;
  n := coalesce(array_length(s.onthul_volgorde, 1), 0);
  if n = 0 then return; end if;
  execute aantal into k using s.onthul_volgorde[s.onthul_index + 1];
  if p_vooruit then
    if s.onthul_stap = 'naam' then
      update public.sessies set onthul_stap = 'missie', onthul_opdracht = 0 where id = p_sessie;
    elsif s.onthul_opdracht < k - 1 then
      update public.sessies set onthul_opdracht = onthul_opdracht + 1 where id = p_sessie;
    elsif k > 1 and s.onthul_opdracht = k - 1 then
      -- D19: na het laatste dossier eerst alles op een rij
      update public.sessies set onthul_opdracht = k where id = p_sessie;
    elsif s.onthul_index < n - 1 then
      update public.sessies set onthul_stap = 'naam', onthul_index = onthul_index + 1, onthul_opdracht = 0 where id = p_sessie;
    end if;
  else
    if s.onthul_stap = 'missie' and s.onthul_opdracht > 0 then
      update public.sessies set onthul_opdracht = onthul_opdracht - 1 where id = p_sessie;
    elsif s.onthul_stap = 'missie' then
      update public.sessies set onthul_stap = 'naam' where id = p_sessie;
    elsif s.onthul_index > 0 then
      execute aantal into k using s.onthul_volgorde[s.onthul_index];
      update public.sessies set onthul_index = onthul_index - 1, onthul_stap = 'missie', onthul_opdracht = k - 1 where id = p_sessie;
    end if;
  end if;
end $$;

-- Host tikt op een tabblad (opdracht) van de huidige speler
create or replace function public.onthul_naar(p_sessie uuid, p_opdracht int)
returns void language plpgsql security definer set search_path = public as $$
declare s public.sessies;
begin
  perform geheim.eis_host(p_sessie);
  s := geheim.sessie_lock(p_sessie);
  if s.status <> 'onthulling' then raise exception 'geen_onthulling'; end if;
  update public.sessies set onthul_stap = 'missie',
         onthul_opdracht = least(greatest(0, p_opdracht), greatest(0, (select count(*)::int - 1 from public.afgeronde_opdrachten
                                                                        where speler_id = s.onthul_volgorde[s.onthul_index + 1])))
   where id = p_sessie;
end $$;

create or replace function public.onthulling_data(p_sessie uuid)
returns json language plpgsql security definer set search_path = public as $$
declare s public.sessies;
begin
  perform geheim.mij(p_sessie);
  select * into s from public.sessies where id = p_sessie;
  if s.status not in ('onthulling', 'einde') then raise exception 'nog_geheim'; end if;
  return (
    select coalesce(json_agg(json_build_object(
      'speler_id', x.id,
      'naam', x.naam,
      'totaal', geheim.totaal(x.id),
      'betrap_punten', x.punten_beschuldiging,
      'joker_punten', x.punten_joker,
      'keer_verdacht', (select count(*) from public.beschuldigingen b where b.beschuldigde_id = x.id and b.status <> 'vervallen'),
      'opdrachten', (select coalesce(json_agg(json_build_object(
          'id', a.id,
          'tekst', geheim.ontsleutel(a.tekst_enc),
          'uitkomst', a.uitkomst, 'uitkomst_orig', a.uitkomst_orig, 'reden', a.reden, 'oordeel', a.oordeel,
          'punten', a.punten, 'punten_orig', a.punten_orig,
          'toegewezen_op', a.toegewezen_op, 'afgerond_op', a.voltooid_op,
          'minuten', floor(geheim.speelsec(p_sessie, a.toegewezen_op, a.voltooid_op) / 60),
          'getuigen', (select coalesce(json_agg(g.naam order by g.volgnr), '[]') from public.spelers g where g.id = any(a.getuigen)),
          'betrapt', (select json_build_object('op', b.afgerond_op,
                          'eerste', (select e.naam from public.spelers e where e.id = b.eerste_beschuldiger_id),
                          'punten', (select coalesce(json_agg(json_build_object('naam', e.naam, 'rol', d.rol, 'punten', d.punten) order by d.tijdstip), '[]')
                                       from public.deelnames d join public.spelers e on e.id = d.speler_id where d.beschuldiging_id = b.id))
                        from public.beschuldigingen b where b.id = a.beschuldiging_id),
          'afgewezen', (select coalesce(json_agg(json_build_object('id', b.id, 'op', b.aangemaakt, 'door_host', b.door_host, 'toch_raak', b.toch_raak,
                          'punten', (select coalesce(json_agg(json_build_object('naam', e.naam, 'rol', d.rol, 'punten', d.punten) order by d.tijdstip), '[]')
                                       from public.deelnames d join public.spelers e on e.id = d.speler_id where d.beschuldiging_id = b.id))
                          order by b.aangemaakt), '[]')
                        from public.beschuldigingen b where b.beschuldigde_id = x.id and b.status = 'afgewezen' and b.missie_id = a.missie_id)
        ) order by a.voltooid_op), '[]') from public.afgeronde_opdrachten a where a.speler_id = x.id),
      -- afgewezen betrappingen op een opdracht die later met de joker is gewisseld
      'los_afgewezen', (select coalesce(json_agg(json_build_object('id', b.id, 'op', b.aangemaakt, 'toch_raak', b.toch_raak,
                          'punten', (select coalesce(json_agg(json_build_object('naam', e.naam, 'rol', d.rol, 'punten', d.punten) order by d.tijdstip), '[]')
                                       from public.deelnames d join public.spelers e on e.id = d.speler_id where d.beschuldiging_id = b.id))
                          order by b.aangemaakt), '[]')
                        from public.beschuldigingen b where b.beschuldigde_id = x.id and b.status = 'afgewezen'
                         and not exists (select 1 from public.afgeronde_opdrachten a where a.speler_id = x.id and a.missie_id = b.missie_id))
    ) order by x.volgnr), '[]'::json)
    from public.spelers x
    where x.sessie_id = p_sessie and not x.verwijderd
  );
end $$;



create or replace function public.naar_scorebord(p_sessie uuid)
returns void language plpgsql security definer set search_path = public as $$
declare s public.sessies;
begin
  perform geheim.eis_host(p_sessie);
  s := geheim.sessie_lock(p_sessie);
  if s.status <> 'onthulling' then raise exception 'geen_onthulling'; end if;
  update public.spelers x
     set missie_punten = q.p, opdrachten_geflikt = q.g, missie_gehaald = q.g > 0,
         eindscore = x.punten_beschuldiging + x.punten_joker + q.p
    from (select sp.id, coalesce(sum(a.punten), 0)::int as p, count(a.id) filter (where a.uitkomst = 'geflikt')::int as g
            from public.spelers sp left join public.afgeronde_opdrachten a on a.speler_id = sp.id
           where sp.sessie_id = p_sessie group by sp.id) q
   where q.id = x.id;
  update public.sessies set status = 'einde' where id = p_sessie;
end $$;

-- Host bij de onthulling: een "Mooi niet!" was toch raak (of dat terugdraaien).
-- Betrappers krijgen dan de punten van een goede betrapping; de opdracht waarop het ging levert niets op.
-- Host zet een "Mooi niet!" alsnog op raak: lieger -5 en de opdracht telt niet; betrappers rechtgezet (+6 / +2)
create or replace function public.host_toch_raak(p_beschuldiging uuid, p_raak boolean default true)
returns void language plpgsql security definer set search_path = public as $$
declare b public.beschuldigingen; s public.sessies; d record; v_nieuw int; a public.afgeronde_opdrachten;
begin
  select * into b from public.beschuldigingen where id = p_beschuldiging;
  if not found then raise exception 'onbekend'; end if;
  perform geheim.eis_host(b.sessie_id);
  s := geheim.sessie_lock(b.sessie_id);
  if s.status <> 'onthulling' then raise exception 'geen_onthulling'; end if;
  select * into b from public.beschuldigingen where id = p_beschuldiging for update;
  if b.status <> 'afgewezen' or b.toch_raak = p_raak then return; end if;
  for d in select * from public.deelnames where beschuldiging_id = b.id loop
    v_nieuw := geheim.betrap_punten(d.rol, p_raak, d.speler_id, d.sessie_id, b.id);
    update public.spelers set punten_beschuldiging = punten_beschuldiging - d.punten + v_nieuw where id = d.speler_id;
    update public.deelnames set punten = v_nieuw where beschuldiging_id = d.beschuldiging_id and speler_id = d.speler_id;
  end loop;
  update public.beschuldigingen set toch_raak = p_raak where id = b.id;
  select * into a from public.afgeronde_opdrachten
   where speler_id = b.beschuldigde_id and missie_id = b.missie_id order by voltooid_op desc limit 1;
  if a.id is null then
    update public.spelers set punten_beschuldiging = punten_beschuldiging + case when p_raak then -5 else 5 end where id = b.beschuldigde_id;
  elsif p_raak then
    update public.afgeronde_opdrachten set uitkomst = 'gelogen', punten = -5 + case when uitkomst_orig = 'gewisseld' then punten_orig else 0 end where id = a.id;
  elsif not exists (select 1 from public.beschuldigingen o where o.beschuldigde_id = b.beschuldigde_id and o.missie_id = b.missie_id and o.toch_raak) then
    update public.afgeronde_opdrachten
       set uitkomst = uitkomst_orig,
           punten = case when uitkomst_orig = 'kan_niet' and oordeel = 'onterecht' then -3 else punten_orig end
     where id = a.id;
  end if;
  update public.sessies set onthul_versie = onthul_versie + 1 where id = b.sessie_id;
end $$;

-- Host beoordeelt een Kan niet bij de onthulling: onterecht kost 3 punten (W21)
create or replace function public.host_kan_niet(p_opdracht uuid, p_onterecht boolean)
returns void language plpgsql security definer set search_path = public as $$
declare a public.afgeronde_opdrachten; s public.sessies;
begin
  select * into a from public.afgeronde_opdrachten where id = p_opdracht;
  if not found or a.uitkomst_orig <> 'kan_niet' then raise exception 'onbekend'; end if;
  perform geheim.eis_host(a.sessie_id);
  s := geheim.sessie_lock(a.sessie_id);
  if s.status <> 'onthulling' then raise exception 'geen_onthulling'; end if;
  update public.afgeronde_opdrachten
     set oordeel = case when p_onterecht then 'onterecht' else 'terecht' end,
         punten = case when uitkomst = 'gelogen' then punten when p_onterecht then -3 else 0 end
   where id = p_opdracht;
  update public.sessies set onthul_versie = onthul_versie + 1 where id = a.sessie_id;
end $$;

-- W12: nog een ronde met dezelfde spelers. Uitgedeelde opdrachten komen niet terug.
create or replace function public.nieuwe_ronde(p_sessie uuid)
returns void language plpgsql security definer set search_path = public as $$
declare s public.sessies;
begin
  perform geheim.eis_host(p_sessie);
  s := geheim.sessie_lock(p_sessie);
  if s.status not in ('onthulling', 'einde') then raise exception 'spel_loopt_nog'; end if;
  update public.sessies
     set gebruikte_missies = array(select distinct x from (
             select unnest(s.gebruikte_missies) x
             union select t.missie_id from public.toewijzingen t where t.sessie_id = p_sessie
             union select unnest(t.gewisseld) from public.toewijzingen t where t.sessie_id = p_sessie
             union select a.missie_id from public.afgeronde_opdrachten a where a.sessie_id = p_sessie) q),
         status = 'lobby', ronde = ronde + 1, gestart_op = null, beeindigd_op = null,
         onthul_volgorde = '{}', onthul_index = 0, onthul_stap = 'naam', host_melding = null,
         verloopt = now() + interval '3 days'
   where id = p_sessie;
  delete from public.beschuldigingen where sessie_id = p_sessie;
  delete from public.afgeronde_opdrachten where sessie_id = p_sessie;
  delete from public.toewijzingen where sessie_id = p_sessie;
  update public.spelers
     set ontmaskerd = false, ontmaskerd_op = null, punten_beschuldiging = 0, missie_punten = null,
         missie_gehaald = null, eindscore = null, opdrachten_geflikt = 0
   where sessie_id = p_sessie;
end $$;

-- Testomgeving (pincode): controleren en een testavond met zelfgekozen aantal nepspelers maken
create or replace function public.test_pin(p_pin text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'niet_ingelogd'; end if;
  if coalesce(p_pin, '') = (select waarde from geheim.config where sleutel = 'test_pin') then return true; end if;
  perform pg_sleep(1);
  return false;
end $$;

create or replace function public.maak_testsessie(p_pin text, p_host_naam text, p_aantal int default 3,
  p_thema text default 'kerst', p_moeilijkheid text default 'gemengd', p_context text[] default '{}',
  p_punten boolean default true, p_soorten text[] default null)
returns json language plpgsql security definer set search_path = public as $$
declare r json; v_sid uuid; v_host text := left(trim(coalesce(p_host_naam, '')), 20);
begin
  if not public.test_pin(p_pin) then raise exception 'pin_fout'; end if;
  r := public.maak_sessie('Testavond', v_host, p_thema, p_moeilijkheid, p_context, p_punten, p_soorten);
  v_sid := (r->>'sessie_id')::uuid;
  update public.sessies set test = true, test_eigenaar = auth.uid() where id = v_sid;
  insert into public.spelers (sessie_id, user_id, naam, volgnr, geslacht, avatar, gereed)
  select v_sid, gen_random_uuid(), n.naam, 1 + row_number() over (order by n.nr), n.g, (n.nr * 7) % 20, true
    from (select * from (values (1, 'Anna', 'v'), (2, 'Bert', 'm'), (3, 'Cees', 'm'), (4, 'Daan', 'm'), (5, 'Eva', 'v'),
                                (6, 'Fleur', 'v'), (7, 'Gijs', 'm'), (8, 'Hanna', 'v'), (9, 'Joris', 'm'), (10, 'Kim', 'v')) t(nr, naam, g)
           where lower(t.naam) <> lower(v_host) order by nr limit greatest(2, least(9, coalesce(p_aantal, 3)))) n;
  return r;
end $$;

-- Beperkingen (W15): alleen de server kent ze; ze gelden voor je eigen opdrachten en als doelwit
create or replace function public.zet_beperkingen(p_sessie uuid, p_beperkingen text[])
returns void language plpgsql security definer set search_path = public as $$
declare v public.spelers;
begin
  v := geheim.echte_ik(p_sessie);
  insert into public.profielen (speler_id, beperkingen)
  values (v.id, array(select distinct x from unnest(coalesce(p_beperkingen, '{}')) x where x in ('eten', 'drinken', 'reiken', 'bord', 'vlees', 'vis')))
  on conflict (speler_id) do update set beperkingen = excluded.beperkingen;
end $$;

-- Opstartscherm in de lobby: speler heeft zijn instellingen doorlopen
create or replace function public.zet_gereed(p_sessie uuid, p_gereed boolean default true)
returns void language plpgsql security definer set search_path = public as $$
declare v public.spelers;
begin
  v := geheim.mij(p_sessie);
  update public.spelers set gereed = coalesce(p_gereed, true) where id = v.id;
end $$;

-- Profiel: man/vrouw en avatar. In testmodus krijgen de nepspelers er ook een.
create or replace function public.zet_profiel(p_sessie uuid, p_geslacht text, p_avatar int)
returns void language plpgsql security definer set search_path = public as $$
declare v public.spelers; s public.sessies;
begin
  v := geheim.echte_ik(p_sessie);
  if p_geslacht not in ('m', 'v') or p_avatar is null or p_avatar not between 0 and 19 then raise exception 'ongeldig_profiel'; end if;
  update public.spelers set geslacht = p_geslacht, avatar = p_avatar where id = v.id;
  select * into s from public.sessies where id = p_sessie;
  if s.test and s.test_eigenaar = auth.uid() then
    update public.spelers
       set geslacht = case naam when 'Anna' then 'v' else 'm' end, avatar = (volgnr * 7) % 20
     where sessie_id = p_sessie and id <> v.id and geslacht is null;
  end if;
end $$;

-- W4: pushabonnement van dit toestel koppelen aan je speler
create or replace function public.push_aanmelden(p_sessie uuid, p_endpoint text, p_p256dh text, p_auth text)
returns void language plpgsql security definer set search_path = public as $$
declare v public.spelers;
begin
  v := geheim.echte_ik(p_sessie);
  if coalesce(p_endpoint, '') !~ '^https://' or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    raise exception 'ongeldig_abonnement';
  end if;
  insert into public.push_abonnementen (endpoint, speler_id, sessie_id, p256dh, auth)
  values (p_endpoint, v.id, p_sessie, p_p256dh, p_auth)
  on conflict (endpoint) do update set speler_id = excluded.speler_id, sessie_id = excluded.sessie_id,
                                       p256dh = excluded.p256dh, auth = excluded.auth, aangemaakt = now();
end $$;

-- W5: de betrapte krijgt elke 15 seconden een trilmelding tot hij kiest (via pg_cron)
create or replace function geheim.wacht_klaar(p_speler uuid) returns void
language plpgsql security definer set search_path = public as $$
declare sp public.spelers; t public.toewijzingen;
begin
  select * into sp from public.spelers where id = p_speler for update;
  if sp.opdracht_status <> 'wacht' then return; end if;
  select * into t from public.toewijzingen where speler_id = p_speler;
  if t.wacht_tot > now() or (select status from public.sessies where id = sp.sessie_id) <> 'spel' then return; end if;
  if geheim.laatste10(sp.sessie_id) then
    update public.spelers set opdracht_status = 'klaar' where id = p_speler; return;
  end if;
  begin
    perform geheim.laat_kiezen(p_speler);
  exception when others then
    update public.spelers set opdracht_status = 'klaar' where id = p_speler; return;
  end;
  if (select opdracht_status from public.spelers where id = p_speler) <> 'actief' then return; end if;
  perform geheim.push(sp.sessie_id, array[p_speler], jsonb_build_object(
    'titel', 'Je krijgt een nieuwe opdracht', 'tekst', case when exists (select 1 from geheim.kiezers where speler_id = p_speler)
       then 'Je bent weer in het spel. Open de app en kies je nieuwe opdracht.'
       else 'Je bent weer in het spel. Open de app en houd je dossier vast om hem te lezen.' end,
    'tag', 'nieuw-' || p_speler, 'soort', 'nieuw'));
end $$;

create or replace function geheim.herinner() returns void
language plpgsql security definer set search_path = public as $$
declare b record;
begin
  for b in select bb.*, (select naam from public.spelers e where e.id = bb.eerste_beschuldiger_id) as door
             from public.beschuldigingen bb
            where bb.status = 'open'
              and bb.aangemaakt < now() - interval '14 seconds'
              and (bb.herinnerd_op is null or bb.herinnerd_op < now() - interval '14 seconds') loop
    update public.beschuldigingen set herinnerd_op = now() where id = b.id;
    perform geheim.push(b.sessie_id, array[b.beschuldigde_id], jsonb_build_object(
      'titel', 'Je bent betrapt!', 'tekst', 'Iedereen wacht op je. Tik om te reageren.',
      'tag', 'betrapt-' || b.id, 'soort', 'herinnering'));
  end loop;
  -- W17: nieuwe opdracht na de minuut wachten
  for b in select x.id from public.spelers x join public.toewijzingen t on t.speler_id = x.id join public.sessies ss on ss.id = x.sessie_id
            where x.opdracht_status = 'wacht' and t.wacht_tot <= now() and ss.status = 'spel' loop
    perform geheim.wacht_klaar(b.id);
  end loop;
  -- Niet gekozen vóór de laatste 10 minuten
  for b in select distinct x.sessie_id from geheim.kiezers k join public.spelers x on x.id = k.speler_id where geheim.laatste10(x.sessie_id) loop
    perform geheim.kiezen_voorbij(b.sessie_id);
  end loop;
  -- W22: uitlegfase afronden als de laatste speler vertrokken is
  for b in select id from public.sessies where status = 'spel' and gestart_op is null loop
    perform geheim.probeer_start(b.id);
  end loop;
  -- W8: na 45 minuten is het spel uit, ook als niemand de app open heeft
  for b in select id from public.sessies where status = 'spel' and gestart_op < now() - interval '45 minutes' loop
    perform geheim.sessie_lock(b.id);
    perform geheim.beeindig(b.id);
  end loop;
end $$;

do $$ begin
  if to_regnamespace('cron') is not null then
    perform cron.unschedule(jobid) from cron.job where jobname = 'betrapt-herinnering';
    perform cron.schedule('betrapt-herinnering', '15 seconds', 'select geheim.herinner()');
  end if;
end $$;


-- ---------------------------------------------------------------------
-- Beheer: missies importeren zonder ze te zien
-- ---------------------------------------------------------------------
create or replace function geheim.eis_token(p_token text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_token is null or p_token <> (select waarde from geheim.config where sleutel = 'beheer_token') then
    perform pg_sleep(1);
    raise exception 'token_fout';
  end if;
end $$;

create or replace function public.beheer_overzicht(p_token text)
returns json language plpgsql security definer set search_path = public as $$
begin
  perform geheim.eis_token(p_token);
  return json_build_object(
    'totaal', (select count(*) from geheim.missies),
    'woorden', (select count(*) from geheim.woorden),
    'per_thema', (select coalesce(json_object_agg(thema, n), '{}') from (select thema, count(*) n from geheim.missies group by 1) q),
    'per_categorie', (select coalesce(json_object_agg(categorie, n), '{}') from (select categorie, count(*) n from geheim.missies group by 1) q),
    'per_moeilijkheid', (select coalesce(json_object_agg(moeilijkheid, n), '{}') from (select moeilijkheid, count(*) n from geheim.missies group by 1) q),
    'per_leeftijd', (select coalesce(json_object_agg(leeftijd, n), '{}') from (select leeftijd, count(*) n from geheim.missies group by 1) q),
    'met_doelwit', (select count(*) from geheim.missies where doelwit),
    'met_woord', (select count(*) from geheim.missies where heeft_woord),
    'families', (select count(distinct familie) from geheim.missies)
  );
end $$;

-- p_missies: json-array met missies volgens de velden uit het framework.
-- p_woorden: optioneel; json-array met woorden, of object per thema: {"algemeen": [...], "kerst": [...]}.
create or replace function public.beheer_import(p_token text, p_missies jsonb, p_woorden jsonb default null,
                                                p_vervangen boolean default false)
returns json language plpgsql security definer set search_path = public as $$
declare e jsonb; i int := 0; v_ok int := 0; v_fouten jsonb := '[]'; v_id text; v_tekst text;
        v_moeil int; v_vereist text[]; v_doelwit boolean; v_leeftijd text; v_m text; v_bep text[]; v_eet text[]; v_durf text;
begin
  perform geheim.eis_token(p_token);
  if jsonb_typeof(p_missies) <> 'array' then raise exception 'geen_lijst'; end if;
  if p_vervangen then delete from geheim.missies where true; end if;

  for e in select * from jsonb_array_elements(p_missies) loop
    i := i + 1;
    begin
      v_tekst := nullif(trim(e->>'tekst'), '');
      if v_tekst is null then raise exception 'tekst ontbreekt'; end if;
      v_id := coalesce(nullif(trim(e->>'id'), ''), 'imp-' || i);

      v_m := lower(coalesce(e->>'moeilijkheid', '2'));
      v_moeil := case when v_m ~ '^[0-9]+$' then least(3, greatest(1, v_m::int))
                      when v_m like 'mak%' then 1 when v_m like 'moei%' then 3 else 2 end;

      v_vereist := case jsonb_typeof(e->'vereist')
                     when 'array' then array(select lower(trim(x)) from jsonb_array_elements_text(e->'vereist') x where trim(x) <> '')
                     when 'string' then array(select lower(trim(x)) from regexp_split_to_table(e->>'vereist', '[,;/ ]+') x where trim(x) <> '' and lower(trim(x)) not in ('geen','nee','-'))
                     else '{}' end;
      -- synoniemen naar de context-waarden van de app
      v_vereist := array(select distinct case
                     when x like 'eet%' or x like 'eten%' then 'eten'
                     when x like 'drin%' then 'drinken'
                     when x like 'gast%' or x like 'host%' then 'gastheer'
                     when x like 'kind%' or x like 'kid%' then 'kinderen'
                     when x like 'versier%' or x like 'decor%' then 'versiering'
                     else x end from unnest(v_vereist) x);

      v_doelwit := case jsonb_typeof(e->'doelwit')
                     when 'boolean' then (e->>'doelwit')::boolean
                     when 'string' then lower(e->>'doelwit') in ('ja','true','yes','1','j')
                     else false end
                   or position('{doelwit}' in v_tekst) > 0;

      v_bep := case jsonb_typeof(e->'beperking')
                 when 'array' then array(select lower(trim(x)) from jsonb_array_elements_text(e->'beperking') x where trim(x) <> '')
                 when 'string' then array(select lower(trim(x)) from regexp_split_to_table(e->>'beperking', '[,;/ ]+') x where trim(x) <> '')
                 else '{}' end;
      v_eet := case jsonb_typeof(e->'eetstijl')
                 when 'array' then array(select lower(trim(x)) from jsonb_array_elements_text(e->'eetstijl') x where trim(x) <> '')
                 when 'string' then array(select lower(trim(x)) from regexp_split_to_table(e->>'eetstijl', '[,;/ ]+') x where trim(x) <> '')
                 else '{}' end;
      v_leeftijd := lower(coalesce(nullif(trim(e->>'leeftijd'), ''), 'iedereen'));
      v_leeftijd := case when v_leeftijd like '%18%' then '18+' when v_leeftijd like 'kid%' or v_leeftijd like 'kind%' then 'kids' else 'iedereen' end;

      v_durf := lower(trim(coalesce(e->>'durf', '')));
      if v_durf not in ('rustig', 'gewoon', 'gedurfd') then v_durf := 'gewoon'; end if;

      insert into geheim.missies (id, tekst_enc, uitleg_enc, categorie, soort, familie, moeilijkheid, thema,
                                  doelwit, heeft_woord, vereist, leeftijd, getal_min, getal_max, beperking, eetstijl, durf)
      values (v_id, geheim.versleutel(v_tekst), geheim.versleutel(nullif(trim(e->>'uitleg'), '')),
              lower(coalesce(nullif(trim(e->>'categorie'), ''), 'overig')),
              case when lower(trim(e->>'soort')) in ('praten', 'sturen', 'doen') then lower(trim(e->>'soort'))
                   else geheim.soort_van(lower(trim(e->>'categorie'))) end,
              nullif(lower(trim(e->>'familie')), ''),
              v_moeil,
              lower(coalesce(nullif(trim(e->>'thema'), ''), 'algemeen')),
              v_doelwit,
              position('{woord}' in v_tekst) > 0,
              v_vereist, v_leeftijd,
              coalesce((e->>'getal_min')::int, 2), coalesce((e->>'getal_max')::int, 5), v_bep, v_eet, v_durf)
      on conflict (id) do update set
        tekst_enc = excluded.tekst_enc, uitleg_enc = excluded.uitleg_enc, categorie = excluded.categorie, soort = excluded.soort,
        familie = excluded.familie, moeilijkheid = excluded.moeilijkheid, thema = excluded.thema,
        doelwit = excluded.doelwit, heeft_woord = excluded.heeft_woord, vereist = excluded.vereist,
        leeftijd = excluded.leeftijd, getal_min = excluded.getal_min, getal_max = excluded.getal_max, beperking = excluded.beperking, eetstijl = excluded.eetstijl, durf = excluded.durf,
        geimporteerd = now();
      v_ok := v_ok + 1;
    exception when others then
      v_fouten := v_fouten || jsonb_build_object('nummer', i, 'id', e->>'id', 'reden', sqlerrm);
    end;
  end loop;

  if p_woorden is not null and jsonb_typeof(p_woorden) = 'array' and jsonb_array_length(p_woorden) > 0 then
    delete from geheim.woorden where true;
    insert into geheim.woorden (woord_enc, thema)
      select geheim.versleutel(trim(x)), 'algemeen' from jsonb_array_elements_text(p_woorden) x where trim(x) <> '';
  elsif p_woorden is not null and jsonb_typeof(p_woorden) = 'object' then
    delete from geheim.woorden where true;
    insert into geheim.woorden (woord_enc, thema)
      select geheim.versleutel(trim(w)), lower(kv.key)
        from jsonb_each(p_woorden) kv, jsonb_array_elements_text(case when jsonb_typeof(kv.value) = 'array' then kv.value else '[]' end) w
       where trim(w) <> '';
  end if;

  return json_build_object('geimporteerd', v_ok, 'fouten', v_fouten, 'overzicht', public.beheer_overzicht(p_token));
end $$;

-- ---------------------------------------------------------------------
-- Rechten op functies
-- ---------------------------------------------------------------------
revoke execute on all functions in schema geheim from public, anon, authenticated;

do $$
declare f text;
begin
  foreach f in array array[
    'maak_sessie(text,text,text,text,text[],boolean,text[])', 'join_sessie(text,text,text)',
    'overname_check(uuid)', 'host_overname(uuid,boolean)', 'start_spel(uuid)', 'mijn_missie(uuid)',
    'gebruik_joker(uuid)', 'wissel_opdracht(uuid,text)', 'kies_durf(uuid,text)', 'markeer_voltooid(uuid,uuid[],boolean)', 'nieuwe_opdracht(uuid)', 'nieuwe_ronde(uuid)', 'host_toch_raak(uuid,boolean)', 'push_aanmelden(uuid,text,text,text)', 'zet_profiel(uuid,text,integer)', 'kan_niet(uuid,text)', 'host_kan_niet(uuid,boolean)', 'zet_beperkingen(uuid,text[])', 'onthul_naar(uuid,integer)', 'zet_gereed(uuid,boolean)', 'uitleg_gereed(uuid)', 'host_start_nu(uuid)', 'zet_eetstijl(uuid,text)', 'test_pin(text)', 'maak_testsessie(text,text,integer,text,text,text[],boolean,text[])', 'beschuldig(uuid,uuid)', 'meedoen(uuid)',
    'reageer(uuid,boolean)', 'host_sluit_beschuldiging(uuid)', 'host_verwijder(uuid)', 'host_extra_joker(uuid)',
    'host_melding_weg(uuid)', 'ping(uuid)', 'beeindig_spel(uuid)', 'onthul_stap(uuid,boolean)',
    'onthulling_data(uuid)', 'naar_scorebord(uuid)', 'is_lid(uuid)',
    'test_wissel(uuid,uuid)', 'annuleer_sessie(uuid)', 'verlaat_sessie(uuid)', 'beheer_overzicht(text)', 'beheer_import(text,jsonb,jsonb,boolean)'
  ] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- Vaste search_path voor de laatste hulpfuncties
alter function geheim.nieuwe_code() set search_path = public;
alter function geheim.sleutel() set search_path = public;
alter function geheim.versleutel(text) set search_path = public;
alter function geheim.ontsleutel(bytea) set search_path = public;

-- Je beheercode voor de importpagina (bewaar hem, deel hem niet):
select waarde as beheercode from geheim.config where sleutel = 'beheer_token';

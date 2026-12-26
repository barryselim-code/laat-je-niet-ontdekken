# Betrapt!

Installeerbare web-app (PWA) voor aan tafel. Iedereen krijgt een geheime opdracht: voer hem ongemerkt uit en word niet betrapt. De app draait op GitHub Pages, Supabase is de backend (database, realtime, anonieme login en pushmeldingen).

**Let op voor meespelers:** `missies.json` staat leesbaar in deze repository. Open dat bestand niet als je zelf meespeelt.

## Woorden in het spel

In de app staan andere woorden dan in de code en de database.

| In de code | In de app |
| --- | --- |
| missie | opdracht |
| beschuldigen, beschuldiging | Betrapt! |
| meedoen | Ik zag het ook! |
| toegeven | Je hebt me! |
| afwijzen | Mooi niet! |
| voltooid | Geflikt! |
| joker | Andere opdracht |

## Zo werkt een avond

1. De host maakt een avond aan; de rest schuift aan met een code van vier letters of de QR-code.
2. Iedereen kiest man of vrouw en een avatar, een zoemer, meldingen en wat er in het profiel hoort (niet mee-eten, geen drankje, geen vlees, geen vis, niet reiken, niemand aan mijn bord).
3. Na de uitleg drukt iedereen op *Gereed*. Dan beginnen de 45 minuten.
4. Na *Geflikt!* volgt direct een nieuwe opdracht, na een betrapping na één minuut. In de laatste 10 minuten komen er geen nieuwe opdrachten meer.
5. Bij *Betrapt!* ligt het spel bij iedereen stil tot de verdachte kiest: *Je hebt me!* of *Mooi niet!*
6. Daarna loopt de host op de telefoon alle dossiers langs, en volgt de eindstand.

De server dwingt alle regels en punten af (`supabase/schema.sql`). De app kan de opdracht van een ander niet lezen en geen punten toekennen. Een spel start met minstens 3 spelers; het maximum is 20.

## Testomgeving

Menu › *Testomgeving*, met een pincode. Je speelt dan met nepspelers en nepopdrachten, en wisselt bovenin van speler.

De pincode staat niet in deze repository. Bekijken of wijzigen kan in de SQL Editor van Supabase:

```sql
select waarde from geheim.config where sleutel = 'test_pin';
update geheim.config set waarde = '....' where sleutel = 'test_pin';
```

## Wijzigingen live zetten

**App.** Verhoog `VERSIE` in `sw.js` én `APPVERSIE` in `app.js`, en zet de wijziging op `main`. Geopende apps verversen zichzelf op een rustig moment.

**Database.** Pas `supabase/schema.sql` of `supabase/import_van_github.sql` aan en voer de gewijzigde functies uit op Supabase. Doe dat vóórdat de app die ze nodig heeft op `main` komt. Beide bestanden mogen opnieuw worden uitgevoerd.

**Missies.** Zet een nieuwe `missies.json` met een hogere `versie` op `main`. De GitHub Action *Missies importeren* laadt hem in de database en toont alleen aantallen. Onder in het menu van de app staat welke app- en missieversie je hebt. Met de hand importeren kan met `beheer.html` en de beheercode.

## Testen

Nodig: een lokale Postgres (16 of nieuwer, met pgcrypto), Python 3, Node en Playwright. De tests raken de live database nooit.

```bash
export PGHOST=localhost PGUSER=postgres
./tests/database.sh                          # lege testdatabase met het echte schema
(cd tests && python3 -m unittest test_database)   # spelregels en missie-import
node tests/avond.js                          # hele avond met vier telefoons in een browser
```

Elke missie heeft een niveau in `durf` (`rustig`, `gewoon` of `gedurfd`; zonder label telt hij als `gewoon`). De speler kiest het niveau vóór elke nieuwe opdracht. Zolang geen enkele missie een ander niveau dan `gewoon` heeft, slaat de app die keuze over.

De tests gebruiken nepopdrachten en tonen nooit teksten uit `missies.json`. Wat ze niet dekken: echte telefoons, iPhone en meldingen op een vergrendeld scherm.

## Opnieuw installeren

1. Maak een project op [supabase.com](https://supabase.com). Zet bij Authentication *Allow anonymous sign-ins* aan en verhoog de limiet voor anonieme aanmeldingen naar 100 per uur, want aan tafel zit iedereen op dezelfde wifi.
2. Voer in de SQL Editor eerst `supabase/schema.sql` uit en dan `supabase/import_van_github.sql`. Bewaar de beheercode uit de laatste uitkomst.
3. Zet de Edge Function `push` erbij voor meldingen.
4. Vul in `config.js` de Project URL en de anon key in. Die sleutel mag openbaar zijn. In `.github/workflows/missies.yml` staat de Project URL ook.
5. Zet GitHub Pages aan op `main`, map `/ (root)`.

Op de telefoon: Android via het menu van Chrome › *App installeren*, iPhone via Safari › Deel › *Zet op beginscherm*.

Een gratis Supabase-project pauzeert na een week zonder gebruik. Controleer het een paar dagen voor een speelavond.

## Bestanden

| Bestand | Wat |
| --- | --- |
| `index.html`, `app.js`, `app.css` | De app, zonder build-stap |
| `config.js` | Supabase-URL en anon key |
| `sw.js`, `manifest.webmanifest`, `icons/` | Installeren, verversen en meldingen |
| `missies.json` | De opdrachten |
| `beheer.html` | Missies met de hand importeren |
| `supabase/` | Tabellen, beveiliging en alle spelregels als databasefuncties |
| `tests/` | Tests van database en app |
| `lib/qrcode.js` | QR-code maken (MIT-licentie, Kazuhiko Arase) |

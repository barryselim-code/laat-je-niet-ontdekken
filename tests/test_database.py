"""Tests van de spelregels in de database (supabase/*.sql) op een lokale Postgres.

Eerst ./database.sh, daarna: python3 -m unittest -v test_database   (in de map tests)
Toont nooit teksten uit missies.json; bij het echte bestand worden alleen aantallen vergeleken.
"""
import base64, json, os, pathlib, re, subprocess, time, unittest, uuid

DB = os.environ.get("BETRAPT_TESTDB", "betrapt_test")
REPO = pathlib.Path(__file__).resolve().parent.parent
PSQL = ["psql", "-d", DB, "-AtqX", "-v", "ON_ERROR_STOP=1"]


class SqlFout(Exception):
    pass


def psql(sql):
    r = subprocess.run(PSQL, input=sql, capture_output=True, text=True)
    if r.returncode:
        raise SqlFout(r.stderr.strip()[:500])
    return r.stdout.strip()


def lit(v):
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, (list, tuple)):
        return "array[" + ",".join(lit(x) for x in v) + "]::text[]"
    return "'" + str(v).replace("'", "''") + "'"


def als(rol, sql, uid=None):
    """Voer sql uit zoals de app: met de rol, de tijdslimiet van die rol en een ingelogde gebruiker."""
    limiet = {"anon": "3s", "authenticated": "8s"}[rol]
    claims = json.dumps({"sub": uid}) if uid else ""
    return psql(f"set role {rol}; set statement_timeout = '{limiet}';\n"
                f"select set_config('request.jwt.claims', {lit(claims)}, false) \\g /dev/null\n{sql};\n")


def rpc(uid, functie, **args):
    uit = als("authenticated", f"select public.{functie}({', '.join(f'{k} => {lit(v)}' for k, v in args.items())})::text", uid)
    try:
        return json.loads(uit) if uit else None
    except json.JSONDecodeError:
        return uit


def omhulsel(inhoud, sleutel="sleutel-é-123", versie=1):
    """Zelfde vorm als missies.json: xor met een sleutel, dan base64."""
    k, b = sleutel.encode(), json.dumps(inhoud, ensure_ascii=False).encode()
    return json.dumps({"versie": versie, "codering": "xor+base64", "sleutel": sleutel,
                       "data": base64.b64encode(bytes(x ^ k[i % len(k)] for i, x in enumerate(b))).decode()})


def nepmissies(n, **extra):
    soorten = [("gesprek", "praten"), ("beïnvloeden", "sturen"), ("tafel", "doen")]
    return [{"id": f"nep-{i:04d}", "tekst": f"NEPMISSIE {i} ", "uitleg": f"uitleg {i}", "categorie": soorten[i % 3][0],
             "familie": f"fam-{i}", "moeilijkheid": 1 + i % 3, "thema": "algemeen", **extra} for i in range(1, n + 1)]


def zet_web(inhoud, status=200):
    psql(f"truncate nep.web; insert into nep.web values ({status}, {lit(inhoud)})")


def laad(missies, woorden=None):
    psql(f"select public.beheer_import((select waarde from geheim.config where sleutel = 'beheer_token'), "
         f"{lit(json.dumps(missies))}::jsonb, {lit(json.dumps(woorden)) if woorden else 'null'}::jsonb, true) \\g /dev/null")


class Tafel:
    """Een avond met echte spelers; t.Anna is haar speler-id, t.uid['Anna'] haar login."""

    def __init__(self, *namen, start=True, context=("eten", "drinken"), eetstijl=None, **opties):
        namen = namen or ("Host", "Anna", "Bert", "Cees")
        self.uid = {n: str(uuid.uuid4()) for n in namen}
        r = rpc(self.uid[namen[0]], "maak_sessie", p_naam="Proef", p_host_naam=namen[0], p_context=list(context), **opties)
        self.sid, self.code, self.id = r["sessie_id"], r["code"], {namen[0]: r["speler_id"]}
        for n in namen[1:]:
            self.id[n] = rpc(self.uid[n], "join_sessie", p_code=self.code, p_naam=n)["speler_id"]
        if eetstijl:
            self(namen[0], "zet_eetstijl", p_eetstijl=eetstijl)
        if start:
            self.start()

    def start(self):
        for n in self.id:
            self(n, "zet_gereed")
        self("Host", "start_spel")
        for n in self.id:
            self(n, "uitleg_gereed")

    def __call__(self, wie, functie, **args):
        return rpc(self.uid[wie], functie, p_sessie=self.sid, **args)

    def missie(self, wie):
        return self(wie, "mijn_missie")

    def totaal(self, wie):
        return self.missie(wie)["totaal"]

    def betrap(self, wie, wien, mee=(), eerlijk=None):
        b = self(wie, "beschuldig", p_beschuldigde=self.id[wien])["beschuldiging_id"]
        for m in mee:
            rpc(self.uid[m], "meedoen", p_beschuldiging=b)
        if eerlijk is not None:
            rpc(self.uid[wien], "reageer", p_beschuldiging=b, p_toegeven=eerlijk)
            self.rust()
        return b

    def rust(self):
        """De 5 seconden na een uitslag overslaan."""
        psql(f"update beschuldigingen set afgerond_op = afgerond_op - interval '6 seconds', aangemaakt = aangemaakt - interval '6 seconds'"
             f" where sessie_id = '{self.sid}' and status <> 'open'")

    def klok(self, minuten):
        """Doe alsof het spel zoveel minuten bezig is."""
        psql(f"update sessies set gestart_op = now() - interval '{minuten} minutes' where id = '{self.sid}'")

    def ontvangen(self, wie, seconden):
        psql(f"update toewijzingen set toegewezen_op = now() - interval '{seconden} seconds' where speler_id = '{self.id[wie]}'")

    def veld(self, sql):
        return psql(f"select {sql}")

    def onthulling(self, wie="Host"):
        return {x["naam"]: x for x in self(wie, "onthulling_data")}


class Basis(unittest.TestCase):
    def fout(self, code, functie, *a, **k):
        with self.assertRaises(SqlFout) as f:
            functie(*a, **k)
        self.assertIn(code, str(f.exception))

    @classmethod
    def setUpClass(cls):
        laad(nepmissies(90), {"algemeen": ["lepel"]})


class Import(Basis):
    def ververs(self):
        return json.loads(als("anon", "select public.ververs_missies()"))

    def test_omhulsel_wordt_foutloos_uitgepakt(self):
        m = nepmissies(300)
        m[0]["tekst"] = "Zeg “één” tegen {doelwit} – 😀 ünïcode"
        zet_web(omhulsel({"missies": m, "woordenlijsten": {"kerst": ["ster", "stal"], "algemeen": ["mes"]}}, versie=77))
        r = self.ververs()
        self.assertEqual((r["geimporteerd"], r["overgeslagen"]), (300, 0))
        teksten = json.loads(psql("select json_object_agg(id, geheim.ontsleutel(tekst_enc)) from geheim.missies"))
        self.assertEqual(teksten, {x["id"]: x["tekst"].strip() for x in m})
        self.assertEqual(psql("select count(*) from geheim.woorden"), "3")
        self.assertEqual(rpc(str(uuid.uuid4()), "missies_versie"), 77)

    def test_blokgrenzen(self):
        for n in (1, 1023, 1024, 1025, 2048, 5000):
            tekst, k = "x" * n, b"abc"
            data = base64.b64encode(bytes(c ^ k[i % 3] for i, c in enumerate(tekst.encode()))).decode()
            self.assertEqual(psql(f"select geheim.ontxor('{data}', 'abc')"), tekst, n)
        self.assertEqual(psql("select geheim.ontxor('', 'abc')"), "")

    def test_echte_bestand_ruim_binnen_de_tijdslimiet(self):
        bron = (REPO / "missies.json").read_text()
        zet_web(bron)
        t = time.time()
        r = self.ververs()
        duur = time.time() - t
        self.assertEqual((r["geimporteerd"], r["overgeslagen"]), (json.loads(bron)["aantal"], 0))
        self.assertLess(duur, 1.5)

    def test_ook_twee_keer_zo_groot_past(self):
        # 1200 missies van samen ruim 400 KB; de limiet voor anon is 3 s
        m = nepmissies(1200, uitleg="u" * 150)
        zet_web(omhulsel({"missies": m}))
        t = time.time()
        self.assertEqual(self.ververs()["geimporteerd"], 1200)
        self.assertLess(time.time() - t, 2)

    def test_mislukte_download_of_kapot_bestand_laat_oude_missies_staan(self):
        laad(nepmissies(5))
        for inhoud, status in (("stuk", 500), ("{kapot", 200), ('{"iets": 1}', 200)):
            zet_web(inhoud, status)
            with self.assertRaises(SqlFout):
                self.ververs()
            self.assertEqual(psql("select count(*) from geheim.missies"), "5")

    def test_beheercode_en_foute_missie(self):
        self.fout("token_fout", rpc, str(uuid.uuid4()), "beheer_overzicht", p_token="fout")
        zet_web(json.dumps({"missies": nepmissies(3) + [{"id": "zonder-tekst"}]}))
        r = self.ververs()
        self.assertEqual((r["geimporteerd"], r["overgeslagen"], r["redenen"]), (3, 1, ["tekst ontbreekt"]))

    @classmethod
    def tearDownClass(cls):
        laad(nepmissies(90), {"algemeen": ["lepel"]})


class Geheimhouding(Basis):
    def test_missies_zijn_versleuteld(self):
        self.assertEqual(psql("select count(*) from geheim.missies where position('NEPMISSIE'::bytea in tekst_enc) > 0"), "0")

    def test_app_kan_geheime_tabellen_niet_lezen(self):
        t = Tafel()
        for tabel in ("geheim.missies", "geheim.config", "public.toewijzingen", "public.afgeronde_opdrachten",
                      "public.profielen", "public.push_abonnementen", "public.aanwezig"):
            for rol in ("anon", "authenticated"):
                with self.subTest(tabel=tabel, rol=rol):
                    self.fout("permission denied", als, rol, f"select * from {tabel}", t.uid["Anna"])

    def test_alleen_leden_zien_de_tafel(self):
        t = Tafel()
        self.assertEqual(als("authenticated", f"select count(*) from public.spelers where sessie_id = '{t.sid}'", t.uid["Anna"]), "4")
        self.assertEqual(als("authenticated", "select count(*) from public.spelers", str(uuid.uuid4())), "0")
        self.fout("permission denied", als, "authenticated", "update public.spelers set punten_beschuldiging = 99", t.uid["Anna"])
        self.fout("nog_geheim", t, "Anna", "onthulling_data")

    def test_anon_mag_alleen_verversen(self):
        open_ = psql("select string_agg(p.proname, ',' order by p.proname) from pg_proc p where p.pronamespace = 'public'::regnamespace"
                     " and has_function_privilege('anon', p.oid, 'execute')")
        self.assertEqual(open_, "ververs_missies")
        self.assertEqual(psql("select count(*) from pg_proc p where p.pronamespace = 'geheim'::regnamespace and"
                              " (has_schema_privilege('anon', 'geheim', 'usage') or has_schema_privilege('authenticated', 'geheim', 'usage'))"), "0")

    def test_geen_pincode_in_de_repo(self):
        for pad in REPO.rglob("*"):
            if pad.suffix in (".sql", ".js", ".html", ".md") and ".git" not in pad.parts:
                self.assertNotRegex(pad.read_text(errors="ignore"), r"'test_pin',\s*'\d+'", pad.name)


class Testomgeving(Basis):
    def test_pincode_is_willekeurig_en_vereist(self):
        pin = psql("select waarde from geheim.config where sleutel = 'test_pin'")
        self.assertRegex(pin, r"^\d{4}$")
        u = str(uuid.uuid4())
        fout = "0000" if pin != "0000" else "1111"
        self.assertEqual(rpc(u, "test_pin", p_pin=fout), False)
        self.fout("pin_fout", rpc, u, "maak_testsessie", p_pin=fout, p_host_naam="Ik")
        r = rpc(u, "maak_testsessie", p_pin=pin, p_host_naam="Ik", p_aantal=5)
        self.assertEqual(psql(f"select count(*) from spelers where sessie_id = '{r['sessie_id']}'"), "6")
        rpc(u, "zet_gereed", p_sessie=r["sessie_id"])
        rpc(u, "start_spel", p_sessie=r["sessie_id"])
        rpc(u, "uitleg_gereed", p_sessie=r["sessie_id"])
        self.assertTrue(rpc(u, "mijn_missie", p_sessie=r["sessie_id"])["tekst"].startswith("Testopdracht"))
        self.assertEqual(psql(f"select count(*) from toewijzingen where sessie_id = '{r['sessie_id']}' and missie_id not like 'test-%'"), "0")


    def test_avondnaam_geeft_geen_testavond(self):
        r = rpc(str(uuid.uuid4()), "maak_sessie", p_naam="barry-test-spel", p_host_naam="Ik")
        self.assertEqual(psql(f"select test, (select count(*) from spelers where sessie_id = s.id) from sessies s where id = '{r['sessie_id']}'"), "f|1")


class Lobby(Basis):
    def test_namen_en_maximum(self):
        t = Tafel(start=False)
        nieuw = str(uuid.uuid4())
        self.assertEqual(rpc(nieuw, "join_sessie", p_code=t.code.lower(), p_naam="anna")["status"], "naam_bestaat")
        self.assertEqual(rpc(nieuw, "join_sessie", p_code=t.code, p_naam="anna", p_keuze="nieuw")["naam"], "anna 2")
        for i in range(15):
            rpc(str(uuid.uuid4()), "join_sessie", p_code=t.code, p_naam=f"P{i}")
        self.fout("sessie_vol", rpc, str(uuid.uuid4()), "join_sessie", p_code=t.code, p_naam="Teveel")
        self.fout("code_onbekend", rpc, str(uuid.uuid4()), "join_sessie", p_code="IIII", p_naam="X")

    def test_start_pas_als_iedereen_gereed_is(self):
        t = Tafel(start=False)
        self.fout("niet_host", t, "Anna", "start_spel")
        self.fout("niet_iedereen_gereed", t, "Host", "start_spel")
        for n in t.id:
            t(n, "zet_gereed")
        t("Host", "start_spel")
        for n in ("Host", "Anna", "Bert"):
            t(n, "uitleg_gereed")
        self.assertFalse(t.missie("Host")["heeft_missie"])
        self.fout("spel_loopt_niet", t, "Host", "beschuldig", p_beschuldigde=t.id["Anna"])
        t("Cees", "uitleg_gereed")
        self.assertEqual(t.veld(f"gestart_op is not null from sessies where id = '{t.sid}'"), "t")
        self.assertTrue(all(t.missie(n)["heeft_missie"] for n in t.id))

    def test_host_kan_doorstarten_en_te_weinig_spelers(self):
        t = Tafel(start=False)
        for n in t.id:
            t(n, "zet_gereed")
        t("Host", "start_spel")
        t("Host", "host_start_nu")
        self.assertTrue(t.missie("Cees")["heeft_missie"])
        self.fout("te_weinig_spelers", Tafel, "Host", "Anna")

    def test_overname_en_hostwissel(self):
        t = Tafel()
        nieuw = str(uuid.uuid4())
        ov = rpc(nieuw, "join_sessie", p_code=t.code, p_naam="Bert", p_keuze="overname")["overname_id"]
        self.fout("niet_host", rpc, t.uid["Anna"], "host_overname", p_overname=ov, p_akkoord=True)
        rpc(t.uid["Host"], "host_overname", p_overname=ov, p_akkoord=True)
        self.assertTrue(rpc(nieuw, "mijn_missie", p_sessie=t.sid)["heeft_missie"])
        self.fout("geen_speler", t, "Bert", "mijn_missie")
        t("Anna", "ping")
        psql(f"update aanwezig set laatst_gezien = now() - interval '2 minutes' where speler_id = '{t.id['Host']}'")
        t("Cees", "ping")
        self.assertEqual(t.veld(f"host_id from sessies where id = '{t.sid}'"), t.id["Anna"])


class Opdrachten(Basis):
    def test_uniek_en_ingevuld(self):
        laad(nepmissies(40, tekst="{doelwit} en {woord} en {getal}"), {"algemeen": ["lepel"]})
        self.addCleanup(laad, nepmissies(90))
        t = Tafel()
        self.assertEqual(t.veld(f"count(distinct missie_id) from toewijzingen where sessie_id = '{t.sid}'"), "4")
        for n in t.id:
            m = t.missie(n)
            self.assertNotIn("{", m["tekst"])
            self.assertIn("lepel", m["tekst"])
            self.assertNotEqual(m["doelwit"], n)

    def test_punten_naar_snelheid(self):
        t = Tafel()
        verwacht = 0
        for sec, punten in ((10, 8), (290, 8), (310, 7), (590, 7), (610, 6), (890, 6), (910, 5), (1190, 5), (1210, 4), (2000, 4)):
            t.ontvangen("Anna", sec)
            oud = t.missie("Anna")["tekst"]
            t("Anna", "markeer_voltooid")
            m = t.missie("Anna")
            verwacht += punten
            self.assertEqual((m["laatste"]["punten"], m["totaal"], m["status"]), (punten, verwacht, "actief"), sec)
            self.assertNotEqual(m["tekst"], oud)

    def test_opdrachtklok_staat_stil_tijdens_betrapping(self):
        t = Tafel()
        t.ontvangen("Anna", 400)
        b = t.betrap("Bert", "Cees")
        psql(f"update beschuldigingen set aangemaakt = now() - interval '200 seconds' where id = '{b}'")
        rpc(t.uid["Cees"], "reageer", p_beschuldiging=b, p_toegeven=False)
        t("Anna", "markeer_voltooid")
        self.assertEqual(t.missie("Anna")["laatste"]["punten"], 8)

    def test_wissel(self):
        t = Tafel()
        self.assertTrue(t.missie("Anna")["joker_gratis"])
        t("Anna", "gebruik_joker")
        self.assertEqual((t.totaal("Anna"), t.missie("Anna")["joker_gratis"]), (0, False))
        t("Anna", "gebruik_joker")
        t("Anna", "gebruik_joker")
        self.assertEqual(t.totaal("Anna"), -2)
        rpc(t.uid["Host"], "host_extra_joker", p_speler=t.id["Anna"])
        t("Anna", "gebruik_joker")
        self.assertEqual(t.totaal("Anna"), -2)
        t.betrap("Bert", "Anna")
        for f, a in (("gebruik_joker", {}), ("markeer_voltooid", {}), ("kan_niet", {"p_reden": "kan_niet"})):
            self.fout("eerst_reageren", t, "Anna", f, **a)

    def test_gratis_wissel_bij_elke_nieuwe_opdracht(self):
        t = Tafel()
        gratis = lambda n: t.missie(n)["joker_gratis"]
        wissels = lambda n: int(t.veld(f"coalesce(sum(punten), 0) from afgeronde_opdrachten where speler_id = '{t.id[n]}' and uitkomst = 'gewisseld'"))
        def twee_wissels(n, verwacht):
            self.assertTrue(gratis(n))
            t(n, "gebruik_joker")
            self.assertFalse(gratis(n))   # door wisselen gekregen: geen nieuwe gratis wissel
            t(n, "gebruik_joker")
            self.assertEqual(wissels(n), verwacht)
        twee_wissels("Anna", -1)
        t("Anna", "markeer_voltooid")
        twee_wissels("Anna", -2)
        t("Anna", "kan_niet", p_reden="ontbreekt")
        twee_wissels("Anna", -3)
        # na betrapt en de minuut wachten
        b = t.betrap("Bert", "Anna")
        rpc(t.uid["Anna"], "reageer", p_beschuldiging=b, p_toegeven=True)
        psql(f"update toewijzingen set wacht_tot = now() - interval '1 second' where speler_id = '{t.id['Anna']}'")
        self.assertEqual(t.missie("Anna")["status"], "actief")
        twee_wissels("Anna", -4)
        self.assertEqual(wissels("Bert"), 0)

    def test_gewisselde_opdracht_in_de_onthulling(self):
        t = Tafel()
        tekst = t.missie("Anna")["tekst"]
        t("Anna", "gebruik_joker")
        self.assertIsNone(t.missie("Anna")["laatste"])
        tekst2 = t.missie("Anna")["tekst"]
        t("Anna", "gebruik_joker")
        self.assertEqual(t.totaal("Anna"), -1)
        t("Anna", "markeer_voltooid")
        t("Host", "beeindig_spel")
        anna = next(x for x in t("Host", "onthulling_data") if x["naam"] == "Anna")
        self.assertEqual([(o["uitkomst"], o["punten"]) for o in anna["opdrachten"]], [("gewisseld", 0), ("gewisseld", -1), ("geflikt", 8), ("niet_af", -3)])
        self.assertEqual([o["tekst"] for o in anna["opdrachten"]][:2], [tekst, tekst2])
        self.assertEqual(anna["totaal"], 4)

    def test_geflikt_is_meteen_veilig(self):
        t = Tafel()
        t("Anna", "markeer_voltooid")
        t.betrap("Bert", "Anna", eerlijk=True)
        t("Host", "beeindig_spel")
        anna = next(x for x in t("Host", "onthulling_data") if x["naam"] == "Anna")
        self.assertEqual([(o["uitkomst"], o["punten"]) for o in anna["opdrachten"]], [("geflikt", 8), ("betrapt", -5)])

    def test_laatste_tien_minuten(self):
        t = Tafel()
        t.klok(36)
        self.fout("laatste10", t, "Anna", "gebruik_joker")
        t("Anna", "markeer_voltooid")
        t("Bert", "kan_niet", p_reden="ontbreekt")
        self.assertEqual([t.missie(n)["status"] for n in ("Anna", "Bert", "Cees")], ["klaar", "klaar", "actief"])
        self.fout("geen_opdracht", t, "Cees", "beschuldig", p_beschuldigde=t.id["Anna"])
        t.betrap("Anna", "Cees", eerlijk=True)
        t.klok(46)
        psql("select geheim.herinner()")
        d = t.onthulling()
        self.assertEqual([o["uitkomst"] for o in d["Host"]["opdrachten"]], ["niet_af"])
        self.assertEqual({n: d[n]["totaal"] for n in d}, {"Host": -3, "Anna": 8 + 6, "Bert": 0, "Cees": -5})

    def test_beperkingen_en_eetstijl(self):
        laad(nepmissies(20, vereist=["eten"]) + [{**m, "id": "b" + m["id"], "familie": "b" + m["familie"]} for m in nepmissies(20, beperking=["reiken"])]
             + [{**m, "id": "g" + m["id"], "familie": "g" + m["familie"]} for m in nepmissies(20, vereist=["eten"], eetstijl=["gourmet"])]
             + [{**m, "id": "v" + m["id"], "familie": "v" + m["familie"]} for m in nepmissies(20)])
        self.addCleanup(laad, nepmissies(90))
        t = Tafel(start=False, eetstijl="buffet")
        t("Anna", "zet_beperkingen", p_beperkingen=["eten", "reiken", "onzin"])
        self.assertEqual(t.veld(f"array(select unnest(beperkingen) order by 1) from profielen where speler_id = '{t.id['Anna']}'"), "{eten,reiken}")
        t.start()
        for _ in range(6):
            for n in ("Anna", "Bert"):
                t(n, "gebruik_joker")
        gehad = lambda n: t.veld(f"array_to_string(gewisseld || missie_id, ',') from toewijzingen where speler_id = '{t.id[n]}'").split(",")
        self.assertTrue(all(x.startswith("vnep") for x in gehad("Anna")), gehad("Anna"))
        self.assertFalse(any(x.startswith("g") for x in gehad("Bert")), gehad("Bert"))

    def test_vlees_en_vis_los_van_elkaar(self):
        rij = lambda letter, **x: [{**m, "id": letter + m["id"], "familie": letter + m["familie"]} for m in nepmissies(12, **x)]
        laad(rij("l", beperking=["vlees"]) + rij("i", beperking=["vis"]) + rij("b", beperking=["vlees", "vis"]) + rij("v"))
        self.addCleanup(laad, nepmissies(90))
        t = Tafel(start=False)
        t("Anna", "zet_beperkingen", p_beperkingen=["vlees"])
        t("Bert", "zet_beperkingen", p_beperkingen=["vis"])
        t.start()
        letters = {n: set() for n in t.id}
        for _ in range(7):
            for n in t.id:
                letters[n].add(t.veld(f"left(missie_id, 1) from toewijzingen where speler_id = '{t.id[n]}'"))
                if n in ("Anna", "Bert"):
                    t(n, "gebruik_joker")
        self.assertLessEqual(letters["Anna"], {"i", "v"})
        self.assertLessEqual(letters["Bert"], {"l", "v"})

    def test_vlees_en_vis_ook_als_doelwit(self):
        # Anna eet geen vlees en Bert geen vis: vleesopdrachten gaan nooit over Anna, visopdrachten nooit over Bert
        laad(nepmissies(30, tekst="{doelwit}", beperking=["vlees"]) + [{**m, "id": "i" + m["id"], "familie": "i" + m["familie"]}
             for m in nepmissies(30, tekst="{doelwit}", beperking=["vis"])])
        self.addCleanup(laad, nepmissies(90))
        t = Tafel(start=False)
        t("Anna", "zet_beperkingen", p_beperkingen=["vlees"])
        t("Bert", "zet_beperkingen", p_beperkingen=["vis"])
        t.start()
        for _ in range(8):
            for n in ("Host", "Cees"):
                vis = t.veld(f"missie_id like 'i%' from toewijzingen where speler_id = '{t.id[n]}'") == "t"
                self.assertNotEqual(t.missie(n)["doelwit"], "Bert" if vis else "Anna")
                t(n, "gebruik_joker")

    def test_kinderen_aan_tafel(self):
        laad(nepmissies(20, leeftijd="18+") + [{**m, "id": "k" + m["id"], "familie": "k" + m["familie"]} for m in nepmissies(20)])
        self.addCleanup(laad, nepmissies(90))
        t = Tafel(context=("kinderen",))
        self.assertEqual(t.veld(f"count(*) from toewijzingen where sessie_id = '{t.sid}' and missie_id like 'nep%'"), "0")

    def test_opdrachten_op(self):
        laad(nepmissies(5))
        self.addCleanup(laad, nepmissies(90))
        t = Tafel()
        t("Bert", "gebruik_joker")
        self.fout("pool_op", t, "Anna", "gebruik_joker")
        self.assertTrue(t.missie("Anna")["joker_gratis"])
        # Geflikt! telt ook als er geen nieuwe opdracht meer is
        t("Anna", "markeer_voltooid")
        m = t.missie("Anna")
        self.assertEqual((m["totaal"], m["status"]), (8, "klaar"))
        self.assertIn("zijn op", t.veld(f"host_melding from sessies where id = '{t.sid}'"))

    def test_kerst_gaat_voor(self):
        kerst = [{**m, "id": "k" + m["id"], "familie": "k" + m["familie"], "thema": "kerst"} for m in nepmissies(12)]
        laad(nepmissies(40) + kerst)
        self.addCleanup(laad, nepmissies(90))
        t = Tafel(p_thema="kerst")
        for _ in range(4):
            for n in ("Anna", "Bert"):
                t(n, "gebruik_joker")
        # 4 + 8 = precies de 12 kerstopdrachten, zonder melding dat er iets versoepeld is
        gehad = t.veld(f"string_agg(array_to_string(gewisseld || missie_id, ','), ',') from toewijzingen where sessie_id = '{t.sid}'").split(",")
        self.assertEqual(sorted(gehad), sorted(m["id"] for m in kerst))
        t("Anna", "gebruik_joker")
        self.assertEqual(t.veld(f"missie_id like 'nep%' from toewijzingen where speler_id = '{t.id['Anna']}'"), "t")
        self.assertEqual(t.veld(f"host_melding from sessies where id = '{t.sid}'"), "")
        # op een gewone avond nooit kerst zolang er algemene zijn
        self.assertEqual(psql(f"select count(*) from toewijzingen where sessie_id = '{Tafel(p_thema='algemeen').sid}' and missie_id like 'k%'"), "0")

    def test_familie_mag_later_terug_maar_niet_dubbel(self):
        # 8 families met elk 6 varianten: de oude regel (elke familie één keer) stopte na 8 opdrachten
        laad([{**m, "familie": f"fam-{i % 8}"} for i, m in enumerate(nepmissies(48))])
        self.addCleanup(laad, nepmissies(90))
        t = Tafel()
        gehad = {n: [] for n in t.id}
        fam = lambda n: t.veld(f"familie from geheim.missies where id = (select missie_id from toewijzingen where speler_id = '{t.id[n]}')")
        for ronde in range(5):
            nu = {n: fam(n) for n in t.id}
            self.assertEqual(len(set(nu.values())), 4, nu)
            for n in t.id:
                gehad[n].append(fam(n))
                if ronde < 4:
                    t(n, "markeer_voltooid")
        for n, f in gehad.items():
            self.assertEqual(len(f), len(set(f)), (n, f))
        self.assertEqual(psql(f"select count(*) from (select missie_id from afgeronde_opdrachten where sessie_id = '{t.sid}' union all"
                              f" select missie_id from toewijzingen where sessie_id = '{t.sid}') q"), "20")

    def test_lange_avond_met_tien_spelers(self):
        # Het echte bestand, twee drukke rondes: niemand loopt vast en geen enkele opdracht komt terug
        zet_web((REPO / "missies.json").read_text())
        psql("select public.ververs_missies() \\g /dev/null")
        self.addCleanup(laad, nepmissies(90), {"algemeen": ["lepel"]})
        t = Tafel("Host", *(f"P{i}" for i in range(9)), p_thema="kerst", context=("eten", "drinken", "gastheer", "versiering"), eetstijl="gewoon")
        for ronde in range(2):
            for _ in range(10):
                psql("".join(f"set request.jwt.claims = '{json.dumps({'sub': u})}'; select public.markeer_voltooid('{t.sid}') \\g /dev/null\n" for u in t.uid.values()))
            self.assertEqual(t.veld(f"count(*) from spelers where sessie_id = '{t.sid}' and opdracht_status = 'actief'"), "10")
            self.assertEqual(t.veld(f"count(*) - count(distinct missie_id) from afgeronde_opdrachten where sessie_id = '{t.sid}'"), "0")
            t("Host", "beeindig_spel")
            if ronde == 0:
                t("Host", "nieuwe_ronde")
                t.start()


class Betrappen(Basis):
    def test_terecht(self):
        t = Tafel()
        t.betrap("Anna", "Cees", mee=["Bert"], eerlijk=True)
        self.assertEqual([t.totaal(n) for n in ("Anna", "Bert", "Cees", "Host")], [6, 2, -5, 0])
        m = t.missie("Cees")
        self.assertEqual((m["status"], m["betrapt_door"]["naam"]), ("wacht", "Anna"))
        self.fout("geen_opdracht", t, "Host", "beschuldig", p_beschuldigde=t.id["Cees"])
        t.betrap("Cees", "Host", eerlijk=False)  # betrapte speelt gewoon mee
        psql(f"update toewijzingen set wacht_tot = now() - interval '1 second' where speler_id = '{t.id['Cees']}'")
        self.assertEqual(t.missie("Cees")["status"], "actief")

    def test_onterecht(self):
        t = Tafel()
        t.betrap("Anna", "Cees", mee=["Bert"], eerlijk=False)
        self.assertEqual([t.totaal(n) for n in ("Anna", "Bert", "Cees")], [-3, -2, 0])
        self.assertEqual(t.missie("Cees")["status"], "actief")

    def test_een_tegelijk_en_rust(self):
        t = Tafel()
        b = t.betrap("Anna", "Cees")
        self.fout("betrapping_loopt", t, "Host", "beschuldig", p_beschuldigde=t.id["Bert"])
        self.assertEqual(t("Host", "beschuldig", p_beschuldigde=t.id["Cees"])["rol"], "meedoener")
        self.fout("jezelf", rpc, t.uid["Cees"], "meedoen", p_beschuldiging=b)
        self.fout("jezelf", t, "Anna", "beschuldig", p_beschuldigde=t.id["Anna"])
        self.fout("niet_beschuldigd", rpc, t.uid["Anna"], "reageer", p_beschuldiging=b, p_toegeven=True)
        rpc(t.uid["Cees"], "reageer", p_beschuldiging=b, p_toegeven=False)
        self.fout("al_afgerond", rpc, t.uid["Cees"], "reageer", p_beschuldiging=b, p_toegeven=True)
        self.fout("al_afgerond", rpc, t.uid["Bert"], "meedoen", p_beschuldiging=b)
        self.fout("even_wachten", t, "Host", "beschuldig", p_beschuldigde=t.id["Bert"])
        t.rust()
        t.betrap("Host", "Bert")

    def test_host_sluit_na_twee_minuten(self):
        t = Tafel()
        b = t.betrap("Anna", "Cees")
        self.fout("nog_wachten", rpc, t.uid["Host"], "host_sluit_beschuldiging", p_beschuldiging=b)
        psql(f"update beschuldigingen set laatste_meedoen = now() - interval '3 minutes' where id = '{b}'")
        rpc(t.uid["Host"], "host_sluit_beschuldiging", p_beschuldiging=b)
        self.assertEqual(t.totaal("Anna"), -3)

    def test_vertrokken_speler(self):
        t = Tafel()
        b = t.betrap("Anna", "Cees", mee=["Bert"])
        rpc(t.uid["Host"], "host_verwijder", p_speler=t.id["Anna"])
        self.assertEqual(t.veld(f"eerste_beschuldiger_id from beschuldigingen where id = '{b}'"), t.id["Bert"])
        rpc(t.uid["Host"], "host_verwijder", p_speler=t.id["Cees"])
        self.assertEqual(t.veld(f"status from beschuldigingen where id = '{b}'"), "vervallen")
        self.fout("geen_speler", t, "Anna", "mijn_missie")
        self.fout("host_niet_verwijderen", rpc, t.uid["Host"], "host_verwijder", p_speler=t.id["Host"])

    def test_meldingen(self):
        psql("insert into geheim.config values ('push_url', 'http://nep'), ('push_geheim', 'x') on conflict do nothing; truncate nep.push")
        self.addCleanup(psql, "delete from geheim.config where sleutel in ('push_url', 'push_geheim')")
        t = Tafel()
        for n in t.id:
            t(n, "push_aanmelden", p_endpoint=f"https://nep/{t.id[n]}", p_p256dh="p", p_auth="a")
        b = t.betrap("Anna", "Cees")
        berichten = lambda: json.loads(psql("select coalesce(json_agg(body order by nr), '[]') from nep.push"))
        naar = {x["bericht"]["soort"]: set(x["ontvangers"]) for x in berichten()}
        self.assertEqual(naar, {"betrapt": {t.id["Cees"]}, "betrap": {t.id["Host"], t.id["Bert"]}})
        psql(f"truncate nep.push; update beschuldigingen set aangemaakt = now() - interval '15 seconds' where id = '{b}'")
        psql("select geheim.herinner()")
        psql("select geheim.herinner()")  # niet twee keer binnen 15 s
        self.assertEqual([(x["bericht"]["soort"], x["ontvangers"]) for x in berichten()], [("herinnering", [t.id["Cees"]])])
        self.assertNotIn("NEPMISSIE", json.dumps(berichten()))


class Onthulling(Basis):
    def test_gelogen_wordt_rechtgezet(self):
        t = Tafel()
        b = t.betrap("Anna", "Cees", mee=["Bert"], eerlijk=False)
        t("Cees", "markeer_voltooid")
        t("Host", "beeindig_spel")
        self.assertEqual(t.onthulling()["Cees"]["totaal"], 8 - 3)
        self.fout("niet_host", rpc, t.uid["Anna"], "host_toch_raak", p_beschuldiging=b)
        for _ in range(2):  # tweede keer verandert niets
            rpc(t.uid["Host"], "host_toch_raak", p_beschuldiging=b)
        d = t.onthulling("Anna")
        # -3 voor de onafgemaakte opdracht aan het eind
        self.assertEqual({n: d[n]["totaal"] for n in d}, {"Host": -3, "Anna": 6 - 3, "Bert": 2 - 3, "Cees": -5 - 3})
        rpc(t.uid["Host"], "host_toch_raak", p_beschuldiging=b, p_raak=False)
        d = t.onthulling()
        self.assertEqual((d["Anna"]["totaal"], d["Bert"]["totaal"], d["Cees"]["totaal"]), (-6, -5, 5))

    def test_kan_niet_oordeel(self):
        t = Tafel()
        t("Bert", "kan_niet", p_reden="ontbreekt")
        self.fout("ongeldige_reden", t, "Bert", "kan_niet", p_reden="geen zin")
        self.assertEqual(t.totaal("Bert"), 0)
        t("Host", "beeindig_spel")
        op = next(o["id"] for o in t.onthulling()["Bert"]["opdrachten"] if o["uitkomst"] == "kan_niet")
        rpc(t.uid["Host"], "host_kan_niet", p_opdracht=op, p_onterecht=True)
        self.assertEqual(t.onthulling()["Bert"]["totaal"], -6)
        rpc(t.uid["Host"], "host_kan_niet", p_opdracht=op, p_onterecht=False)
        self.assertEqual(t.onthulling()["Bert"]["totaal"], -3)

    def test_doortikken_scorebord_en_nieuwe_ronde(self):
        t = Tafel()
        t("Anna", "markeer_voltooid", p_getuigen=None)
        t.betrap("Bert", "Host", eerlijk=True)
        t("Host", "beeindig_spel")
        totalen = {n: x["totaal"] for n, x in t.onthulling().items()}
        stand = lambda: t.veld(f"onthul_index || onthul_stap || onthul_opdracht from sessies where id = '{t.sid}'")
        gezien = [stand()]
        for _ in range(40):
            t("Host", "onthul_stap")
            if stand() == gezien[-1]:
                break
            gezien.append(stand())
        self.assertEqual(sum("naam" in s for s in gezien), 4)
        self.assertEqual(len(gezien), len(set(gezien)))
        self.assertTrue(gezien[-1].startswith("3missie"))
        t("Host", "naar_scorebord")
        rijen = dict(r.split("|") for r in psql(f"select naam, eindscore from spelers where sessie_id = '{t.sid}'").splitlines())
        self.assertEqual({k: int(v) for k, v in rijen.items()}, totalen)
        eerder = set(psql(f"select missie_id from afgeronde_opdrachten where sessie_id = '{t.sid}'").splitlines())
        t("Host", "nieuwe_ronde")
        t.start()
        self.assertEqual([t.totaal(n) for n in t.id], [0, 0, 0, 0])
        self.assertFalse(eerder & set(psql(f"select missie_id from toewijzingen where sessie_id = '{t.sid}'").splitlines()))

    def test_na_45_minuten_vanzelf(self):
        t = Tafel()
        t.klok(46)
        t("Anna", "ping")
        self.assertEqual(t.veld(f"status from sessies where id = '{t.sid}'"), "onthulling")


def niveaus(n, **aantal):
    """Nepmissies met een niveau; niveaus(90) verdeelt ze gelijk, niveaus(90, gedurfd=2) geeft er 2 gedurfd en de rest gewoon."""
    lijst = [v for v, k in aantal.items() for _ in range(k)] if aantal else ["rustig", "gewoon", "gedurfd"] * (n // 3 + 1)
    lijst += ["gewoon"] * (n - len(lijst))
    return [{**m, "durf": d} for m, d in zip(nepmissies(n), lijst)]


class Kiezen(Basis):
    """Rustig, Gewoon of Gedurfd vóór elke nieuwe opdracht."""

    def setUp(self):
        laad(niveaus(90))

    def niveau(self, t, wie):
        return t.veld(f"mi.durf from toewijzingen tw join geheim.missies mi on mi.id = tw.missie_id where tw.speler_id = '{t.id[wie]}'")

    def tafel(self, *kiezen, durf="gewoon"):
        t = Tafel()
        for n in kiezen or t.id:
            t(n, "kies_durf", p_durf=durf)
        return t

    def test_import_van_het_niveau(self):
        m = nepmissies(4)
        for x, d in zip(m, ("rustig", " Gedurfd ", "wild", None)):
            x["durf"] = d
        laad(m)
        self.assertEqual(psql("select string_agg(durf, ',' order by id) from geheim.missies"), "rustig,gedurfd,gewoon,gewoon")

    def test_eerst_kiezen_dan_pas_een_opdracht(self):
        t = Tafel()
        for _ in range(2):      # opnieuw openen verandert niets
            m = t.missie("Anna")
            self.assertEqual((m["kiezen"], m["heeft_missie"], m["status"], m["totaal"]), (True, False, "actief", 0))
            self.assertNotIn("tekst", m)
        self.assertEqual(t.veld(f"count(*) from toewijzingen where sessie_id = '{t.sid}'"), "0")
        for n, d in zip(("Host", "Anna", "Bert"), ("rustig", "gewoon", "gedurfd")):
            self.assertEqual(t(n, "kies_durf", p_durf=d), {"gevraagd": d, "durf": d})
            self.assertEqual(self.niveau(t, n), d)
            self.assertTrue(t.missie(n)["heeft_missie"])
        self.fout("ongeldige_keuze", t, "Cees", "kies_durf", p_durf="wild")
        self.fout("ongeldige_keuze", t, "Cees", "kies_durf", p_durf=None)

    def test_dubbel_tikken_geeft_geen_tweede_opdracht(self):
        t = self.tafel("Anna")
        eerst = t.missie("Anna")["tekst"]
        t("Anna", "kies_durf", p_durf="gedurfd")
        self.assertEqual(t.missie("Anna")["tekst"], eerst)

    def test_na_elke_uitkomst_weer_kiezen(self):
        t = self.tafel()
        t("Anna", "markeer_voltooid")
        m = t.missie("Anna")
        self.assertEqual((m["kiezen"], m["laatste"]["uitkomst"], m["totaal"]), (True, "geflikt", 8))
        t("Anna", "kies_durf", p_durf="gedurfd")
        self.assertEqual(self.niveau(t, "Anna"), "gedurfd")
        self.assertTrue(t.missie("Anna")["joker_gratis"])
        t("Bert", "kan_niet", p_reden="kan_niet")
        self.assertTrue(t.missie("Bert")["kiezen"])
        t.betrap("Host", "Cees", eerlijk=True)
        self.assertEqual(t.missie("Cees")["status"], "wacht")
        psql(f"update toewijzingen set wacht_tot = now() - interval '1 second' where speler_id = '{t.id['Cees']}'")
        psql("select geheim.herinner()")
        self.assertTrue(t.missie("Cees")["kiezen"])

    def test_klok_begint_bij_de_keuze(self):
        t = self.tafel("Host", "Bert", "Cees")
        t.klok(12)
        t("Anna", "kies_durf", p_durf="rustig")
        t("Anna", "markeer_voltooid")
        self.assertEqual(t.missie("Anna")["laatste"]["punten"], 8)

    def test_niveau_op_geeft_het_dichtstbijzijnde(self):
        laad(niveaus(60, rustig=1, gedurfd=1))
        t = Tafel()
        self.assertEqual(t("Anna", "kies_durf", p_durf="gedurfd"), {"gevraagd": "gedurfd", "durf": "gedurfd"})
        self.assertEqual(t("Bert", "kies_durf", p_durf="gedurfd"), {"gevraagd": "gedurfd", "durf": "gewoon"})
        laad(niveaus(40, rustig=20, gedurfd=20))
        t = Tafel()
        self.assertEqual(t("Anna", "kies_durf", p_durf="gewoon")["durf"], "rustig")

    def test_keuze_gaat_voor_kerst_en_moeilijkheid(self):
        laad([{**m, "thema": "algemeen" if m["durf"] == "gedurfd" else "kerst", "moeilijkheid": 3 if m["durf"] == "gedurfd" else 1} for m in niveaus(60)])
        t = Tafel(p_thema="kerst", p_moeilijkheid="makkelijk")
        self.assertEqual(t("Anna", "kies_durf", p_durf="gedurfd")["durf"], "gedurfd")

    def test_wisselen_met_keuze(self):
        t = self.tafel()
        self.assertEqual(t("Anna", "wissel_opdracht", p_durf="rustig")["durf"], "rustig")
        self.assertEqual((t.totaal("Anna"), t.missie("Anna")["joker_gratis"]), (0, False))
        self.assertEqual(t("Anna", "wissel_opdracht", p_durf="gedurfd")["durf"], "gedurfd")
        self.assertEqual(t.totaal("Anna"), -1)
        t("Anna", "gebruik_joker")      # oude versie van de app
        self.assertEqual((self.niveau(t, "Anna"), t.missie("Anna")["kiezen"] if "kiezen" in t.missie("Anna") else False), ("gewoon", False))
        self.fout("ongeldige_keuze", t, "Anna", "wissel_opdracht", p_durf="wild")

    def test_tijdens_het_kiezen(self):
        t = self.tafel("Host", "Bert", "Cees")
        self.fout("geen_opdracht", t, "Host", "beschuldig", p_beschuldigde=t.id["Anna"])
        for f, a in (("wissel_opdracht", {"p_durf": "gewoon"}), ("markeer_voltooid", {}), ("kan_niet", {"p_reden": "kan_niet"})):
            self.fout("geen_opdracht", t, "Anna", f, **a)
        self.assertEqual(t.veld(f"string_agg(distinct opdracht_status, ',') from spelers where sessie_id = '{t.sid}'"), "actief")   # de tafel ziet niets
        b = t.betrap("Host", "Bert", mee=["Anna"])     # meedoen kan, en kiezen terwijl een ander betrapt wordt ook
        t("Anna", "kies_durf", p_durf="gewoon")
        rpc(t.uid["Bert"], "reageer", p_beschuldiging=b, p_toegeven=True)
        self.assertEqual((t.totaal("Anna"), t.missie("Anna")["heeft_missie"]), (2, True))

    def test_laatste_tien_minuten(self):
        t = self.tafel("Host", "Bert")
        t.klok(36)
        self.assertEqual(t("Anna", "kies_durf", p_durf="gewoon"), {"gevraagd": None, "durf": None})
        m = t.missie("Anna")
        self.assertEqual((m["heeft_missie"], m["kiezen"], m["status"]), (False, False, "klaar"))
        psql("select geheim.herinner()")
        self.assertEqual(t.veld(f"opdracht_status from spelers where id = '{t.id['Cees']}'"), "klaar")
        laat = str(uuid.uuid4())
        rpc(laat, "join_sessie", p_code=t.code, p_naam="Laat")
        self.assertTrue(rpc(laat, "mijn_missie", p_sessie=t.sid)["heeft_missie"])

    def test_wie_nooit_koos_staat_gewoon_in_de_onthulling(self):
        t = self.tafel("Host", "Bert", "Cees")
        t("Bert", "markeer_voltooid")
        t("Host", "beeindig_spel")
        o = t.onthulling()
        self.assertEqual({n: [x["uitkomst"] for x in v["opdrachten"]] for n, v in o.items()},
                         {"Host": ["niet_af"], "Anna": [], "Bert": ["geflikt"], "Cees": ["niet_af"]})
        self.assertEqual((o["Anna"]["totaal"], o["Bert"]["totaal"]), (0, 8))
        self.assertEqual(t.veld(f"cardinality(onthul_volgorde) from sessies where id = '{t.sid}'"), "4")
        t("Host", "nieuwe_ronde")
        t.start()
        self.assertTrue(all(t.missie(n)["kiezen"] for n in t.id))

    def test_opdrachten_op(self):
        laad(niveaus(3))
        t = Tafel()
        uit = [t(n, "kies_durf", p_durf="rustig")["durf"] for n in t.id]
        self.assertEqual(uit, ["rustig", "gewoon", "gedurfd", None])
        self.assertEqual(t.missie("Cees")["status"], "klaar")

    def test_testomgeving(self):
        u, pin = str(uuid.uuid4()), psql("select waarde from geheim.config where sleutel = 'test_pin'")
        sid = rpc(u, "maak_testsessie", p_pin=pin, p_host_naam="Ik", p_aantal=3)["sessie_id"]
        for f in ("zet_gereed", "start_spel", "uitleg_gereed"):
            rpc(u, f, p_sessie=sid)
        self.assertEqual(psql(f"select count(*) from toewijzingen where sessie_id = '{sid}'"), "3")   # nepspelers kiezen niet
        rpc(u, "kies_durf", p_sessie=sid, p_durf="gedurfd")
        self.assertRegex(rpc(u, "mijn_missie", p_sessie=sid)["tekst"], r"^Testopdracht \d+ \(gedurfd\)")
        nep = psql(f"select speler_id from toewijzingen tw join spelers x on x.id = tw.speler_id where x.sessie_id = '{sid}' and x.naam = 'Bert'")
        rpc(u, "test_wissel", p_sessie=sid, p_speler=nep)
        rpc(u, "markeer_voltooid", p_sessie=sid)
        self.assertTrue(rpc(u, "mijn_missie", p_sessie=sid)["kiezen"])


class Versies(unittest.TestCase):
    def test_app_en_service_worker_gelijk(self):
        app = re.search(r"APPVERSIE = 'v(\d+)'", (REPO / "app.js").read_text())[1]
        sw = re.search(r"VERSIE = 'ljno-v(\d+)'", (REPO / "sw.js").read_text())[1]
        self.assertEqual(app, sw)


if __name__ == "__main__":
    unittest.main()

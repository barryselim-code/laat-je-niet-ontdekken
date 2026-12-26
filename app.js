// Betrapt! – PWA (vanilla JS, geen build-stap)
const CFG = window.TAFELAGENT_CONFIG || {};
const SUPABASE_ESM = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
const HOST_SLUIT = 120;    // host kan een betrapping zonder antwoord na 2 minuten sluiten
const SPELDUUR = 45 * 60 * 1000;   // W8: een spel duurt maximaal 45 minuten
const HERINNER = 15000;    // W5: betrapte trilt elke 15 s tot hij kiest
const LAATSTE10 = 10 * 60 * 1000;   // W18: laatste 10 minuten
const $app = document.getElementById('app');

let sb = null, uid = null, kanaal = null, pingTimer = null, tikTimer = null, laadTimer = null, leesTimer = null;

const APPVERSIE = 'v33';  // gelijk houden met VERSIE in sw.js
const S = {
  view: 'laden', terug: 'home', fout: null, bezig: false,
  form: { naam: '', hostNaam: '', eetstijl: 'gewoon', thema: 'kerst', moeilijkheid: 'gemengd', context: ['eten', 'drinken', 'gastheer', 'versiering'], soorten: ['praten', 'sturen', 'doen'], punten: true, code: '', spelerNaam: '', geslacht: null, avatar: null, test: { aantal: 3, begin: 'lobby', uitleg: true } },
  sid: null, sessie: null, spelers: [], besch: [], deel: [], overnames: [], bevestig: null,
  missie: null, onthulling: null, tab: 'missie', offset: 0,
  sheet: null, toasts: [], uitslag: null, gezien: new Set(), eersteLaad: true,
  vasthouden: false, renderWacht: false, missieOp: 0, briefje: null, nieuwMelding: false, uitlegStap: 0, envelop: 'dicht', overname: null, installPrompt: null,
};

// ---------- hulpjes ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nu = () => Date.now() + S.offset;
const ls = {
  get(k, d = null) { try { const v = localStorage.getItem('ta.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('ta.' + k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem('ta.' + k); } catch {} },
};
{ const pr = ls.get('profiel'); if (pr) { S.form.geslacht = pr.geslacht || null; S.form.avatar = pr.avatar ?? null; } }
const ceremonieKey = () => 'ceremonie.' + S.sid + '.' + (S.sessie?.ronde || 1);
const heeftCeremonie = () => !!(ls.get(ceremonieKey()) || ls.get('ceremonie.' + S.sid + '.alle'));
const echteIk = () => S.spelers.find((p) => p.user_id === uid && !p.verwijderd);
const testEigenaar = () => !!S.sessie?.test && S.sessie.test_eigenaar === uid;
const ik = () => (testEigenaar() && S.sessie.test_als && S.spelers.find((p) => p.id === S.sessie.test_als && !p.verwijderd)) || echteIk();
const speler = (id) => S.spelers.find((p) => p.id === id);
const naam = (id) => speler(id)?.naam ?? 'Iemand';
const isHost = () => S.sessie && ik() && S.sessie.host_id === ik().id;
const echteHost = () => !!S.sessie && (testEigenaar() || S.sessie.host_id === echteIk()?.id);
const actief = () => S.spelers.filter((p) => !p.verwijderd);
const speltijdEind = () => (S.sessie?.gestart_op ? new Date(S.sessie.gestart_op).getTime() + SPELDUUR : null);
// Puntentabel ronde 2 (gelijk aan geheim.opdrachtpunten): 0-5 min +8, 6-10 +7, 11-15 +6, 16-20 +5, later +4
const punten8 = (sec) => (sec <= 300 ? 8 : sec <= 600 ? 7 : sec <= 900 ? 6 : sec <= 1200 ? 5 : 4);
// Seconden aan je opdracht gewerkt; de klok staat stil zolang er een betrapping loopt
function missieSec() {
  const m = S.missie; if (!m?.toegewezen_op) return 0;
  const tot = openBesch().length ? (S.missieOp || nu()) : nu();
  return Math.max(0, (tot - new Date(m.toegewezen_op).getTime()) / 1000 - (m.pauze_sec || 0));
}
const laatste10 = () => { const e = speltijdEind(); return !!e && e - nu() <= LAATSTE10; };
// Animatie alleen de eerste keer dat iets in beeld komt (de app tekent het scherm vaak opnieuw)
const eenmaal = (k) => { if (eenmaal.gezien.has(k)) return ''; eenmaal.gezien.add(k); return 'anim1'; };
eenmaal.gezien = new Set();
const fmtPt = (n) => (n > 0 ? '+' + n : n < 0 ? '−' + Math.abs(n) : '0');
const deelnemers = (bid) => S.deel.filter((d) => d.beschuldiging_id === bid).sort((a, b) => new Date(a.tijdstip) - new Date(b.tijdstip));
const doetMee = (bid) => !!ik() && S.deel.some((d) => d.beschuldiging_id === bid && d.speler_id === ik().id);
const openBesch = () => S.besch.filter((b) => b.status === 'open');
const plural = (n, een, meer) => `${n} ${n === 1 ? een : meer}`;
const tijd = (t) => t ? new Date(t).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' }) : '';
const namenLijst = (arr) => arr.length <= 1 ? (arr[0] || '') : arr.slice(0, -1).join(', ') + ' en ' + arr[arr.length - 1];
const MOEIL = ['', 'Makkelijk', 'Normaal', 'Moeilijk'];
const RISICO = ['', 'LAAG', 'MIDDEL', 'HOOG'];
const dossierNr = (id, n = 0) => String(1000 + ((parseInt(String(id || '0').replace(/[^0-9a-f]/gi, '').slice(0, 7) || '0', 16) + n) % 9000));
const risico = (n, w = 34, h = 10) => `<span class="risico" role="img" aria-label="Risico: ${(RISICO[n] || '').toLowerCase()}">${[1, 2, 3].map((i) => `<i class="${i <= n ? 'aan' : ''}" style="width:${w}px;height:${h}px"></i>`).join('')}</span>`;
const CLIP = '<svg class="ds-clip" width="26" height="64" viewBox="0 0 26 64" aria-hidden="true"><path d="M8 8 V50 a5 5 0 0 0 10 0 V12 a8 8 0 0 0 -16 0 V46" fill="none" stroke="#8C877C" stroke-width="2.6" stroke-linecap="round"/></svg>';
const STEMPELKLEUR = { GEFLIKT: '#2F7D52', BETRAPT: '#C2372C', ONGEZIEN: '#2F4F9A' };
const TINTEN = [['#B3262E', '#FFFFFF'], ['#1F5C45', '#FFFFFF'], ['#E9C774', '#3A0C0F']];
// ---------- avatars: 20 per geslacht, getekend als SVG ----------
const AV_HUID = ['#F6D3B8', '#E9B48E', '#C98B5E', '#9A6440', '#6B4429'];
const AV_HAAR = ['#2A1D17', '#5B3A24', '#A0612F', '#D9B26A', '#B8B3AA', '#C2452D'];
const AV_ACHTER = ['#B3262E', '#1F5C45', '#E9C774', '#2F4F9A', '#7A3B6E'];
const AV_SHIRT = ['#FBF3E4', '#2A1D17', '#5B6470', '#D98C3A', '#8FB8A8'];
const AV_KAP = { m: ['kort', 'kuif', 'kaal', 'krul', 'scheiding', 'stekel'], v: ['lang', 'bob', 'knot', 'staart', 'krullen', 'pony'] };
const AV_EXTRA = { m: ['', 'bril', 'baard', 'snor', 'muts'], v: ['', 'bril', 'oorbel', 'strik', 'muts'] };
function avatarDef(g, nr) {
  const i = nr % 20, kap = AV_KAP[g][(i * 2 + Math.floor(i / 5)) % 6];
  return { huid: AV_HUID[i % 5], haar: AV_HAAR[(i * 3 + (g === 'v' ? 2 : 0)) % 6], kap, extra: AV_EXTRA[g][Math.floor(i / 4) % 5],
    achter: AV_ACHTER[(i * 2 + (g === 'v' ? 1 : 0)) % 5], shirt: AV_SHIRT[(i + 2) % 5] };
}
function avatarSvg(g, nr, maat = 40) {
  if (!g || nr == null) return '';
  const d = avatarDef(g, nr), h = d.haar, achter = [], voor = [];
  const kap = (p) => voor.push(`<path d="${p}" fill="${h}"/>`);
  switch (d.kap) {
    case 'kort': kap('M19 30 Q18 15 32 15 Q46 15 45 30 Q43 21 32 21 Q21 21 19 30Z'); break;
    case 'kuif': kap('M19 30 Q17 16 30 14 Q38 9 45 16 Q47 22 45 30 Q42 21 33 21 Q22 20 19 30Z'); break;
    case 'kaal': kap('M18.5 31 Q18 25 20 23 L21 31Z'); kap('M45.5 31 Q46 25 44 23 L43 31Z'); break;
    case 'krul': [[22, 20], [27, 16], [33, 15], [39, 17], [43, 22], [20, 26], [45, 27]].forEach(([x, y]) => voor.push(`<circle cx="${x}" cy="${y}" r="5" fill="${h}"/>`)); break;
    case 'scheiding': kap('M19 31 Q18 15 33 15 Q46 16 45 31 Q44 22 36 20 L35 23 Q27 19 21 24 Q19 27 19 31Z'); break;
    case 'stekel': kap('M19 29 L20 18 L24 21 L26 13 L30 19 L33 11 L36 19 L40 13 L41 21 L45 18 L45 29 Q42 22 32 22 Q22 22 19 29Z'); break;
    case 'lang': achter.push(`<path d="M16 31 Q16 13 32 13 Q48 13 48 31 L49 50 L15 50Z" fill="${h}"/>`); kap('M19 31 Q19 16 32 16 Q45 16 45 31 Q40 21 32 22 Q24 21 19 31Z'); break;
    case 'bob': achter.push(`<path d="M16 32 Q16 13 32 13 Q48 13 48 32 L48 40 Q44 42 42 40 L22 40 Q20 42 16 40Z" fill="${h}"/>`); kap('M19 30 Q20 16 32 16 Q44 16 45 30 L45 24 Q38 20 26 22 Q21 24 19 30Z'); break;
    case 'knot': voor.push(`<circle cx="32" cy="11" r="6" fill="${h}"/>`); kap('M19 30 Q18 15 32 15 Q46 15 45 30 Q43 21 32 21 Q21 21 19 30Z'); break;
    case 'staart': achter.push(`<path d="M44 20 Q54 24 51 40 Q49 46 46 44 Q49 34 43 26Z" fill="${h}"/>`); kap('M19 30 Q18 15 32 15 Q46 15 45 30 Q43 21 32 21 Q21 21 19 30Z'); break;
    case 'krullen': [[19, 24], [18, 32], [19, 40], [45, 24], [46, 32], [45, 40], [23, 17], [29, 14], [35, 14], [41, 17]].forEach(([x, y]) => achter.push(`<circle cx="${x}" cy="${y}" r="5.5" fill="${h}"/>`)); kap('M20 27 Q24 19 32 19 Q40 19 44 27 Q40 23 32 23 Q24 23 20 27Z'); break;
    case 'pony': achter.push(`<path d="M17 31 Q17 13 32 13 Q47 13 47 31 L47 44 L17 44Z" fill="${h}"/>`); kap('M19 28 Q19 15 32 15 Q45 15 45 28 L19 28Z'); break;
  }
  const x = d.extra, extra = [];
  if (x === 'bril') extra.push('<g fill="none" stroke="#2A1D17" stroke-width="1.6"><circle cx="27" cy="30" r="3.6"/><circle cx="37" cy="30" r="3.6"/><path d="M30.6 30 H33.4"/></g>');
  if (x === 'baard') extra.push(`<path d="M20 31 Q21 45 32 46 Q43 45 44 31 Q42 38 37 38 Q32 36 27 38 Q22 38 20 31Z" fill="${h}"/>`);
  if (x === 'snor') extra.push(`<path d="M26.5 35.5 Q29 33 32 34.4 Q35 33 37.5 35.5 Q34 35.5 32 35 Q30 35.5 26.5 35.5Z" fill="${h}"/>`);
  if (x === 'oorbel') extra.push('<circle cx="19" cy="35" r="1.8" fill="#E9C774"/><circle cx="45" cy="35" r="1.8" fill="#E9C774"/>');
  if (x === 'strik') extra.push('<path d="M38 15 L44 11 L44 19Z M38 15 L32 11 L32 19Z" fill="#B3262E"/><circle cx="38" cy="15" r="1.8" fill="#8E1C22"/>');
  if (x === 'muts') extra.push('<path d="M18 23 Q24 6 40 9 Q46 10 50 17 L45 21 Q40 14 34 15 Q25 16 18 23Z" fill="#C2302A"/><circle cx="50" cy="18" r="3.2" fill="#FBF3E4"/><path d="M17 24 Q31 15 46 22" stroke="#FBF3E4" stroke-width="4" stroke-linecap="round" fill="none"/>');
  const mond = x === 'snor' ? '' : '<path d="M28.5 36 Q32 39 35.5 36" fill="none" stroke="#5A2A1E" stroke-width="1.5" stroke-linecap="round"/>';
  return `<svg class="avatar" width="${maat}" height="${maat}" viewBox="0 0 64 64" aria-hidden="true"><clipPath id="avc"><circle cx="32" cy="32" r="32"/></clipPath><g clip-path="url(#avc)">
    <rect width="64" height="64" fill="${d.achter}"/>${achter.join('')}
    <path d="M10 64 Q12 47 32 47 Q52 47 54 64Z" fill="${d.shirt}"/><rect x="28" y="40" width="8" height="8" rx="3" fill="${d.huid}"/>
    <circle cx="18.5" cy="31" r="3" fill="${d.huid}"/><circle cx="45.5" cy="31" r="3" fill="${d.huid}"/><ellipse cx="32" cy="30" rx="13" ry="14" fill="${d.huid}"/>
    ${voor.join('')}<circle cx="27" cy="30" r="1.7" fill="#2A1D17"/><circle cx="37" cy="30" r="1.7" fill="#2A1D17"/>${mond}${extra.join('')}</g></svg>`;
}

// Voornaamwoorden per speler (onbekend geslacht: hij/zij)
const vnw = (p) => (p?.geslacht === 'v' ? { hij: 'zij', Hij: 'Zij', zijn: 'haar', hem: 'haar' } : p?.geslacht === 'm' ? { hij: 'hij', Hij: 'Hij', zijn: 'zijn', hem: 'hem' } : { hij: 'hij/zij', Hij: 'Hij/zij', zijn: 'zijn/haar', hem: 'hem/haar' });
const avatarVan = (p, maat) => (p?.geslacht && p.avatar != null ? avatarSvg(p.geslacht, p.avatar, maat) : '');
const ini = (p, i) => { const a = avatarVan(p, 40); if (a) return `<span class="ini av">${a}</span>`; const [bg, fg] = TINTEN[(i ?? (p.volgnr - 1)) % 3]; return `<span class="ini" style="background:${bg};color:${fg}">${esc(p.naam[0]?.toUpperCase())}</span>`; };

const FOUTEN = {
  niet_ingelogd: 'Geen verbinding met de server. Probeer het opnieuw.',
  naam_leeg: 'Vul je naam in.',
  code_kort: 'Vul de 4 letters van de code in.',
  code_onbekend: 'Deze code bestaat niet (meer). Check de letters.',
  sessie_gesloten: 'Dit spel is al afgelopen.',
  sessie_vol: 'Deze avond zit vol (maximaal 20 spelers).',
  niet_host: 'Alleen de host kan dit.',
  al_gestart: 'Het spel is al gestart.',
  te_weinig_spelers: 'Je hebt minstens 3 spelers nodig.',
  geen_joker: 'Je hebt al een andere opdracht gekozen of de 10 minuten zijn voorbij. Liet je per ongeluk je scherm zien? Vraag de host of je nog eens mag wisselen.',
  al_voltooid: 'Je hebt je opdracht al geflikt.',
  ontmaskerd: 'Je bent betrapt; je opdracht telt niet meer.',
  jezelf: 'Dat kan niet bij jezelf.',
  al_ontmaskerd: 'Deze speler is al betrapt.',
  nog_wachten: 'Nog even wachten.',
  niet_voltooid: 'Flik eerst je huidige opdracht.',
  eerst_reageren: 'Er loopt een betrapping tegen jou: kies eerst Je hebt me! of Mooi niet!',
  spel_loopt_nog: 'Het spel loopt nog.',
  ongeldig_abonnement: 'Meldingen konden niet worden aangezet.',
  al_afgerond: 'Deze betrapping is al afgerond.',
  pin_fout: 'Die pincode klopt niet.',
  geslacht_leeg: 'Kies of je een man of een vrouw bent.',
  niet_iedereen_gereed: 'Nog niet iedereen is gereed.',
  betrapping_loopt: 'Er loopt al een betrapping. Wacht op de uitslag.',
  even_wachten: 'Even wachten: de uitslag van de vorige betrapping is net binnen.',
  pool_op: 'De opdrachten zijn op. Vraag de host om nieuwe opdrachten.',
  spel_loopt_niet: 'Het spel loopt nu niet.',
  geen_speler: 'Je zit niet (meer) aan deze tafel.',
  nog_geheim: 'De opdrachten zijn nog geheim.',
  geen_onthulling: 'De onthulling is niet bezig.',
  onbekende_speler: 'Die speler bestaat niet (meer).',
  host_niet_verwijderen: 'De host kan zichzelf niet verwijderen.',
  niet_beschuldigd: 'Deze betrapping gaat niet over jou.',
  onbekend: 'Niet gevonden.',
  geen_opdracht: 'Die speler heeft nu geen opdracht. Even wachten.',
  laatste10: 'In de laatste 10 minuten kun je niet meer wisselen.',
  niet_meer: 'Dat kan niet meer.',
  ongeldige_reden: 'Kies een reden.',
  ongeldige_keuze: 'Kies Rustig, Gewoon of Gedurfd.',
};
function foutTekst(e) {
  const m = String(e?.message || e || '');
  for (const k of Object.keys(FOUTEN)) if (m.includes(k)) return FOUTEN[k];
  if (/fetch|network|Failed/i.test(m)) return 'Geen verbinding. Check je internet en probeer opnieuw.';
  return 'Er ging iets mis: ' + m.slice(0, 120);
}
async function rpc(fn, args = {}) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw error;
  return data;
}

// ---------- iconen ----------
const svg = (d, w = 1.8) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  pauze: svg('<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>'),
  mic: svg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>'),
  vraag: svg('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.4"/><path d="M12 17h.01"/>'),
  terug: svg('<path d="M15 5l-7 7 7 7"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>', 2),
  ster: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.5l2.6 6.1 6.6.5-5 4.3 1.6 6.4L12 16.4l-5.8 3.4 1.6-6.4-5-4.3 6.6-.5z"/></svg>',
  scan: svg('<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><path d="M8 12h8"/>'),
  hand: svg('<path d="M9 11V6.5a1.5 1.5 0 0 1 3 0V11"/><path d="M12 10.5V9a1.5 1.5 0 0 1 3 0v2"/><path d="M15 10.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-.5a6 6 0 0 1-4.6-2.2L5 16.5a1.5 1.5 0 0 1 2.3-2L9 16V11"/>'),
  vink: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 2.2),
  wissel: svg('<path d="M4 8h13l-3-3M20 16H7l3 3"/>'),
  wijs: svg('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>'),
  missie: svg('<rect x="5" y="3.5" width="14" height="17" rx="2"/><path d="M9 8h6M9 12h6M9 16h3"/>'),
  spelers: svg('<circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3.5 19c.6-3 2.8-5 5.5-5s4.9 2 5.5 5M14.5 14.3c.8-.3 1.6-.5 2.5-.5 2.2 0 3.9 1.5 4.4 4"/>'),
  meer: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>',
  duimOp: svg('<path d="M7 11v9H4v-9zM7 11l4-7c1.4 0 2.3 1 2 2.4L12.5 10H18a2 2 0 0 1 2 2.3l-1.1 6A2 2 0 0 1 17 20H7"/>'),
  duimNeer: svg('<path d="M7 13V4H4v9zM7 13l4 7c1.4 0 2.3-1 2-2.4L12.5 14H18a2 2 0 0 0 2-2.3l-1.1-6A2 2 0 0 0 17 4H7"/>'),
  kroon: svg('<path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z"/>', 1.6),
  masker: svg('<path d="M3 7c3-1 6-1 9 1 3-2 6-2 9-1 0 6-2.5 10-5.5 10-1.6 0-2.5-1.5-3.5-1.5S10.1 17 8.5 17C5.5 17 3 13 3 7z"/><circle cx="8.3" cy="10.5" r="1.2"/><circle cx="15.7" cy="10.5" r="1.2"/>'),
  geluid: svg('<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/>'),
  bel: svg('<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>'),
  belUit: svg('<path d="M6 8a6 6 0 0 1 9.3-5M18 8c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0M2 2l20 20"/>', 2),
  verbod: svg('<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>'),
  klok: svg('<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9.5 2.5h5"/>'),
  oog: svg('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>'),
  map: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  tik: svg('<path d="M9 11V6.5a1.5 1.5 0 0 1 3 0V11"/><path d="M12 10.5V9a1.5 1.5 0 0 1 3 0v2"/><path d="M15 10.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-.5a6 6 0 0 1-4.6-2.2L5 16.5a1.5 1.5 0 0 1 2.3-2L9 16V11"/>'),
};
const LOGO = `<svg class="logo" viewBox="0 0 100 100" role="img" aria-label="Logo: dossiermap met een rode stempel BETRAPT!">
<defs>
<linearGradient id="b-kraft" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#E8CB92"/><stop offset="1" stop-color="#C9A464"/></linearGradient>
<linearGradient id="b-kraftd" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#C9A464"/><stop offset="1" stop-color="#A9844A"/></linearGradient>
<filter id="b-sh" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="#2A1A14" flood-opacity="0.35"/></filter>
</defs>
<g transform="translate(50 56) scale(1.06) translate(-50 -56)">
<g transform="rotate(5 50 56)" filter="url(#b-sh)">
<path d="M14 31 a4 4 0 0 1 4 -4 h19 l5 5 h40 a4 4 0 0 1 4 4 v43 a4 4 0 0 1 -4 4 h-64 a4 4 0 0 1 -4 -4z" fill="url(#b-kraftd)"/>
<rect x="21" y="25" width="57" height="40" rx="2" fill="#F6F0E4"/>
<path d="M26 31.5 H70 M26 37.5 H62" stroke="#CFC5B3" stroke-width="2.2" stroke-linecap="round"/>
<rect x="13" y="40" width="74" height="46" rx="4" fill="url(#b-kraft)"/>
<path d="M14 41 H86" stroke="#F4E2B8" stroke-width="1" opacity="0.9"/>
</g>
<g transform="rotate(-12 50 63)" fill="#C2302A">
<rect x="12" y="51" width="76" height="24" rx="5" fill="none" stroke="#C2302A" stroke-width="3.2"/>
<rect x="15.6" y="54.6" width="68.8" height="16.8" rx="3" fill="none" stroke="#C2302A" stroke-width="1"/>
<path transform="translate(18.000 68.142) scale(0.006002 0.006902)" d="M116 0H780C1110 0 1297 -176 1297 -416C1297 -632 1141 -767 962 -774V-790C1124 -823 1239 -941 1239 -1112C1239 -1337 1067 -1490 734 -1490H116ZM469 -285V-647H704C843 -647 929 -572 929 -456C929 -350 855 -285 697 -285ZM469 -876V-1208H680C802 -1208 879 -1145 879 -1045C879 -938 793 -876 674 -876ZM1517 0H2550V-288H1870V-612H2497V-894H1870V-1202H2551V-1490H1517ZM2756 -1202H3207V0H3559V-1202H4010V-1490H2756ZM4232 0H4585V-513H4777L5050 0H5437L5126 -569C5291 -643 5385 -789 5385 -995C5385 -1299 5178 -1490 4842 -1490H4232ZM4585 -792V-1204H4767C4933 -1204 5019 -1134 5019 -995C5019 -856 4933 -792 4768 -792ZM5559 0H5951L6048 -317H6544L6645 0H7041L6529 -1490H6056ZM6131 -587 6151 -651C6200 -820 6244 -1008 6289 -1209C6337 -1009 6386 -821 6438 -651L6458 -587ZM7244 0H7597V-465H7844C8186 -465 8397 -668 8397 -975C8397 -1280 8190 -1490 7854 -1490H7244ZM7597 -744V-1204H7779C7945 -1204 8031 -1115 8031 -975C8031 -837 7945 -744 7780 -744ZM8569 -1202H9020V0H9372V-1202H9823V-1490H8569ZM10136 -469H10456L10482 -1490H10110ZM10296 21C10413 21 10491 -51 10491 -162C10491 -274 10413 -346 10296 -346C10179 -346 10101 -274 10101 -162C10101 -51 10179 21 10296 21Z"/>
</g>
</g>
</svg>`;


// ---------- render ----------
function render() {
  if (S.vasthouden || S.envAnim) { S.renderWacht = true; return; }
  const views = { laden: vLaden, home: vHome, nieuw: () => vNieuw(false), test: () => vNieuw(true), deelnemen: vDeelnemen, speluitleg: vSpeluitleg, profiel: vProfiel, overname: vOvernameWacht, sessie: vSessie, weg: vWeg };
  const ae = document.activeElement, focusId = ae && ae.id;
  const sel = focusId && ae.selectionStart != null ? [ae.selectionStart, ae.selectionEnd] : null;
  const html = S.gesloten ? vGesloten() : (views[S.view] || vHome)();
  document.body.className = /class="screen licht/.test(html.slice(0, 80)) ? 'licht-bg' : /class="feest/.test(html.slice(0, 80)) ? 'feest-bg' : '';
  const test = S.view === 'sessie' && testEigenaar();
  document.body.classList.toggle('testmodus', test);
  $app.innerHTML = (test ? vTestbalk() : '') + html + vKiezen() + vOverlay() + vBetrapScherm() + vUitslag() + vSheet() + vToasts();
  if (focusId) { const el = document.getElementById(focusId); if (el) { el.focus({ preventScroll: true }); if (sel && el.setSelectionRange) try { el.setSelectionRange(...sel); } catch {} } }
  if (S.view === 'sessie' && S.sessie?.status === 'lobby') tekenQR();
  if (typeof histSync === 'function') histSync();
  animeerStapel();
  tik();
}

// Testmodus: wissel van perspectief tussen alle spelers
function vTestbalk() {
  const me = ik();
  return `<div class="testbalk" role="toolbar" aria-label="Testmodus: speel als"><span class="lbl">Test · speel als</span>
    ${actief().map((p) => `<button class="${p.id === me?.id ? 'aan' : ''}" data-a="test-als" data-id="${p.id}" aria-pressed="${p.id === me?.id}">${esc(p.naam)}${p.id === S.sessie.host_id ? ' ★' : ''}</button>`).join('')}</div>`;
}

// Een webapp mag zichzelf niet altijd sluiten; lukt window.close() niet, dan dit scherm.
function vGesloten() {
  return `<main class="screen licht toestemming"><div class="ts-midden"><div class="ts-bel"><span class="ts-ico">${I.vink || I.bel}</span></div>
      <h1>Tot de volgende keer!</h1>
      <p>Je telefoon laat de app niet zelf sluiten. Veeg hem weg via de knop met je open apps.${S.sid ? ' Je avond blijft gewoon bewaard.' : ''}</p></div>
    <div class="foot" style="padding:0 24px 32px"><button class="btn ghost" data-a="app-terug">Terug naar de app</button></div></main>`;
}
function vLaden() { return `<main class="screen"><div class="center-msg"><div class="spinner" role="status" aria-label="Laden"></div></div></main>`; }

function vHome() {
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.navigator.standalone;
  return `<main class="screen licht" style="padding-top:0">
    <div class="home-kop stippen">
      <div style="display:flex;justify-content:flex-end"><button class="iconbtn" data-a="menu" aria-label="Menu">${I.meer}</button></div>
      <div class="home-hero">${LOGO}
        <h1>Betrapt!</h1>
        <p>Iedereen een geheime opdracht. Wie wordt er betrapt voor het dessert?</p>
        <span class="label-feest">Kerstspecial</span></div>
    </div>
    <div class="home-acties">
      ${S.fout ? `<p class="error" role="alert">${esc(S.fout)}</p>` : ''}
      <button class="btn rood" data-a="view" data-v="nieuw">${I.plus}Nieuwe avond starten</button>
      <button class="btn groen-rand" data-a="view" data-v="deelnemen">Aanschuiven met code</button>
      ${S.installPrompt ? `<button class="btn ghost klein" data-a="installeer">App installeren</button>` : ''}
      <p class="foot-note">3 tot 20 spelers · één telefoon per persoon${ios ? '<br>Installeren: Deel-knop › Zet op beginscherm' : ''}</p>
    </div></main>`;
}

// Man/vrouw (voor de juiste woorden, zoals 'zij verdenkt je') en een avatar
function profielKiezer() {
  const f = S.form;
  return `<div class="profiel"><span class="label">Ik ben een</span>
    <div class="seg" role="radiogroup" aria-label="Man of vrouw">${[['m', 'Man'], ['v', 'Vrouw']].map(([k, t]) => `<button role="radio" aria-checked="${f.geslacht === k}" aria-pressed="${f.geslacht === k}" data-a="geslacht" data-val="${k}">${t}</button>`).join('')}</div>
    ${f.geslacht ? `<span class="label" style="margin-top:6px">Kies je avatar</span><div class="av-grid" role="radiogroup" aria-label="Avatar">${Array.from({ length: 20 }, (_, i) => `<button class="av-keus ${f.avatar === i ? 'on' : ''}" role="radio" aria-checked="${f.avatar === i}" aria-label="Avatar ${i + 1}" data-a="avatar" data-i="${i}">${avatarSvg(f.geslacht, i, 52)}</button>`).join('')}</div>` : ''}</div>`;
}
// D21/W31: eetstijl (naam en uitleg uit het blok eetstijlen in missies.json, versie 10)
const EETSTIJLEN = [
  ['gewoon', 'Gewoon diner', 'Iedereen heeft een bord met eten, alles staat tegelijk op tafel.', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M17 3c-1.7 1-3 3-3 6v3h3v9"/></svg>'],
  ['gourmet', 'Gourmet of fondue', 'Er wordt aan tafel zelf gebakken of gedoopt, met pannetjes, een grill of steengrill en schaaltjes met sausjes.', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 12h14v3a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4zM17 13h4M8 4c0 1.5 1 1.5 1 3M12 4c0 1.5 1 1.5 1 3"/></svg>'],
  ['gangen', 'Gangenmenu', 'Er komen gangen na elkaar: voorgerecht, hoofdgerecht, nagerecht.', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 3h12v18H6zM9 8h6M9 12h6M9 16h4"/></svg>'],
  ['buffet', 'Buffet of hapjes', 'Iedereen pakt zelf hapjes of schaaltjes en eet van een bordje.', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 3v14M12 17l-3 4h6z"/><circle cx="12" cy="8" r="3"/></svg>'],
];
function vNieuw(test) {
  const f = S.form, pr = (b) => (b ? 'true' : 'false'), t = f.test;
  const ctx = [['eten', 'Er wordt gegeten'], ['drinken', 'Er wordt gedronken'], ['gastheer', 'Er is een gastheer of -vrouw'], ['kinderen', 'Kinderen aan tafel'], ...(f.thema === 'kerst' ? [['versiering', 'Kerstversiering op tafel']] : [])];
  const soorten = [['praten', 'Praten', 'gesprek sturen, woorden gebruiken'], ['sturen', 'Sturen', 'een ander iets laten zeggen of doen'], ['doen', 'Doen', 'gedrag en spullen op tafel']];
  return `<main class="screen licht">
    <div class="kop-terug kop-menu"><button class="iconbtn" data-a="view" data-v="home" aria-label="Terug">${I.terug}</button><button class="iconbtn" data-a="menu" aria-label="Menu">${I.meer}</button></div>
    <div style="display:flex;align-items:center;gap:10px;padding:0 24px 4px"><h1 class="titel-serif" style="color:${test ? '#5B3FA0' : 'var(--kerstrood)'}">${test ? 'Testomgeving' : 'Nieuwe avond'}</h1><span style="width:24px;height:24px;color:#C99A2E">${I.ster}</span></div>
    <div class="body">
      ${test ? `<div class="test-blok"><span class="test-k">Testinstellingen · alleen nepopdrachten</span>
        <div class="field"><span class="label">Aantal nepspelers</span><div class="stapper"><button data-a="test-aantal" data-d="-1" aria-label="Minder" ${t.aantal <= 2 ? 'disabled' : ''}>−</button><b>${t.aantal}</b><button data-a="test-aantal" data-d="1" aria-label="Meer" ${t.aantal >= 9 ? 'disabled' : ''}>+</button><span>+ jij = ${t.aantal + 1} spelers</span></div></div>
        <div class="field"><span class="label">Beginnen in</span><div class="seg" style="grid-template-columns:1fr 1fr">${[['lobby', 'De lobby'], ['spel', 'Het spel']].map(([k, n]) => `<button data-a="test-begin" data-val="${k}" aria-pressed="${pr(t.begin === k)}">${n}</button>`).join('')}</div></div>
        <div class="toggle-row"><div><b>Uitleg en envelop tonen</b><span>Uit = meteen naar je opdracht</span></div><button class="toggle" data-a="test-uitleg" aria-pressed="${pr(t.uitleg)}" aria-label="Uitleg en envelop tonen"></button></div></div>`
      : `<div class="field"><label class="label" for="f-naam">Naam van de avond</label>
        <input class="input" id="f-naam" data-f="naam" value="${esc(f.naam)}" placeholder="Kerstavond 2026" maxlength="40" autocomplete="off"></div>`}
      <div class="field"><label class="label" for="f-host">Jouw naam aan tafel</label>
        <input class="input" id="f-host" data-f="hostNaam" value="${esc(f.hostNaam)}" placeholder="Bijv. Barry" maxlength="20" autocomplete="given-name"></div>
      <div class="field"><span class="label">Thema</span><div class="tegels">
        <button class="tegel" data-a="set" data-k="thema" data-val="kerst" aria-pressed="${pr(f.thema === 'kerst')}">${f.thema === 'kerst' ? `<span style="color:var(--feestgoud)">${I.ster}</span>` : ''}Kerst</button>
        <button class="tegel" data-a="set" data-k="thema" data-val="algemeen" aria-pressed="${pr(f.thema === 'algemeen')}">${f.thema === 'algemeen' ? `<span style="color:var(--feestgoud)">${I.ster}</span>` : ''}Algemeen</button></div></div>
      <div class="field"><span class="label">Moeilijkheid</span><div class="seg">${['makkelijk', 'gemengd', 'moeilijk'].map((m) => `<button data-a="set" data-k="moeilijkheid" data-val="${m}" aria-pressed="${pr(f.moeilijkheid === m)}">${m[0].toUpperCase() + m.slice(1)}</button>`).join('')}</div></div>
      <div class="field"><span class="label">Wat gebeurt er aan tafel?</span><div class="chips">${ctx.map(([k, t]) => `<button class="chip" data-a="ctx" data-val="${k}" aria-pressed="${pr(f.context.includes(k))}">${t}</button>`).join('')}</div>
        ${f.context.includes('eten') ? `<div class="eet-blok"><div class="eet-kop"><b>Hoe wordt er gegeten?</b><span>kies er één</span></div>
          <div class="eet-tegels" role="radiogroup" aria-label="Hoe wordt er gegeten?">${EETSTIJLEN.map(([k, n, u, ico]) => `<button class="eet-tegel" role="radio" aria-checked="${f.eetstijl === k}" data-a="eetstijl" data-val="${k}">${f.eetstijl === k ? `<span class="eet-vink">${I.vink}</span>` : ''}<span class="eet-ico">${ico}</span><b>${n}</b><small>${u}</small></button>`).join('')}</div>
          <span class="eet-noot">Dan passen de eetopdrachten bij jullie tafel. Alle andere opdrachten blijven gewoon meedoen.</span></div>` : ''}</div>
      <div class="field"><span class="label">Soort opdrachten</span><div class="chips">${soorten.map(([k, t]) => `<button class="chip" data-a="soort" data-val="${k}" aria-pressed="${pr(f.soorten.includes(k))}">${t}</button>`).join('')}</div>
        <span class="hint">${soorten.filter(([k]) => f.soorten.includes(k)).map(([, t, u]) => `${t}: ${u}`).join(' · ')}</span></div>
      <div class="toggle-row"><div><b>Punten tellen</b><span>Uit = alleen gehaald of niet</span></div><button class="toggle" data-a="punten" aria-pressed="${pr(f.punten)}" aria-label="Punten tellen"></button></div>
      ${S.fout ? `<p class="error" role="alert">${esc(S.fout)}</p>` : ''}
    </div>
    <div class="foot"><button class="btn rood" data-a="${test ? 'maak-test' : 'maak'}" ${S.bezig ? 'disabled' : ''}>${S.bezig ? 'Bezig…' : test ? 'Start testavond' : 'Tafel dekken'}</button></div></main>`;
}

function vDeelnemen() {
  const f = S.form, c = (f.code + '    ').slice(0, 4);
  return `<main class="screen licht">
    <div class="kop-terug kop-menu"><button class="iconbtn" data-a="view" data-v="home" aria-label="Terug">${I.terug}</button><button class="iconbtn" data-a="menu" aria-label="Menu">${I.meer}</button></div>
    <div style="display:flex;flex-direction:column;gap:6px;padding:0 24px 4px"><h1 class="titel-serif" style="color:var(--den)">Schuif aan</h1><span style="font-size:15px;color:var(--ink2)">De host heeft de code op zijn scherm.</span></div>
    <div class="body" style="gap:28px;padding-top:24px">
      <div class="field" style="gap:12px"><label class="label" for="c0">Code van de avond</label>
        <div class="codeboxes">${[0, 1, 2, 3].map((i) => `<input class="codebox" id="c${i}" data-code="${i}" aria-label="Letter ${i + 1}" maxlength="1" autocapitalize="characters" autocomplete="off" value="${esc(c[i].trim())}">`).join('')}</div>
        ${S.scannen ? `<video class="scan" id="scan" playsinline muted></video><button class="btn klein licht-rand" data-a="stopscan">Stoppen met scannen</button>`
          : `<button class="btn klein groen-rand" data-a="scan">${I.scan}Scan de QR-code</button>`}</div>
      <div class="field"><label class="label" for="f-sp">Je naam aan tafel</label>
        <input class="input" id="f-sp" data-f="spelerNaam" value="${esc(f.spelerNaam)}" placeholder="Bijv. Fleur" maxlength="20" autocomplete="given-name">
        <span class="hint">Zo heet je in de lijst en bij de onthulling. Je avatar kies je zo meteen.</span></div>
      ${S.fout ? `<p class="error" role="alert">${esc(S.fout)}</p>` : ''}
    </div>
    <div class="foot"><button class="btn rood" data-a="join" ${S.bezig ? 'disabled' : ''}>${S.bezig ? 'Bezig…' : 'Aanschuiven'}</button></div></main>`;
}

function vOvernameWacht() {
  return `<main class="screen licht"><div class="center-msg"><div class="spinner" role="status"></div>
    <h2>Wachten op de host</h2><p>De host moet bevestigen dat jij ${esc(S.overname?.naam)} bent op een nieuw toestel.</p>
    <button class="btn ghost klein" data-a="overname-stop" style="width:auto">Annuleren</button></div></main>`;
}
function vWeg() {
  return `<main class="screen licht"><div class="center-msg"><h2>${esc(S.fout || 'Je zit niet meer aan deze tafel')}</h2>
    <button class="btn rood" data-a="naar-home" style="max-width:280px">Naar het begin</button></div></main>`;
}

// Puntentabel (gelijk aan de database), feedback ronde 2
const TIJDSTAFFEL = [['+8', '0–5 min'], ['+7', '6–10'], ['+6', '11–15'], ['+5', '16–20'], ['+4', 'later']];
const BETRAPPUNTEN = [['Jij riep als eerste Betrapt! en het klopt', '+6', 'plus'], ['Jij zag het ook en het klopt', '+2', 'plus'],
  ['Jij riep als eerste Betrapt! en het klopt niet', '−3', 'min'], ['Jij zag het ook en het klopt niet', '−2', 'min'],
  ['Jij bent betrapt', '−5', 'min'], ['Je opdracht is niet af als de tijd om is', '−3', 'min']];
const ALLEPUNTEN = [...BETRAPPUNTEN.slice(0, 5), ['Je zei Mooi niet!, maar het klopte wel', '−5', 'min'], BETRAPPUNTEN[5],
  ['Andere opdracht: eerste wissel bij een nieuwe opdracht', '0', 'nul'], ['Andere opdracht: elke wissel daarna', '−1', 'min'],
  ['Kan niet, met een goede reden', '0', 'nul'], ['Kan niet, maar de host vindt het onzin', '−3', 'min']];
const DOE_VERBODEN = [
  ['Nep doen', 'Expres iets geks doen om de rest op een dwaalspoor te zetten. Dan wordt betrappen een gok.'],
  ['Op elkaars scherm kijken', 'Je opdracht is alleen voor jou. Wie meekijkt, weet het antwoord al.'],
  ['Je opdracht verklappen', 'Pas vertellen als je terecht betrapt bent. Anders weet de tafel het zonder dat iemand het verdiende.'],
  ['Iemand dwarszitten', 'Expres zorgen dat de opdracht van een ander niet lukt, bijvoorbeeld door iets van tafel te halen.'],
  ['Doorwerken tijdens een betrapping', 'Dan kijkt iedereen naar één persoon. Wacht tot het weer rustig is; je klok staat toch stil.'],
];
const staffelHtml = () => `<div class="staffel">${TIJDSTAFFEL.map(([p, m], i) => `<div class="${i === 0 ? 'top' : ''}"><b>${p}</b><span>${m}</span></div>`).join('')}</div>`;
const betrapTabel = (rijen = BETRAPPUNTEN) => `<div class="ptabel">${rijen.map(([a, b, k]) => `<div><span>${a}</span><b class="${k}">${b}</b></div>`).join('')}</div>`;

function vSpeluitleg() {
  const stappen = [
    ['Je kiest een opdracht.', 'Eerst kies je Rustig, Gewoon of Gedurfd. Dan krijg je je opdracht: iets kleins wat je aan tafel moet doen of zeggen, zonder dat het opvalt. Houd de strook onder je dossier vast om hem te lezen. Laat je los, dan gaat het dossier weer dicht.'],
    ['Gelukt? Geflikt!', 'Druk op Geflikt! en tik aan wie het zagen gebeuren. Je kiest meteen een nieuwe opdracht. Hoe sneller je er een flikt, hoe meer hij oplevert.'],
    ['Zie je iemand bezig?', 'Druk onder zijn naam op Betrapt! en zeg hardop wat je denkt dat hij doet. Het spel ligt dan stil: bij iedereen gaat de zoemer en opent een groot scherm. Zag jij het ook? Druk op Ik zag het ook! Pas na de uitslag kan er weer iemand betrapt worden.'],
    ['Betrapt? Eerlijk zijn.', 'Wie betrapt wordt, kiest zelf: Je hebt me! of Mooi niet!. Had de ander gelijk, dan kost het je 5 punten. Na een minuut krijg je een nieuwe opdracht en speel je gewoon verder.'],
    ['Na 45 minuten: de onthulling.', 'Alle dossiers gaan open. Iedereen ziet alle opdrachten, wie wie betrapte en elke keer dat iemand Mooi niet! zei. Wie loog, wordt alsnog gepakt.'],
  ];
  return `<main class="screen">
    <div class="kop-terug"><button class="iconbtn" data-a="speluitleg-terug" aria-label="Sluiten">${I.terug}</button></div>
    <article class="speluitleg">
      <span class="typ" style="font-size:12px;letter-spacing:1px;color:#B9AC92">DOSSIER 0000 · SPELREGELS</span>
      <h1>Zo speel je Betrapt!</h1>
      <div class="doel"><span class="typ k">HET DOEL</span><b>Als de 45 minuten om zijn, heb jij de meeste punten.</b>
        <span>Daar zijn twee wegen naartoe: stiekem je geheime opdrachten uitvoeren, en de anderen betrappen als zij met die van hen bezig zijn. Je kunt dus ook winnen als je zelf niet zo snel bent, zolang je goed oplet.</span></div>
      <h2>Zo gaat een avond</h2>
      <ol class="stappen">${stappen.map(([k, t], i) => `<li><span class="nr">${i + 1}</span><span><b>${k}</b> ${t}</span></li>`).join('')}</ol>
      <h2>Rustig, Gewoon of Gedurfd</h2>
      <p>Voor elke nieuwe opdracht kies je zelf hoe spannend hij mag zijn. Ook als je wisselt.</p>
      <div class="verboden niveaus">${NIVEAUS.map(([, t, u]) => `<div><b>${t}</b><span>${u}</span></div>`).join('')}</div>
      <p>Ze zijn alle drie evenveel punten waard, en niemand ziet wat je koos. Je opdrachtklok begint pas als je kiest, maar de 45 minuten lopen door. Is een niveau op, dan krijg je een opdracht die er het dichtst bij zit.</p>
      <h2>Wanneer ben je echt betrapt?</h2>
      <p>Als iemand de kern van je opdracht raadt. Het hoeft niet woord voor woord te kloppen.</p>
      <p>Net op Geflikt! gedrukt? Dan is die opdracht meteen veilig. Roept iemand daarna Betrapt!, dan gaat het om je nieuwe opdracht. Bedoelen ze de vorige, kies dan Mooi niet!</p>
      <div class="vb"><span>Opdracht: “Leg mes en vork omgewisseld tot het eerste gerecht op je bord ligt.”</span><span>Iemand zegt: “Jouw vork ligt aan de verkeerde kant!” Dan ben je betrapt.</span></div>
      <h2>Lukt je opdracht niet?</h2>
      <p><b>Kan niet.</b> Staat wat je nodig hebt niet op tafel, is het moment voorbij of past de opdracht niet bij je profiel? Druk op Kan niet en kies waarom. Je krijgt meteen een andere, en dat kost niks. Niemand krijgt er een melding van. Bij de onthulling ziet de host je reden. Vindt hij hem onzin, dan kost het je 3 punten.</p>
      <p><b>Andere opdracht.</b> Heb je gewoon geen zin in deze? Wissel hem. De eerste wissel is gratis, daarna kost elke wissel 1 punt. Krijg je een nieuwe opdracht na Geflikt!, na betrapt of na Kan niet? Dan is je eerste wissel weer gratis. Een opdracht die je door wisselen kreeg, telt niet als nieuw. Bij de onthulling ziet iedereen ook welke opdrachten je hebt gewisseld.</p>
      <p>Loopt er net een betrapping tegen jou? Dan kun je niet wisselen. Eerst kiezen: Je hebt me! of Mooi niet!.</p>
      <h2>De laatste 10 minuten</h2>
      <p>Zie je de timer rood worden? Dan zijn de laatste 10 minuten begonnen. Er komen geen nieuwe opdrachten meer bij, ook niet als je nog moest kiezen, en wisselen kan niet meer. Een opdracht die aan het eind nog openstaat kost 3 punten. Flik hem dus nog snel, of druk op Kan niet als hij echt niet lukt. Betrappen kan tot de laatste seconde.</p>
      <h2>Punten</h2>
      <p>Elke opdracht is evenveel waard, ook een Gedurfde. Wat telt is hoe snel je hem flikt, gerekend vanaf het moment dat je hem kreeg.</p>
      ${staffelHtml()}
      ${betrapTabel(ALLEPUNTEN)}
      <p>Tijdens een betrapping staat ieders opdrachtklok stil. Een lange discussie kost je dus geen punten. De 45 minuten van het spel lopen wel door.</p>
      <p>Zei iemand Mooi niet! terwijl het wel klopte? Bij de onthulling wordt dat rechtgezet: wie betrapte of meedeed, krijgt alsnog de punten alsof het meteen goed was gegaan.</p>
      <h2>Niet toegestaan</h2>
      <div class="verboden">${DOE_VERBODEN.map(([w, r]) => `<div><b>${w}</b><span>${r}</span></div>`).join('')}</div>
      <div class="wel-prima"><b>Wel prima</b><span>Een foto op je eigen telefoon laten zien of even iets opzoeken. Dat is geen meekijken.</span></div>
    </article></main>`;
}

// ----- in een sessie -----
function vSessie() {
  const s = S.sessie;
  if (!s) return vLaden();
  if (s.status === 'lobby') return ik() && !ik().gereed ? vOpstart() : vLobby();
  if (s.status === 'spel') {
    if (!s.gestart_op) {   // W22: iedereen leest de uitleg; pas als iedereen Gereed is begint het spel
      if (!ik()?.uitleg_klaar && !heeftCeremonie() && S.uitlegStap < 5) return vUitleg();
      if (!ik()?.uitleg_klaar) uitlegGereed();
      return vUitlegWacht();
    }
    if (!heeftCeremonie() && !(S.missie?.status === 'klaar' && !S.missie.heeft_missie)) return vEnvelop();
    return vSpel();
  }
  if (s.status === 'onthulling') return isHost() ? vOnthullingHost() : vOnthullingSpeler();
  return vScorebord();
}

// Opstartscherm in de groep: elke speler loopt zijn instellingen door en drukt op Gereed.
// Pas als iedereen gereed is, kan de host de opdrachten uitdelen.
const OPSTART = ['avatar', 'geluid', 'meldingen', 'beperkingen'];
function vOpstart() {
  const stap = Math.min(S.opstart || 0, OPSTART.length - 1), w = OPSTART[stap], laatste = stap === OPSTART.length - 1, f = S.form;
  let kop, tekst, inhoud;
  if (w === 'avatar') {
    kop = 'Wie zit hier aan tafel?'; tekst = 'Zo zien de anderen je in de lijst en bij de onthulling.';
    inhoud = profielKiezer();
  } else if (w === 'geluid') {
    if (!geluidAan()) ls.set('geluid', 'aan');   // W25: in het opstartscherm staat het geluid altijd aan
    kop = 'Kies je zoemer'; tekst = 'Roept iemand <b>Betrapt!</b>, dan gaat bij iedereen aan tafel de zoemer af, elk met zijn eigen geluid. Je hebt er altijd één.';
    inhoud = `<span class="label" style="margin-top:6px">Tik om te horen en te kiezen</span>${zoemerKeuze()}
      <div class="oz-tip"><span><b>Zet het volume van je telefoon flink hoger.</b> Dat kan de app niet zelf.</span></div>`;
  } else if (w === 'meldingen') {
    const st = pushKan() ? Notification.permission : 'kan_niet', aan = meldingenAan();
    kop = 'Meldingen'; tekst = 'Betrapt met je telefoon in je zak? Dan krijg je een melding die blijft staan en elke 15 seconden terugkomt, tot je erop tikt.';
    inhoud = aan ? `<div class="oz-status ok">${I.vink}<span><b>Meldingen staan aan.</b> Je mist niks.</span></div>`
      : st === 'kan_niet' ? `<div class="oz-status">${I.bel}<span><b>Kan hier nog niet.</b> Zet Betrapt! eerst op je beginscherm: Deel › Zet op beginscherm.</span></div>`
      : st === 'denied' ? `<div class="oz-status">${I.belUit}<span><b>Geblokkeerd.</b> Zet ze aan via Instellingen › Apps › Betrapt! (of je browser) › Meldingen.</span></div>`
      : `<button class="btn groen-rand" data-a="opstart-meldingen">${I.bel}Meldingen toestaan</button>`;
    inhoud += `<section class="oz-popup"><h2>Op Android: maak er een pop-up van</h2>
        <div class="oz-voorbeeld" role="img" aria-label="Voorbeeld van een melding: Je bent betrapt! Tik om te reageren."><span class="oz-vb-ico">${I.bel}</span><span class="oz-vb-t"><b>Je bent betrapt!</b><span>Tik om te reageren</span></span><small>nu</small></div>
        <ol>${['Houd een melding van Betrapt! <b>ingedrukt</b>.', 'Tik op het <b>tandwiel</b> of op Instellingen.', 'Zet <b>Pop-up</b> of <b>Belangrijk</b> aan, met geluid en trillen.'].map((t, i) => `<li><span class="nr">${i + 1}</span><span>${t}</span></li>`).join('')}</ol>
        <small>Nog geen melding gehad? Ga naar Instellingen › Apps › Betrapt! (of Chrome) › Meldingen.</small></section>
      <p class="oz-noot"><b>Hoor je de zoemer altijd?</b> Als de app open is wel, ook op de achtergrond. Is hij helemaal dicht, dan hoor je alleen het meldingsgeluid van je telefoon.</p>`;
  } else {
    const mijn = ls.get('beperkingen', []) || [];
    kop = 'Waar moeten we rekening mee houden?'; tekst = 'Vink aan wat voor jou geldt. Je krijgt dan geen opdrachten die daar niet bij passen, en niemand krijgt een opdracht waarbij dat met jou moet. Alleen jij ziet dit.';
    inhoud = `<div class="pf-lijst">${BEPERKINGEN.map(([k, t, u]) => `<button class="pf-rij" role="checkbox" aria-checked="${mijn.includes(k)}" data-a="beperking" data-val="${k}"><span class="pf-vink">${mijn.includes(k) ? I.vink : ''}</span><span><b>${t}</b><small>${u}</small></span></button>`).join('')}</div>
      <p class="pf-noot">Niks van toepassing? Dan vink je niks aan.</p>`;
  }
  const kanVerder = w !== 'avatar' || f.geslacht;
  return `<main class="screen licht opstart">
    <div class="kop-terug" style="justify-content:space-between;padding-bottom:0">
      <span class="oz-avond">${esc(S.sessie.naam)}</span>
      <button class="iconbtn" data-a="menu" aria-label="Menu">${I.meer}</button></div>
    <div class="oz-stappen" aria-label="Stap ${stap + 1} van ${OPSTART.length}">${OPSTART.map((_, i) => `<i class="${i < stap ? 'af' : i === stap ? 'nu' : ''}"></i>`).join('')}<span>Stap ${stap + 1} van ${OPSTART.length}</span></div>
    <div class="body">
      <h1 class="titel-serif" style="color:var(--kerstrood)">${kop}</h1>
      <p class="pf-p">${tekst}</p>
      ${inhoud}
      ${S.fout ? `<p class="error" role="alert">${esc(S.fout)}</p>` : ''}
    </div>
    <div class="foot">
      <button class="btn rood" data-a="${laatste ? 'opstart-gereed' : 'opstart-verder'}" ${!kanVerder || S.bezig ? 'disabled' : ''}>${laatste ? `${I.vink}Gereed` : 'Volgende'}</button>
      ${!kanVerder ? '<p class="foot-note">Kies eerst man of vrouw en een avatar.</p>' : ''}
      ${stap > 0 ? '<button class="btn ghost klein" data-a="opstart-vorige">Terug</button>' : `<button class="btn ghost klein" style="color:var(--ink2)" data-a="${echteHost() ? 'annuleer' : 'verlaat'}">${echteHost() ? 'Avond annuleren' : 'Verlaten'}</button>`}
    </div></main>`;
}

// Toestemmingsschermen bij het openen van de app, vóór je een avond start of aanschuift.
// Meldingen alleen als ze uit staan; geluid elke keer, tenzij 'niet meer tonen' is aangevinkt.
const START = { meldingen: false, geluid: false, profiel: false };
function startScherm() {
  if (!START.meldingen && pushKan() && Notification.permission !== 'granted') return vToestemming();
  if (!START.geluid && !ls.get('geluid.verberg')) return vGeluidVraag();
  if (!START.profiel && !ls.get('profiel.gezien')) return vProfiel(true);
  return '';
}
// D13: beperkingen (W15), alleen voor jou; onthouden op deze telefoon
const BEPERKINGEN = [['eten', 'Ik eet niet mee', 'Geen opdrachten met eten.'], ['drinken', 'Ik heb geen drankje', 'Geen opdrachten met je glas.'],
  ['vlees', 'Ik eet geen vlees', 'Geen opdrachten met vlees.'], ['vis', 'Ik eet geen vis', 'Geen opdrachten met vis.'],
  ['reiken', 'Reiken of spullen verplaatsen lukt me niet goed', 'Niets over tafel aangeven, schuiven of bij iemand neerleggen.'],
  ['bord', 'Liever niemand aan mijn bord', 'Anderen krijgen geen opdracht waarbij ze aan jouw eten komen.']];
function vProfiel(start) {
  const mijn = ls.get('beperkingen', []) || [], donker = !start && S.view !== 'sessie' && S.sid && ['spel', 'onthulling', 'scorebord'].includes(S.sessie?.status);
  return `<main class="screen ${donker ? 'pf-donker' : 'licht'} profiel-scherm">
    <div class="kop-terug" style="justify-content:space-between"><span class="pf-stempel">ALLEEN VOOR JOU</span>${start ? `<button class="btn ghost klein" style="width:auto" data-a="profiel-klaar">Overslaan</button>` : `<button class="iconbtn" data-a="profiel-klaar" aria-label="Terug">${I.terug}</button>`}</div>
    <div class="body">
      <h1 class="titel-serif pf-titel">Waar moeten we rekening mee houden?</h1>
      <p class="pf-p">Vink aan wat voor jou geldt. Je krijgt dan geen opdrachten die daar niet bij passen, en niemand krijgt een opdracht waarbij dat met jou moet. Niemand anders ziet wat je hier aanvinkt.</p>
      <div class="pf-lijst">${BEPERKINGEN.map(([k, t, u]) => `<button class="pf-rij" role="checkbox" aria-checked="${mijn.includes(k)}" data-a="beperking" data-val="${k}"><span class="pf-vink">${mijn.includes(k) ? I.vink : ''}</span><span><b>${t}</b><small>${u}</small></span></button>`).join('')}</div>
      <p class="pf-noot">Onthouden op deze telefoon. Aanpassen kan altijd via het menu (⋯).</p>
    </div>
    <div class="foot"><button class="btn rood" data-a="profiel-klaar">${start ? 'Klaar, naar de tafel' : 'Klaar'}</button></div></main>`;
}
async function zetBeperkingen(sid) {
  if (!sid) return;
  try { await rpc('zet_beperkingen', { p_sessie: sid, p_beperkingen: ls.get('beperkingen', []) || [] }); } catch (e) { console.warn('beperkingen', e); }
}
function vToestemming() {
  if (Notification.permission === 'denied') return `<main class="screen licht toestemming">
    <div class="ts-midden"><div class="ts-bel"><span class="ts-ico">${I.bel}</span><span class="ts-stempel">UIT</span></div>
      <h1>Meldingen staan uit</h1>
      <p>Je mist dan wie er <b>Betrapt!</b> roept als je telefoon op slot is. De app mag ze niet zelf aanzetten.</p>
      <div class="ts-kaart"><span><b>Zo zet je ze aan:</b> Instellingen van je telefoon › Apps › Betrapt! (of je browser) › Meldingen › Aan.</span>
        <span>Daarna de app opnieuw openen.</span></div></div>
    <div class="foot" style="padding:0 24px 32px"><button class="btn rood" data-a="meldingen-later">Verder</button></div></main>`;
  return `<main class="screen licht toestemming">
    <div class="ts-midden"><div class="ts-bel"><span class="ts-ico">${I.bel}</span><span class="ts-stempel">BETRAPT!</span></div>
      <h1>Mag Betrapt! je waarschuwen?</h1>
      <p>Roept iemand <b>Betrapt!</b>, dan trilt je telefoon en krijg je een melding, ook als hij op slot in je zak zit. Zo mis je geen enkele betrapping, en zeker niet die van jezelf.</p>
      <div class="ts-kaart"><span><b>Iemand betrapt een ander:</b> één trilling en een melding. Zag jij het ook? Dan tik je erop.</span>
        <span><b>Jij bent betrapt:</b> je telefoon trilt elke 15 seconden tot je kiest.</span></div></div>
    <div class="foot" style="padding:0 24px 32px"><button class="btn rood" data-a="meldingen-aan">Ja, waarschuw me</button>
      <button class="btn ghost klein" data-a="meldingen-later">Liever niet</button>
      <span class="ts-noot">Op een iPhone werkt dit alleen als Betrapt! op je beginscherm staat (Deel › Zet op beginscherm).</span></div></main>`;
}

function vGeluidVraag() {
  return `<main class="screen licht toestemming">
    <div class="ts-midden"><div class="ts-bel"><span class="ts-ico">${I.geluid}</span><span class="ts-stempel">BZZZT!</span></div>
      <h1>Mag Betrapt! geluid maken?</h1>
      <p>Druk je op <b>Betrapt!</b>, dan klinkt er een korte zoemer op jouw telefoon. Alleen bij jou, niet bij de anderen. Bij de onthulling hoor je de stempels en een feestje.</p>
      <div class="ts-kaart"><span><b>Zet het volume van je telefoon wat hoger.</b> Dat kan de app niet zelf.</span>
        <span><b>iPhone op stil?</b> De geluiden van Betrapt! spelen dan toch.</span></div></div>
    <div class="foot" style="padding:0 24px 32px"><button class="btn rood" data-a="geluid-aan">Ja, geluid aan</button>
      <button class="btn ghost klein" data-a="geluid-uit">Liever stil</button>
      <label class="ts-vink"><input type="checkbox" id="geluid-verberg"> Niet meer tonen</label>
      <span class="ts-noot">Je kunt het geluid later aan- of uitzetten in het menu (⋯).</span></div></main>`;
}

function hostBanners() {
  if (!isHost()) return '';
  let h = '';
  for (const o of S.overnames.filter((x) => x.status === 'open')) {
    h += `<div class="banner"><p><b>${esc(naam(o.speler_id))}</b> wil verder op een nieuw toestel.</p>
      <button class="pill" data-a="overname-ja" data-id="${o.id}">Goed</button><button class="pill" data-a="overname-nee" data-id="${o.id}">Nee</button></div>`;
  }
  if (S.sessie.host_melding) h += `<div class="banner"><p>${esc(S.sessie.host_melding)}</p><button class="pill" data-a="melding-weg">Oké</button></div>`;
  return h;
}

function vLobby() {
  const s = S.sessie, me = ik(), host = isHost(), sp = actief();
  const nietKlaar = sp.filter((p) => !p.gereed), wacht = nietKlaar.map((p) => p.naam);
  const wachtTekst = wacht.length === 1 ? `${esc(wacht[0])} is nog bezig met de instellingen.` : `${esc(wacht.slice(0, -1).join(', '))} en ${esc(wacht.at(-1))} zijn nog bezig met de instellingen.`;
  return `<main class="screen licht">
    <div class="lobby-kaart stippen">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span class="naam-avond">${esc(s.naam)}</span>
        <span style="display:flex;align-items:center;gap:4px">${host ? '<span class="badge-host">Host</span>' : ''}<button class="iconbtn" style="color:var(--creme)" data-a="menu" aria-label="Menu">${I.meer}</button></span></div>
      <div style="display:flex;align-items:center;gap:18px">
        <div class="qr" id="qr" role="img" aria-label="QR-code om aan te schuiven"></div>
        <div style="display:flex;flex-direction:column;gap:4px"><span style="font-size:13px;color:#FBE7DA">Code</span><span class="bigcode">${esc(s.code)}</span><span style="font-size:13px;color:#FBE7DA">Scan of typ de code</span></div>
      </div>
      <span aria-hidden="true" style="position:absolute;right:18px;bottom:16px;width:34px;height:34px;color:var(--feestgoud);opacity:.7;transform:rotate(14deg)">${I.ster}</span>
    </div>
    ${hostBanners()}
    <div class="sectie"><h2>Aan tafel</h2><span>${plural(sp.length, 'speler', 'spelers')}</span></div>
    <div class="raster" style="flex-grow:1">
      ${sp.map((p, i) => { const tik = host && p.id !== me?.id; return `<${tik ? `button data-a="spelermenu" data-id="${p.id}" aria-label="Opties voor ${esc(p.naam)}" style="font:inherit;color:inherit;text-align:left"` : 'div'} class="speler-kaart">${ini(p, i)}<span class="naam">${esc(p.naam)}${p.id === me?.id ? ' <span style="font-weight:400;color:var(--ink2)">(jij)</span>' : ''}</span>
        ${p.gereed ? `<span class="gr-tag ok" role="img" aria-label="gereed" title="gereed">${I.vink}</span>` : '<span class="gr-tag" role="img" aria-label="nog bezig" title="nog bezig"><i></i><i></i><i></i></span>'}</${tik ? 'button' : 'div'}>`; }).join('')}
      ${sp.length < 20 ? `<div class="speler-kaart leeg"><span class="ini" style="border:1.5px dashed #D9C6AA"></span>Nog iemand?</div>` : ''}
    </div>
    <div class="foot">
      ${S.fout ? `<p class="error" role="alert">${esc(S.fout)}</p>` : ''}
      ${host ? `<button class="btn rood" data-a="start" ${sp.length < 3 || nietKlaar.length || S.bezig ? 'disabled' : ''}><span style="width:20px;height:20px;color:var(--feestgoud)">${I.ster}</span>${S.bezig ? 'Opdrachten uitdelen…' : 'Deel de opdrachten uit'}</button>
        <p class="foot-note">${sp.length < 3 ? `Nog ${3 - sp.length} speler${3 - sp.length === 1 ? '' : 's'} nodig.` : nietKlaar.length ? `Wachten tot iedereen gereed is. ${wachtTekst}` : 'Iedereen is gereed. Eerst een korte uitleg, dan je opdracht. Daarna wordt je scherm donker en discreet.'}</p>`
        : `<div style="display:flex;align-items:center;justify-content:center;gap:10px;color:var(--ink2);font-size:14px;padding:12px"><div class="spinner" style="width:18px;height:18px;border-width:2px"></div>${nietKlaar.length ? `Je bent gereed. ${wachtTekst}` : 'Iedereen is gereed. Wachten tot de host de opdrachten uitdeelt…'}</div>`}
      <button class="btn ghost klein" data-a="opstart-terug">Mijn instellingen aanpassen</button>
      ${echteHost() ? `<button class="btn ghost klein" style="color:var(--kerstrood)" data-a="annuleer">Avond annuleren</button>` : `<button class="btn ghost klein" style="color:var(--ink2)" data-a="verlaat">Verlaten</button>`}
    </div></main>`;
}

// ----- uitleg 1-3 en envelop -----
function vUitleg() {
  const i = S.uitlegStap, N = 5;
  const stapjes = `<div class="stapjes" aria-label="Stap ${i + 1} van ${N}">${Array.from({ length: N }, (_, j) => `<i class="${j === i ? 'aan' : ''}"></i>`).join('')}</div>`;
  const kop = `<div style="display:flex;align-items:center;justify-content:space-between;height:44px">${stapjes}${i < N - 1 ? `<button class="btn ghost klein" style="width:auto;padding:0 4px" data-a="uitleg-klaar">Overslaan</button>` : ''}</div>`;
  const kicker = `<span class="kicker" style="margin-top:8px">Zo werkt het · ${i + 1} van ${N}</span>`;
  const h1 = (t) => `<h1 class="titel-serif" style="font-size:32px;margin-top:6px">${t}</h1>`;
  const kaart = (ico, kop, tekst) => `<div class="uitleg-kaart"><span class="ico">${ico}</span><span><b>${kop}</b><span>${tekst}</span></span></div>`;
  let inhoud = '', knop = '';
  if (i === 0) {
    inhoud = `${kicker}${h1('Zo speel je Betrapt!')}
      <p class="uitleg-p"><b>Het doel:</b> na 45 minuten de meeste punten hebben. Je krijgt geheime opdrachten die je stiekem aan tafel uitvoert, en ondertussen probeer je de anderen te betrappen. Zij zijn namelijk ook bezig.</p>
      <div class="uitleg-kaarten">${kaart(I.map, 'Stiekem je opdracht doen', 'Lukt het zonder dat iemand iets doorheeft? Dan krijg je punten, en meteen een nieuwe opdracht. Je kiest steeds zelf: Rustig, Gewoon of Gedurfd.')}
        ${kaart(I.oog, 'De anderen betrappen', 'Zie je iemand iets vreemds doen? Dan roep je Betrapt! en druk je op de knop. Ook zo win je punten.')}
        ${kaart(I.klok, '45 minuten', 'In de laatste 10 komen er geen nieuwe opdrachten meer bij. Daarna gaan alle dossiers open. Degene met de meeste punten wint.')}</div>`;
    knop = `<button class="btn rood" data-a="uitleg-volgende">Volgende: je opdracht</button>`;
  } else if (i === 1) {
    inhoud = `${kicker}${h1('Je opdracht')}
      <div class="mock"><div class="vak ds-mock"><span class="typ" style="font-size:11px;letter-spacing:1px;color:#B9AC92">DOSSIER 0427 · <span style="color:#C9483D">GEHEIM</span></span><span class="balk" style="width:80%;background:#3A3328"></span><span class="balk" style="width:60%;background:#3A3328"></span>
        <span style="display:flex;align-items:center;justify-content:center;gap:8px;font-size:12px;color:#D9CBB0;border-top:1px dashed #4A4234;padding-top:8px"><span style="width:16px;height:16px">${I.hand}</span>Houd hier vast om te lezen</span><span class="nr" style="position:absolute;right:-6px;top:-6px">1</span></div>
        <div class="knopjes"><span style="background:var(--goud);color:var(--op-goud)">Geflikt!<span class="nr">2</span></span></div>
        <div class="knopjes drie-k"><span>Kan niet<span class="nr">3</span></span><span>Andere opdracht<small>nu gratis</small><span class="nr">4</span></span></div></div>
      <ol class="punten-lijst"><li><span class="nr">1</span><span><b>Lezen.</b> Houd de strook onder je dossier vast. Je opdracht staat erboven, zolang je vasthoudt.</span></li>
        <li><span class="nr">2</span><span><b>Gelukt?</b> Druk op Geflikt! en tik aan wie erbij waren. Je kiest meteen een nieuwe: Rustig, Gewoon of Gedurfd.</span></li>
        <li><span class="nr">3</span><span><b>Lukt echt niet?</b> Druk op Kan niet en kies waarom. Dat kost niks.</span></li>
        <li><span class="nr">4</span><span><b>Geen zin in deze?</b> Wissel hem. De eerste keer is gratis, daarna kost het 1 punt. Na Geflikt!, betrapt of Kan niet wissel je weer 1 keer gratis.</span></li></ol>`;
    knop = `<button class="btn rood" data-a="uitleg-volgende">Volgende: betrappen</button>`;
  } else if (i === 2) {
    inhoud = `${kicker}${h1('Iemand betrappen')}
      <div class="mock"><div class="mock-tegels">
        <div><span class="i">J</span><span>Joris</span><span class="k1">Betrapt!</span><span class="nr">1</span></div>
        <div><span class="i">F</span><span>Fleur</span><span class="k2">Ik zag het ook!</span><span class="nr">2</span></div>
        <div><span class="i">M</span><span>Mehmet</span><span class="k1">Betrapt!</span></div></div>
        <div class="twee" style="position:relative"><span class="btn klein toegeven" style="height:38px;font-size:13px">Je hebt me!</span><span class="btn klein licht-knop" style="height:38px;font-size:13px">Mooi niet!</span><span class="nr" style="position:absolute;right:-6px;top:-8px">3</span></div></div>
      <ol class="punten-lijst"><li><span class="nr">1</span><span><b>Zie je iemand bezig?</b> Druk onder zijn naam op Betrapt! en zeg hardop wat je denkt dat hij doet.</span></li>
        <li><span class="nr">2</span><span><b>Het spel ligt stil.</b> Bij iedereen gaat de zoemer en opent een groot scherm. Zag jij het ook? Druk op Ik zag het ook! Tot de uitslag kan niemand een ander betrappen.</span></li>
        <li><span class="nr">3</span><span><b>De verdachte kiest.</b> Je hebt me! kost hem 5 punten, en na een minuut krijgt hij een nieuwe opdracht. Mooi niet! betekent: gewoon doorspelen.</span></li></ol>
      <p class="uitleg-p klein">De kern raden is genoeg, het hoeft niet woord voor woord. En liegen loont niet: bij de onthulling komt het uit en wordt het rechtgezet.</p>`;
    knop = `<button class="btn rood" data-a="uitleg-volgende">Volgende: punten</button>`;
  } else if (i === 3) {
    inhoud = `${kicker}${h1('Zo verdien je punten')}
      <b class="uitleg-sub">Je opdracht geflikt</b><span class="uitleg-p klein" style="margin:2px 0 0">Elke opdracht is evenveel waard: hoe sneller, hoe meer. Rustig, Gewoon of Gedurfd maakt niet uit. De klok loopt vanaf het moment dat je hem kreeg.</span>
      ${staffelHtml()}
      <b class="uitleg-sub">Betrappen en betrapt worden</b>
      ${betrapTabel()}
      <p class="uitleg-p klein">Andere opdracht: eerste wissel gratis, daarna −1. Na Geflikt!, betrapt of Kan niet wissel je weer 1 keer gratis. Kan niet: gratis, tenzij de host je reden bij de onthulling onzin vindt (−3). Mooi niet! gezegd terwijl het klopte? Dat kost je 5.</p>`;
    knop = `<button class="btn rood" data-a="uitleg-volgende">Volgende: wat niet mag</button>`;
  } else {
    const kort = [['Nep doen', 'Expres iets geks doen om de rest op een dwaalspoor te zetten.'], ['Op elkaars scherm kijken', 'Je opdracht is alleen voor jou.'],
      ['Je opdracht verklappen', 'Pas vertellen als je terecht betrapt bent.'], ['Iemand dwarszitten', 'Expres zorgen dat de opdracht van een ander niet lukt.'],
      ['Doorwerken tijdens een betrapping', 'Dan kijkt iedereen naar één persoon. Wacht tot het weer rustig is; je klok staat toch stil.']];
    inhoud = `${kicker}${h1('Wat niet mag')}
      <p class="uitleg-p">Het spel is alleen leuk als iedereen eerlijk speelt. Dus:</p>
      <div class="uitleg-kaarten">${kort.map(([k, t]) => kaart(I.verbod, k, t)).join('')}</div>
      <p class="uitleg-p klein"><b>Wel prima:</b> een foto op je eigen telefoon laten zien of even iets opzoeken. Dat is geen meekijken.</p>
      <p class="uitleg-p klein" style="text-align:center">Alles teruglezen kan tijdens het spel via het menu (⋯).</p>`;
    knop = `<button class="btn rood" data-a="uitleg-klaar">${I.vink}Gereed</button><span class="uitleg-gereed-noot">Het spel begint zodra iedereen op Gereed heeft gedrukt.</span>`;
  }
  return `<main class="screen licht uitleg-slide">${kop}${inhoud}<div style="flex-grow:1;min-height:18px"></div>${knop}</main>`;
}

function uitlegGereed() {
  if (uitlegGereed.bezig === S.sid) return; uitlegGereed.bezig = S.sid;
  rpc('uitleg_gereed', { p_sessie: S.sid }).then(laadNu).catch((e) => { uitlegGereed.bezig = null; toast(foutTekst(e)); });
}
function vUitlegWacht() {
  const sp = actief().slice().sort((a, b) => a.volgnr - b.volgnr), klaar = sp.filter((p) => p.uitleg_klaar).length;
  const wachtLang = (nu() - (vUitlegWacht.sinds ??= nu())) > 60000;
  return `<main class="screen licht uitleg-wacht">
    <div class="kop-terug" style="justify-content:flex-end"><button class="iconbtn" data-a="menu" aria-label="Menu">${I.meer}</button></div>
    <div class="body" style="align-items:center;text-align:center">
      <span class="stempel-wacht">GEREED</span>
      <h1 class="titel-serif" style="color:var(--kerstrood)">Even wachten op de rest</h1>
      <p class="pf-p">Zodra iedereen de uitleg uit heeft, komen de opdrachten binnen en gaat de klok lopen. Voor iedereen tegelijk.</p>
      <span class="uw-teller">${klaar} van ${sp.length} gereed</span>
      <div class="uw-lijst">${sp.map((p) => `<div class="uw-rij ${p.uitleg_klaar ? 'ok' : ''}"><span class="uw-av">${avatarVan(p, 34) || esc(p.naam[0]?.toUpperCase())}</span><b>${esc(p.naam)}${p.id === ik()?.id ? ' (jij)' : ''}</b>${p.uitleg_klaar ? `<span class="gr-tag ok">${I.vink}</span>` : '<span class="gr-tag"><i></i><i></i><i></i></span>'}</div>`).join('')}</div>
    </div>
    ${echteHost() ? `<div class="foot">${wachtLang ? `<button class="btn ghost klein" data-a="host-start-nu">Niet langer wachten, begin nu</button>` : ''}<p class="foot-note">${wachtLang ? 'Is er iemand weg of reageert iemand niet? Dan kun jij als host toch beginnen.' : 'Iedereen heeft zijn eigen tempo. De klok loopt nog niet.'}</p></div>` : ''}
  </main>`;
}

function vEnvelop() {
  const f = S.envelop, open = f !== 'dicht', uit = f === 'uit' || f === 'donker', donker = f === 'donker', m = S.missie || {};
  const me = ik();
  return `<main class="envelop-scherm ${donker ? 'donker' : ''}">
    <div class="stippen-laag stippen" aria-hidden="true"></div>
    <div class="env-tekst">${envTekst(donker)}</div>
    <div class="dmap ${open ? 'open' : ''} ${uit ? 'uit' : ''}">
      <svg class="dmap-achter" width="300" height="230" viewBox="0 0 300 230" aria-hidden="true"><defs><linearGradient id="mo-kd" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#C9A464"/><stop offset="1" stop-color="#A9844A"/></linearGradient></defs>
        <path d="M0 24 a10 10 0 0 1 10 -10 h70 l14 14 h196 a10 10 0 0 1 10 10 v182 a10 10 0 0 1 -10 10 h-280 a10 10 0 0 1 -10 -10z" fill="url(#mo-kd)"/></svg>
      <div class="dmap-papier ${donker ? 'leesbaar' : ''}" id="envpapier" tabindex="${donker ? 0 : -1}" aria-label="Je opdracht, beslagen. Houd vast om te lezen.">
        <div class="typ dmap-kop"><span>DOSSIER ${dossierNr(me?.id)}</span><span class="stempel-mini">GEHEIM</span></div>
        <span class="typ" style="font-size:11px;letter-spacing:1.5px;color:#8A7B62">OPDRACHT</span>
        <div class="dmap-inhoud"><div class="dmap-tekst"><p class="typ">${esc(m.tekst || '')}</p>
          <div class="typ dmap-meta"><span>DOELWIT: ${esc((m.doelwit || 'niemand').toUpperCase())}</span><span>·</span><span>ONTVANGEN ${tijd(m.toegewezen_op)}</span></div></div>
          <div class="wasem" aria-hidden="true"></div></div>
        <span class="dmap-hint">${donker ? 'Houd je vinger op het papier om de wasem weg te vegen' : ''}</span>
      </div>
      <div class="dmap-klep" aria-hidden="true"><svg width="300" height="170" viewBox="0 0 300 170" style="display:block;overflow:visible"><defs><linearGradient id="mo-kf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#E8CB92"/><stop offset="1" stop-color="#C9A464"/></linearGradient></defs>
        <rect width="300" height="170" rx="10" fill="url(#mo-kf)"/><path d="M4 2 H296" stroke="#F4E2B8" stroke-width="2" opacity="0.9"/>
        <g transform="rotate(-12 150 92)"><rect x="62" y="68" width="176" height="50" rx="10" fill="none" stroke="#C2302A" stroke-width="5"/><rect x="70" y="76" width="160" height="34" rx="6" fill="none" stroke="#C2302A" stroke-width="1.6"/>
        <text x="150" y="104" text-anchor="middle" font-family="'Black Ops One', Impact, sans-serif" font-size="30" letter-spacing="4" fill="#C2302A">GEHEIM</text></g></svg></div>
      <svg class="dmap-clip" width="30" height="78" viewBox="0 0 30 78" aria-hidden="true"><path d="M9 10 V60 a6 6 0 0 0 12 0 V14 a9 9 0 0 0 -18 0 V54" fill="none" stroke="#B9B6AE" stroke-width="3.2" stroke-linecap="round"/><path d="M9 10 V60 a6 6 0 0 0 12 0 V14 a9 9 0 0 0 -18 0 V54" fill="none" stroke="#FFFFFF" stroke-opacity="0.5" stroke-width="1" stroke-linecap="round"/></svg>
      ${open ? '' : '<span class="dmap-puls" aria-hidden="true"></span><button class="dmap-tik" data-a="zegel" aria-label="Haal de paperclip eraf en open het dossier"></button>'}
    </div>
    <div style="flex-grow:1"></div>
    <div style="position:relative;width:100%;max-width:432px;display:flex;flex-direction:column;align-items:center;gap:12px">
      ${!open ? '<span class="env-tikhint">Tik op de paperclip</span>' : ''}
      ${donker ? ENV_KNOP : ''}
    </div></main>`;
}
function geluidVerberg() { if (document.getElementById('geluid-verberg')?.checked) ls.set('geluid.verberg', true); }
const ENV_KNOP = '<button class="btn goud" data-a="naar-missie">Begrepen, aan de slag</button>';
function envTekst(donker) {
  if (S.missie?.kiezen) return '<span class="k">Nog één keuze</span><h1>Je dossier ligt klaar</h1><p>Kies eerst hoe spannend je opdracht mag zijn.</p>';
  return `<span class="k">${donker ? `${esc(S.sessie.naam)} · ${esc(S.sessie.code)}` : 'De opdrachten zijn uitgedeeld'}</span>
      <h1>${donker ? 'Alleen voor jouw ogen' : 'Je dossier is binnen'}</h1>
      <p>${donker ? 'Het papier is beslagen. Kijk erdoorheen zolang je je vinger erop houdt.' : 'Iedereen aan tafel krijgt er nu een. Niet bij je buren kijken!'}</p>`;
}
// Envelop openen als één doorlopende animatie op de bestaande elementen (geen nieuwe schermen tussendoor)
function openEnvelop() {
  const scherm = document.querySelector('.envelop-scherm'), map = scherm?.querySelector('.dmap');
  tril(TRIL.tik);
  if (!scherm || !map) { S.envelop = 'donker'; render(); return; }
  S.envAnim = true; S.envelop = 'open';
  map.querySelector('.dmap-tik')?.remove(); map.querySelector('.dmap-puls')?.remove();
  scherm.querySelector('.env-tikhint')?.classList.add('weg');
  requestAnimationFrame(() => map.classList.add('open'));
  setTimeout(() => { S.envelop = 'uit'; map.classList.add('uit'); }, 950);
  setTimeout(() => { S.envelop = 'donker'; scherm.classList.add('donker'); scherm.querySelector('.env-tekst')?.classList.add('weg'); }, 1900);
  setTimeout(() => {
    const t = scherm.querySelector('.env-tekst'); if (t) { t.innerHTML = envTekst(true); t.classList.remove('weg'); }
    const pap = scherm.querySelector('#envpapier'); if (pap) { pap.classList.add('leesbaar'); pap.tabIndex = 0;
      const h = pap.querySelector('.dmap-hint'); if (h) h.textContent = 'Houd je vinger op het papier om de wasem weg te vegen'; }
    const voet = scherm.querySelector('.env-tikhint')?.parentElement; if (voet) { scherm.querySelector('.env-tikhint')?.remove(); voet.insertAdjacentHTML('beforeend', ENV_KNOP); voet.lastElementChild.classList.add('verschijn'); }
  }, 2300);
  setTimeout(() => { S.envAnim = false; S.renderWacht = false; render(); }, 3000);
}

// ----- spel -----
function vSpelkop() {
  const s = S.sessie, m = S.missie, eind = speltijdEind();
  const ms = eind ? eind - nu() : 0, rood = eind && ms <= LAATSTE10;
  const meldingenUit = pushKan() && pushStatus() !== 'granted';
  const totaal = m?.totaal ?? 0;
  const rechts = m?.status === 'wacht' ? `<span class="pv"><span>Deze telt niet</span><b class="rood">−5</b></span>`
    : m?.kiezen ? `<span class="pv"><span>Opdracht</span><b class="klein">nog kiezen</b></span>`
    : m?.status === 'klaar' ? `<span class="pv"><span>Opdracht</span><b class="klein">klaar</b></span>`
    : `<span class="pv"><span>Nu geflikt</span><b class="goud">+<span data-waard>${punten8(missieSec())}</span></b></span>`;
  return `<div class="spelkop2">
    <div class="sk-rij"><span class="sk-naam">${esc(s.naam)} <span>· ${esc(s.code)}</span></span>
      <span class="sk-r">${echteHost() ? `<button class="sk-stop" data-a="beeindig">Spel stoppen</button>` : ''}
        <button class="iconbtn" data-a="menu" aria-label="Menu">${I.meer}</button></span></div>
    ${meldingenUit ? `<button class="sk-melding" data-a="meldingen-aan">${I.belUit}<span>Meldingen staan uit · je mist betrappingen</span><u>Aanzetten</u></button>` : ''}
    ${eind ? `<div class="sk-tijd ${rood ? 'rood' : ''}" data-tijdblok="${eind}"><div><span class="l">${I.klok}<span class="sk-lbl">Speltijd</span><span class="sk-lbl10"><i></i>Laatste 10 minuten</span></span><span class="t"><b data-speltijd="${eind}">${fmtMin(ms)}</b> <span>over</span></span></div>
      <div class="sk-balk"><i data-tijdbalk style="width:${Math.min(100, Math.max(0, 100 - (ms / SPELDUUR) * 100))}%"></i><span class="sk-inkeping" aria-hidden="true"></span></div></div>` : ''}
    ${s.punten_aan ? `<div class="sk-punten"><span class="pv"><span>Jouw punten</span><b>${totaal}</b></span>${rechts}</div>` : ''}
  </div>`;
}

function vSpel() {
  const mld = S.nieuwMelding && S.missie?.status === 'actief' ? `<div class="nieuw-melding ${eenmaal('nm' + S.nieuwMelding)}" role="status"><span class="nm-ico">${I.map}</span><span class="nm-t"><b>Je hebt een nieuwe opdracht</b><span>Houd je dossier vast om hem te lezen.</span></span><button class="btn klein" data-a="nieuw-oke">Oké</button></div>` : '';
  return `<main class="screen">${mld}${vSpelkop()}${hostBanners()}${vMissieTab()}</main>`;
}

function vMissieTab() {
  const m = S.missie, me = ik();
  if (!m) return `<div class="missie-wrap"><div class="center-msg"><div class="spinner"></div></div></div>`;
  if (m.kiezen) return `<div class="missie-wrap" id="missiewrap"><div class="center-msg"><h2>Kies je opdracht</h2><p>Rustig, Gewoon of Gedurfd.</p></div>${vBetrapGrid()}</div>`;
  if (!m.heeft_missie && m.status === 'klaar') return `<div class="missie-wrap" id="missiewrap"><div class="klaar-blok"><b>Geen nieuwe opdracht meer</b><span>In de laatste 10 minuten komen er geen nieuwe meer bij. Betrappen kan nog tot het eind.</span></div><div style="flex-grow:1"></div>${vBetrapGrid()}</div>`;
  if (!m.heeft_missie) return `<div class="missie-wrap"><div class="center-msg"><h2>Nog geen opdracht</h2><p>${esc(S.fout || 'Even geduld…')}</p></div></div>`;
  const kop = (regel) => `<div class="ds-tab">DOSSIER ${dossierNr(me?.id, Math.floor(new Date(m.toegewezen_op).getTime() / 60000))}</div>
    <div class="ds2-map">${CLIP.replace('class="ds-clip"', 'class="ds-clip ds2-clip"')}<div class="ds2-dicht"><div class="ds-regels"><span>AGENT: ${esc((me?.naam || '').toUpperCase())}</span><span>${regel}</span></div>`;
  let midden, knoppen = '';
  if (m.status === 'wacht') {
    const tot = new Date(m.wacht_tot).getTime(), bd = m.betrapt_door;
    midden = `<div class="dossier2 ds-vast">${kop(`BETRAPT DOOR: ${esc((bd?.naam || '?').toUpperCase())}${bd?.op ? ' · ' + tijd(bd.op) : ''}`)}
        <div class="ds-midden"><span class="stempel-geheim betrapt ${eenmaal('bt' + m.wacht_tot) ? 'klapklein' : ''}">BETRAPT</span></div></div></div></div>
      <div class="wacht-blok"><div class="wb-rij"><span>Nieuwe opdracht over</span><b data-wacht="${tot}">${fmtMin(tot - nu())}</b></div>
        <div class="wb-balk"><i data-wachtbalk="${tot}" style="width:${Math.max(0, Math.min(100, (tot - nu()) / 600))}%"></i></div>
        <span class="wb-t">Intussen kun je gewoon blijven betrappen. Je krijgt een seintje zodra je nieuwe opdracht klaarstaat.</span></div>`;
  } else if (m.status === 'klaar') {
    midden = `<div class="dossier2 ds-vast">${kop(m.laatste?.uitkomst === 'betrapt' ? 'BETRAPT' : 'AFGEVINKT')}
        <div class="ds-midden"><span class="stempel-geheim groen ${eenmaal('kl' + S.sid + m.laatste?.op) ? 'klapklein' : ''}">AFGEVINKT</span></div></div></div></div>
      <div class="klaar-blok"><b>Dit was je laatste opdracht</b><span>In de laatste 10 minuten komen er geen nieuwe meer bij. Betrappen kan nog tot het eind.</span></div>`;
  } else {
    const l10 = laatste10();
    const jsub = m.joker_gratis ? 'nu gratis' : '<span class="rood">kost 1 punt</span>';
    midden = vMissieKaart(m);
    knoppen = `<div class="acties3"><button class="act goud" data-a="voltooid">Geflikt!</button>
      <div class="acties3-rij"><button class="act kan" data-a="kan-niet"><span class="a1">Kan niet</span></button>
        ${l10 ? `<span class="act dicht"><span class="a1">Andere opdracht</span><small>niet in de laatste 10 min</small></span>`
          : `<button class="act" data-a="joker"><span class="a1">Andere opdracht</span><small>${jsub}</small></button>`}</div></div>`;
  }
  const br = S.briefje && S.briefje.tot > nu() ? `<div class="briefje ${eenmaal('br' + S.briefje.tot)}">${I.vink}vorige afgevinkt · ${fmtPt(S.briefje.punten)}${S.briefje.nieuw ? ' · nieuwe zit erin' : ''}</div>` : '';
  return `<div class="missie-wrap" id="missiewrap">
    ${midden}${br}${knoppen}<div style="flex-grow:1"></div>${vBetrapGrid()}</div>`;
}

// W1: betrappen vanaf de opdracht-tab: alle spelers in kolommen van 3, met één tik
// W23: tijdens een betrapping en 5 s na de uitslag kan niemand een ander betrappen
const BETRAP_RUST = 5000;
function betrapDicht() {
  if (openBesch().length) return true;
  return S.besch.some((b) => ['toegegeven', 'afgewezen'].includes(b.status) && b.afgerond_op && nu() - new Date(b.afgerond_op).getTime() < BETRAP_RUST);
}
function vBetrapGrid() {
  const me = ik(), open = openBesch(), dicht = betrapDicht();
  const sp = actief().filter((p) => p.id !== me?.id).sort((a, b) => a.volgnr - b.volgnr);
  if (!sp.length) return '';
  return `<section class="betrap" aria-label="Wie betrap je?"><span class="betrap-t">Wie betrap je? Eén tik is genoeg.</span>
    <div class="betrap-grid">${sp.map((p) => {
      const b = open.find((x) => x.beschuldigde_id === p.id);
      let knop;
      if (p.opdracht_status === 'wacht') knop = `<span class="bk-knop wacht">net betrapt<small>even wachten</small></span>`;
      else if (p.opdracht_status === 'klaar') knop = `<span class="bk-knop wacht">klaar<small>geen opdracht</small></span>`;
      else if (b && doetMee(b.id)) knop = `<button class="bk-knop mee" data-a="open-besch" data-id="${b.id}">Jij zag het</button>`;
      else if (b) knop = `<button class="bk-knop ook" data-a="meedoen" data-id="${b.id}">Ik zag het<br>ook!</button>`;
      else if (dicht) knop = `<span class="bk-knop dicht" aria-label="Even wachten">Betrapt!</span>`;
      else knop = `<button class="bk-knop" data-a="betrap" data-id="${p.id}" aria-label="Betrap ${esc(p.naam)}">Betrapt!</button>`;
      return `<div class="bk ${p.opdracht_status !== 'actief' ? 'grijs' : ''}"><span class="bk-i ${p.geslacht ? 'av' : ''}">${avatarVan(p, 36) || esc(p.naam[0]?.toUpperCase())}</span><span class="bk-naam">${esc(p.naam)}</span>${knop}</div>`;
    }).join('')}</div></section>`;
}
// Doelwit en woord in de opdrachttekst laten opvallen
function nadruk(tekst, woorden) {
  let h = esc(tekst || '');
  for (const w of woorden.filter((x) => x && x.trim().length > 1)) {
    const e = esc(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    h = h.replace(new RegExp(`(^|[^\\p{L}])(${e})(?=$|[^\\p{L}])`, 'giu'), '$1<mark class="ds-nadruk">$2</mark>');
  }
  return h;
}
const fmtMin = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

function vMissieKaart(m) {
  const me = ik();
  return `<div class="dossier2" id="missiekaart">
    <div class="ds-tab">DOSSIER ${dossierNr(me?.id, Math.floor(new Date(m.toegewezen_op).getTime() / 60000))}</div>
    <div class="ds2-map">${CLIP.replace('class="ds-clip"', 'class="ds-clip ds2-clip"')}
      <div class="ds2-dicht" aria-hidden="true"><div class="ds-regels"><span>AGENT: ${esc((me?.naam || '').toUpperCase())}</span><span>ONTVANGEN: ${tijd(m.toegewezen_op)}</span></div>
        <div class="ds-midden"><span class="stempel-geheim ${S.briefje && S.briefje.tot > nu() && eenmaal('gh' + S.briefje.tot) ? 'klapklein' : ''}">GEHEIM</span></div></div>
      <div class="ds2-open" id="vel">
        <div class="ds-veld"><span class="ds-lbl">OPDRACHT · DOSSIER ${dossierNr(me?.id, Math.floor(new Date(m.toegewezen_op).getTime() / 60000))}</span><p class="ds2-tekst">${nadruk(m.tekst, [m.doelwit, m.woord])}</p></div>
        <div class="ds-grid ${m.woord ? '' : 'een'}"><div class="${m.doelwit ? 'ds-doel' : ''}"><span class="ds-lbl">DOELWIT</span><b>${esc(m.doelwit || 'Niemand speciaal')}</b></div>
          ${m.woord ? `<div class="ds-doel"><span class="ds-lbl">WOORD</span><b>${esc(m.woord)}</b></div>` : ''}</div>
        ${m.uitleg ? `<div class="ds-veld"><span class="ds-lbl">GEFLIKT ALS</span><span class="ds2-uitleg">${esc(m.uitleg)}</span></div>` : ''}
        <span class="ds-lbl vel-voet">ONTVANGEN ${tijd(m.toegewezen_op)}${S.sessie?.punten_aan ? ` · NU NOG +${punten8(missieSec())}` : ''}</span></div>
      <div class="ds2-strook" id="leesstrook" tabindex="0" role="button" aria-label="Houd hier vast om je opdracht te lezen"><i class="vulbalk" aria-hidden="true"></i>
        <span class="dicht-t">${I.hand}Houd hier vast om te lezen</span><span class="open-t">${I.hand}Open zolang je vasthoudt · loslaten = dicht</span></div>
    </div></div>`;
}


// Volledig scherm voor de beschuldigde
function vOverlay() {
  if (S.view !== 'sessie' || S.sessie?.status !== 'spel' || !heeftCeremonie()) return '';
  const me = ik(), b = me && openBesch().find((x) => x.beschuldigde_id === me.id);
  if (!b) { vOverlay.laatste = null; S.bevestig = null; return ''; }
  const nieuw = vOverlay.laatste !== b.id; vOverlay.laatste = b.id;
  const d = deelnemers(b.id), namen = d.map((x) => naam(x.speler_id));
  const lang = (nu() - new Date(b.laatste_meedoen).getTime()) / 1000 > HOST_SLUIT;
  // Kort na Geflikt! denkt de tafel vaak nog aan de vorige opdracht; die is veilig (besluit Barry 26 dec)
  const netNieuw = S.missie?.laatste?.uitkomst === 'geflikt' && new Date(b.aangemaakt) - new Date(S.missie.laatste.op) < 180000;
  const kies = S.bevestig?.id === b.id ? S.bevestig.val : null, ja = kies === 'ja';
  return `<div class="accused ${nieuw ? 'anim' : ''}" role="alertdialog" aria-modal="true" aria-labelledby="acc-t"><div class="inner">
    <span class="acc-titel">Betrapt?!</span><h2 id="acc-t">${esc(namenLijst(namen))} ${namen.length > 1 ? 'denken dat ze je hebben' : `denkt dat ${vnw(S.spelers.find((x) => x.naam === namen[0])).hij} je heeft`}</h2>
    <div class="acc-dossier"><div class="acc-inhoud"><span class="ds-lbl">${netNieuw ? 'JE NIEUWE OPDRACHT' : 'JOUW OPDRACHT'}</span><p class="tekst">${esc(S.missie?.tekst || '')}</p><span class="balk" style="width:92%"></span><span class="balk" style="width:78%"></span><span class="balk" style="width:56%"></span></div>
      <div class="check-missie" id="checkmissie" role="button" tabindex="0" aria-label="Houd vast om je opdracht te checken"><span class="dicht-t">${I.hand}Houd hier vast om je opdracht te checken</span><span class="open-t">${I.hand}Je houdt vast · loslaten = dicht</span></div></div>
    <div class="acc-vraag"><b>Raakt hun vermoeden de kern van je opdracht?</b><span>${netNieuw ? '<strong class="acc-veilig">Bedoelen ze je vorige opdracht? Die is al Geflikt! en dus veilig. Kies dan Mooi niet!</strong> ' : ''}Letterlijk hoeft niet. Bij de onthulling ziet iedereen wat je koos.</span></div>
    ${lang ? '<p style="color:var(--goud)">Iedereen wacht op jou. Kies nu.</p>' : ''}
    <div class="groei"></div>
    <span class="acc-tril">Je telefoon trilt elke 15 seconden tot je kiest</span>
    <div class="twee"><button class="btn toegeven groot" data-a="kies" data-id="${b.id}" data-val="ja">Je hebt me!</button>
      <button class="btn licht-knop groot" data-a="kies" data-id="${b.id}" data-val="nee">Mooi niet!</button></div>
  </div>
  ${kies ? `<div class="bev-scrim"><div class="bev-sheet" role="dialog" aria-label="Weet je het zeker?">
    <span class="bev-stempel ${ja ? 'rood' : ''}">${ja ? 'JE HEBT ME!' : 'MOOI NIET!'}</span>
    <b>${ja ? 'Weet je zeker dat ze je hebben?' : 'Weet je zeker dat ze ernaast zitten?'}</b>
    <span>${ja && netNieuw ? 'Kies dit alleen als het om je nieuwe opdracht gaat. ' : ''}${ja ? 'Dat kost je 5 punten en deze opdracht telt niet. Over een minuut krijg je een nieuwe. Betrappen kan intussen gewoon.' : `Dan speel je gewoon door. Klopte het toch, dan kost het je 5 punten en krijgen ${esc(namen[0] || 'zij')}${namen.length > 1 ? ' en de rest' : ''} hun punten alsnog.`}</span>
    <button class="btn ${ja ? 'toegeven' : 'licht-knop'} groot" data-a="reageer" data-id="${b.id}" data-val="${kies}">${ja ? 'Ja, ze hebben me' : 'Ja, mooi niet!'}</button>
    <button class="btn klein" data-a="kies-terug">Nee, terug</button></div></div>` : ''}</div>`;
}

// D17/W23/W24: zodra iemand Betrapt! roept, ligt het spel stil. Groot scherm voor iedereen behalve de verdachte,
// zonder weg terug; het sluit vanzelf als de verdachte kiest (daarna de uitslag).
function vBetrapScherm() {
  if (S.view !== 'sessie' || S.sessie?.status !== 'spel' || !heeftCeremonie()) return '';
  const me = ik(), b = openBesch()[0];
  if (!b || !me || b.beschuldigde_id === me.id) { vBetrapScherm.laatste = null; return ''; }
  const nieuw = vBetrapScherm.laatste !== b.id; vBetrapScherm.laatste = b.id;
  const d = deelnemers(b.id), eerste = speler(b.eerste_beschuldiger_id), verd = speler(b.beschuldigde_id);
  const ikEerste = b.eerste_beschuldiger_id === me.id, mee = !ikEerste && doetMee(b.id), vn = vnw(verd);
  const ini = (p, rand) => { const a = avatarVan(p, 58); return `<span class="bs-ini" style="border-color:${rand}">${a || esc((p?.naam || '?')[0].toUpperCase())}</span>`; };
  const ook = d.filter((x) => x.rol !== 'eerste');
  const kop = ikEerste ? `Jij betrapt ${esc(verd?.naam)}` : `${esc(eerste?.naam)} betrapt ${esc(verd?.naam)}!`;
  const uitleg = ikEerste ? `Zeg nu hardop wat je denkt dat ${vn.hij} doet.` : `${esc(eerste?.naam)} zegt hardop wat ${vnw(eerste).hij} zag. Zag jij het ook? Doe dan mee, zolang ${esc(verd?.naam)} nog niet gekozen heeft.`;
  return `<div class="bs ${nieuw ? 'anim' : ''}" role="alertdialog" aria-modal="true" aria-labelledby="bs-kop"><div class="bs-in">
    <div class="bs-top"><span>${I.pauze || ''}Het spel ligt stil</span><span>opdrachtklok staat stil</span></div>
    <div class="bs-midden">
      <span class="bs-stempel">BETRAPT?</span>
      <div class="bs-wie"><div>${ini(eerste, '#E9C774')}<b>${ikEerste ? 'Jij' : esc(eerste?.naam)}</b></div>
        <svg width="54" height="22" viewBox="0 0 54 22" fill="none" stroke="#F2A196" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 11h46M40 3l8 8-8 8"/></svg>
        <div>${ini(verd, '#E5584B')}<b>${esc(verd?.naam)}</b></div></div>
      <h1 id="bs-kop">${kop}</h1><p>${uitleg}</p></div>
    <div class="bs-zagen"><span class="bs-k">Zagen het ook</span><div class="bs-chips">${ook.length ? ook.map((x) => `<span class="bs-chip ${x.speler_id === me.id ? 'ik' : ''} ${eenmaal('bc' + b.id + x.speler_id) ? 'erin' : ''}">${x.speler_id === me.id ? 'Jij' : esc(naam(x.speler_id))}</span>`).join('') : '<span class="bs-leeg">Nog niemand</span>'}</div></div>
    <div style="flex-grow:1"></div>
    <div class="bs-voet">
      ${ikEerste ? `<span class="bs-label">${I.vink}Jij riep als eerste · +6 of −3</span>`
        : mee ? `<span class="bs-label">${I.vink}Jij zag het ook</span>`
        : `<button class="bs-ook" data-a="meedoen" data-id="${b.id}" ${S.bezig ? 'disabled' : ''}><b>Ik zag het ook!</b><small>klopt +2 · klopt niet −2</small></button>`}
      <div class="bs-wacht" role="status"><span class="bs-stip" aria-hidden="true"><i></i><i></i><i></i></span>Wachten op de uitslag van ${esc(verd?.naam)}</div>
      <span class="bs-noot">Niemand kan nu een ander betrappen. Dit scherm sluit zodra ${esc(verd?.naam)} gekozen heeft.</span>
    </div></div></div>`;
}

function vUitslag() {
  const b = S.view === 'sessie' && S.uitslag && S.besch.find((x) => x.id === S.uitslag), me = ik();
  if (!b || !me) { vUitslag.laatste = null; return ''; }
  const nieuw = vUitslag.laatste !== b.id; vUitslag.laatste = b.id;
  const goed = b.status === 'toegegeven', ikBen = b.beschuldigde_id === me.id, verd = speler(b.beschuldigde_id), hij = vnw(verd).hij;
  const titel = `${ikBen ? 'Jij' : naam(b.beschuldigde_id)}: “${goed ? 'Je hebt me!' : 'Mooi niet!'}”`;
  const sub = goed ? (ikBen ? 'Dat kost je 5 punten. Over een minuut krijg je een nieuwe opdracht.' : `Dat kost ${naam(b.beschuldigde_id)} 5 punten. Over een minuut krijgt ${hij} een nieuwe opdracht.`)
    : b.door_host ? 'Gesloten door de host. Er wordt gewoon doorgespeeld.' : `Er wordt gewoon doorgespeeld. Had ${hij} het toch? Dan wordt het bij de onthulling rechtgezet.`;
  const d = S.deel.filter((x) => x.beschuldiging_id === b.id).sort((x) => (x.rol === 'eerste' ? -1 : 1));
  const rijen = !S.sessie.punten_aan ? [] : [...d.map((x) => ({ naam: x.speler_id === me.id ? 'Jij' : naam(x.speler_id), rol: x.rol === 'eerste' ? 'riep Betrapt!' : 'zag het ook', pt: x.punten })),
    { naam: ikBen ? 'Jij' : naam(b.beschuldigde_id), rol: goed ? 'betrapt' : 'speelt door', pt: goed ? -5 : null }];
  const av = avatarVan(verd, 88);
  return `<div class="uitslag ${nieuw ? 'anim' : ''}"><div class="kaart" role="status">
    <div class="us-stempel">${av ? `<div class="us-ini av">${av}</div>` : `<div class="us-ini">${esc((verd?.naam || '?')[0].toUpperCase())}</div>`}<span class="stempel ${goed ? 'rood' : 'creme'}">${goed ? 'BETRAPT!' : 'MOOI NIET!'}</span></div>
    <h2>${esc(titel)}</h2><span class="sub">${esc(sub)}</span>
    <div class="us-rijen">${rijen.map((r, i) => `<div class="us-rij" style="animation-delay:${700 + i * 90}ms"><span>${esc(r.naam)} <i>${esc(r.rol)}</i></span><b class="${r.pt > 0 ? 'plus' : r.pt < 0 ? 'min' : ''}">${r.pt > 0 ? '+' + r.pt : r.pt < 0 ? '−' + Math.abs(r.pt) : r.pt === 0 ? '0' : '·'}</b></div>`).join('')}</div>
    <div style="flex-grow:1"></div>
    <button class="btn klein" data-a="uitslag-dicht">Verder spelen</button><span class="noot">Blijft staan tot je hier drukt</span></div></div>`;
}

// ----- onthulling -----
function huidig() {
  const s = S.sessie, id = s.onthul_volgorde?.[s.onthul_index];
  const data = S.onthulling?.find((x) => x.speler_id === id);
  const k = Math.max(1, data?.opdrachten?.length || 0);
  return { id, data, stap: s.onthul_stap, n: s.onthul_volgorde?.length || 0, i: s.onthul_index, j: Math.min(s.onthul_opdracht || 0, k - 1), k, rij: k > 1 && (s.onthul_opdracht || 0) >= k };
}
const STEMPELS = { geflikt: 'GEFLIKT', betrapt: 'BETRAPT', gelogen: 'GELOGEN', kan_niet: 'KAN NIET', niet_af: 'NIET AF', gewisseld: 'GEWISSELD' };
const ongezien = (o) => o.uitkomst === 'geflikt' && !(o.afgewezen || []).length;
function status(o) {
  if (o.uitkomst === 'geflikt') return ['good', ongezien(o) ? 'Ongezien' : 'Geflikt'];
  if (o.uitkomst === 'kan_niet') return ['meh', 'Kan niet'];
  if (o.uitkomst === 'niet_af') return ['meh', 'Niet af'];
  if (o.uitkomst === 'gewisseld') return ['meh', 'Gewisseld'];
  return ['bad', o.uitkomst === 'gelogen' ? 'Gelogen' : 'Betrapt'];
}
// Welke stemvraag hoort bij de huidige stap? null = geen stemming.
function revealAnim() {
  const k = `${S.sessie.onthul_index}${S.sessie.onthul_stap}${S.sessie.onthul_opdracht}`;
  const nieuw = revealAnim.laatste !== k; revealAnim.laatste = k; return nieuw ? 'anim' : '';
}
const REDEN = { ontbreekt: 'Er ontbreekt iets', kan_niet: 'Kan niet (meer)', beperking: 'Past niet bij mijn beperking' };
// D19: dossiers op een stapel. Alle dossiers van een speler staan al in de pagina; een klik verandert alleen
// transform en opacity (eerst in de oude stand getekend, dan in het volgende beeld naar de nieuwe stand).
const STEMPELKLEUR2 = { GEFLIKT: '#2F7D52', ONGEZIEN: '#2F4F9A', BETRAPT: '#C2372C', GELOGEN: '#8E1C6B', 'KAN NIET': '#6B5A4E', 'NIET AF': '#8A7B62', GEWISSELD: '#A8651E' };
function stapelStand(idx, j, rij) {
  if (rij) return { t: 'none', o: 1, z: 10 + idx, st: true };
  if (idx < j) return { t: 'translate(120vw, 60px) rotate(16deg)', o: 0, z: 100 - idx, st: true };
  const d = idx - j;
  return { t: `translate(${d * 10}px, ${-d * 10}px) rotate(${d === 0 ? -1 : d % 2 ? 2.2 : -2.6}deg)`, o: d > 3 ? 0 : 1, z: 100 - idx, st: d === 0 };
}
function dossierWie(o, data) {
  if (o.uitkomst === 'geflikt') { const g = o.getuigen || []; return g.length ? `${namenLijst(g)} ${g.length > 1 ? 'zagen' : 'zag'} het gebeuren.` : 'Niemand gekozen als getuige.'; }
  if (o.uitkomst === 'betrapt') { const b = o.betrapt || {}, ook = (b.punten || []).filter((x) => x.rol !== 'eerste').map((x) => x.naam); return `${b.eerste || 'Iemand'} betrapte ${data.naam}${ook.length ? `, ${namenLijst(ook)} zag${ook.length > 1 ? 'en' : ''} het ook` : ''}.`; }
  if (o.uitkomst === 'gelogen') { const a = (o.afgewezen || []).find((x) => x.toch_raak) || {}, e = (a.punten || []).find((x) => x.rol === 'eerste')?.naam || 'Iemand'; return `${e} betrapte ${data.naam}. ${data.naam} zei Mooi niet!`; }
  if (o.uitkomst === 'kan_niet') return `Reden: ${(REDEN[o.reden] || o.reden || '?').toLowerCase()}.`;
  if (o.uitkomst === 'gewisseld') return `${data.naam} koos een andere opdracht.`;
  return 'Liep nog toen de tijd om was.';
}
function dossierUitleg(o) {
  return o.uitkomst === 'geflikt' ? `na ${o.minuten} min` : o.uitkomst === 'betrapt' ? 'betrapt' : o.uitkomst === 'gelogen' ? 'rechtgezet'
    : o.uitkomst === 'kan_niet' ? (o.oordeel === 'onterecht' ? 'onterecht' : 'host beslist') : o.uitkomst === 'gewisseld' ? (o.punten ? 'wissel kostte 1 punt' : 'gratis wissel') : 'niet af';
}
function vStapel(data, j, rij) {
  const ops = data.opdrachten || [], vorig = vStapel.stand?.id === data.speler_id ? vStapel.stand : { j, rij };
  const tot = ops.reduce((t, o) => t + (o.punten || 0), 0);
  const kaarten = ops.map((o, idx) => {
    const st = stapelStand(idx, vorig.j, vorig.rij), naamSt = o.uitkomst === 'geflikt' && ongezien(o) ? 'ONGEZIEN' : STEMPELS[o.uitkomst];
    const tijdRegel = ['geflikt', 'gewisseld'].includes(o.uitkomst) ? `${tijd(o.toegewezen_op)} → ${tijd(o.afgerond_op)}` : o.uitkomst === 'niet_af' ? `${tijd(o.toegewezen_op)} → einde` : tijd(o.afgerond_op || o.toegewezen_op);
    return `<div class="sd ${st.st ? 'st-aan' : ''}" data-idx="${idx}" style="transform:${st.t};opacity:${st.o};z-index:${st.z}" aria-hidden="${!rij && idx !== j}">
      <div class="sd-kop typ"><span>DOSSIER ${dossierNr(data.speler_id, idx + 1)}</span><span>${tijdRegel}</span></div>
      <p class="sd-tekst typ">${esc(o.tekst)}</p>
      <span class="sd-wie">${esc(dossierWie(o, data))}</span>
      <div class="sd-voet"><span>${dossierUitleg(o)}</span><b style="color:${o.punten > 0 ? '#2F7D52' : o.punten < 0 ? '#B3262E' : '#6B5A4E'}">${fmtPt(o.punten || 0)}</b></div>
      <span class="sd-stempel" style="--sk:${STEMPELKLEUR2[naamSt]}">${naamSt}</span></div>`;
  }).join('');
  return `<div class="stapel ${rij ? 'rij' : ''}" data-sp="${data.speler_id}" data-j="${j}" data-rij="${rij ? 1 : 0}" style="--n:${ops.length}">${kaarten}</div>
    <div class="stapel-teller">${rij ? `${ops.length} opdrachten · samen <b>${fmtPt(tot)}</b>` : `opdracht ${j + 1} van ${ops.length}`}</div>`;
}
// Na het tekenen: in het volgende beeld naar de nieuwe stand (alleen transform en opacity)
function animeerStapel() {
  const el = document.querySelector('.stapel'); if (!el) { vStapel.stand = null; return; }
  const j = Number(el.dataset.j), rij = el.dataset.rij === '1', id = el.dataset.sp;
  const kaarten = el.querySelectorAll('.sd');
  void el.offsetHeight;
  requestAnimationFrame(() => kaarten.forEach((k) => {
    const st = stapelStand(Number(k.dataset.idx), j, rij);
    k.style.transform = st.t; k.style.opacity = st.o; k.style.zIndex = st.z; k.classList.toggle('st-aan', st.st);
  }));
  vStapel.stand = { id, j, rij };
}
function vOnthullingInhoud(groot) {
  const { data, stap, j, k, rij: alles } = huidig();
  if (!data) return `<div class="spinner"></div>`;
  if (stap === 'naam') {
    return `<span class="ont-ster" aria-hidden="true">${I.ster}</span>${(() => { const a = avatarVan(S.spelers.find((x) => x.id === data.speler_id), groot ? 112 : 88); return a ? `<span class="ont-av">${a}</span>` : ''; })()}<span class="ondertitel2">Het dossier van</span><h2 class="grote-naam">${esc(data.naam)}</h2>
      ${groot ? `<span class="tik-knop">Tik om te onthullen</span>` : ''}`;
  }
  const host = groot && S.sessie.status === 'onthulling';
  const ops = data.opdrachten || [], o = ops[j];
  const rij = (n, r, pt, was) => `<div class="ok-rij"><span>${esc(n)} <i>${r}</i></span>${was != null ? `<s class="was">${fmtPt(was)}</s>` : ''}<b class="${pt > 0 ? 'plus' : pt < 0 ? 'min' : 'nul'}">${fmtPt(pt)}</b></div>`;
  const rol = (r) => (r === 'eerste' ? 'riep Betrapt!' : 'zag het ook');
  if (!o) {
    return `<div class="onthul-grid"><div class="links"><div class="ont-kop"><h2 class="ont-naam">${esc(data.naam)}</h2></div>
      <div class="ont-kaart"><span class="h">Geen opdrachten vanavond</span></div></div></div>`;
  }
  const st = o.uitkomst;
  const links = `<div class="links"><div class="ont-kop"><h2 class="ont-naam">Het dossier van ${esc(data.naam)}</h2></div>${vStapel(data, j, alles)}</div>`;
  if (alles) return `<div class="onthul-grid met-zij">${links}<div class="ont-zij"><div class="ont-kaart"><span class="k">Alles op een rij</span><span class="h">${esc(data.naam)}: ${k} opdrachten</span><span class="o">Opdrachten samen ${fmtPt(ops.reduce((t, x) => t + (x.punten || 0), 0))}</span></div></div></div>`;
  const kaarten = [];
  if (st === 'geflikt') {
    const g = o.getuigen || [];
    kaarten.push(`<div class="ont-kaart"><span class="k">Geflikt${ongezien(o) ? ' zonder dat iemand iets riep' : ''}</span><span class="h">${g.length ? `${esc(namenLijst(g))} ${g.length > 1 ? 'zagen' : 'zag'} het gebeuren` : 'Niemand gekozen als getuige'}</span>
      <span class="o">${g.length ? 'Klopt het?' : 'Heeft iemand het toch gezien?'}</span><div class="ok-rijen">${rij(data.naam, `in ${o.minuten} min`, o.punten)}</div></div>`);
  } else if (st === 'betrapt' && o.betrapt) {
    kaarten.push(`<div class="ont-kaart"><span class="k">Betrapt door ${esc(o.betrapt.eerste || '?')}</span><span class="h">${esc(o.betrapt.eerste || '?')} riep Betrapt!${o.betrapt.op ? ` om ${tijd(o.betrapt.op)}` : ''}</span>
      <span class="o">${esc(data.naam)} gaf toe: “Je hebt me!”</span>
      <div class="ok-rijen">${(o.betrapt.punten || []).map((x) => rij(x.naam, rol(x.rol), x.punten)).join('')}${rij(data.naam, 'betrapt', -5)}</div></div>`);
  } else if (st === 'kan_niet') {
    kaarten.push(`<div class="ont-kaart kan-niet"><span class="k">Kan niet</span><span class="h">“${esc(REDEN[o.reden] || o.reden || '?')}”</span>
      ${host ? `<span class="o">Host beslist: was dit terecht?</span><div class="twee kn-oordeel"><button class="btn klein ${o.oordeel !== 'onterecht' ? 'fk' : 'fk-rand'}" data-a="kan-niet-oordeel" data-id="${o.id}" data-val="terecht">Terecht · 0</button><button class="btn klein ${o.oordeel === 'onterecht' ? 'fk' : 'fk-rand'}" data-a="kan-niet-oordeel" data-id="${o.id}" data-val="onterecht">Onterecht · −3</button></div><span class="o klein">Alleen de host tikt. Er wordt niet gestemd.</span>`
        : `<span class="o">${o.oordeel === 'onterecht' ? 'De host vond het onterecht: −3' : 'De host beslist of dit terecht was.'}</span>`}</div>`);
  } else if (st === 'gewisseld') {
    kaarten.push(`<div class="ont-kaart"><span class="k">Andere opdracht</span><span class="h">${esc(data.naam)} sloeg deze over</span><div class="ok-rijen">${rij(data.naam, o.punten ? 'betaalde wissel' : 'gratis wissel', o.punten)}</div></div>`);
  } else if (st === 'niet_af') {
    kaarten.push(`<div class="ont-kaart"><span class="k">Niet af</span><span class="h">De tijd was om</span><div class="ok-rijen">${rij(data.naam, 'opdracht open', -3)}</div></div>`);
  }
  const mooi = [...(o.afgewezen || []), ...(j === k - 1 ? data.los_afgewezen || [] : [])];
  mooi.forEach((a) => {
    const eerste = (a.punten || []).find((x) => x.rol === 'eerste')?.naam || '?', ook = (a.punten || []).filter((x) => x.rol !== 'eerste').map((x) => x.naam);
    if (a.toch_raak) {
      kaarten.push(`<div class="ont-kaart rechtgezet"><span class="k">Rechtgezet</span><span class="h2">${esc(data.naam)} zei “Mooi niet!”, maar ${esc(eerste)} had gelijk</span>
        <div class="ok-rijen">${(a.punten || []).map((x) => rij(x.naam, rol(x.rol), x.punten, x.rol === 'eerste' ? -3 : -2)).join('')}${rij(data.naam, 'gelogen', -5)}</div>
        ${host ? `<button class="btn klein fk-rand" data-a="toch-raak" data-id="${a.id}" data-val="nee">Toch niet raak</button>` : ''}</div>`);
    } else {
      kaarten.push(`<div class="ont-kaart mooiniet"><span class="k">Ook gezegd: “Mooi niet!”</span>
        <span class="h2">${esc(eerste)} betrapte ${esc(data.naam)} om ${tijd(a.op)}${ook.length ? ` · ${esc(namenLijst(ook))} zag${ook.length > 1 ? 'en' : ''} het ook` : ''}</span>
        <span class="o">Wat dacht ${esc(eerste)} toen? Zeg het hardop. Eerlijk gespeeld, ${esc(data.naam)}?</span>
        ${host ? `<button class="btn klein fk" data-a="toch-raak" data-id="${a.id}" data-val="ja">Toch raak: ${esc(data.naam)} loog</button>` : ''}</div>`);
    }
  });
  return `<div class="onthul-grid met-zij">${links}<div class="ont-zij">${kaarten.join('')}</div></div>`;
}
function volgendeLabel() {
  const { stap, n, i, j, k, rij } = huidig();
  if (stap === 'naam') return k > 1 ? 'Onthul de opdrachten' : 'Onthul de opdracht';
  if (!rij && j < k - 1) return 'Volgende opdracht';
  if (!rij && k > 1) return 'Alles op een rij';
  return i < n - 1 ? 'Volgende speler' : null;
}
function vOnthullingHost() {
  const { stap, n, i } = huidig(), lbl = volgendeLabel();
  return `<main class="feest stippen">
    <div class="feest-top"><b>De onthulling</b><span>Speler ${Math.min(i + 1, n)} van ${n}</span><button class="iconbtn feest-menu" data-a="menu" aria-label="Menu">${I.meer}</button></div>
    <div class="feest-main ${revealAnim()} ${stap === 'naam' ? 'tik' : ''}" ${stap === 'naam' ? 'data-a="onthul-volgende" role="button" tabindex="0"' : ''}>${vOnthullingInhoud(true)}</div>
    <p class="feest-noot">De host tikt door · iedereen kijkt mee</p>
    <div class="feest-voet"><button class="btn fk-rand" data-a="onthul-vorige" ${i === 0 && stap === 'naam' ? 'disabled' : ''}>Vorige</button>
      ${lbl ? `<button class="btn fk" data-a="onthul-volgende">${lbl}</button>` : `<button class="btn fk" data-a="scorebord">Naar het scorebord</button>`}</div></main>`;
}
function vOnthullingSpeler() {
  const { n, i } = huidig();
  return `<main class="feest stippen">
    <div class="feest-top"><b>De onthulling</b><span>Speler ${Math.min(i + 1, n)} van ${n}</span><button class="iconbtn feest-menu" data-a="menu" aria-label="Menu">${I.meer}</button></div>
    <div class="feest-main ${revealAnim()}" style="justify-content:flex-start;padding-top:32px">${vOnthullingInhoud(false)}</div>
    <div class="foot" style="width:100%;max-width:480px;margin:0 auto"><p class="foot-note" style="color:#F0D9C9;font-size:15px">Kijk mee op het scherm van de host.</p></div></main>`;
}

// D20: eindstand in zes kolommen per speler
function vEindTabel(sp, punten, chip, winnaars) {
  const tel = (p) => {
    const ops = S.onthulling?.find((o) => o.speler_id === p.id)?.opdrachten || [];
    const mijn = S.deel.filter((d) => d.speler_id === p.id && S.besch.find((b) => b.id === d.beschuldiging_id && b.status !== 'vervallen'));
    return {
      zelf: S.besch.filter((b) => b.beschuldigde_id === p.id && (b.status === 'toegegeven' || b.toch_raak)).length,
      ander: mijn.length, goed: mijn.filter((d) => d.punten > 0).length,
      gekregen: ops.length, geflikt: ops.filter((o) => o.uitkomst === 'geflikt').length,
    };
  };
  const kol = (t) => `<span role="columnheader">${t}</span>`;
  return `<div class="et" role="table" aria-label="Eindstand per speler">
    <div class="et-groepen" aria-hidden="true"><span class="g3">Betrappen</span><span class="g2">Opdrachten</span><span></span></div>
    <div class="et-kop" role="row">${kol('Zelf<br>betrapt')}${kol('Ander<br>betrapt')}${kol('Daarvan<br>goed')}${kol('Gekregen')}${kol('Geflikt')}${kol(punten ? 'Punten' : 'Gehaald')}</div>
    ${sp.map((p, i) => { const t = tel(p); return `<div class="et-speler ${punten && winnaars.includes(p) ? 'winnaar' : ''}" role="rowgroup">
      <div class="et-naam" role="row"><span role="cell"><span class="pos">${punten ? i + 1 : ''}</span>${p.geslacht ? `<span class="rang-av">${avatarVan(p, 24)}</span>` : ''}<b>${esc(p.naam)}</b>${chip(p)}</span></div>
      <div class="et-getallen" role="row"><span role="cell">${t.zelf}</span><span role="cell">${t.ander}</span><span role="cell">${t.goed}</span><span role="cell">${t.gekregen}</span><span role="cell">${t.geflikt}</span>
        <span role="cell" class="pt">${punten ? p.eindscore ?? 0 : p.missie_gehaald ? I.vink : '–'}</span></div></div>`; }).join('')}
  </div>`;
}
function vScorebord() {
  const sp = actief().slice().sort((a, b) => (b.eindscore ?? 0) - (a.eindscore ?? 0) || a.volgnr - b.volgnr);
  const punten = S.sessie.punten_aan, top = sp[0];
  const raak = {}, totaal = {};
  S.deel.forEach((d) => { const b = S.besch.find((x) => x.id === d.beschuldiging_id); if (!b || b.status === 'vervallen') return; totaal[d.speler_id] = (totaal[d.speler_id] || 0) + 1; if (d.punten > 0) raak[d.speler_id] = (raak[d.speler_id] || 0) + 1; });
  const speurder = Object.keys(raak).sort((a, b) => raak[b] - raak[a] || totaal[a] - totaal[b])[0];
  const verdacht = (id) => S.onthulling?.find((o) => o.speler_id === id)?.keer_verdacht ?? 0;
  const radar = sp.filter((p) => p.opdrachten_geflikt > 0).sort((a, b) => verdacht(a.id) - verdacht(b.id))[0];
  // Rechtgezet / gelogen per speler (uit de onthulling)
  const correctie = {}, gelogen = {};
  (S.onthulling || []).forEach((o) => {
    const mooi = [...(o.opdrachten || []).flatMap((x) => x.afgewezen || []), ...(o.los_afgewezen || [])];
    mooi.filter((a) => a.toch_raak).forEach((a) => { gelogen[o.speler_id] = true; (a.punten || []).forEach((x) => { const id = actief().find((p) => p.naam === x.naam)?.id; if (id) correctie[id] = (correctie[id] || 0) + (x.rol === 'eerste' ? 9 : 4); }); });
  });
  const chip = (p) => correctie[p.id] ? `<span class="rg-chip goed">rechtgezet +${correctie[p.id]}</span>` : gelogen[p.id] ? `<span class="rg-chip fout">gelogen −5</span>` : '';
  const winnaars = top ? sp.filter((p) => p.eindscore === top.eindscore) : [];
  const waarom = (p) => {
    const delen = [];
    const o = S.onthulling?.find((x) => x.speler_id === p.id), gefl = (o?.opdrachten || []).filter((x) => x.uitkomst === 'geflikt').map((x) => x.punten);
    const TAL = ['', 'Eén', 'Twee', 'Drie', 'Vier', 'Vijf', 'Zes', 'Zeven', 'Acht'];
    if (gefl.length) delen.push(`${TAL[gefl.length] || gefl.length} opdracht${gefl.length > 1 ? 'en' : ''} geflikt (${gefl.join(' + ')})`);
    const raakOp = S.deel.filter((d) => d.speler_id === p.id && d.rol === 'eerste' && d.punten > 0).map((d) => naam(S.besch.find((b) => b.id === d.beschuldiging_id)?.beschuldigde_id));
    if (raakOp.length) delen.push(`${namenLijst(raakOp)} als eerste terecht betrapt (+${raakOp.length * 6})`);
    if (!delen.length) return ''; const z = delen.join(' en ') + '.'; return z[0].toUpperCase() + z.slice(1);
  };
  return `<main class="feest stippen eindstand" style="padding-bottom:env(safe-area-inset-bottom)">
    <div class="es-in">
    <span class="es-kop">Eindstand · ${esc(S.sessie.naam)}</span>
    ${punten && top ? `<div class="topkaart"><span class="k">Sluwste van de tafel</span>${winnaars.some((p) => p.geslacht) ? `<span class="es-avs">${winnaars.map((p) => avatarVan(p, 72)).join('')}</span>` : ''}<h2>${esc(winnaars.map((p) => p.naam).join(' & '))}</h2><b>${top.eindscore} punten</b>
        <span class="uitleg">Niemand had meer punten. ${winnaars.length === 1 ? esc(waarom(top)) : ''}</span></div>`
      : `<div class="topkaart"><span class="k">Het spel is uit</span><h2>${sp.filter((p) => p.missie_gehaald).length} van ${sp.length}</h2><b>spelers flikten minstens één opdracht</b></div>`}
    <div class="titels">
      ${speurder ? `<div><span class="k">Haviksoog</span><b>${esc(naam(speurder))}</b><span>Wie het vaakst terecht iemand betrapte. ${esc(naam(speurder))} zat ${raak[speurder]} van de ${totaal[speurder]} keer goed.</span></div>` : ''}
      ${radar ? `<div><span class="k">Onder de radar</span><b>${esc(radar.naam)}</b><span>Wie het minst verdacht werd. ${verdacht(radar.id) ? `Maar ${verdacht(radar.id)} keer riep iemand Betrapt! naar ${esc(radar.naam)}.` : `Niemand riep ook maar één keer Betrapt! naar ${esc(radar.naam)}.`}</span></div>` : ''}
    </div>
    ${vEindTabel(sp, punten, chip, winnaars)}
    ${Object.keys(correctie).length || Object.keys(gelogen).length ? '<p class="rg-uitleg">Rechtgezet = bij de onthulling bleek een Mooi niet! gelogen. De betrappers kregen hun punten alsnog, de lieger −5.</p>' : ''}
    <button class="btn ghost klein es-alle" data-a="missies-terug">Alle opdrachten terugzien</button>
    <div class="es-knoppen">${echteHost() ? `<button class="btn fk" data-a="nieuwe-ronde">Nog een ronde</button>` : `<span class="es-wacht">Nog een ronde? Dat kiest de host.</span>`}
      <button class="btn fk-rand" data-a="afsluiten">Afsluiten</button></div>
    </div></main>`;
}

// ----- Rustig, Gewoon of Gedurfd -----
const NIVEAUS = [['rustig', 'Rustig', 'Een gewone vraag, opmerking of klein gebaar.'], ['gewoon', 'Gewoon', 'Iets opvallends doen of zeggen, met een beetje lef.'], ['gedurfd', 'Gedurfd', 'Een rol spelen, zingen of een brutale streek uithalen.']];
const niveauRijen = (actie) => `<div class="kn-lijst">${NIVEAUS.map(([v, t, u]) => `<button class="kn-rij" data-a="${actie}" data-val="${v}"><span class="kn-t"><b>${t}</b><small>${u}</small></span><span class="kn-pijl">›</span></button>`).join('')}</div>`;
// Verschijnt zolang de server zegt dat deze speler nog moet kiezen, dus ook na herladen. Weg te tikken is hij niet.
// Een sheet die al openstond gaat voor; een betrapping (hoger in beeld) komt eroverheen.
function vKiezen() {
  if (S.view !== 'sessie' || S.sessie?.status !== 'spel' || !S.sessie.gestart_op || !S.missie?.kiezen || S.sheet) { vKiezen.open = false; return ''; }
  const nieuw = !vKiezen.open; vKiezen.open = true;
  return `<div class="scrim ${nieuw ? 'anim' : ''}"><div class="sheet kiezen" role="dialog" aria-modal="true" aria-label="Kies je opdracht">
    <h2>${S.missie.laatste ? 'Je volgende opdracht' : 'Je eerste opdracht'}</h2>
    <p>Wat voor opdracht wil je?${S.sessie.punten_aan ? ' Ze zijn alle drie evenveel punten waard.' : ''} Je klok begint pas als je kiest.</p>
    ${niveauRijen('kies-durf')}
    ${S.fout ? `<p class="error" role="alert">${esc(S.fout)}</p>` : ''}</div></div>`;
}
// Na een keuze: vertel het als het gekozen niveau op was
function meldNieuw(r) {
  const naamVan = (v) => NIVEAUS.find((n) => n[0] === v)?.[1];
  if (S.missie?.status !== 'actief') return toast('Geen nieuwe opdracht meer', 'Betrappen kan nog tot het eind.', 3500);
  if (r?.durf && r.gevraagd && r.durf !== r.gevraagd) return toast(`${naamVan(r.gevraagd)} is op`, `Je kreeg er een van ${naamVan(r.durf)}.`, 5000);
  if (heeftCeremonie()) toast('Nieuwe opdracht', 'Houd je dossier vast om hem te lezen.', 3500);
}

// ----- sheets en toasts -----
function vSheet() {
  const sh = S.sheet;
  if (!sh) { vSheet.laatste = null; return ''; }
  let inner = '';
  if (sh.type === 'voltooid') {
    const me = ik(), n = sh.getuigen.length, pt = punten8(missieSec());
    inner = `<h2 style="color:var(--goud)">Geflikt?</h2><b style="font-size:17px">Wie zagen het gebeuren?</b><p>Tik iedereen aan die erbij was. Bij de onthulling staan zij als getuigen bij je opdracht. Dit levert nu ${pt} punten op. ${laatste10() ? 'Het zijn de laatste 10 minuten: dit is je laatste opdracht.' : S.missie?.niveaus ? 'Daarna kies je meteen een nieuwe opdracht.' : 'Daarna zit er meteen een nieuwe opdracht in je dossier.'}</p>
      <div class="picks3">${actief().filter((p) => p.id !== me?.id).map((p) => `<button class="pick" data-a="getuige" data-id="${p.id}" aria-pressed="${sh.getuigen.includes(p.id)}">${sh.getuigen.includes(p.id) ? I.vink : ''}${esc(p.naam)}</button>`).join('')}</div>
      <div class="twee een-twee"><button class="btn klein" data-a="sheet-dicht">Terug</button><button class="btn goud" data-a="voltooid-ok">Ja, geflikt${n ? ` (${n} ${n === 1 ? 'getuige' : 'getuigen'})` : ''}</button></div>`;
  } else if (sh.type === 'joker') {
    const gratis = !!S.missie?.joker_gratis;
    inner = `<div class="jk-kop"><h2>Andere opdracht?</h2><span class="prijs-stempel ${gratis ? 'gratis' : 'kost'}">${gratis ? 'GRATIS' : '−1'}</span></div>
      <p>${gratis ? 'Deze wissel is gratis. Wil je daarna nog een andere, dan kost dat 1 punt per keer.' : 'Je hebt al gratis gewisseld, dus deze kost 1 punt. Na Geflikt!, betrapt of Kan niet wissel je weer 1 keer gratis.'}</p>
      <p class="klein-grijs">Je huidige opdracht verdwijnt en kan daarna niet meer betrapt worden. Je klok begint opnieuw. In de laatste 10 minuten kan dit niet meer.</p>
      ${S.missie?.niveaus ? `<b>${gratis ? 'Wissel gratis voor:' : 'Wissel voor 1 punt voor:'}</b>${niveauRijen('joker-ok')}<button class="btn klein" data-a="sheet-dicht">Toch houden</button>`
        : `<div class="twee een-twee"><button class="btn klein" data-a="sheet-dicht">Houden</button><button class="btn goud" data-a="joker-ok">${gratis ? 'Ja, wissel gratis' : 'Ja, voor 1 punt'}</button></div>`}`;
  } else if (sh.type === 'kan-niet') {
    const l10 = laatste10();
    const rij = (r, ico, t, u) => `<button class="kn-rij" data-a="kan-niet-ok" data-val="${r}"><span class="kn-ico">${ico}</span><span class="kn-t"><b>${t}</b><small>${u}</small></span><span class="kn-pijl">›</span></button>`;
    inner = `<h2>Kan deze echt niet?</h2><p>Kies waarom. ${l10 ? 'Het zijn de laatste 10 minuten: je krijgt er geen nieuwe voor terug, maar je verliest er ook niks door.' : 'Je krijgt meteen een andere, en de klok begint opnieuw.'}</p>
      <div class="kn-lijst">${rij('ontbreekt', I.map, 'Er ontbreekt iets', 'Wat je nodig hebt staat niet op tafel. Dan valt hij vanavond voor iedereen af.')}
        ${rij('kan_niet', I.klok, 'Kan niet (meer)', 'Het moment is voorbij of het lukt hier gewoon niet.')}
        ${rij('beperking', I.hart || I.vink, 'Past niet bij mijn beperking', 'Hij botst met iets wat je in je profiel aanvinkte.')}</div>
      <div class="kn-noot"><span><b>Kost niks</b> en niemand krijgt een melding.</span><span>Bij de onthulling ziet de host je reden. Vindt hij hem onterecht, dan kost het je 3 punten.</span></div>
      <button class="btn ghost klein" data-a="sheet-dicht">Toch niet, terug</button>`;
  } else if (sh.type === 'menu') {
    const host = echteHost() && S.sessie?.status === 'spel', me = ik();
    const stil = openBesch().filter((b) => (nu() - new Date(b.laatste_meedoen).getTime()) / 1000 > HOST_SLUIT && b.beschuldigde_id !== me?.id);
    const inSpel = S.view === 'sessie' && S.sessie?.status === 'spel';
    const mAan = meldingenAan();
    const schakel = (a, aan, ico, titel, sub, uit) => `<button class="mn-schakel" data-a="${a}" role="switch" aria-checked="${aan}" ${uit ? 'disabled' : ''}>
        <span class="mn-ico">${ico}</span><span class="mn-t"><b>${titel}</b><small>${sub}</small></span><span class="schakelaar ${aan ? 'aan' : ''}"><i></i></span></button>`;
    inner = `<h2>Menu</h2>
      <span class="k">Permissies</span>
      <div class="mn-groep">
        ${schakel('geluid-wissel', geluidAan(), I.geluid, 'Zoemer en geluid', geluidAan() ? 'Zet ook het volume van je telefoon hoger' : 'Uit: Betrapt! is stil')}
        ${geluidAan() ? `<div class="mn-zm-wrap">${zoemerKeuze()}</div>` : ''}
        ${schakel('meldingen-wissel', mAan, I.bel, 'Meldingen', !pushKan() ? 'Op iPhone alleen vanaf je beginscherm' : pushStatus() === 'denied' ? 'Geblokkeerd: zet ze aan in je telefooninstellingen' : mAan ? 'Je hoort het als iemand Betrapt! roept' : 'Uit: je mist betrappingen', !pushKan() || pushStatus() === 'denied')}
      </div>
      <button class="btn klein" data-a="profiel">${I.hand}Mijn beperkingen</button>
      <button class="btn klein" data-a="speluitleg">${I.vraag}Spelregels</button>
      ${!inSpel ? '' : host ? `${stil.map((b) => `<button class="btn klein" data-a="host-sluit" data-id="${b.id}">${esc(naam(b.beschuldigde_id))} reageert niet: sluit als Mooi niet!</button>`).join('')}
        <span class="k" style="margin-top:6px">Spelers (host)</span>
        <div class="menu-spelers">${actief().filter((p) => p.id !== echteIk()?.id).map((p) => `<button class="pick" data-a="spelermenu" data-id="${p.id}">${esc(p.naam)}</button>`).join('')}</div>
        <button class="btn klein" style="border-color:var(--rood-rand);color:var(--rood-t)" data-a="beeindig">Spel beëindigen en onthullen</button>
        <button class="btn ghost klein" style="color:var(--rood-t)" data-a="annuleer">Avond annuleren</button>`
      : `<button class="btn ghost klein" data-a="verlaat">Tafel verlaten</button>`}
      ${!S.sid ? `<button class="btn ghost klein" data-a="testomgeving">Testomgeving</button>` : ''}
      <button class="btn klein mn-sluit" data-a="app-sluiten">App sluiten</button>
      <button class="btn ghost" data-a="sheet-dicht">Terug</button>
      <span class="mn-versie">App ${APPVERSIE}${S.missiesVersie ? ` · Missies v${esc(S.missiesVersie)}` : ''}</span>`;
  } else if (sh.type === 'testpin') {
    inner = `<h2>Testomgeving</h2><p>Vul de pincode in.</p>
      <input class="input pin" id="f-pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off" aria-label="Pincode">
      ${S.fout ? `<p class="error" role="alert">${esc(S.fout)}</p>` : ''}
      <div class="twee"><button class="btn ghost klein" data-a="sheet-dicht">Annuleren</button><button class="btn rood klein" data-a="testpin-ok">Openen</button></div>`;
  } else if (sh.type === 'meldingen') {
    inner = `<h2>Meldingen aanzetten?</h2><p>Dan trilt je telefoon en krijg je een melding als iemand Betrapt! roept, ook als je scherm op slot zit. Ben jij betrapt, dan trilt hij elke 15 seconden tot je kiest.</p>
      <button class="btn goud" data-a="meldingen-aan">Aanzetten</button><button class="btn ghost" data-a="meldingen-later">Later</button>`;
  } else if (sh.type === 'melding') {
    const b = S.besch.find((x) => x.id === sh.id);
    if (!b) return ''; // nog niet binnen (oudere verversing): venster open laten
    if (b.status !== 'open' || doetMee(b.id)) { S.sheet = null; return ''; }
    const d = deelnemers(b.id);
    inner = `<div style="display:flex;align-items:center;gap:16px"><span class="mt-oog">${I.oog}</span><div><span class="k">Betrapt!</span><h2>${esc(naam(b.eerste_beschuldiger_id))} betrapt ${esc(naam(b.beschuldigde_id))}!</h2></div></div>
      <div class="naam-chips">${d.map((x) => `<span class="${x.rol === 'eerste' ? 'eerste' : ''}">${esc(naam(x.speler_id))}${x.rol === 'eerste' ? ' · betrapper' : ''}</span>`).join('')}<span style="background:transparent;color:var(--faint)">zagen het ook</span></div>
      <p>Zag jij het ook? Klopt het, dan +2 voor jou; klopt het niet, −2. Meedoen kan tot ${esc(naam(b.beschuldigde_id))} zelf kiest. Zolang dit loopt, staat jullie opdrachtklok stil.</p>
      <div class="twee een-twee"><button class="btn klein" data-a="sheet-dicht">Later</button><button class="btn goud klein" data-a="meedoen" data-id="${b.id}">Ik zag het ook!</button></div>`;
  } else if (sh.type === 'open-besch') {
    const b = S.besch.find((x) => x.id === sh.id);
    if (!b) return '';
    if (b.status !== 'open') { S.sheet = null; return ''; }
    const d = deelnemers(b.id), me = ik();
    const wie = esc(naam(b.beschuldigde_id));
    inner = `<div class="ob-kop"><span>${b.eerste_beschuldiger_id === me?.id ? 'Jij betrapt' : `${esc(naam(b.eerste_beschuldiger_id))} betrapt`}</span><h2>${wie}</h2><span class="ob-stempel">BETRAPT?</span></div>
      <p style="text-align:center">Zeg nu hardop wat je denkt dat de opdracht is. ${wie} krijgt een melding en kiest zelf: <b style="color:var(--text)">Je hebt me!</b> of <b style="color:var(--text)">Mooi niet!</b></p>
      <div><div class="mee-rij" style="color:var(--faint);font-size:13px"><span>Zagen het</span><span>klopt / klopt niet</span></div>
        ${d.map((x) => `<div class="mee-rij"><span>${x.speler_id === me?.id ? 'Jij' : esc(naam(x.speler_id))} <span style="color:var(--goud)">${x.rol === 'eerste' ? '· eerste' : ''}</span></span><span>${x.rol === 'eerste' ? '+6 / −3' : '+2 / −2'}</span></div>`).join('')}</div>
      <p style="font-size:13px;color:var(--faint)">Meedoen kan tot ${wie} kiest. Terugtrekken kan niet. Zolang dit loopt, staat jullie opdrachtklok stil.</p>
      <div class="ob-wacht"><i></i>Wachten tot ${wie} kiest…</div>
      <button class="btn ghost klein" data-a="sheet-dicht">Terug naar het spel</button>`;
  } else if (sh.type === 'spelermenu') {
    const p = speler(sh.id), inSpel = S.sessie.status === 'spel';
    inner = `<h2>${esc(p?.naam)}</h2>
      ${inSpel ? `<button class="btn klein" data-a="extra-joker" data-id="${sh.id}">Een gratis wissel geven</button><p>Bijvoorbeeld als iemand per ongeluk zijn scherm liet zien.</p>` : ''}
      <button class="btn klein" style="border-color:var(--rood-rand);color:var(--rood-t)" data-a="verwijder" data-id="${sh.id}">Verwijderen van tafel</button>
      <button class="btn ghost" data-a="sheet-dicht">Annuleren</button>`;
  } else if (sh.type === 'beeindig') {
    inner = `<h2>Spel beëindigen?</h2><p>Lopende betrappingen vervallen en de onthulling begint. Dit kan niet terug.</p>
      <button class="btn goud" data-a="beeindig-ok">Beëindigen en onthullen</button><button class="btn ghost" data-a="sheet-dicht">Annuleren</button>`;
  } else if (sh.type === 'annuleer') {
    inner = `<h2>Avond annuleren?</h2><p>${S.sessie?.status === 'lobby' ? 'Niemand kan meer aanschuiven.' : 'Het spel stopt direct, zonder onthulling.'} Iedereen ziet dat de avond is geannuleerd en alle aanmeldingen worden verwijderd. Dit kan niet terug.</p>
      <button class="btn toegeven" data-a="annuleer-ok">Ja, annuleer de avond</button><button class="btn ghost" data-a="sheet-dicht">Nee, terug</button>`;
  } else if (sh.type === 'verlaat') {
    inner = `<h2>Tafel verlaten?</h2><p>${S.sessie?.status === 'lobby' ? 'Je aanmelding wordt verwijderd. Met de code kun je later weer aanschuiven.' : 'Je doet niet meer mee en je opdracht vervalt. Wie jou als doelwit had, krijgt een gratis wissel.'}</p>
      <button class="btn toegeven" data-a="verlaat-ok">Verlaten</button><button class="btn ghost" data-a="sheet-dicht">Blijven</button>`;
  } else if (sh.type === 'naambestaat') {
    inner = `<h2>${esc(sh.naam)} zit al aan tafel</h2><p>Ben jij dat, op een nieuw toestel (bijvoorbeeld omdat je telefoon leeg is)?</p>
      <button class="btn goud" data-a="join-overname">Ja, ik ben ${esc(sh.naam)}</button><button class="btn" data-a="join-nieuw">Nee, ik ben iemand anders</button>`;
  } else if (sh.type === 'missies') {
    inner = `<h2>Alle opdrachten</h2>${(S.onthulling || []).map((p) => `<div style="padding:14px;border-radius:16px;background:var(--s1);display:flex;flex-direction:column;gap:6px"><b>${esc(p.naam)} <span style="font-weight:400;color:var(--faint)">· ${p.totaal} punten</span></b>${(p.opdrachten || []).map((o) => { const [c, t] = status(o); return `<span style="color:var(--muted);font-size:15px">${esc(o.tekst)} <span style="color:${c === 'good' ? 'var(--goud)' : c === 'bad' ? 'var(--rood-t)' : 'var(--faint)'}">· ${t}, ${fmtPt(o.punten)}</span></span>`; }).join('') || '<span style="color:var(--faint)">Geen opdrachten</span>'}</div>`).join('')}
      <button class="btn ghost" data-a="sheet-dicht">Sluiten</button>`;
  }
  const key = sh.type + (sh.id || ''), nieuw = key !== vSheet.laatste; vSheet.laatste = key;
  return `<div class="scrim ${nieuw ? 'anim' : ''} ${sh.type === 'melding' ? 'schud' : ''}" data-a="scrim"><div class="sheet" role="dialog" aria-modal="true">${inner}${S.fout ? `<p class="error" role="alert">${esc(S.fout)}</p>` : ''}</div></div>`;
}

vToasts.gezien = new Set();
function vToasts() {
  if (!S.toasts.length) return '';
  const nieuw = (id) => { if (vToasts.gezien.has(id)) return ''; vToasts.gezien.add(id); return 'anim'; };
  return `<div class="toasts" aria-live="polite">${S.toasts.map((t) => `<button class="toast ${nieuw(t.id)}" data-a="toast" data-id="${t.id}"><b>${esc(t.titel)}</b>${t.tekst ? `<span>${esc(t.tekst)}</span>` : ''}</button>`).join('')}</div>`;
}
function toast(titel, tekst = '', ms = 5000) {
  const id = Math.random().toString(36).slice(2);
  S.toasts.push({ id, titel, tekst });
  setTimeout(() => { S.toasts = S.toasts.filter((t) => t.id !== id); render(); }, ms);
  render();
}

// ---------- QR en timers ----------
function tekenQR() {
  const el = document.getElementById('qr');
  if (!el || !window.maakQR) return;
  el.innerHTML = window.maakQR(location.origin + location.pathname.replace(/index\.html$/, '') + '?code=' + S.sessie.code);
}
const wasNul = new Set();
function tik() {
  clearTimeout(tikTimer);
  if (S.view !== 'sessie' || S.sessie?.status !== 'spel') return;
  let rerender = false;
  for (const b of openBesch()) {
    const lang = (nu() - new Date(b.laatste_meedoen).getTime()) / 1000 > HOST_SLUIT, key = b.id + b.laatste_meedoen;
    if (lang && !wasNul.has(key + 'lang')) { wasNul.add(key + 'lang'); rerender = true; }
    // W5: wie betrapt is, trilt elke 15 seconden tot hij kiest
    if (b.beschuldigde_id === ik()?.id && heeftCeremonie() && Date.now() - (tik.gezoemd || 0) >= HERINNER) { tik.gezoemd = Date.now(); tril(TRIL.betrapt); speel('seintje'); }
  }
  document.querySelectorAll('[data-tijdblok]').forEach((e) => { const ms = Number(e.dataset.tijdblok) - nu(); if (ms <= LAATSTE10 && !e.classList.contains('rood')) rerender = true; e.classList.toggle('rood', ms <= LAATSTE10); const bk = e.querySelector('[data-tijdbalk]'); if (bk) bk.style.width = Math.min(100, Math.max(0, 100 - (ms / SPELDUUR) * 100)) + '%'; });
  document.querySelectorAll('[data-speltijd]').forEach((e) => { const ms = Number(e.dataset.speltijd) - nu(); e.textContent = fmtMin(ms); if (ms <= 0 && !tik.eindPing) { tik.eindPing = true; ping(); } });
  document.querySelectorAll('[data-waard]').forEach((e) => { const v = String(punten8(missieSec())); if (e.textContent !== v) e.textContent = v; });
  document.querySelectorAll('[data-wacht]').forEach((e) => { const ms = Number(e.dataset.wacht) - nu(); e.textContent = fmtMin(ms); if (ms <= 0 && !tik.wachtLaad) { tik.wachtLaad = true; laadMissie().then(() => { tik.wachtLaad = false; render(); }); } });
  document.querySelectorAll('[data-wachtbalk]').forEach((e) => { e.style.width = Math.max(0, Math.min(100, (Number(e.dataset.wachtbalk) - nu()) / 600)) + '%'; });
  if (S.briefje && S.briefje.tot <= nu()) { S.briefje = null; rerender = true; }
  { const bd = betrapDicht(); if (tik.bd !== bd) { tik.bd = bd; rerender = true; } }
  if (!S.sessie.gestart_op && vUitlegWacht.sinds && !document.querySelector('[data-a="host-start-nu"]') && echteHost() && nu() - vUitlegWacht.sinds > 60000) rerender = true;
  if (rerender) return render();
  tikTimer = setTimeout(tik, 250);
}
// Korte trillingen (< 100 ms) voel je op veel telefoons nauwelijks; daarom langere patronen.
const TRIL = { tik: 160, melding: [350, 120, 350], betrapt: [600, 150, 600, 150, 600] };
function tril(p) { try { navigator.vibrate?.(p); } catch {} }

// ---------- sessie laden en realtime ----------
async function laadAlles() {
  if (!S.sid) return;
  const sid = S.sid;
  const [ses, spl, bes, dee, ove] = await Promise.all([
    sb.from('sessies').select('*').eq('id', sid).maybeSingle(),
    sb.from('spelers').select('*').eq('sessie_id', sid).order('volgnr'),
    sb.from('beschuldigingen').select('*').eq('sessie_id', sid).order('aangemaakt'),
    sb.from('deelnames').select('*').eq('sessie_id', sid),
    sb.from('overnames').select('*').eq('sessie_id', sid).eq('status', 'open'),
  ]);
  if (sid !== S.sid) return;
  if (ses.error || spl.error) { console.warn(ses.error || spl.error); return; }
  if (!ses.data) return verlaat(S.eersteLaad ? null : 'Deze avond bestaat niet meer, of je bent van tafel gehaald.');
  if (ses.data.status === 'geannuleerd') return verlaat('De host heeft de avond geannuleerd.');
  const vorig = { status: S.sessie?.status, ost: ik()?.opdracht_status, als: ik()?.id, stap: S.sessie && `${S.sessie.onthul_index}${S.sessie.onthul_stap}${S.sessie.onthul_opdracht}`, versie: S.sessie?.onthul_versie, start: S.sessie?.gestart_op };
  S.sessie = ses.data; S.spelers = spl.data || []; S.deel = dee.data || []; S.overnames = ove.data || [];
  const nieuweBesch = bes.data || [];
  if (!ik()) return verlaat(S.eersteLaad ? null : 'Je zit niet meer aan deze tafel.');
  meldingen(nieuweBesch);
  S.besch = nieuweBesch;
  ls.set('sessie', { sid, code: S.sessie.code });
  // Nieuwe ronde (W12). Een telefoon die op slot was, kan de lobby gemist hebben en springt dan van de eindstand meteen naar het spel.
  // Dit staat vóór het ophalen hieronder, zodat het niets terugzet wat iemand intussen al heeft aangetikt.
  if (S.sessie.status !== vorig.status && vorig.status && (S.sessie.status === 'lobby' || (S.sessie.status === 'spel' && vorig.status !== 'lobby'))) { S.missie = null; S.onthulling = null; S.uitslag = null; S.sheet = null; tik.eindPing = false; }
  if (S.sessie.status === 'spel' && vorig.status !== 'spel') { S.uitlegStap = 0; S.envelop = 'dicht'; uitlegGereed.bezig = null; vUitlegWacht.sinds = null; }
  const beschSleutel = S.besch.map((b) => b.id + b.status + b.toch_raak).join();
  if (S.sessie.status === 'spel' && (!S.missie || vorig.status !== 'spel' || vorig.start !== S.sessie.gestart_op || vorig.ost !== ik().opdracht_status || vorig.als !== ik().id || laadAlles.besch !== beschSleutel)) await laadMissie();
  if (['onthulling', 'einde'].includes(S.sessie.status) && (!S.onthulling || vorig.status !== S.sessie.status || laadAlles.besch !== beschSleutel || vorig.versie !== S.sessie.onthul_versie)) {
    try { S.onthulling = await rpc('onthulling_data', { p_sessie: sid }); } catch (e) { console.warn(e); }
  }
  laadAlles.besch = beschSleutel;
  if (S.sessie.status === 'onthulling' && vorig.stap !== `${S.sessie.onthul_index}${S.sessie.onthul_stap}${S.sessie.onthul_opdracht}` && S.sessie.onthul_stap === 'missie' && isHost()) {
    const h = huidig(), o = h.data?.opdrachten?.[h.j]; if (o?.uitkomst === 'geflikt') setTimeout(() => feest(true), 900);   // D18: onthulling zonder geluid
  }
  if (S.sessie.status === 'spel' && !S.missie?.heeft_missie) tik.eindPing = false;
  S.eersteLaad = false;
  render();
}
// Loopt er al een verversing, dan wacht de aanroeper op een nieuwe ronde daarna
// (de lopende is misschien gestart vóór de wijziging die de aanroeper net deed).
let laadtBezig = null, volgende = null;
function laadNu() {
  if (laadtBezig) {
    if (!volgende) volgende = laadtBezig.then(() => { volgende = null; return laadNu(); });
    return volgende;
  }
  laadtBezig = laadAlles().catch(console.warn).finally(() => { laadtBezig = null; });
  return laadtBezig;
}
const planLaad = () => { clearTimeout(laadTimer); laadTimer = setTimeout(laadNu, 120); };
async function laadMissie() {
  try {
    const was = S.missie?.status, m = await rpc('mijn_missie', { p_sessie: S.sid });
    S.missie = m; S.missieOp = nu();
    // D15: na de minuut wachten een melding in de app
    if (was === 'wacht' && m?.status === 'actief') { S.nieuwMelding = m.kiezen ? false : Date.now(); tril(TRIL.melding); }
  } catch (e) { S.fout = foutTekst(e); }
}

function meldingen(nieuw) {
  const me = ik(); if (!me) return;
  const key = 'gezien.' + S.sid;
  if (!S.gezien.size) (ls.get(key, []) || []).forEach((x) => S.gezien.add(x));
  for (const b of nieuw) {
    if (b.status === 'open') {
      // W25: zoemer bij iedereen (eigen keuze per telefoon); W26: de verdachte hoort het seintje
      if (!S.gezien.has(b.id) && b.beschuldigde_id !== me.id && !S.eersteLaad) { if (S.sheet?.type !== 'menu') S.sheet = null; tril(TRIL.melding); zoemer(); }
      if (b.beschuldigde_id === me.id && !S.gezien.has(b.id)) { tril(TRIL.betrapt); speel('seintje'); tik.gezoemd = Date.now(); }
      S.gezien.add(b.id);
    }
  }
  // W6: de laatste uitslag blijft staan tot deze speler op Verder spelen drukt, ook na herladen of wisselen van speler in de test
  const laatste = nieuw.some((b) => b.status === 'open') || S.sessie.status !== 'spel' ? null
    : nieuw.filter((b) => ['toegegeven', 'afgewezen'].includes(b.status) && b.aangemaakt >= me.aangemaakt).sort((a, b) => (a.afgerond_op < b.afgerond_op ? 1 : -1))[0];
  S.uitslag = laatste && !S.gezien.has(`${laatste.id}:weg:${me.id}`) ? laatste.id : null;
  if (S.uitslag && !S.gezien.has(`${laatste.id}:klonk`)) {
    S.gezien.add(`${laatste.id}:klonk`);
    if ((!S.eersteLaad || S.sessie.test) && nu() - new Date(laatste.afgerond_op) < 60000) speel(laatste.status === 'toegegeven' ? 'celdeur' : 'toeter');   // W28: op alle telefoons
    if (S.sheet && ['melding', 'open-besch'].includes(S.sheet.type) && S.sheet.id === laatste.id) S.sheet = null;
  }
  ls.set(key, [...S.gezien].slice(-300));
}
function sluitUitslag() {
  if (!S.uitslag) return;
  S.gezien.add(`${S.uitslag}:weg:${ik()?.id}`); ls.set('gezien.' + S.sid, [...S.gezien].slice(-300));
  S.uitslag = null;
}

function abonneer() {
  if (kanaal) sb.removeChannel(kanaal);
  const sid = S.sid, f = `sessie_id=eq.${sid}`;
  kanaal = sb.channel('sessie-' + sid)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sessies', filter: `id=eq.${sid}` }, planLaad)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'spelers', filter: f }, planLaad)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'beschuldigingen', filter: f }, planLaad)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'deelnames', filter: f }, planLaad)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'overnames', filter: f }, planLaad)
    .subscribe((st) => { if (st === 'SUBSCRIBED') planLaad(); });
}
async function ping() {
  if (!S.sid) return;
  try {
    const t0 = Date.now(), r = await rpc('ping', { p_sessie: S.sid }), t1 = Date.now(), rtt = t1 - t0;
    if (r?.weg) return planLaad();
    if (r?.nu && (rtt < (S.besteRtt ?? Infinity) || rtt < 400)) { S.besteRtt = Math.min(rtt, S.besteRtt ?? Infinity); S.offset = new Date(r.nu).getTime() - (t0 + t1) / 2; }
  } catch (e) { if (String(e.message).includes('geen_speler')) planLaad(); }
}
async function betreed(sid) {
  S.sid = sid; S.sessie = null; S.missie = null; S.onthulling = null; S.besch = []; S.gezien = new Set(); S.eersteLaad = true;
  S.view = 'sessie'; S.fout = null; S.uitlegStap = 0; S.envelop = 'dicht'; S.bevestig = null;
  render(); abonneer(); await ping(); await laadNu();
  clearInterval(pingTimer); pingTimer = setInterval(ping, 25000);
  pushKoppel();
}
function verlaat(msg) {
  if (kanaal) { sb.removeChannel(kanaal); kanaal = null; }
  clearInterval(pingTimer); ls.del('sessie');
  S.sid = null; S.sessie = null; S.missie = null; S.onthulling = null; S.sheet = null; S.uitslag = null; S.spelers = []; S.besch = []; S.bevestig = null;
  S.fout = msg || null; S.view = msg ? 'weg' : 'home';
  render();
}

// ---------- geluid ----------
// Eén AudioContext met een harde hoofdregelaar en een compressor (luid zonder kraken).
// Volume van de telefoon zelf kan een webapp niet aanpassen; op iPhone speelt dit wel als hij op stil staat.
const geluidAan = () => ls.get('geluid') === 'aan';
let AC = null, MASTER = null;
function audio() {
  if (!geluidAan()) return null;
  try {
    if (!AC) {
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
      AC = new (window.AudioContext || window.webkitAudioContext)();
      const comp = AC.createDynamicsCompressor();
      comp.threshold.value = -18; comp.ratio.value = 6; comp.attack.value = 0.003; comp.release.value = 0.12;
      MASTER = AC.createGain(); MASTER.gain.value = 1.0;
      const uit = AC.createGain(); uit.gain.value = 0.9;
      MASTER.connect(comp).connect(uit).connect(AC.destination);
    }
    if (AC.state === 'suspended') AC.resume();
    return AC;
  } catch { return null; }
}
function toon(ctx, { type = 'sine', f1, f2, t = 0, duur = 0.3, piek = 0.6, filter, vib, galm }) {
  const o = ctx.createOscillator(), g = ctx.createGain(), s = ctx.currentTime + t;
  o.type = type; o.frequency.setValueAtTime(f1, s); if (f2) o.frequency.exponentialRampToValueAtTime(f2, s + duur * 0.8);
  if (vib) { const l = ctx.createOscillator(), lg = ctx.createGain(); l.frequency.value = vib[0]; lg.gain.value = vib[1]; l.connect(lg).connect(o.frequency); l.start(s); l.stop(s + duur + 0.05); }
  g.gain.setValueAtTime(0.0001, s); g.gain.exponentialRampToValueAtTime(piek, s + 0.012);
  if (!galm) g.gain.setValueAtTime(piek, s + duur * 0.55);
  g.gain.exponentialRampToValueAtTime(0.0001, s + duur);
  let uit = g;
  if (filter) { const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = filter; g.connect(lp); uit = lp; }
  o.connect(g); uit.connect(MASTER); o.start(s); o.stop(s + duur + 0.05);
}
// Stempel-bonk (onthulling)
function bonk() {
  const ctx = audio(); if (!ctx) return;
  try { toon(ctx, { f1: 150, f2: 45, duur: 0.32, piek: 0.95 }); toon(ctx, { type: 'triangle', f1: 90, f2: 40, duur: 0.22, piek: 0.5 }); } catch {}
}
// D18: geluiden uit het ontwerp (Web Audio, zonder bestanden). Alles via MASTER → compressor.
function sToon(c, type, f, t0, dur, vol, eind) {
  const o = c.createOscillator(), g = c.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t0);
  if (eind) o.frequency.linearRampToValueAtTime(eind, t0 + dur);
  g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(vol, t0 + 0.01);
  g.gain.setValueAtTime(vol, t0 + dur - 0.03); g.gain.linearRampToValueAtTime(0, t0 + dur);
  o.connect(g); g.connect(MASTER); o.start(t0); o.stop(t0 + dur + 0.02);
}
function ruisBron(c, t0, dur) {
  const n = Math.floor(c.sampleRate * dur), buf = c.createBuffer(1, n, c.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  const src = c.createBufferSource(); src.buffer = buf; src.start(t0); return src;
}
const GELUID = {
  sirene(c, t) { for (let i = 0; i < 4; i++) { sToon(c, 'sawtooth', 700, t + i * 0.5, 0.25, 0.32, 1500); sToon(c, 'sawtooth', 1500, t + i * 0.5 + 0.25, 0.25, 0.32, 700); } },
  bel(c, t) { for (let i = 0; i < 40; i++) sToon(c, 'square', i % 2 ? 2350 : 2650, t + i * 0.05, 0.045, 0.16); },
  fluit(c, t) {
    const stoot = (t0, d) => {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sine'; o.frequency.value = 3050;
      const fm = c.createOscillator(), fmg = c.createGain(); fm.frequency.value = 34; fmg.gain.value = 230; fm.connect(fmg); fmg.connect(o.frequency);
      const am = c.createOscillator(), amg = c.createGain(), env = c.createGain();
      am.frequency.value = 34; amg.gain.value = 0.14; am.connect(amg); amg.connect(env.gain); env.gain.value = 0.32;
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(1, t0 + 0.025);
      g.gain.setValueAtTime(1, t0 + d - 0.06); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
      o.connect(env); env.connect(g); g.connect(MASTER);
      const src = ruisBron(c, t0, d), bp = c.createBiquadFilter(), ng = c.createGain();
      bp.type = 'bandpass'; bp.frequency.value = 3000; bp.Q.value = 3; ng.gain.value = 0.5; src.connect(bp); bp.connect(ng); ng.connect(g);
      [o, fm, am].forEach((x) => { x.start(t0); x.stop(t0 + d + 0.02); });
    };
    stoot(t, 0.28); stoot(t + 0.42, 0.28); stoot(t + 0.84, 1.1);
  },
  alarmklok(c, t) { for (let i = 0; i < 16; i++) sToon(c, 'square', i % 2 ? 660 : 990, t + i * 0.125, 0.11, 0.22); },
  // W26: zacht seintje voor de betrapte (drie belletjes omhoog)
  seintje(c, t) {
    [[659, 0], [784, 0.18], [1047, 0.36]].forEach(([f, d]) => [[1, 0.34], [2, 0.06]].forEach(([m, v]) => {
      const o = c.createOscillator(), g = c.createGain(); o.type = 'sine'; o.frequency.value = f * m;
      g.gain.setValueAtTime(0, t + d); g.gain.linearRampToValueAtTime(v, t + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0008, t + d + 0.9);
      o.connect(g); g.connect(MASTER); o.start(t + d); o.stop(t + d + 0.95);
    }));
  },
  // W28: Je hebt me! = celdeur die dichtslaat
  celdeur(c, t) {
    const stuk = (t0, dur, type, freq, q, vol, aan) => {
      const src = ruisBron(c, t0, dur), fl = c.createBiquadFilter(), g = c.createGain();
      fl.type = type; fl.frequency.value = freq; fl.Q.value = q;
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(vol, t0 + (aan || 0.004)); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(fl); fl.connect(g); g.connect(MASTER);
    };
    const schuif = ruisBron(c, t, 0.5), sf = c.createBiquadFilter(), sg = c.createGain();
    sf.type = 'bandpass'; sf.frequency.setValueAtTime(500, t); sf.frequency.linearRampToValueAtTime(900, t + 0.45); sf.Q.value = 1.2;
    sg.gain.setValueAtTime(0.0001, t); sg.gain.exponentialRampToValueAtTime(0.35, t + 0.35); sg.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
    schuif.connect(sf); sf.connect(sg); sg.connect(MASTER);
    const k = t + 0.45;
    sToon(c, 'sine', 62, k, 0.35, 1.0, 34);
    stuk(k, 0.3, 'lowpass', 320, 0.7, 1.8); stuk(k, 0.08, 'highpass', 1800, 0.7, 0.9);
    [[380, 1.5], [920, 1.2], [1640, 0.9], [2750, 0.6]].forEach(([fr, d]) => stuk(k, d, 'bandpass', fr, 30, 1.6, 0.003));
    stuk(k + 0.32, 0.05, 'highpass', 2600, 0.8, 0.9); stuk(k + 0.39, 0.04, 'highpass', 3200, 0.8, 0.6); stuk(k + 0.32, 0.5, 'bandpass', 1300, 20, 0.5, 0.003);
  },
  // W28: Mooi niet! = zielige toeter
  toeter(c, t) {
    [196, 185, 175, 165].forEach((f, i) => {
      const lang = i === 3, d = lang ? 1.2 : 0.4, t0 = t + i * 0.46, fl = c.createBiquadFilter(), g = c.createGain();
      fl.type = 'lowpass'; fl.Q.value = 2;
      fl.frequency.setValueAtTime(350, t0); fl.frequency.linearRampToValueAtTime(950, t0 + 0.12); fl.frequency.linearRampToValueAtTime(lang ? 420 : 600, t0 + d);
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.5, t0 + 0.07); g.gain.setValueAtTime(0.5, t0 + d * 0.6); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.15);
      fl.connect(g); g.connect(MASTER);
      [[1, 'triangle', 1], [2, 'sine', 0.45], [3, 'sine', 0.18]].forEach(([m, type, v]) => {
        const o = c.createOscillator(), og = c.createGain(); o.type = type; o.frequency.setValueAtTime(f * m, t0);
        if (lang) { o.frequency.linearRampToValueAtTime(f * m * 0.94, t0 + d); const lfo = c.createOscillator(), lg = c.createGain(); lfo.frequency.value = 5.5; lg.gain.value = 5 * m; lfo.connect(lg); lg.connect(o.frequency); lfo.start(t0 + 0.3); lfo.stop(t0 + d + 0.15); }
        og.gain.value = v; o.connect(og); og.connect(fl); o.start(t0); o.stop(t0 + d + 0.2);
      });
    });
  },
};
function speel(naam) { const c = audio(); if (!c) return; window.dispatchEvent(new CustomEvent('geluid', { detail: naam })); try { GELUID[naam](c, c.currentTime + 0.05); } catch (e) { console.warn(e); } }
// W25: vier zoemers van 2 s plus eigen opname; bij een betrapping op ieders telefoon
const ZOEMERS = [['Sirene', (c) => GELUID.sirene(c, c.currentTime + 0.05)], ['Schoolbel', (c) => GELUID.bel(c, c.currentTime + 0.05)],
  ['Scheidsfluit', (c) => GELUID.fluit(c, c.currentTime + 0.05)], ['Alarmklok', (c) => GELUID.alarmklok(c, c.currentTime + 0.05)]];
// Eigen zoemer: zelf opgenomen (max 3 s), bewaard op deze telefoon. Stilte aan het begin wordt overgeslagen
// en het volume gelijkgetrokken, zodat hij meteen en even hard klinkt als de andere zoemers.
const EIGEN = ZOEMERS.length, OPNAME_MAX = 60000;  // geen echte grens; alleen een vangnet voor de opslag op de telefoon
{ const oud = ls.get('zoemer'); if (oud != null && ls.get('zoemer2') == null) ls.set('zoemer2', oud === 10 ? 4 : 0); }   // oude keuze: eigen blijft eigen, de rest wordt Sirene
const zoemerNr = () => { const n = ls.get('zoemer2', 0); return n === EIGEN && ls.get('zoemer.eigen') ? EIGEN : Math.min(ZOEMERS.length - 1, Math.max(0, n)); };
let EIGEN_BUF = null, REC = null;
async function eigenBuffer(ctx) {
  const d = ls.get('zoemer.eigen'); if (!d) return null;
  if (EIGEN_BUF?.d === d) return EIGEN_BUF;
  const bin = Uint8Array.from(atob(d.slice(d.indexOf(',') + 1)), (c) => c.charCodeAt(0));
  const buf = await new Promise((ok, nee) => { const p = ctx.decodeAudioData(bin.buffer, ok, nee); p?.catch?.(nee); });
  const x = buf.getChannelData(0); let piek = 0; for (let i = 0; i < x.length; i++) piek = Math.max(piek, Math.abs(x[i]));
  let start = 0; const drempel = piek * 0.12; while (start < x.length && Math.abs(x[start]) < drempel) start++;
  // Even luid als de standaardzoemers: gelijktrekken op gemiddelde luidheid (RMS van het hoorbare deel, doel −11 dBFS)
  // met een zachte begrenzer (tanh) zodat de pieken niet kraken. Werkt ook voor eerder opgenomen geluiden.
  let som = 0, n = 0; for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > piek * 0.05) { som += x[i] * x[i]; n++; }
  const rms = n ? Math.sqrt(som / n) : 0, g = rms > 0 ? Math.min(40, 0.28 / rms) : 1;
  for (let c = 0; c < buf.numberOfChannels; c++) { const y = buf.getChannelData(c); for (let i = 0; i < y.length; i++) y[i] = 0.97 * Math.tanh(y[i] * g); }
  EIGEN_BUF = { d, buf, start: Math.max(0, start / buf.sampleRate - 0.02), gain: 1 };
  return EIGEN_BUF;
}
function speelEigen(ctx) {
  eigenBuffer(ctx).then((e) => {
    if (!e) return; const src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = e.buf; g.gain.value = e.gain; src.connect(g).connect(MASTER); src.start(0, e.start);
  }).catch(() => { try { new Audio(ls.get('zoemer.eigen')).play(); } catch {} });
}
function zoemer(nr = zoemerNr()) {
  const ctx = audio(); if (!ctx) return;
  try { if (nr === EIGEN) speelEigen(ctx); else ZOEMERS[nr][1](ctx); } catch {}
}
async function startOpname() {
  if (REC) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { toast('Opnemen lukt hier niet', 'Deze browser kan geen geluid opnemen. Kies een van de zoemers.', 5000); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false } }); }
  catch { toast('Geen toegang tot je microfoon', 'Sta de microfoon toe voor Betrapt! in de instellingen van je telefoon, dan kun je een eigen zoemer opnemen.', 6000); return; }
  const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported?.(t));
  let mr; try { mr = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 64000 } : undefined); } catch { mr = new MediaRecorder(stream); }
  const delen = [];
  mr.ondataavailable = (e) => { if (e.data?.size) delen.push(e.data); };
  mr.onstop = () => {
    stream.getTracks().forEach((t) => t.stop()); clearTimeout(REC?.t); clearInterval(REC?.klok); REC = null;
    const blob = new Blob(delen, { type: mr.mimeType || type || 'audio/webm' });
    verwerkOpname(blob).then((url) => {
      if (!url) { toast('Geen geluid gehoord', 'Er is niks bewaard. Maak je geluid wat harder, dicht bij de microfoon.', 5000); render(); return; }
      if (url === 'te_stil') { ls.set('zoemer2', 0); toast('Te zacht voor een zoemer', 'Je opname is niet bewaard; je zoemer is Sirene. Neem iets hards op, dicht bij de microfoon.', 6000); render(); zoemer(0); return; }
      try { localStorage.setItem('ta.zoemer.eigen', JSON.stringify(url)); } catch { toast('Opname te groot', 'Probeer een kortere opname.', 4000); render(); return; }
      EIGEN_BUF = null; ls.set('zoemer2', EIGEN); if (!geluidAan()) ls.set('geluid', 'aan');
      render(); zoemer(EIGEN);
    }).catch(() => { toast('Opname mislukt', 'Probeer het nog eens.', 4000); render(); });
  };
  mr.start();
  REC = { mr, start: Date.now(), t: setTimeout(stopOpname, OPNAME_MAX) };
  REC.klok = setInterval(() => { const el = document.querySelector('[data-opname]'); if (el) { const sec = Math.floor((Date.now() - REC.start) / 1000); el.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; } }, 250);
  render();
}
// Opname schoonmaken: stilte aan het begin en het eind eraf (pauzes in het midden blijven), volume gelijkgetrokken.
// Niks boven het achtergrondgeruis = niks bewaren. Bewaard als WAV (mono 22 kHz).
async function verwerkOpname(blob) {
  const ac = new (window.AudioContext || window.webkitAudioContext)();
  try {
    const buf = await new Promise((ok, nee) => { blob.arrayBuffer().then((ab) => { const p = ac.decodeAudioData(ab, ok, nee); p?.catch?.(nee); }, nee); });
    const sr = 22050, len = Math.max(1, Math.ceil(buf.duration * sr));
    const off = new OfflineAudioContext(1, len, sr), src = off.createBufferSource();
    src.buffer = buf; src.connect(off.destination); src.start();
    const x = (await off.startRendering()).getChannelData(0);
    const ven = Math.round(sr * 0.02), n = Math.floor(x.length / ven), rms = new Float32Array(n);
    for (let i = 0; i < n; i++) { let t = 0; for (let j = i * ven; j < (i + 1) * ven; j++) t += x[j] * x[j]; rms[i] = Math.sqrt(t / ven); }
    const sorted = Array.from(rms).sort((a, b) => a - b), ruis = sorted[Math.floor(n * 0.2)] || 0, piek = sorted[n - 1] || 0;
    if (piek < 0.02 || piek < ruis * 4) return null;                       // niks boven het achtergrondgeruis
    const drempel = Math.max(ruis * 2.5, piek * 0.08);
    let eerste = 0, laatste = n - 1;
    while (eerste < n && rms[eerste] < drempel) eerste++;
    while (laatste > eerste && rms[laatste] < drempel) laatste--;
    const van = Math.max(0, (eerste - 3) * ven), tot = Math.min(x.length, (laatste + 8) * ven);   // 60 ms aanloop, 160 ms uitloop
    let uit = x.subarray(van, tot);
    if (uit.length < sr * 0.08) return null;
    let max = 0; for (let i = 0; i < uit.length; i++) max = Math.max(max, Math.abs(uit[i]));
    const g = 0.9 / max;
    // D18: gemiddeld stiller dan −20 dB (na gelijktrekken) = vooral tikjes of geruis: dan Sirene
    let som = 0; for (let i = 0; i < uit.length; i++) som += (uit[i] * g) ** 2;
    if (Math.sqrt(som / uit.length) < 0.1) return 'te_stil';
    // De opname blijft zo lang of kort als hij is (niet herhalen)
    const fade = Math.min(200, uit.length >> 2);
    const dv = new DataView(new ArrayBuffer(44 + uit.length * 2)), w = (o, t) => { for (let i = 0; i < t.length; i++) dv.setUint8(o + i, t.charCodeAt(i)); };
    w(0, 'RIFF'); dv.setUint32(4, 36 + uit.length * 2, true); w(8, 'WAVEfmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, sr, true); dv.setUint32(28, sr * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, 'data'); dv.setUint32(40, uit.length * 2, true);
    for (let i = 0; i < uit.length; i++) { const f = Math.min(1, i / fade, (uit.length - 1 - i) / fade); dv.setInt16(44 + i * 2, Math.max(-1, Math.min(1, uit[i] * g * f)) * 32767, true); }
    const bytes = new Uint8Array(dv.buffer); let bin = ''; for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return 'data:audio/wav;base64,' + btoa(bin);
  } finally { try { ac.close(); } catch {} }
}
function stopOpname() { try { if (REC?.mr.state === 'recording') REC.mr.stop(); } catch {} }
function zoemerKeuze() {
  const zn = zoemerNr(), eigen = !!ls.get('zoemer.eigen');
  return `<div class="mn-zoemers" role="radiogroup" aria-label="Kies je zoemer">${ZOEMERS.map(([n], i) => `<button class="zm ${i === zn ? 'aan' : ''}" role="radio" aria-checked="${i === zn}" data-a="zoemer-kies" data-i="${i}"><span class="zm-speel" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z"/></svg></span><span>${esc(n)}</span>${i === zn ? `<span class="zm-vink">${I.vink}</span>` : ''}</button>`).join('')}
      ${eigen ? `<button class="zm zm-eigen ${zn === EIGEN ? 'aan' : ''}" role="radio" aria-checked="${zn === EIGEN}" data-a="zoemer-kies" data-i="${EIGEN}">${I.mic}Mijn eigen geluid</button>` : ''}</div>
    <div class="opname">${REC ? `<button class="opn-knop neemt" data-a="opname-stop"><span class="opn-dot"></span><b>Neemt op… tik om te stoppen</b><span class="opn-tijd" data-opname="${REC.start}">0:00</span></button>`
      : `<button class="opn-knop" data-a="opname-start"><span class="opn-dot"></span><b>${eigen ? 'Opnieuw opnemen' : 'Zelf een zoemer opnemen'}</b></button>${eigen ? '<button class="opn-wis" data-a="opname-wis">Wissen</button>' : ''}`}
      <small>Je geluid klinkt precies zo lang als je het opneemt. Stilte aan het begin en eind gaat eraf. Het blijft op deze telefoon.</small></div>`;
}
// Ontgrendel het geluid bij elke tik (iPhone/Chrome spelen pas na een aanraking)
document.addEventListener('pointerdown', () => { if (geluidAan() && (!AC || AC.state !== 'running')) { const c = audio(); if (c && zoemerNr() === EIGEN) eigenBuffer(c).catch(() => {}); } }, { capture: true, passive: true });

// ---------- feest bij onthulling ----------
function feest(groot) {
  const kleuren = ['#E9C774', '#FBF3E4', '#B3262E', '#1F5C45', '#F5DDA0'];
  const box = document.createElement('div'); box.className = 'confetti';
  for (let i = 0; i < (groot ? 90 : 30); i++) {
    const c = document.createElement('i');
    c.style.left = Math.random() * 100 + '%'; c.style.background = kleuren[i % kleuren.length];
    c.style.animationDuration = 2 + Math.random() * 2 + 's'; c.style.animationDelay = Math.random() * 0.6 + 's';
    box.appendChild(c);
  }
  document.body.appendChild(box); setTimeout(() => box.remove(), 5000);   // D18: geen geluid
}

// ---------- acties ----------
async function doe(fn) {
  if (S.bezig) return;
  S.bezig = true; S.fout = null; render();
  try { await fn(); } catch (e) { S.fout = foutTekst(e); console.warn(e); if (!S.sheet && S.view === 'sessie' && S.sessie?.status !== 'lobby') toast(S.fout); }
  finally { S.bezig = false; render(); }
}
const ACTIES = {
  view: (el) => { S.fout = null; S.view = el.dataset.v; },
  speluitleg: () => { S.sheet = null; S.terug = S.view; S.view = 'speluitleg'; window.scrollTo(0, 0); },
  'speluitleg-terug': () => { S.view = S.terug || 'home'; },
  'naar-home': () => verlaat(),
  set: (el) => { S.form[el.dataset.k] = el.dataset.val; },
  geslacht: (el) => { if (S.form.geslacht !== el.dataset.val) S.form.avatar = Math.floor(Math.random() * 20); S.form.geslacht = el.dataset.val; },
  avatar: (el) => { S.form.avatar = Number(el.dataset.i); },
  testomgeving: () => { S.fout = null; if (ls.get('testpin')) { S.sheet = null; S.view = 'test'; } else { S.sheet = { type: 'testpin' }; setTimeout(() => document.getElementById('f-pin')?.focus(), 350); } },
  'testpin-ok': () => { const pin = document.getElementById('f-pin')?.value.trim() || ''; return doe(async () => {
    if (!(await rpc('test_pin', { p_pin: pin }))) throw new Error('pin_fout');
    ls.set('testpin', pin); S.sheet = null; S.view = 'test'; window.scrollTo(0, 0);
  }); },
  'test-aantal': (el) => { S.form.test.aantal = Math.min(9, Math.max(2, S.form.test.aantal + Number(el.dataset.d))); },
  'test-begin': (el) => { S.form.test.begin = el.dataset.val; },
  'test-uitleg': () => { S.form.test.uitleg = !S.form.test.uitleg; },
  'maak-test': () => doe(async () => {
    const f = S.form, t = f.test;
    if (!f.hostNaam.trim()) throw new Error('naam_leeg');
    ls.set('naam', f.hostNaam.trim()); ls.set('profiel', { geslacht: f.geslacht, avatar: f.avatar ?? 0 });
    let r;
    try {
      r = await rpc('maak_testsessie', { p_pin: ls.get('testpin'), p_host_naam: f.hostNaam, p_aantal: t.aantal, p_thema: f.thema, p_moeilijkheid: f.moeilijkheid,
        p_context: f.context.filter((c) => c !== 'versiering' || f.thema === 'kerst'), p_punten: f.punten, p_soorten: f.soorten });
    } catch (e) { if (String(e.message).includes('pin_fout')) { ls.del('testpin'); S.view = 'home'; } throw e; }
    await zetProfiel(r.sessie_id);
    if (f.context.includes('eten')) await rpc('zet_eetstijl', { p_sessie: r.sessie_id, p_eetstijl: f.eetstijl });
    if (!t.uitleg) ls.set('ceremonie.' + r.sessie_id + '.alle', true);
    if (t.begin === 'spel') { if (!S.form.geslacht) { S.form.geslacht = 'm'; S.form.avatar = 0; await zetProfiel(r.sessie_id); } await rpc('zet_gereed', { p_sessie: r.sessie_id }); await rpc('start_spel', { p_sessie: r.sessie_id }); }
    await betreed(r.sessie_id);
  }),
  soort: (el) => { const c = S.form.soorten, v = el.dataset.val; if (c.includes(v) && c.length === 1) return; S.form.soorten = c.includes(v) ? c.filter((x) => x !== v) : [...c, v]; },
  ctx: (el) => { const c = S.form.context, v = el.dataset.val; S.form.context = c.includes(v) ? c.filter((x) => x !== v) : [...c, v]; },
  punten: () => { S.form.punten = !S.form.punten; },
  eetstijl: (el) => { S.form.eetstijl = el.dataset.val; },
  installeer: async () => { const p = S.installPrompt; S.installPrompt = null; p?.prompt(); },
  maak: () => doe(async () => {
    const f = S.form;
    if (!f.hostNaam.trim()) throw new Error('naam_leeg');
    ls.set('naam', f.hostNaam.trim()); ls.set('profiel', { geslacht: f.geslacht, avatar: f.avatar ?? 0 });
    const r = await rpc('maak_sessie', { p_naam: f.naam || null, p_host_naam: f.hostNaam, p_thema: f.thema, p_moeilijkheid: f.moeilijkheid, p_context: f.context.filter((c) => c !== 'versiering' || f.thema === 'kerst'), p_punten: f.punten, p_soorten: f.soorten });
    await zetProfiel(r.sessie_id);
    if (f.context.includes('eten')) await rpc('zet_eetstijl', { p_sessie: r.sessie_id, p_eetstijl: f.eetstijl });
    await betreed(r.sessie_id);
  }),
  join: () => joinMet(null),
  'join-nieuw': () => { S.sheet = null; joinMet('nieuw'); },
  'join-overname': () => { S.sheet = null; joinMet('overname'); },
  'overname-stop': () => { ls.del('overname'); S.overname = null; S.view = 'deelnemen'; },
  scan: () => startScan(),
  stopscan: () => stopScan(),
  'uitleg-volgende': () => { S.uitlegStap++; window.scrollTo(0, 0); },
  'uitleg-klaar': () => { S.uitlegStap = 5; S.envelop = 'dicht'; window.scrollTo(0, 0); uitlegGereed(); },
  'host-start-nu': () => doe(() => rpc('host_start_nu', { p_sessie: S.sid })),
  zegel: () => { if (S.envelop !== 'dicht' || S.envAnim) return; openEnvelop(); },
  'naar-missie': () => { ls.set(ceremonieKey(), true); },
  start: () => doe(() => rpc('start_spel', { p_sessie: S.sid })),
  menu: () => {
    S.sheet = { type: 'menu' };
    if (!S.missiesVersie && sb) rpc('missies_versie').then((v) => { if (v) { S.missiesVersie = v; render(); } }).catch(() => {});
  },
  voltooid: () => { S.sheet = { type: 'voltooid', getuigen: [] }; },
  getuige: (el) => { const g = S.sheet.getuigen, id = el.dataset.id; S.sheet.getuigen = g.includes(id) ? g.filter((x) => x !== id) : [...g, id]; },
  'voltooid-ok': () => doe(async () => {
    await rpc('markeer_voltooid', { p_sessie: S.sid, p_getuigen: S.sheet.getuigen }); S.sheet = null; await laadMissie();
    // D8: discreet: alleen een klein grijs briefje
    S.briefje = { punten: S.missie?.laatste?.punten ?? 0, nieuw: !!S.missie?.heeft_missie && S.missie.status === 'actief', tot: nu() + 8000 };
  }),
  'kies-durf': (el) => doe(async () => {
    const r = await rpc('kies_durf', { p_sessie: S.sid, p_durf: el.dataset.val }); await laadMissie();
    if (S.briefje) S.briefje = { ...S.briefje, nieuw: S.missie?.status === 'actief', tot: nu() + 8000 };
    meldNieuw(r);
  }),
  'kan-niet': () => { S.sheet = { type: 'kan-niet' }; },
  'kan-niet-ok': (el) => doe(async () => { await rpc('kan_niet', { p_sessie: S.sid, p_reden: el.dataset.val }); S.sheet = null; await laadMissie();
    if (!S.missie?.kiezen) toast(S.missie?.status === 'actief' ? 'Nieuwe opdracht' : 'Dit was je laatste opdracht', S.missie?.status === 'actief' ? 'Houd je dossier vast om hem te lezen.' : 'Betrappen kan nog tot het eind.', 3500); }),
  'kan-niet-oordeel': (el) => doe(async () => { await rpc('host_kan_niet', { p_opdracht: el.dataset.id, p_onterecht: el.dataset.val === 'onterecht' }); await laadNu(); }),
  'onthul-naar': (el) => doe(() => rpc('onthul_naar', { p_sessie: S.sid, p_opdracht: Number(el.dataset.i) })),
  'nieuw-oke': () => { S.nieuwMelding = false; },
  beperking: (el) => { const c = ls.get('beperkingen', []) || [], v = el.dataset.val; ls.set('beperkingen', c.includes(v) ? c.filter((x) => x !== v) : [...c, v]); },
  'profiel-klaar': () => { ls.set('profiel.gezien', true); START.profiel = true; if (S.view === 'profiel') { S.view = S.terug || 'home'; zetBeperkingen(S.sid); } },
  profiel: () => { S.sheet = null; S.terug = S.view; S.view = 'profiel'; },
  joker: () => { S.sheet = { type: 'joker' }; },
  'joker-ok': (el) => doe(async () => { const r = await rpc('wissel_opdracht', { p_sessie: S.sid, p_durf: el.dataset.val || null }); S.sheet = null; await laadMissie(); meldNieuw(r); }),
  betrap: (el) => { if (betrapDicht()) return; audio(); return ACTIES.betrap2(el); },
  betrap2: (el) => doe(async () => { await rpc('beschuldig', { p_sessie: S.sid, p_beschuldigde: el.dataset.id }); tril(TRIL.tik); S.sheet = null; await laadNu(); }),
  meedoen: (el) => doe(async () => { await rpc('meedoen', { p_beschuldiging: el.dataset.id }); tril(TRIL.tik); await laadNu(); }),
  'open-besch': (el) => { S.sheet = { type: 'open-besch', id: el.dataset.id }; },
  kies: (el) => { S.bevestig = { id: el.dataset.id, val: el.dataset.val }; },
  'kies-terug': () => { S.bevestig = null; },
  reageer: (el) => doe(async () => { await rpc('reageer', { p_beschuldiging: el.dataset.id, p_toegeven: el.dataset.val === 'ja' }); S.bevestig = null; await laadNu(); }),
  'host-sluit': (el) => doe(() => rpc('host_sluit_beschuldiging', { p_beschuldiging: el.dataset.id })),
  spelermenu: (el) => { S.sheet = { type: 'spelermenu', id: el.dataset.id }; },
  verwijder: (el) => doe(async () => { await rpc('host_verwijder', { p_speler: el.dataset.id }); S.sheet = null; }),
  'extra-joker': (el) => doe(async () => { await rpc('host_extra_joker', { p_speler: el.dataset.id }); S.sheet = null; toast('Wissel gegeven', `${naam(el.dataset.id)} kan nu een andere opdracht kiezen.`, 3000); }),
  'overname-ja': (el) => doe(() => rpc('host_overname', { p_overname: el.dataset.id, p_akkoord: true })),
  'overname-nee': (el) => doe(() => rpc('host_overname', { p_overname: el.dataset.id, p_akkoord: false })),
  'melding-weg': () => doe(() => rpc('host_melding_weg', { p_sessie: S.sid })),
  beeindig: () => { S.sheet = { type: 'beeindig' }; },
  annuleer: () => { S.sheet = { type: 'annuleer' }; },
  'annuleer-ok': () => doe(async () => { await rpc('annuleer_sessie', { p_sessie: S.sid }); S.sheet = null; verlaat(); }),
  verlaat: () => { S.sheet = { type: 'verlaat' }; },
  'verlaat-ok': () => doe(async () => { await rpc('verlaat_sessie', { p_sessie: S.sid }); S.sheet = null; verlaat(); }),
  'beeindig-ok': () => doe(async () => { await rpc('beeindig_spel', { p_sessie: S.sid }); S.sheet = null; }),
  'toch-raak': (el) => doe(async () => { await rpc('host_toch_raak', { p_beschuldiging: el.dataset.id, p_raak: el.dataset.val === 'ja' }); if (el.dataset.val === 'ja') tril(TRIL.tik); await laadNu(); }),
  'onthul-volgende': () => {
    const h = huidig();
    if (h.stap === 'missie' && !h.rij && h.k > 1 && !S.bezig) { S.sessie.onthul_opdracht = (S.sessie.onthul_opdracht || 0) + 1; render(); }   // W29: meteen tonen
    return doe(() => rpc('onthul_stap', { p_sessie: S.sid, p_vooruit: true }));
  },
  'onthul-vorige': () => doe(() => rpc('onthul_stap', { p_sessie: S.sid, p_vooruit: false })),
  'nieuwe-ronde': () => doe(() => rpc('nieuwe_ronde', { p_sessie: S.sid })),
  afsluiten: () => verlaat(),
  'meldingen-aan': () => { START.meldingen = true; S.sheet = null; pushAan().then(render); },
  'meldingen-later': () => { START.meldingen = true; S.sheet = null; },
  'geluid-aan': () => { geluidVerberg(); ls.set('geluid', 'aan'); START.geluid = true; audio(); zoemer(); },
  'geluid-uit': () => { geluidVerberg(); ls.set('geluid', 'uit'); START.geluid = true; },
  'geluid-wissel': () => { if (geluidAan()) ls.set('geluid', 'uit'); else { ls.set('geluid', 'aan'); audio(); zoemer(); } },
  'opstart-verder': () => { if (OPSTART[S.opstart || 0] === 'avatar') zetProfiel(S.sid); S.opstart = (S.opstart || 0) + 1; S.fout = null; window.scrollTo(0, 0); },
  'opstart-vorige': () => { stopOpname(); S.opstart = Math.max(0, (S.opstart || 0) - 1); window.scrollTo(0, 0); },
  'opstart-geluid': (el) => { if (el.dataset.val === 'aan') { ls.set('geluid', 'aan'); audio(); zoemer(); } else { stopOpname(); ls.set('geluid', 'uit'); } },
  'opstart-meldingen': () => { ls.del('meldingen.uit'); pushAan().then(render); },
  'opstart-gereed': () => doe(async () => { stopOpname(); ls.set('profiel.gezien', true); await zetProfiel(S.sid); await rpc('zet_gereed', { p_sessie: S.sid, p_gereed: true }); S.opstart = 0; await laadAlles(); }),
  'opstart-terug': () => doe(async () => { S.opstart = 0; await rpc('zet_gereed', { p_sessie: S.sid, p_gereed: false }); await laadAlles(); }),
  'opname-start': () => startOpname(),
  'opname-stop': () => stopOpname(),
  'opname-wis': () => { ls.del('zoemer.eigen'); EIGEN_BUF = null; if (ls.get('zoemer2', 0) === EIGEN) ls.set('zoemer2', 0); },
  'zoemer-kies': (el) => { ls.set('zoemer2', Number(el.dataset.i)); zoemer(Number(el.dataset.i)); },
  'meldingen-wissel': () => { if (meldingenAan()) { ls.set('meldingen.uit', true); pushAfmelden(); } else { ls.del('meldingen.uit'); return pushAan().then(render); } },
  'app-sluiten': () => { S.sheet = null; try { window.close(); } catch {} setTimeout(() => { S.gesloten = true; render(); }, 250); },
  'app-terug': () => { S.gesloten = false; },  scorebord: () => doe(() => rpc('naar_scorebord', { p_sessie: S.sid })),
  'missies-terug': () => { S.sheet = { type: 'missies' }; },
  'test-als': (el) => doe(async () => {
    if (el.dataset.id === ik()?.id) return;
    await rpc('test_wissel', { p_sessie: S.sid, p_speler: el.dataset.id });
    S.sheet = null; S.uitslag = null; S.missie = null; S.briefje = null; S.nieuwMelding = false; S.eersteLaad = true; S.gezien = new Set(); S.bevestig = null;
    if (S.vasthouden) toonMissie(false);
    await laadNu();
    const me = ik(), b = openBesch().find((x) => x.beschuldigde_id !== me?.id && !doetMee(x.id));
    if (b && S.sessie.status === 'spel') S.sheet = { type: 'melding', id: b.id };
  }),
  'sheet-dicht': () => { S.sheet = null; S.fout = null; },
  scrim: (el, ev) => { if (ev.target === el && S.sheet?.type !== 'naambestaat') { S.sheet = null; S.fout = null; } },
  'uitslag-dicht': sluitUitslag,
  toast: (el) => { S.toasts = S.toasts.filter((t) => t.id !== el.dataset.id); },
};

async function zetProfiel(sid) {
  zetBeperkingen(sid);
  if (!S.form.geslacht) return;
  try { await rpc('zet_profiel', { p_sessie: sid, p_geslacht: S.form.geslacht, p_avatar: S.form.avatar ?? 0 }); } catch (e) { console.warn('profiel', e); }
}
async function joinMet(keuze) {
  await doe(async () => {
    const f = S.form;
    if (f.code.replace(/\s/g, '').length !== 4) throw new Error('code_kort');
    if (!f.spelerNaam.trim()) throw new Error('naam_leeg');
    ls.set('naam', f.spelerNaam.trim()); ls.set('profiel', { geslacht: f.geslacht, avatar: f.avatar ?? 0 });
    const r = await rpc('join_sessie', { p_code: f.code, p_naam: f.spelerNaam, p_keuze: keuze });
    if (r.status === 'naam_bestaat') { S.sheet = { type: 'naambestaat', naam: r.naam }; return; }
    if (r.status === 'overname_aangevraagd') { S.overname = { id: r.overname_id, naam: f.spelerNaam.trim() }; ls.set('overname', S.overname); S.view = 'overname'; wachtOpOvername(); return; }
    await zetProfiel(r.sessie_id);
    await betreed(r.sessie_id);
  });
}
async function wachtOpOvername() {
  while (S.view === 'overname' && S.overname) {
    try {
      const r = await rpc('overname_check', { p_overname: S.overname.id });
      if (r.status === 'goed') { ls.del('overname'); S.overname = null; ls.set('ceremonie.' + r.sessie_id + '.alle', true); return betreed(r.sessie_id); }
      if (r.status === 'geweigerd') { ls.del('overname'); S.overname = null; S.view = 'deelnemen'; S.fout = 'De host heeft het niet bevestigd.'; return render(); }
    } catch (e) { ls.del('overname'); S.overname = null; S.view = 'deelnemen'; S.fout = foutTekst(e); return render(); }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

let scanStream = null;
async function startScan() {
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) { toast('Open de camera-app van je telefoon', 'Richt hem op de QR-code; die opent de app met de code al ingevuld.', 5000); return; }
  try { scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); } catch { toast('Geen toegang tot de camera', 'Typ de code dan over.'); return; }
  S.scannen = true; render();
  const v = document.getElementById('scan'); v.srcObject = scanStream; await v.play().catch(() => {});
  const det = new window.BarcodeDetector({ formats: ['qr_code'] });
  const loop = async () => {
    if (!S.scannen) return;
    try { const raw = (await det.detect(v))[0]?.rawValue; const m = raw && (raw.match(/[?&]code=([A-Za-z]{4})/) || raw.match(/^([A-Za-z]{4})$/)); if (m) { S.form.code = m[1].toUpperCase(); stopScan(); return; } } catch {}
    requestAnimationFrame(loop);
  };
  loop();
}
function stopScan() { S.scannen = false; scanStream?.getTracks().forEach((t) => t.stop()); scanStream = null; render(); }

// ---------- events ----------
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-a]');
  if (!el || el.disabled) return;
  const fn = ACTIES[el.dataset.a]; if (!fn) return;
  if (el.dataset.a === 'scrim' && ev.target !== el) return;
  const r = fn(el, ev);
  if (!(r instanceof Promise)) render();
});
document.addEventListener('keydown', (ev) => {
  const el = ev.target;
  if ((ev.key === 'Enter' || ev.key === ' ') && el.matches?.('[role="button"][data-a]')) { ev.preventDefault(); el.click(); }
  if (el.dataset?.code != null && ev.key === 'Backspace' && !el.value) { const i = Number(el.dataset.code); if (i > 0) document.getElementById('c' + (i - 1))?.focus(); }
  if (ev.key === 'Enter' && S.view === 'deelnemen' && el.matches('input')) ACTIES.join();
  if (ev.key === 'Enter' && S.view === 'nieuw' && el.matches('input')) ACTIES.maak();
  if (ev.key === 'Enter' && el.id === 'f-pin') ACTIES['testpin-ok']();
});
document.addEventListener('input', (ev) => {
  const el = ev.target;
  if (el.dataset.f) { S.form[el.dataset.f] = el.value; return; }
  if (el.dataset.code != null) {
    const i = Number(el.dataset.code), v = el.value.toUpperCase().replace(/[^A-Z]/g, '');
    const arr = (S.form.code + '    ').slice(0, 4).split('');
    if (v.length > 1) v.slice(0, 4 - i).split('').forEach((c, j) => (arr[i + j] = c)); else arr[i] = v || ' ';
    S.form.code = arr.join('').replace(/\s+$/, '');
    document.querySelectorAll('[data-code]').forEach((b, j) => (b.value = (arr[j] || '').trim()));
    if (v && i < 3) document.getElementById('c' + Math.min(3, i + v.length))?.focus();
  }
});
// Geen browsermenu's (Chrome-zoekbalk, delen, kopiëren) buiten invoervelden
document.addEventListener('contextmenu', (ev) => { if (!ev.target.closest('input, textarea')) ev.preventDefault(); });
document.addEventListener('selectstart', (ev) => { if (!ev.target.closest?.('input, textarea')) ev.preventDefault(); });
document.addEventListener('dragstart', (ev) => ev.preventDefault());

// Vasthouden om de opdracht te tonen: open zolang je vasthoudt (D11, geen timer)
const VASTHOUD = '#leesstrook, #checkmissie, #envpapier.leesbaar';
function toonMissie(aan) {
  clearTimeout(leesTimer);
  S.vasthouden = aan;
  document.querySelectorAll(VASTHOUD).forEach((k) => k.classList.toggle('toon', aan));
  document.querySelectorAll('#missiekaart, .accused .acc-dossier').forEach((k) => k.classList.toggle('toon', aan));
  const vel = document.getElementById('vel'), strook = document.getElementById('leesstrook');
  if (aan && vel && strook) {
    vel.classList.remove('klein'); vel.style.maxHeight = Math.max(160, strook.getBoundingClientRect().top - 12) + 'px';
    if (vel.scrollHeight > vel.clientHeight + 1) vel.classList.add('klein');
  }
  document.getElementById('missiewrap')?.classList.toggle('toon-dim', aan);
  if (!aan && S.renderWacht) { S.renderWacht = false; render(); }
}
document.addEventListener('pointerdown', (ev) => { if (ev.target.closest(VASTHOUD)) { ev.preventDefault(); toonMissie(true); } });
['pointerup', 'pointercancel'].forEach((t) => document.addEventListener(t, () => { if (S.vasthouden) toonMissie(false); }));
document.addEventListener('keydown', (ev) => { if (ev.target.matches?.(VASTHOUD) && (ev.key === ' ' || ev.key === 'Enter') && !ev.repeat) { ev.preventDefault(); toonMissie(true); } });
document.addEventListener('keyup', (ev) => { if (ev.target.matches?.(VASTHOUD)) toonMissie(false); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (S.vasthouden) toonMissie(false); } else if (S.sid) { ping(); planLaad(); } });
window.addEventListener('blur', () => { if (S.vasthouden) toonMissie(false); });
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installPrompt = e; if (S.view === 'home') render(); });

// ---------- W4: pushmeldingen ----------
const pushKan = () => 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
const pushStatus = () => (pushKan() ? Notification.permission : 'denied');
function b64urlNaarBytes(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4), raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
async function pushAan() {
  if (!pushKan()) { toast('Meldingen werken hier niet', 'Op een iPhone werkt het alleen als de app op je beginscherm staat.', 6000); return; }
  try { if ((await Notification.requestPermission()) !== 'granted') { toast('Meldingen staan uit', 'Je kunt ze later aanzetten in de instellingen van je telefoon.', 5000); return; } } catch { return; }
  tril(TRIL.tik); await pushKoppel();
}
const meldingenAan = () => pushKan() && pushStatus() === 'granted' && !ls.get('meldingen.uit');
async function pushAfmelden() {
  try { const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.getSubscription(); await sub?.unsubscribe(); } catch (e) { console.warn('push uit', e); }
}
async function pushKoppel() {
  if (ls.get('meldingen.uit')) return;
  if (!S.sid || !CFG.vapidPublicKey || pushStatus() !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlNaarBytes(CFG.vapidPublicKey) }));
    const j = sub.toJSON();
    await rpc('push_aanmelden', { p_sessie: S.sid, p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth });
  } catch (e) { console.warn('push', e); }
}
// Een melding terwijl de app open is: alleen trillen (de service worker stuurt dit door)
navigator.serviceWorker?.addEventListener?.('message', (ev) => { if (ev.data?.soort === 'tril') { tril(ev.data.patroon || TRIL.betrapt); planLaad(); } });

// ---------- W13: terugknop gaat één scherm terug en sluit de app niet ----------
// Elke laag (venster, uitslag, spelregels, beperkingen, formulier) krijgt een eigen stap in de geschiedenis,
// plus één vangstap onderop. Stappen worden alleen na een tik toegevoegd: Chrome slaat stappen zonder tik over.
let HIST = 0, NEGEER = 0, TIK = false;
const SUBVIEW = ['speluitleg', 'profiel', 'nieuw', 'test', 'deelnemen', 'weg'];
const lagen = () => (S.sheet ? 1 : 0) + (S.uitslag ? 1 : 0) + (SUBVIEW.includes(S.view) ? 1 : 0);
function histSync() {
  const wil = 1 + lagen();
  if (TIK) while (HIST < wil) { try { history.pushState({ betrapt: HIST + 1 }, ''); HIST++; } catch { break; } }
  if (HIST > wil && !NEGEER) { NEGEER = 1; const n = HIST - wil; HIST = wil; try { history.go(-n); } catch { NEGEER = 0; } }
}
document.addEventListener('pointerdown', () => { TIK = true; setTimeout(histSync, 0); }, { capture: true });
document.addEventListener('click', () => setTimeout(histSync, 0));
function terugEenLaag() {
  if (S.sheet && S.sheet.type !== 'naambestaat') { S.sheet = null; return true; }
  if (S.uitslag) { sluitUitslag(); return true; }
  if (S.view === 'speluitleg') { S.view = S.terug || 'home'; return true; }
  if (S.view === 'profiel') { ls.set('profiel.gezien', true); S.view = S.terug || 'home'; zetBeperkingen(S.sid); return true; }
  if (['nieuw', 'test', 'deelnemen', 'weg'].includes(S.view)) { S.view = 'home'; return true; }
  if (S.view === 'sessie' && S.sessie?.status === 'lobby' && ik() && !ik().gereed && (S.opstart || 0) > 0) { S.opstart--; return true; }
  return false;
}
window.addEventListener('popstate', () => {
  if (NEGEER) { NEGEER = 0; return; }
  HIST = Math.max(0, HIST - 1);
  terugEenLaag();
  if (HIST === 0) { try { history.pushState({ betrapt: 1 }, ''); HIST = 1; } catch {} TIK = false; }
  render();
});

// ---------- opstarten ----------
async function start() {
  render();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      // Bij elke keer openen of terugkomen in de app: kijk of er een nieuwe versie is
      const check = () => { try { reg.update(); } catch {} };
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
      setInterval(check, 5 * 60 * 1000);
    }).catch(() => {});
    // Nieuwe versie actief: herladen op een rustig moment (niet terwijl je je dossier vasthoudt of een venster open hebt)
    let had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!had) { had = true; return; }
      const herlaad = () => { if (S.vasthouden || S.sheet || S.bevestig || REC) return setTimeout(herlaad, 2000); location.reload(); };
      herlaad();
    });
  }
  const p = new URLSearchParams(location.search);
  if (p.get('code')) { S.form.code = p.get('code').toUpperCase().slice(0, 4); history.replaceState(null, '', location.pathname); }
  S.form.spelerNaam = S.form.hostNaam = ls.get('naam', '') || '';
  if (!CFG.supabaseUrl || CFG.supabaseUrl.includes('VUL_IN')) { $app.innerHTML = `<main class="screen"><div class="center-msg"><h2>Nog niet ingesteld</h2><p>Vul in config.js de Supabase-URL en de anon key in.</p></div></main>`; return; }
  try {
    const { createClient } = window.__supabaseMock || (await import(SUPABASE_ESM));
    sb = createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'ta.auth' } });
    let { data } = await sb.auth.getSession();
    if (!data.session) { const r = await sb.auth.signInAnonymously(); if (r.error) throw r.error; data = r.data; }
    uid = data.session?.user?.id || data.user?.id;
  } catch (e) { console.error(e); S.view = 'home'; S.fout = 'Geen verbinding met de server. Check je internet en herlaad de app.'; return render(); }
  const oudOvername = ls.get('overname'), oud = ls.get('sessie');
  if (oudOvername) { S.overname = oudOvername; S.view = 'overname'; render(); return wachtOpOvername(); }
  if (oud?.sid) { try { await betreed(oud.sid); return; } catch { ls.del('sessie'); } }
  S.view = S.form.code ? 'deelnemen' : 'home';
  render();
}
start();

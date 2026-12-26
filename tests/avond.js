// Browsertest: een hele avond met vier telefoons, van aanschuiven tot en met een tweede ronde.
// Eerst ./tests/database.sh, daarna: node tests/avond.js [map voor schermafbeeldingen]
// Gebruikt nepmissies; er komt nooit een echte missietekst in beeld.
const fs = require('fs'), path = require('path'), assert = require('assert');
const { chromium } = require('playwright');
const { start, psql } = require('./server');
const PLAATJES = process.argv[2];
const NEP = fs.readFileSync(path.join(__dirname, 'nep-supabase.js'), 'utf8');
const fouten = [], telefoons = {};
const stap = (t) => console.log('✓ ' + t);

async function sql(q) { const r = await psql(q); if (r.error) throw new Error(r.error.message); return r.uit; }

(async () => {
  const missies = Array.from({ length: 60 }, (_, i) => ({ id: `nep-${i}`, tekst: `NEPMISSIE ${i} met {doelwit}`, uitleg: 'nep', categorie: ['gesprek', 'tafel', 'beïnvloeden'][i % 3], familie: `f${i}`, moeilijkheid: 2, durf: ['rustig', 'gewoon', 'gedurfd'][Math.floor(i / 3) % 3] }));
  await sql(`select public.beheer_import((select waarde from geheim.config where sleutel = 'beheer_token'), '${JSON.stringify(missies)}', null, true)`);
  const { server, url } = await start();
  const browser = await chromium.launch();

  async function telefoon(naam, rechten = []) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: 'reduce', permissions: rechten });
    await ctx.route((u) => u.hostname !== 'localhost', (r) => r.abort());
    await ctx.addInitScript(NEP);
    await ctx.addInitScript(() => { window.klonk = []; window.addEventListener('geluid', (e) => window.klonk.push(e.detail)); });
    const p = await ctx.newPage();
    p.setDefaultTimeout(10000);
    p.on('pageerror', (e) => fouten.push(`${naam}: ${e.message}`));
    p.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/ERR_FAILED|AudioContext/.test(m.text())) fouten.push(`${naam}: ${m.text()}`); });
    return (telefoons[naam] = p);
  }
  const foto = async (p, naam) => { if (PLAATJES) { fs.mkdirSync(PLAATJES, { recursive: true }); await p.screenshot({ path: path.join(PLAATJES, naam + '.png') }); } };
  const tik = (p, actie, extra = '') => p.locator(`[data-a="${actie}"]${extra}`).first().click();
  const zie = (p, tekst) => p.getByText(tekst).first().waitFor();
  const allen = (f) => Promise.all(Object.values(telefoons).map(f));

  async function opstart(p, naam) {
    await zie(p, 'Wie zit hier aan tafel?');
    await tik(p, 'geslacht', '[data-val="v"]');
    await tik(p, 'opstart-verder');
    await zie(p, 'Kies je zoemer');
    assert.equal(await p.locator('[data-a="zoemer-kies"][aria-checked="true"]').count(), 1);
    await tik(p, 'zoemer-kies', '[data-i="1"]');
    assert.equal(await p.locator('[data-a="zoemer-kies"][data-i="1"]').getAttribute('aria-checked'), 'true');
    if (naam === 'Anna') await foto(p, 'zoemer');
    await tik(p, 'opstart-verder');
    await zie(p, 'Meldingen');
    if (naam === 'Anna') await foto(p, 'meldingen');
    await tik(p, 'opstart-verder');
    if (naam === 'Anna') await tik(p, 'beperking', '[data-val="reiken"]');
    if (naam === 'Anna') await foto(p, 'profiel');
    await tik(p, 'opstart-gereed');
    await zie(p, 'Aan tafel');
  }
  async function uitleg(p) {
    for (let i = 0; i < 4; i++) await tik(p, 'uitleg-volgende');
    await tik(p, 'uitleg-klaar');
  }
  async function openDossier(p) {
    await tik(p, 'zegel');
    await tik(p, 'naar-missie');
    await p.locator('#leesstrook').waitFor();
  }
  const kies = async (p, v) => { await tik(p, 'kies-durf', `[data-val="${v}"]`); await p.locator('.kiezen').waitFor({ state: 'detached' }); };
  const niveau = (naam) => sql(`select mi.durf from toewijzingen t join geheim.missies mi on mi.id = t.missie_id join spelers x on x.id = t.speler_id where x.naam = '${naam}' and x.sessie_id = (select id from sessies where code = '${code}')`);
  const punten = async (p) => Number((await p.locator('.sk-punten .pv b').first().textContent()).replace('−', '-'));
  const wachtPunten = (p, n) => p.waitForFunction((w) => document.querySelector('.sk-punten .pv b')?.textContent.replace('−', '-') === String(w), n);

  const klonken = async () => Object.fromEntries(await Promise.all(Object.entries(telefoons).map(async ([n, p]) => [n, (await p.evaluate(() => window.klonk)).filter((g) => ['celdeur', 'toeter'].includes(g)).pop() || false])));

  // Avond starten en aanschuiven
  const H = await telefoon('Host');
  await H.goto(url);
  await tik(H, 'view', '[data-v="nieuw"]');
  await H.fill('#f-naam', 'Proefavond'); await H.fill('#f-host', 'Host');
  await tik(H, 'eetstijl', '[data-val="gourmet"]');
  await foto(H, 'nieuwe-avond');
  await tik(H, 'maak');
  await opstart(H, 'Host');
  const code = (await H.locator('.bigcode').textContent()).trim();
  for (const n of ['Anna', 'Bert', 'Cees']) {
    const p = await telefoon(n);
    await p.goto(`${url}?code=${code}`);
    await p.fill('#f-sp', n); await tik(p, 'join');
    if (n === 'Cees') await H.locator('[data-a="start"][disabled]').waitFor();   // host kan pas starten als iedereen gereed is
    await opstart(p, n);
  }
  const { Anna: A, Bert: B, Cees: C } = telefoons;
  await H.locator('[data-a="start"]:not([disabled])').waitFor();
  await foto(H, 'lobby');
  stap('aanschuiven, opstartscherm en lobby');

  // Gelijke start
  await tik(H, 'start');
  await uitleg(H);
  await zie(H, 'Even wachten op de rest');
  await foto(H, 'wachten');
  await Promise.all([A, B, C].map(uitleg));
  await zie(A, 'Je eerste opdracht'); await foto(A, 'kiezen-start');
  await A.reload(); await zie(A, 'Je eerste opdracht');   // de keuze blijft staan
  await A.mouse.click(195, 120); await zie(A, 'Je eerste opdracht');   // naast de pop-up tikken sluit hem niet
  await kies(A, 'rustig');
  await Promise.all([[H, 'gewoon'], [B, 'gedurfd'], [C, 'gewoon']].map(([p, v]) => kies(p, v)));
  assert.equal(await niveau('Anna') + await niveau('Bert') + await niveau('Cees'), 'rustiggedurfdgewoon');
  await allen(openDossier);
  stap('uitleg, gelijke start, opdracht kiezen en dossier openen');

  // Dossier alleen leesbaar zolang je vasthoudt; de strook beweegt niet
  const plek = () => A.evaluate(() => { const r = document.getElementById('leesstrook').getBoundingClientRect(); return { x: r.x, y: r.y, h: r.height }; });
  const voor = await plek();
  await A.mouse.move(voor.x + 40, voor.y + 20); await A.mouse.down();
  await A.locator('#missiekaart.toon').waitFor(); await A.waitForTimeout(300);
  assert.match(await A.locator('.ds2-tekst').innerText(), /NEPMISSIE/);
  assert.deepEqual(await plek(), voor);
  await foto(A, 'dossier');
  await A.mouse.up();
  assert.equal(await A.locator('#missiekaart.toon').count(), 0);

  await tik(A, 'voltooid'); await A.locator('[data-a="getuige"]', { hasText: 'Bert' }).click(); await tik(A, 'voltooid-ok');
  await zie(A, 'Je volgende opdracht'); await foto(A, 'kiezen'); await kies(A, 'gedurfd');
  await wachtPunten(A, 8);
  await tik(A, 'joker'); await zie(A, 'Wissel gratis voor'); await foto(A, 'wisselen'); await tik(A, 'joker-ok', '[data-val="rustig"]');
  await zie(A, 'kost 1 punt');
  await tik(C, 'kan-niet'); await tik(C, 'kan-niet-ok', '[data-val="ontbreekt"]');
  await zie(C, 'Je volgende opdracht'); await kies(C, 'rustig');
  await zie(C, 'Nieuwe opdracht');
  stap('dossier lezen, Geflikt!, Andere opdracht en Kan niet');

  // Host moet nog kiezen terwijl Bert betrapt wordt: het betrapscherm gaat voor, daarna staat de keuze er weer
  await tik(H, 'kan-niet'); await tik(H, 'kan-niet-ok', '[data-val="kan_niet"]'); await zie(H, 'Je volgende opdracht');

  // Terecht betrapt, met meedoener
  await A.locator('[data-a="betrap"][aria-label="Betrap Bert"]').click();
  await zie(A, 'Jij betrapt Bert'); await zie(H, 'Anna betrapt Bert!'); await zie(C, 'Anna betrapt Bert!');
  await foto(H, 'betrapscherm');
  await C.locator('.bs-ook').click(); await zie(C, 'Jij zag het ook');
  await B.locator('.accused').waitFor(); await foto(B, 'verdachte');
  await tik(B, 'kies', '[data-val="ja"]'); await tik(B, 'reageer');
  await allen(async (p) => { await p.locator('.uitslag').waitFor(); });
  await foto(A, 'uitslag');
  assert.match(await A.locator('.us-rijen').innerText(), /Jij riep Betrapt!\s*\+6/);
  assert.match(await C.locator('.us-rijen').innerText(), /Jij zag het ook\s*\+2/);
  assert.match(await B.locator('.us-rijen').innerText(), /Jij betrapt\s*−5/);
  assert.equal(await H.locator('[data-a="betrap"]').count(), 0, 'na de uitslag even geen betrapknoppen');
  assert.deepEqual(await klonken(), { Host: 'celdeur', Anna: 'celdeur', Bert: 'celdeur', Cees: 'celdeur' });
  await A.reload(); await A.locator('.uitslag').waitFor();   // blijft staan, ook na herladen
  await allen((p) => p.locator('.uitslag button').click());
  await wachtPunten(A, 14); await wachtPunten(C, 2); await wachtPunten(B, -5);
  await zie(B, 'Nieuwe opdracht over');
  await zie(H, 'Je volgende opdracht'); await kies(H, 'gewoon'); await H.locator('#leesstrook').waitFor();
  stap('Betrapt! met Je hebt me!, ook voor wie nog moest kiezen');

  // Mooi niet!, straks rechtgezet; pas na de rust van 5 seconden
  await H.locator('[data-a="betrap"][aria-label="Betrap Cees"]').click();
  await C.locator('.accused').waitFor();
  await A.locator('.bs-ook').click(); await zie(A, 'Jij zag het ook');
  // De host opent de app opnieuw terwijl Cees kiest en ziet de uitslag toch
  await H.goto('about:blank');
  await tik(C, 'kies', '[data-val="nee"]'); await tik(C, 'reageer');
  await A.locator('.uitslag').waitFor();
  await H.goto(url);
  await allen(async (p) => { await p.locator('.uitslag').waitFor(); });
  assert.match(await H.locator('.us-rijen').innerText(), /Jij riep Betrapt!\s*−3/);
  const toeter = await klonken(); delete toeter.Host;
  assert.deepEqual(toeter, { Anna: 'toeter', Bert: 'toeter', Cees: 'toeter' });
  await allen((p) => p.locator('.uitslag button').click());
  await H.reload(); await H.locator('.sk-punten').waitFor(); await H.waitForTimeout(700);
  assert.equal(await H.locator('.uitslag').count(), 0, 'weggetikt blijft weg');
  await wachtPunten(H, -3);
  stap('Betrapt! met Mooi niet!');

  // Vlak na Geflikt! betrapt: het scherm zegt dat de vorige opdracht al veilig is
  await tik(C, 'voltooid'); await tik(C, 'voltooid-ok'); await kies(C, 'gedurfd'); await zie(C, 'Houd hier vast');
  await A.locator('[data-a="betrap"][aria-label="Betrap Cees"]').click();
  await zie(C, 'Die is al Geflikt! en dus veilig');
  await foto(C, 'net-geflikt');
  await tik(C, 'kies', '[data-val="nee"]'); await tik(C, 'reageer');
  await allen((p) => p.locator('.uitslag button').click());
  stap('Betrapt! vlak na Geflikt!');

  // Laatste 10 minuten
  await sql(`update sessies set gestart_op = now() - interval '36 minutes' where code = '${code}'`);
  await allen((p) => p.locator('.sk-tijd.rood').waitFor());
  await zie(A, 'niet in de laatste 10 min');
  await foto(A, 'laatste-tien');
  stap('laatste 10 minuten');

  // Onthulling
  await tik(H, 'beeindig'); await tik(H, 'beeindig-ok');
  await zie(H, 'Het dossier van'); await zie(A, 'Kijk mee op het scherm van de host.');
  let rechtgezet = false, kanNiet = false, gewisseld = false;
  const zichtbaar = (p, t) => p.getByText(t).first().isVisible();
  for (let i = 0; i < 40 && !(await H.locator('[data-a="scorebord"]').count()); i++) {
    const raak = H.locator('[data-a="toch-raak"][data-val="ja"]');
    if (await raak.count()) { await raak.first().click(); await zie(H, 'Rechtgezet'); rechtgezet = true; }
    const oordeel = H.locator('[data-a="kan-niet-oordeel"][data-val="onterecht"]');
    const vanCees = await sql(`select (select naam from spelers where id = onthul_volgorde[onthul_index + 1]) = 'Cees' from sessies where code = '${code}'`) === 't';
    if (vanCees && await oordeel.count() && !kanNiet) { await oordeel.first().click(); await H.waitForTimeout(500); kanNiet = true; await foto(H, 'onthulling'); }
    if (!gewisseld && await zichtbaar(H, 'sloeg deze over')) { gewisseld = true; await H.waitForTimeout(1200); await foto(H, 'gewisseld'); }
    const oud = await sql(`select onthul_index || onthul_stap || onthul_opdracht from sessies where code = '${code}'`);
    await H.locator('.feest-voet [data-a="onthul-volgende"]').click();
    for (let k = 0; k < 50 && oud === await sql(`select onthul_index || onthul_stap || onthul_opdracht from sessies where code = '${code}'`); k++) await H.waitForTimeout(100);
    await H.waitForTimeout(1200);   // de telefoon ververst elke seconde
  }
  assert(rechtgezet && kanNiet && gewisseld, 'Toch raak en Kan niet kwamen langs bij de onthulling');
  await tik(H, 'scorebord');
  await allen((p) => p.locator('.eindstand').waitFor());
  await foto(H, 'eindstand');
  const stand = Object.fromEntries((await sql(`select naam, eindscore from spelers where sessie_id = (select id from sessies where code = '${code}')`)).split('\n').map((r) => r.split('|')));
  // Host: +6 na rechtzetten, −3 niet af. Anna: 8 + 6 + 2 + 6 na rechtzetten − 3. Bert: −5 (wachtte nog op een opdracht). Cees: +2, −3 Kan niet, 2× −5 gelogen.
  assert.deepEqual(stand, { Host: '3', Anna: '19', Bert: '-5', Cees: '-11' });
  assert.match(await H.locator('.topkaart').innerText(), /Anna[\s\S]*19 punten/);
  stap('onthulling, rechtzetten en eindstand');

  // Berts telefoon ligt op slot en mist de lobby; hij moet daarna toch gewoon de uitleg krijgen
  let wakker; const slot = new Promise((ok) => { wakker = ok; });
  await B.route('**/select', (r) => slot.then(() => r.continue()));
  await tik(H, 'nieuwe-ronde');
  await H.locator('[data-a="start"]:not([disabled])').click();
  await uitleg(A);
  await zie(A, 'Even wachten op de rest');
  wakker(); await uitleg(B);
  await zie(A, '2 van 4 gereed');
  stap('nog een ronde');

  // Spelregels, menu en de teksten die gelijk moeten zijn aan het ontwerp
  await tik(A, 'menu'); await tik(A, 'speluitleg');
  await zie(A, 'Zo speel je Betrapt!');
  if (PLAATJES) await A.screenshot({ path: path.join(PLAATJES, 'spelregels.png'), fullPage: true });
  stap('menu en spelregels');

  // Testomgeving: één telefoon speelt iedereen; de uitslag staat er na het wisselen ook voor de anderen
  const T = await telefoon('Tester');
  await T.goto(url);
  await T.evaluate(() => localStorage.setItem('ta.geluid', '"aan"')); await T.reload();
  await tik(T, 'menu'); await tik(T, 'testomgeving');
  await T.fill('#f-pin', await sql("select waarde from geheim.config where sleutel = 'test_pin'")); await T.keyboard.press('Enter');
  await T.fill('#f-host', 'Tester');
  await tik(T, 'test-begin', '[data-val="spel"]');
  if (await T.locator('[data-a="test-uitleg"]').getAttribute('aria-pressed') === 'true') await tik(T, 'test-uitleg');
  await tik(T, 'maak-test');
  await kies(T, 'gewoon');
  const als = async (n) => { await T.locator('[data-a="test-als"]', { hasText: n }).click(); await T.locator('.testbalk .aan', { hasText: n }).waitFor(); await T.waitForTimeout(500); };   // tijdens het wisselen neemt de app geen tikken aan
  const slachtoffer = (await T.locator('[data-a="betrap"]').first().getAttribute('aria-label')).replace('Betrap ', '');
  await tik(T, 'betrap');
  await zie(T, 'Jij riep als eerste');
  await als(slachtoffer);
  await tik(T, 'kies', '[data-val="nee"]'); await tik(T, 'reageer');
  await T.locator('.uitslag button').click();
  await als('Tester');
  await T.locator('.uitslag').waitFor();
  assert.match(await T.locator('.us-rijen').innerText(), /Jij riep Betrapt!\s*−3/);
  assert.equal((await T.evaluate(() => window.klonk)).filter((g) => g === 'toeter').length, 1, 'de toeter klinkt één keer per telefoon');
  await foto(T, 'test-uitslag');
  await T.locator('.uitslag button').click();
  stap('uitslagbord in de testomgeving');

  const gezien = [...fouten];   // vóór het afsluiten: daarna worden lopende verzoeken afgebroken
  await browser.close(); server.close();
  // Een telefoon die nog de eindstand ophaalt terwijl de host al een nieuwe ronde begint, krijgt 'nog_geheim' en ververst daarna vanzelf.
  assert.deepEqual(gezien.filter((f) => !f.includes('nog_geheim')), [], 'fouten in de console');
  console.log('Hele avond gespeeld zonder fouten.');
})().catch(async (e) => {
  console.error('MISLUKT:', e.message.split('\n').slice(0, 3).join('\n'));
  if (PLAATJES) for (const [n, p] of Object.entries(telefoons)) await p.screenshot({ path: path.join(PLAATJES, `mislukt-${n}.png`) }).catch(() => {});
  if (fouten.length) console.error(fouten.join('\n'));
  process.exit(1);
});

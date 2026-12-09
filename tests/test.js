/* Tests voor de kassa: node tests/test.js
 * - de gedeelde blok (productlijst + totalen) is identiek in index.html en Code.gs
 * - berekeningen: totalen, wisselgeld, invoer, jeneveraantallen per pakket en per smaak
 * - Code.gs tegen een nagebootste Google Sheet: opslaan, duplicaten, annuleren, token, volgorde, halve schrijfacties
 * - het lokale overzicht en het centrale overzicht geven exact hetzelfde resultaat
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert/strict');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const gs = fs.readFileSync(path.join(ROOT, 'Code.gs'), 'utf8');

function blok(tekst, begin, einde) {
  const a = tekst.indexOf(begin);
  const b = tekst.indexOf(einde);
  assert.ok(a !== -1 && b > a, 'blok niet gevonden: ' + begin);
  return tekst.slice(a, b + einde.length);
}

let geslaagd = 0;
function test(naam, fn) {
  try { fn(); geslaagd++; console.log('  ✓ ' + naam); }
  catch (e) { console.error('  ✗ ' + naam + '\n    ' + (e.stack || e).toString().split('\n').slice(0, 6).join('\n    ')); process.exitCode = 1; }
}

/* ---------- App-logica laden ---------- */
const gedeeldHtml = blok(html, '/* ===== GEDEELD BEGIN', '/* ===== GEDEELD EINDE ===== */');
const gedeeldGs = blok(gs, '/* ===== GEDEELD BEGIN', '/* ===== GEDEELD EINDE ===== */');
const logica = blok(html, '/* ===== LOGICA BEGIN', '/* ===== LOGICA EINDE ===== */');
const app = vm.createContext({ crypto: globalThis.crypto, console });
vm.runInContext(gedeeldHtml + '\n' + logica + '\nthis.PRODUCTEN = PRODUCTEN; this.SMAKEN = SMAKEN;', app);
const A = name => vm.runInContext(name, app);

const { nieuweServer } = require("./mock-sheet");

/* ---------- Hulp: transacties maken zoals de app dat doet ---------- */
function bestelling(items) {
  let b = [];
  items.forEach(([id, smaak, n]) => { for (let i = 0; i < (n || 1); i++) b = A('bestellingToevoegen')(b, id, smaak || ''); });
  return b;
}
let teller = 0;
function transactie(items, betaalwijze, ontvangen, toestel) {
  teller++;
  return A('maakTransactie')(bestelling(items), {
    id: A('nieuweId')(), tijdstip: new Date(Date.UTC(2026, 11, 12, 16, teller)).toISOString(),
    toestel: toestel || 'Bar 1', betaalwijze, ontvangen
  });
}
const item = t => ({ actie: 'transactie', transactie: t });
const E = c => A('euro')(c);

console.log('\nGedeelde code');
test('productlijst en totalenberekening zijn identiek in index.html en Code.gs', () => {
  assert.equal(gedeeldGs, gedeeldHtml);
});

console.log('\nProductlijst');
test('exact 20 producten met de juiste prijzen in centen', () => {
  const p = A('PRODUCTEN');
  const prijzen = Object.fromEntries(p.map(x => [x.naam, x.prijs]));
  assert.deepEqual(prijzen, {
    'Chocomelk': 300, 'Koffie': 300, 'Livinus koffie': 500, 'Chocomelk met amaretto': 500, 'Chocomelk met Baileys': 500,
    'Cola': 200, 'Cola Zero': 200, 'Plat water': 200, 'Pils': 200, 'Cava glas': 400, 'Cava fles': 2000,
    '1 jenever': 250, '5 + 1 jenevers': 1250, '10 + 2 jenevers': 2500, 'Skilat (20 jenevers)': 4000, 'XL Skilat (22 jenevers)': 4250,
    '10 jenevers + spel': 2500, 'Nagel klop': 50, '7 poffertjes': 400, '15 poffertjes': 600
  });
  p.forEach(x => assert.ok(Number.isInteger(x.prijs)));
});
test('jeneveraantallen per pakket en smaakkeuze (niet bij nagel klop)', () => {
  const j = Object.fromEntries(A('PRODUCTEN').filter(x => x.jenevers).map(x => [x.naam, x.jenevers]));
  assert.deepEqual(j, { '1 jenever': 1, '5 + 1 jenevers': 6, '10 + 2 jenevers': 12, 'Skilat (20 jenevers)': 20, 'XL Skilat (22 jenevers)': 22, '10 jenevers + spel': 10 });
  A('PRODUCTEN').forEach(x => assert.equal(!!x.smaak, !!x.jenevers, x.naam));
  assert.equal(A('PRODUCTEN').filter(x => x.waarborg).map(x => x.id).join(), 'spel-10');
  assert.equal(A('SMAKEN').length, 12);
});

console.log('\nBedragen en invoer');
test('euro-notatie met komma', () => {
  assert.equal(E(1250), '€ 12,50');
  assert.equal(E(0), '€ 0,00');
  assert.equal(E(5), '€ 0,05');
  assert.equal(E(50), '€ 0,50');
  assert.equal(E(123456), '€ 1.234,56');
  assert.equal(E(-250), '− € 2,50');
});
test('numeriek toetsenbord', () => {
  const t = (keys) => keys.reduce((s, k) => A('invoerToets')(s, k), '');
  const c = s => A('invoerNaarCenten')(s);
  assert.equal(c(t(['2', '0'])), 2000);
  assert.equal(c(t(['1', '2', ',', '5'])), 1250);
  assert.equal(c(t(['1', '2', ',', '5', '5', '9'])), 1255, 'max 2 decimalen');
  assert.equal(c(t([',', '5'])), 50);
  assert.equal(c(t(['0', '7'])), 700, 'voorloopnul vervangen');
  assert.equal(c(t(['1', '2', '3', '4', '5'])), 123400, 'max 4 cijfers');
  assert.equal(c(t(['1', '2', '⌫'])), 100);
  assert.equal(c(t(['1', ',', ','])), 100, 'geen dubbele komma');
  assert.equal(c(''), 0);
  assert.equal(c('12,'), 1200);
  assert.equal(A('invoerOptellen')('', 2000), '20');
  assert.equal(A('invoerOptellen')('20', 500), '25');
  assert.equal(A('invoerOptellen')('0,5', 1000), '10,50');
  assert.equal(A('centenNaarInvoer')(1250), '12,50');
  assert.equal(A('centenNaarInvoer')(5), '0,05');
});
test('wisselgeld en tekort', () => {
  const w = A('wisselgeld');
  assert.deepEqual({ ...w(1250, 2000) }, { ok: true, wisselgeld: 750, tekort: 0 });
  assert.deepEqual({ ...w(1250, 1250) }, { ok: true, wisselgeld: 0, tekort: 0 });
  assert.deepEqual({ ...w(1250, 1000) }, { ok: false, wisselgeld: 0, tekort: 250 });
  assert.deepEqual({ ...w(4250, 5000) }, { ok: true, wisselgeld: 750, tekort: 0 });
  assert.deepEqual({ ...w(50, 0) }, { ok: false, wisselgeld: 0, tekort: 50 });
});

console.log('\nBestelling');
test('tikken, smaken, plus/min/verwijderen', () => {
  let b = bestelling([['cola', '', 3], ['jenever-6', 'Citroen', 2], ['jenever-6', 'Appel', 1], ['nagel', '', 4]]);
  assert.equal(b.length, 4, 'zelfde product + andere smaak = aparte regel');
  let t = A('bestellingTotalen')(b);
  assert.equal(t.aantal, 10);
  assert.equal(t.totaal, 3 * 200 + 3 * 1250 + 4 * 50);
  assert.equal(t.jenevers, 18);
  b = A('bestellingWijzig')(b, 'cola|', -1);
  assert.equal(A('bestellingTotalen')(b).totaal, 2 * 200 + 3 * 1250 + 200);
  b = A('bestellingWijzig')(b, 'nagel|', -4);
  assert.equal(b.filter(l => l.productId === 'nagel').length, 0, 'regel verdwijnt bij 0');
  b = A('bestellingVerwijder')(b, 'jenever-6|Appel');
  assert.deepEqual(b.map(l => l.sleutel), ['cola|', 'jenever-6|Citroen']);
  assert.equal(A('aantalPerProduct')(b)['jenever-6'], 2);
  const r = A('maakRegels')(b);
  assert.equal(A('regelLabel')(r[1]), '5 + 1 jenevers – Citroen');
  assert.equal(A('regelLabel')(r[0]), 'Cola');
});
test('transactie: cash met wisselgeld, QR zonder, te weinig geweigerd', () => {
  const t = transactie([['skilat-xl', 'Baileys'], ['pils', '', 2]], 'Cash', 5000);
  assert.equal(t.totaal, 4650);
  assert.equal(t.ontvangen, 5000);
  assert.equal(t.wisselgeld, 350);
  assert.equal(t.regels[0].jenevers, 22);
  assert.equal(t.regels[0].categorie, 'Jenever');
  assert.match(t.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const q = transactie([['koffie']], 'QR');
  assert.equal(q.ontvangen, null);
  assert.equal(q.wisselgeld, null);
  assert.throws(() => transactie([['cava-fles']], 'Cash', 1000), /te laag/);
  assert.throws(() => A('maakTransactie')([], { id: 'x', betaalwijze: 'QR' }), /Lege/);
});

console.log('\nCode.gs (nagebootste Google Sheet)');
const TOKEN = 'geheim-123';
const srv = nieuweServer(TOKEN);
const historiek = [];
function verkoop(items, bw, ontv, toestel) { const t = transactie(items, bw, ontv, toestel); historiek.push({ ...t, status: 'OK' }); return t; }

const t1 = verkoop([['jenever-6', 'Citroen', 2], ['cola', '', 2]], 'Cash', 3000);          // 2900 · 12 jenevers
const t2 = verkoop([['skilat', 'Appel'], ['jenever-1', 'Citroen', 3]], 'QR');              // 4750 · 23 jenevers
const t3 = verkoop([['spel-10', 'Graan'], ['nagel', '', 6]], 'Cash', 2800, 'Jan');         // 2800 · 10 jenevers
const t4 = verkoop([['koffie', '', 2], ['livinus'], ['choco'], ['choco-baileys'], ['choco-amaretto']], 'QR', null, 'Jan'); // 2400
const t5 = verkoop([['cava-glas', '', 2], ['cava-fles'], ['pils', '', 5], ['water'], ['cola-zero']], 'Cash', 5000); // 4200
const t6 = verkoop([['poffertjes-7', '', 2], ['poffertjes-15'], ['jenever-12', 'Citroen']], 'QR', null, 'Jan'); // 1400 + 2500
const t7 = verkoop([['skilat-xl', 'Gemengd']], 'Cash', 5000);                              // wordt geannuleerd

test('weigert aanvragen zonder of met foute token', () => {
  assert.deepEqual(srv.post({ token: 'fout', items: [item(t1)] }), { ok: false, token: false, fout: 'Ongeldige geheime code (token)' });
  assert.equal(srv.post({ items: [item(t1)] }).ok, false);
  assert.equal(srv.get({ action: 'totalen' }).ok, false);
  assert.equal(srv.get({ action: 'ping', token: 'fout' }).token, false);
  assert.equal(srv.blad('Transacties'), null, 'niets weggeschreven');
});
test('ping maakt tabbladen en kolomkoppen aan', () => {
  assert.equal(srv.get({ action: 'ping', token: TOKEN }).ok, true);
  assert.deepEqual(srv.blad('Transacties').data[0], ['ID', 'Tijdstip', 'Toestel', 'Totaal', 'Betaalwijze', 'Ontvangen', 'Wisselgeld', 'Status']);
  assert.deepEqual(srv.blad('Regels').data[0], ['Transactie-ID', 'Tijdstip', 'Toestel', 'Categorie', 'Product', 'Smaak', 'Aantal', 'Eenheidsprijs', 'Regeltotaal', 'Aantal jenevers', 'Status']);
  assert.equal(srv.ss.bladen.length, 2, 'lege Blad1 hergebruikt');
  assert.equal(srv.ss.tz, 'Europe/Brussels');
});
test('transacties opslaan (één rij per transactie, één rij per regel, bedragen in euro)', () => {
  const a = srv.post({ token: TOKEN, items: [item(t1), item(t2), item(t3)] });
  assert.equal(a.ok, true);
  assert.deepEqual(a.resultaten.map(r => r.status), ['opgeslagen', 'opgeslagen', 'opgeslagen']);
  const rij = srv.blad('Transacties').rijen()[0];
  assert.equal(rij[0], t1.id);
  assert.equal(Object.prototype.toString.call(rij[1]), '[object Date]');
  assert.deepEqual(rij.slice(2), ['Bar 1', 29, 'Cash', 30, 1, 'OK']);
  const qr = srv.blad('Transacties').rijen()[1];
  assert.deepEqual(qr.slice(3), [47.5, 'QR', '', '', 'OK']);
  const regels = srv.blad('Regels').rijen();
  assert.equal(regels.length, 6);
  assert.deepEqual(regels[0].slice(2), ['Bar 1', 'Jenever', '5 + 1 jenevers', 'Citroen', 2, 12.5, 25, 12, 'OK']);
  assert.deepEqual(regels[1].slice(2), ['Bar 1', 'Koude dranken', 'Cola', '', 2, 2, 4, 0, 'OK']);
});
test('duplicaten worden genegeerd (opnieuw verzonden na time-out)', () => {
  const a = srv.post({ token: TOKEN, items: [item(t1), item(t2)] });
  assert.deepEqual(a.resultaten.map(r => r.status), ['duplicaat', 'duplicaat']);
  assert.equal(srv.blad('Transacties').rijen().length, 3);
  assert.equal(srv.blad('Regels').rijen().length, 6);
});
test('ongeldige transactie wordt blijvend geweigerd, de rest gaat door', () => {
  const fout = JSON.parse(JSON.stringify(t4));
  fout.totaal += 100;
  const a = srv.post({ token: TOKEN, items: [item(fout), item(t4)] });
  assert.equal(a.resultaten[0].ok, false);
  assert.equal(a.resultaten[0].blijvend, true);
  assert.match(a.resultaten[0].fout, /Totaal klopt niet/);
  assert.equal(a.resultaten[1].status, 'opgeslagen', 'zelfde ID maar geldig → wordt wel opgeslagen');
  const cash = JSON.parse(JSON.stringify(t1)); cash.id = 'aaaaaaaa-0000'; cash.wisselgeld = 0;
  assert.match(srv.post({ token: TOKEN, items: [item(cash)] }).resultaten[0].fout, /Wisselgeld/);
});
test('storing halverwege: volgende items overgeslagen, geen dubbele regels bij nieuwe poging', () => {
  srv.blad('Transacties').gooiBijSchrijven = true; // regels van t5 geschreven, transactierij mislukt
  const a = srv.post({ token: TOKEN, items: [item(t5), item(t6), { actie: 'annulering', id: t5.id }] });
  assert.equal(a.resultaten[0].ok, false);
  assert.ok(!a.resultaten[0].blijvend);
  assert.equal(a.resultaten[1].overgeslagen, true);
  assert.equal(a.resultaten[2].overgeslagen, true, 'annulering mag niet vóór haar transactie gebeuren');
  assert.equal(srv.blad('Regels').rijen().filter(r => r[0] === t5.id).length, 5, 'half weggeschreven');
  const b = srv.post({ token: TOKEN, items: [item(t5), item(t6), item(t7)] });
  assert.deepEqual(b.resultaten.map(r => r.status), ['opgeslagen', 'opgeslagen', 'opgeslagen']);
  assert.equal(srv.blad('Regels').rijen().filter(r => r[0] === t5.id).length, 5, 'geen dubbele regels');
});
test('annuleren markeert transactie en regels als geannuleerd (niet gewist), herhaalbaar', () => {
  const a = srv.post({ token: TOKEN, items: [{ actie: 'annulering', id: t7.id, toestel: 'Bar 1' }] });
  assert.equal(a.resultaten[0].status, 'geannuleerd');
  const t = srv.blad('Transacties').rijen().filter(r => r[0] === t7.id);
  assert.equal(t.length, 1);
  assert.equal(t[0][7], 'GEANNULEERD');
  assert.ok(Object.values(srv.blad('Transacties').notities)[0].startsWith('Geannuleerd op'));
  assert.deepEqual(srv.blad('Regels').rijen().filter(r => r[0] === t7.id).map(r => r[10]), ['GEANNULEERD']);
  assert.equal(srv.post({ token: TOKEN, items: [{ actie: 'annulering', id: t7.id }] }).resultaten[0].status, 'geannuleerd');
  assert.equal(srv.post({ token: TOKEN, items: [{ actie: 'annulering', id: 'bestaat-niet-123' }] }).resultaten[0].status, 'niet_gevonden');
  historiek[historiek.length - 1].status = 'GEANNULEERD';
});

console.log('\nTotalen');
const centraal = srv.get({ action: 'totalen', token: TOKEN });
const tot = centraal.totalen;
test('omzet: totaal, cash en QR (geannuleerd niet meegeteld)', () => {
  assert.equal(centraal.ok, true);
  assert.equal(tot.omzet.totaal, 2900 + 4750 + 2800 + 2400 + 4200 + 3900);
  assert.equal(tot.omzet.cash, 2900 + 2800 + 4200);
  assert.equal(tot.omzet.qr, 4750 + 2400 + 3900);
  assert.equal(tot.aantalTransacties, 6);
  assert.equal(tot.aantalGeannuleerd, 1);
});
test('transacties per toestel', () => {
  assert.deepEqual(tot.perToestel, [
    { toestel: 'Bar 1', aantal: 3, omzet: 2900 + 4750 + 4200 },
    { toestel: 'Jan', aantal: 3, omzet: 2800 + 2400 + 3900 }
  ]);
});
test('jenever: per pakket, totaal en per smaak (gesorteerd)', () => {
  const p = Object.fromEntries(tot.jenever.pakketten.map(x => [x.product, [x.aantal, x.jenevers]]));
  assert.deepEqual(p, {
    '1 jenever': [3, 3], '5 + 1 jenevers': [2, 12], '10 + 2 jenevers': [1, 12],
    'Skilat (20 jenevers)': [1, 20], 'XL Skilat (22 jenevers)': [0, 0], '10 jenevers + spel': [1, 10]
  });
  assert.equal(tot.jenever.totaal, 3 + 12 + 12 + 20 + 10);
  assert.deepEqual(tot.jenever.perSmaak, [
    { smaak: 'Citroen', jenevers: 12 + 3 + 12 }, { smaak: 'Appel', jenevers: 20 }, { smaak: 'Graan', jenevers: 10 }
  ]);
});
test('totalen per soort', () => {
  const s = Object.fromEntries(tot.soorten.map(x => [x.soort, [x.aantal, x.omzet]]));
  assert.deepEqual(s, {
    'Bier (pils)': [5, 1000], 'Koffie': [3, 1100], 'Chocomelk': [3, 1300], 'Frisdrank/water': [4, 800],
    'Cava glas': [2, 800], 'Cava fles': [1, 2000], 'Poffertjes': [3, 1400], 'Nagel klop': [6, 300]
  });
});
test('per product gegroepeerd per categorie met subtotalen die optellen tot de omzet', () => {
  assert.deepEqual(tot.categorieen.map(c => c.categorie), ['Warme dranken', 'Koude dranken', 'Jenever', 'Jeneverspel', 'Versnaperingen']);
  assert.equal(tot.categorieen.reduce((s, c) => s + c.omzet, 0), tot.omzet.totaal);
  tot.categorieen.forEach(c => assert.equal(c.producten.reduce((s, p) => s + p.omzet, 0), c.omzet));
  const warm = tot.categorieen[0];
  assert.deepEqual(warm.producten.map(p => [p.product, p.aantal, p.omzet]), [
    ['Chocomelk', 1, 300], ['Koffie', 2, 600], ['Livinus koffie', 1, 500], ['Chocomelk met amaretto', 1, 500], ['Chocomelk met Baileys', 1, 500]
  ]);
  assert.equal(tot.categorieen[3].omzet, 2500 + 300);
  assert.equal(tot.categorieen[2].producten.find(p => p.product === 'XL Skilat (22 jenevers)').aantal, 0, 'geannuleerde skilat telt niet');
});
test('lokaal overzicht (deze gsm) = centraal overzicht bij dezelfde verkopen', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(A('historiekNaarTotalen')(historiek))), tot);
});
test('handmatig "geannuleerd" in de Sheet zetten telt ook', () => {
  const rij = srv.blad('Transacties').data.findIndex(r => r && r[0] === t4.id);
  srv.blad('Transacties').data[rij][7] = 'Geannuleerd';
  const t = srv.get({ action: 'totalen', token: TOKEN }).totalen;
  assert.equal(t.omzet.totaal, tot.omzet.totaal - 2400);
  assert.equal(t.soorten.find(s => s.soort === 'Koffie').aantal, 0);
  srv.blad('Transacties').data[rij][7] = 'OK';
});
test('lege Sheet geeft nulwaarden', () => {
  const leeg = nieuweServer(TOKEN).get({ action: 'totalen', token: TOKEN }).totalen;
  assert.equal(leeg.omzet.totaal, 0);
  assert.equal(leeg.jenever.totaal, 0);
  assert.equal(leeg.categorieen.length, 5);
});
test('veel transacties: het blad wordt automatisch groter', () => {
  const s = nieuweServer(TOKEN);
  const items = [];
  for (let i = 0; i < 50; i++) items.push(item(transactie([['pils', '', 1], ['cola', '', 1]], 'QR')));
  for (let k = 0; k < 12; k++) {
    const batch = items.map(x => ({ actie: 'transactie', transactie: { ...x.transactie, id: x.transactie.id.slice(0, 30) + '-' + k } }));
    assert.ok(s.post({ token: TOKEN, items: batch }).resultaten.every(r => r.status === 'opgeslagen'));
  }
  assert.equal(s.blad('Regels').rijen().length, 1200);
  assert.equal(s.get({ action: 'totalen', token: TOKEN }).totalen.omzet.totaal, 600 * 400);
});
test('TOKEN niet ingesteld op de server → duidelijke fout', () => {
  const s = nieuweServer(undefined);
  assert.match(s.get({ action: 'ping', token: '' }).fout, /geen TOKEN ingesteld/);
});
test('tekst die op een formule lijkt wordt als tekst bewaard', () => {
  const s = nieuweServer(TOKEN);
  const t = transactie([['pils']], 'QR', null, '=HYPERLINK("x")');
  s.post({ token: TOKEN, items: [item(t)] });
  assert.equal(s.blad('Transacties').rijen()[0][2], '=HYPERLINK("x")', 'mock verwijdert de apostrof zoals Sheets');
});

console.log('\nGemengde smaken per pakket');
test('5 + 1, 10 + 2, Skilat, XL Skilat en 10 jenevers + spel kunnen gemengd worden', () => {
  assert.deepEqual([...A('PRODUCTEN').filter(p => p.mengen).map(p => p.id)], ['jenever-6', 'jenever-12', 'skilat', 'skilat-xl', 'spel-10']);
});
test('gelijk verdelen en smaaktekst in vaste volgorde', () => {
  const v = A('verdeelGelijk');
  assert.deepEqual({ ...v(['Citroen', 'Appel'], 22) }, { Citroen: 11, Appel: 11 });
  assert.deepEqual({ ...v(['Graan', 'Citroen', 'Appel'], 22) }, { Graan: 8, Citroen: 7, Appel: 7 });
  assert.deepEqual({ ...v(['Appel', 'Citroen', 'Cactus', 'Graan'], 6) }, { Appel: 2, Citroen: 2, Cactus: 1, Graan: 1 });
  const zes = ['Citroen', 'Appel', 'Graan', 'Cactus', 'Baileys', 'Vanille'];
  assert.deepEqual(Object.values(v(zes, 6)), [1, 1, 1, 1, 1, 1], '5 + 1 met 6 verschillende smaken');
  assert.equal(A('smaakTekst')(v(zes, 6)), 'Citroen 1 + Appel 1 + Graan 1 + Cactus 1 + Baileys 1 + Vanille 1');
  assert.deepEqual(JSON.parse(JSON.stringify(A('smaakVerdeling')('Citroen 1 + Appel 1 + Graan 1 + Cactus 1 + Baileys 1 + Vanille 1', 1, 6))).map(x => x.jenevers), [1, 1, 1, 1, 1, 1]);
  const t = A('smaakTekst');
  assert.equal(t({ Appel: 3, Citroen: 3 }), 'Citroen 3 + Appel 3', 'volgorde van de smakenlijst');
  assert.equal(t({ Appel: 6 }), 'Appel');
  assert.equal(t({ Appel: 6, Citroen: 0 }), 'Appel', 'smaak met 0 valt weg');
  assert.equal(t({ 'Crème Brûlée': 10, 'Appel-Kers': 10 }), 'Appel-Kers 10 + Crème Brûlée 10');
});
test('smaakverdeling lezen (ook bij meerdere stuks en bij foute tekst)', () => {
  const v = (s, a, j) => JSON.parse(JSON.stringify(A('smaakVerdeling')(s, a, j)));
  assert.deepEqual(v('Citroen 3 + Appel 3', 1, 6), [{ smaak: 'Citroen', jenevers: 3 }, { smaak: 'Appel', jenevers: 3 }]);
  assert.deepEqual(v('Citroen 3 + Appel 3', 2, 12), [{ smaak: 'Citroen', jenevers: 6 }, { smaak: 'Appel', jenevers: 6 }]);
  assert.deepEqual(v('Citroen', 2, 12), [{ smaak: 'Citroen', jenevers: 12 }]);
  assert.deepEqual(v('', 1, 1), [{ smaak: 'Onbekend', jenevers: 1 }]);
  assert.deepEqual(v('Citroen 3 + Appel 2', 1, 6), [{ smaak: 'Citroen 3 + Appel 2', jenevers: 6 }], 'klopt niet → één geheel');
});
test('gemengd pakket in bestelling, Sheet en totalen', () => {
  const s = nieuweServer(TOKEN);
  let b = A('bestellingToevoegen')([], 'skilat-xl', A('smaakTekst')({ Citroen: 8, Appel: 7, Graan: 7 }));
  b = A('bestellingToevoegen')(b, 'skilat-xl', 'Citroen 8 + Appel 7 + Graan 7');
  b = A('bestellingToevoegen')(b, 'jenever-6', 'Citroen');
  b = A('bestellingToevoegen')(b, 'jenever-6', A('smaakTekst')({ Vanille: 3, Baileys: 3 }));
  assert.equal(b.length, 3, 'zelfde verdeling = zelfde regel');
  const regels = A('maakRegels')(b);
  assert.equal(A('regelLabel')(regels[0]), 'XL Skilat (22 jenevers) – Citroen 8 + Appel 7 + Graan 7');
  assert.equal(regels[0].aantal, 2);
  assert.equal(regels[0].jenevers, 44);
  const t = A('maakTransactie')(b, { id: A('nieuweId')(), tijdstip: new Date().toISOString(), toestel: 'Bar 1', betaalwijze: 'QR' });
  assert.equal(t.totaal, 2 * 4250 + 2 * 1250);
  assert.equal(s.post({ token: TOKEN, items: [item(t)] }).resultaten[0].status, 'opgeslagen');
  assert.deepEqual(s.blad('Regels').rijen().map(r => [r[4], r[5], r[6], r[9]]), [
    ['XL Skilat (22 jenevers)', 'Citroen 8 + Appel 7 + Graan 7', 2, 44],
    ['5 + 1 jenevers', 'Citroen', 1, 6],
    ['5 + 1 jenevers', 'Baileys 3 + Vanille 3', 1, 6]
  ]);
  const tot = s.get({ action: 'totalen', token: TOKEN }).totalen;
  assert.equal(tot.jenever.totaal, 56);
  assert.deepEqual(tot.jenever.perSmaak, [
    { smaak: 'Citroen', jenevers: 22 }, { smaak: 'Appel', jenevers: 14 }, { smaak: 'Graan', jenevers: 14 },
    { smaak: 'Baileys', jenevers: 3 }, { smaak: 'Vanille', jenevers: 3 }
  ]);
  assert.equal(tot.jenever.perSmaak.reduce((x, y) => x + y.jenevers, 0), tot.jenever.totaal, 'smaken tellen op tot het totaal');
  const xl = tot.jenever.pakketten.find(p => p.product === 'XL Skilat (22 jenevers)');
  assert.deepEqual({ ...xl }, { product: 'XL Skilat (22 jenevers)', aantal: 2, jenevers: 44 });
  const lokaal = JSON.parse(JSON.stringify(A('historiekNaarTotalen')([{ ...t, status: 'OK' }])));
  assert.deepEqual(lokaal, tot, 'lokaal overzicht = centraal');
});

console.log(`\n${geslaagd} tests geslaagd${process.exitCode ? ', MAAR ER ZIJN FOUTEN' : ''}.\n`);

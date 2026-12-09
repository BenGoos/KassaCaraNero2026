/**
 * Kassa Kerstmarkt FC Cara Nero – koppeling met Google Sheets
 * ------------------------------------------------------------
 * Plak dit volledige bestand in Extensies > Apps Script van de Google Sheet.
 * De geheime code staat NIET in deze code: zet ze in
 *   Projectinstellingen (tandwiel) > Scripteigenschappen > eigenschap "TOKEN".
 * Zie HANDLEIDING.md voor alle stappen.
 *
 * doPost  : ontvangt transacties en annuleringen (in pakketjes) van de gsm's
 * doGet   : ?action=ping&token=…     → verbindingstest
 *           ?action=totalen&token=…  → samengevatte totalen als JSON
 */

const BLAD_TRANSACTIES = 'Transacties';
const BLAD_REGELS = 'Regels';
const KOPPEN_TRANSACTIES = ['ID', 'Tijdstip', 'Toestel', 'Totaal', 'Betaalwijze', 'Ontvangen', 'Wisselgeld', 'Status'];
const KOPPEN_REGELS = ['Transactie-ID', 'Tijdstip', 'Toestel', 'Categorie', 'Product', 'Smaak', 'Aantal',
  'Eenheidsprijs', 'Regeltotaal', 'Aantal jenevers', 'Status'];
const KOL_STATUS_TRANSACTIES = 8;
const KOL_STATUS_REGELS = 11;
const STATUS_OK = 'OK';
const STATUS_GEANNULEERD = 'GEANNULEERD';
const TIJDZONE = 'Europe/Brussels';
const EURO_FORMAAT = '€ #,##0.00';
const TIJD_FORMAAT = 'dd/mm/yyyy hh:mm:ss';
const MAX_ITEMS_PER_AANVRAAG = 50;

/* ======================= Eerste installatie ======================= */

/**
 * KIES DEZE FUNCTIE BOVENAAN EN KLIK OP "UITVOEREN".
 * Maakt de tabbladen Transacties en Regels aan en vraagt de nodige toestemming.
 * In het uitvoeringslogboek moet daarna "OK: …" verschijnen.
 */
function opzetten() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('Dit script hangt niet aan een Google Sheet. Open de Sheet en kies daar Extensies > Apps Script, ' +
      'en plak de code in dát project.');
  }
  bladenVoorbereiden();
  Logger.log('Tabbladen klaar in de Sheet "' + ss.getName() + '": ' + BLAD_TRANSACTIES + ' en ' + BLAD_REGELS + '.');
  const token = PropertiesService.getScriptProperties().getProperty('TOKEN');
  Logger.log(token
    ? 'OK: er is een TOKEN ingesteld. Je kan nu implementeren als web-app.'
    : 'LET OP: stel nog een TOKEN in via Projectinstellingen > Scripteigenschappen.');
}

/* ======================= Web-app ======================= */

function doPost(e) {
  let verzoek;
  try {
    verzoek = JSON.parse((e && e.postData && e.postData.contents) || '');
  } catch (err) {
    return jsonAntwoord({ ok: false, fout: 'Ongeldige aanvraag (geen JSON)' });
  }
  const tokenFout = controleerToken(verzoek && verzoek.token);
  if (tokenFout) return jsonAntwoord(tokenFout);

  const items = Array.isArray(verzoek.items) ? verzoek.items.slice(0, MAX_ITEMS_PER_AANVRAAG) : [];
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return jsonAntwoord({ ok: false, fout: 'Server bezet, later opnieuw' });
  try {
    const bladen = bladenVoorbereiden();
    const resultaten = [];
    let gestopt = false;
    items.forEach(item => {
      const id = item && (item.id || (item.transactie && item.transactie.id)) || '';
      if (gestopt) {
        // volgorde bewaren: een annulering mag nooit vóór haar transactie verwerkt worden
        resultaten.push({ ok: false, id: id, overgeslagen: true, fout: 'Overgeslagen, volgt later' });
        return;
      }
      let r;
      try {
        r = verwerkItem(item, bladen);
      } catch (err) {
        r = { ok: false, id: id, fout: 'Fout bij opslaan: ' + (err && err.message ? err.message : err) };
      }
      if (!r.ok && !r.blijvend) gestopt = true;
      resultaten.push(r);
    });
    SpreadsheetApp.flush();
    return jsonAntwoord({ ok: true, resultaten: resultaten });
  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (!p.action) return jsonAntwoord({ ok: true, bericht: 'Kassa-koppeling FC Cara Nero is actief.' });
  const tokenFout = controleerToken(p.token);
  if (tokenFout) return jsonAntwoord(tokenFout);

  if (p.action === 'ping') {
    const lock = LockService.getScriptLock();
    if (lock.tryLock(15000)) {
      try { bladenVoorbereiden(); } finally { lock.releaseLock(); }
    }
    return jsonAntwoord({ ok: true, bericht: 'Verbinding OK', tijd: new Date().toISOString() });
  }
  if (p.action === 'totalen') {
    return jsonAntwoord({ ok: true, bijgewerkt: new Date().toISOString(), totalen: totalenUitSheet() });
  }
  return jsonAntwoord({ ok: false, fout: 'Onbekende actie' });
}

function jsonAntwoord(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function controleerToken(token) {
  const juist = String(PropertiesService.getScriptProperties().getProperty('TOKEN') || '').trim();
  if (!juist) {
    return { ok: false, fout: 'Op de server is nog geen TOKEN ingesteld (Projectinstellingen > Scripteigenschappen).' };
  }
  if (String(token || '').trim() !== juist) return { ok: false, token: false, fout: 'Ongeldige geheime code (token)' };
  return null;
}

/* ======================= Verwerking ======================= */

function verwerkItem(item, b) {
  if (!item || typeof item !== 'object') return { ok: false, blijvend: true, fout: 'Leeg item' };
  if (item.actie === 'transactie') return transactieOpslaan(item.transactie, b);
  if (item.actie === 'annulering') return annuleringVerwerken(item, b);
  return { ok: false, blijvend: true, fout: 'Onbekende actie: ' + item.actie };
}

function transactieOpslaan(t, b) {
  const fout = valideerTransactie(t);
  if (fout) return { ok: false, blijvend: true, id: t && t.id, fout: fout };

  // Duplicaat? (bv. opnieuw verzonden na een time-out) → negeren
  if (b.tIds.indexOf(t.id) !== -1) return { ok: true, id: t.id, status: 'duplicaat' };

  // Regels zonder transactierij = half weggeschreven bij een eerdere poging: eerst opruimen
  const half = rijIndexen(b.rIds, t.id);
  if (half.length) {
    for (let i = half.length - 1; i >= 0; i--) b.r.deleteRow(half[i] + 2);
    b.rIds = idKolom(b.r);
  }

  let tijd = new Date(t.tijdstip);
  if (isNaN(tijd.getTime())) tijd = new Date();
  const toestel = tekst(t.toestel, 50);

  // Eerst de regels, dan de transactierij (die geldt als "klaar"-markering)
  const regelRijen = t.regels.map(r => [
    t.id, tijd, toestel, tekst(r.categorie), tekst(r.product), tekst(r.smaak || ''),
    r.aantal, r.eenheidsprijs / 100, r.regeltotaal / 100, r.jenevers || 0, STATUS_OK
  ]);
  rijenToevoegen(b.r, regelRijen, [8, 9]);
  regelRijen.forEach(() => b.rIds.push(t.id));

  const cash = t.betaalwijze === 'Cash';
  rijenToevoegen(b.t, [[
    t.id, tijd, toestel, t.totaal / 100, t.betaalwijze,
    cash ? t.ontvangen / 100 : '', cash ? t.wisselgeld / 100 : '', STATUS_OK
  ]], [4, 6, 7]);
  b.tIds.push(t.id);
  return { ok: true, id: t.id, status: 'opgeslagen' };
}

function annuleringVerwerken(item, b) {
  const id = String(item.id || '');
  if (!id) return { ok: false, blijvend: true, fout: 'Annulering zonder ID' };
  const ti = b.tIds.indexOf(id);
  if (ti === -1) return { ok: true, id: id, status: 'niet_gevonden' };
  const notitie = 'Geannuleerd op ' + Utilities.formatDate(new Date(), TIJDZONE, 'dd/MM/yyyy HH:mm:ss') +
    (item.toestel ? ' door ' + String(item.toestel).slice(0, 50) : '');
  b.t.getRange(ti + 2, KOL_STATUS_TRANSACTIES).setValue(STATUS_GEANNULEERD).setNote(notitie);
  rijIndexen(b.rIds, id).forEach(i => b.r.getRange(i + 2, KOL_STATUS_REGELS).setValue(STATUS_GEANNULEERD));
  return { ok: true, id: id, status: 'geannuleerd' };
}

function valideerTransactie(t) {
  if (!t || typeof t !== 'object') return 'Geen transactie';
  if (typeof t.id !== 'string' || t.id.length < 8 || t.id.length > 64) return 'Ongeldige ID';
  if (typeof t.toestel !== 'string' || !t.toestel.trim()) return 'Toestelnaam ontbreekt';
  if (t.betaalwijze !== 'Cash' && t.betaalwijze !== 'QR') return 'Ongeldige betaalwijze';
  if (!Array.isArray(t.regels) || !t.regels.length || t.regels.length > 100) return 'Geen of te veel regels';
  const geheel = (v, min) => typeof v === 'number' && Number.isInteger(v) && v >= min;
  let som = 0;
  for (let i = 0; i < t.regels.length; i++) {
    const r = t.regels[i];
    if (!r || typeof r.product !== 'string' || !r.product) return 'Regel ' + (i + 1) + ': product ontbreekt';
    if (!geheel(r.aantal, 1) || !geheel(r.eenheidsprijs, 0) || !geheel(r.jenevers || 0, 0)) return 'Regel ' + (i + 1) + ': ongeldige getallen';
    if (r.regeltotaal !== r.aantal * r.eenheidsprijs) return 'Regel ' + (i + 1) + ': regeltotaal klopt niet';
    som += r.regeltotaal;
  }
  if (t.totaal !== som) return 'Totaal klopt niet met de regels';
  if (t.betaalwijze === 'Cash') {
    if (!geheel(t.ontvangen, t.totaal)) return 'Ontvangen bedrag te laag of ongeldig';
    if (t.wisselgeld !== t.ontvangen - t.totaal) return 'Wisselgeld klopt niet';
  }
  return '';
}

/* ======================= Sheet-hulpfuncties ======================= */

function bladenVoorbereiden() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const t = bladOphalen(ss, BLAD_TRANSACTIES, KOPPEN_TRANSACTIES);
  const r = bladOphalen(ss, BLAD_REGELS, KOPPEN_REGELS);
  return { t: t, r: r, tIds: idKolom(t), rIds: idKolom(r) };
}

function bladOphalen(ss, naam, koppen) {
  let blad = ss.getSheetByName(naam);
  if (!blad) {
    const bladen = ss.getSheets();
    // Het lege standaardblad ("Blad1"/"Sheet1") hergebruiken voor Transacties
    if (naam === BLAD_TRANSACTIES && bladen.length === 1 && bladen[0].getLastRow() === 0 &&
        /^(Blad|Sheet|Feuille)\s?\d+$/i.test(bladen[0].getName())) {
      blad = bladen[0];
      blad.setName(naam);
    } else {
      blad = ss.insertSheet(naam);
    }
    if (ss.getSpreadsheetTimeZone() !== TIJDZONE) ss.setSpreadsheetTimeZone(TIJDZONE);
  }
  if (blad.getLastRow() === 0) {
    blad.getRange(1, 1, 1, koppen.length).setValues([koppen])
      .setFontWeight('bold').setBackground('#C0201A').setFontColor('#FFFFFF');
    blad.setFrozenRows(1);
  }
  return blad;
}

/** Waarden van kolom A vanaf rij 2 (index 0 = rij 2). */
function idKolom(blad) {
  const n = blad.getLastRow() - 1;
  if (n <= 0) return [];
  return blad.getRange(2, 1, n, 1).getValues().map(r => String(r[0]));
}

function rijIndexen(ids, id) {
  const uit = [];
  ids.forEach((v, i) => { if (v === id) uit.push(i); });
  return uit;
}

function rijenToevoegen(blad, rijen, euroKolommen) {
  if (!rijen.length) return;
  const start = blad.getLastRow() + 1;
  const tekort = start + rijen.length - 1 - blad.getMaxRows();
  if (tekort > 0) blad.insertRowsAfter(blad.getMaxRows(), Math.max(tekort, 200));
  blad.getRange(start, 1, rijen.length, rijen[0].length).setValues(rijen);
  blad.getRange(start, 2, rijen.length, 1).setNumberFormat(TIJD_FORMAAT);
  euroKolommen.forEach(k => blad.getRange(start, k, rijen.length, 1).setNumberFormat(EURO_FORMAAT));
}

/** Tekst veilig wegschrijven: geen formules, geen automatische omzetting naar getal of datum. */
function tekst(v, max) {
  const s = String(v == null ? '' : v).slice(0, max || 100);
  return s === '' ? '' : "'" + s;
}

function naarCenten(v) {
  if (typeof v === 'number') return Math.round(v * 100);
  const s = String(v || '').replace(/[^\d,.\-]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  const n = parseFloat(s);
  return isNaN(n) ? 0 : Math.round(n * 100);
}

function rijenLezen(naam, kolommen) {
  const blad = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(naam);
  if (!blad || blad.getLastRow() < 2) return [];
  return blad.getRange(2, 1, blad.getLastRow() - 1, kolommen).getValues().filter(r => String(r[0]).trim() !== '');
}

function totalenUitSheet() {
  const transacties = rijenLezen(BLAD_TRANSACTIES, KOPPEN_TRANSACTIES.length).map(r => ({
    id: String(r[0]).trim(), toestel: String(r[2]), totaal: naarCenten(r[3]),
    betaalwijze: String(r[4]), status: String(r[7])
  }));
  const regels = rijenLezen(BLAD_REGELS, KOPPEN_REGELS.length).map(r => ({
    id: String(r[0]).trim(), toestel: String(r[2]), categorie: String(r[3]), product: String(r[4]),
    smaak: String(r[5]), aantal: Number(r[6]) || 0, eenheidsprijs: naarCenten(r[7]),
    regeltotaal: naarCenten(r[8]), jenevers: Number(r[9]) || 0, status: String(r[10])
  }));
  return berekenTotalen(transacties, regels);
}

/* ======================= Handige functies voor de beheerder ======================= */

/** Menu "Kassa" in de Google Sheet. */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Kassa')
    .addItem('Tabbladen aanmaken', 'opzetten')
    .addItem('Testgegevens wissen…', 'testgegevensWissenMetVraag')
    .addToUi();
}

function testgegevensWissenMetVraag() {
  const ui = SpreadsheetApp.getUi();
  const antw = ui.alert('Alle verkopen wissen?',
    'Alle rijen in "Transacties" en "Regels" worden gewist (de kolomkoppen blijven). Enkel doen na het testen!',
    ui.ButtonSet.YES_NO);
  if (antw === ui.Button.YES) {
    testgegevensWissen();
    ui.alert('De tabbladen zijn leeggemaakt.');
  }
}

function testgegevensWissen() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    [BLAD_TRANSACTIES, BLAD_REGELS].forEach(naam => {
      const blad = ss.getSheetByName(naam);
      if (blad && blad.getMaxRows() > 1) {
        blad.getRange(2, 1, blad.getMaxRows() - 1, blad.getMaxColumns()).clearContent().clearNote();
      }
    });
  } finally {
    lock.releaseLock();
  }
}

/* ======================= Productlijst en totalen ======================= */

/* ===== GEDEELD BEGIN – deze blok is identiek in index.html en Code.gs ===== */
const CATEGORIEEN = [
  { id: 'warm', naam: 'Warme dranken', kort: 'Warm', icoon: '☕' },
  { id: 'koud', naam: 'Koude dranken', kort: 'Koud', icoon: '🥤' },
  { id: 'jenever', naam: 'Jenever', kort: 'Jenever', icoon: '🥃' },
  { id: 'spel', naam: 'Jeneverspel', kort: 'Spel', icoon: '🎯' },
  { id: 'snack', naam: 'Versnaperingen', kort: 'Hapjes', icoon: '🍩' }
];

// prijs in centen; jenevers = aantal jenevers per stuk; smaak = smaakkeuze nodig; mengen = meerdere smaken per pakket mogelijk
const PRODUCTEN = [
  { id: 'choco', naam: 'Chocomelk', cat: 'warm', prijs: 300, soort: 'Chocomelk' },
  { id: 'koffie', naam: 'Koffie', cat: 'warm', prijs: 300, soort: 'Koffie' },
  { id: 'livinus', naam: 'Livinus koffie', cat: 'warm', prijs: 500, soort: 'Koffie' },
  { id: 'choco-amaretto', naam: 'Chocomelk met amaretto', cat: 'warm', prijs: 500, soort: 'Chocomelk' },
  { id: 'choco-baileys', naam: 'Chocomelk met Baileys', cat: 'warm', prijs: 500, soort: 'Chocomelk' },
  { id: 'cola', naam: 'Cola', cat: 'koud', prijs: 200, soort: 'Frisdrank/water' },
  { id: 'cola-zero', naam: 'Cola Zero', cat: 'koud', prijs: 200, soort: 'Frisdrank/water' },
  { id: 'water', naam: 'Plat water', cat: 'koud', prijs: 200, soort: 'Frisdrank/water' },
  { id: 'pils', naam: 'Pils', cat: 'koud', prijs: 200, soort: 'Bier (pils)' },
  { id: 'cava-glas', naam: 'Cava glas', cat: 'koud', prijs: 400, soort: 'Cava glas' },
  { id: 'cava-fles', naam: 'Cava fles', cat: 'koud', prijs: 2000, soort: 'Cava fles' },
  { id: 'jenever-1', naam: '1 jenever', cat: 'jenever', prijs: 250, jenevers: 1, smaak: true },
  { id: 'jenever-6', naam: '5 + 1 jenevers', cat: 'jenever', prijs: 1250, jenevers: 6, smaak: true, mengen: true },
  { id: 'jenever-12', naam: '10 + 2 jenevers', cat: 'jenever', prijs: 2500, jenevers: 12, smaak: true, mengen: true },
  { id: 'skilat', naam: 'Skilat (20 jenevers)', cat: 'jenever', prijs: 4000, jenevers: 20, smaak: true, mengen: true },
  { id: 'skilat-xl', naam: 'XL Skilat (22 jenevers)', cat: 'jenever', prijs: 4250, jenevers: 22, smaak: true, mengen: true },
  { id: 'spel-10', naam: '10 jenevers + spel', cat: 'spel', prijs: 2500, jenevers: 10, smaak: true, mengen: true, waarborg: true },
  { id: 'nagel', naam: 'Nagel klop', cat: 'spel', prijs: 50, soort: 'Nagel klop' },
  { id: 'poffertjes-7', naam: '7 poffertjes', cat: 'snack', prijs: 400, soort: 'Poffertjes' },
  { id: 'poffertjes-15', naam: '15 poffertjes', cat: 'snack', prijs: 600, soort: 'Poffertjes' }
];

const SMAKEN = ['Citroen', 'Appel', 'Graan', 'Cactus', 'Appel-Kers', 'Baileys', 'Chocolade', 'Vanille',
  'Galette', 'Amaretto', 'Crème Brûlée', 'Gemengd'];

const SOORTEN = ['Bier (pils)', 'Koffie', 'Chocomelk', 'Frisdrank/water', 'Cava glas', 'Cava fles', 'Poffertjes', 'Nagel klop'];

/**
 * Smaakverdeling van een regel. Een gemengd pakket heeft als smaak bv. "Citroen 3 + Appel 3"
 * (jenevers per pakket). Geeft [{ smaak, jenevers }] voor de hele regel (alle stuks samen).
 * Een gewone smaak, of tekst die niet klopt met het aantal jenevers, telt als één smaak.
 */
function smaakVerdeling(smaak, aantal, jenevers) {
  const tekst = String(smaak || '').trim() || 'Onbekend';
  const delen = tekst.split(' + ').map(d => /^(.*\S)\s+(\d+)$/.exec(d.trim()));
  if (delen.every(Boolean) && aantal > 0) {
    const perStuk = delen.map(m => ({ smaak: m[1], jenevers: parseInt(m[2], 10) }));
    if (perStuk.reduce((som, x) => som + x.jenevers, 0) * aantal === jenevers) {
      return perStuk.map(x => ({ smaak: x.smaak, jenevers: x.jenevers * aantal }));
    }
  }
  return [{ smaak: tekst, jenevers: jenevers }];
}

/**
 * Berekent alle totalen. Bedragen in centen.
 * transacties: [{ id, toestel, totaal, betaalwijze ('Cash'|'QR'), status }]
 * regels:      [{ id, categorie, product, smaak, aantal, regeltotaal, jenevers, status }]
 * Geannuleerde transacties (en hun regels) tellen niet mee.
 */
function berekenTotalen(transacties, regels) {
  const isGeannuleerd = s => String(s || '').trim().toUpperCase() === 'GEANNULEERD';
  const res = {
    omzet: { totaal: 0, cash: 0, qr: 0 },
    aantalTransacties: 0,
    aantalGeannuleerd: 0,
    perToestel: [],
    categorieen: [],
    jenever: { totaal: 0, pakketten: [], perSmaak: [] },
    soorten: []
  };

  const geldig = {};
  const toestellen = {};
  transacties.forEach(t => {
    if (!t || !t.id) return;
    if (isGeannuleerd(t.status)) { res.aantalGeannuleerd++; return; }
    if (geldig[t.id]) return;
    geldig[t.id] = true;
    res.aantalTransacties++;
    res.omzet.totaal += t.totaal;
    const bw = String(t.betaalwijze || '').trim().toUpperCase();
    if (bw === 'CASH') res.omzet.cash += t.totaal;
    else if (bw === 'QR') res.omzet.qr += t.totaal;
    const naam = String(t.toestel || '').trim() || '(onbekend)';
    if (!toestellen[naam]) toestellen[naam] = { toestel: naam, aantal: 0, omzet: 0 };
    toestellen[naam].aantal++;
    toestellen[naam].omzet += t.totaal;
  });
  res.perToestel = Object.keys(toestellen).map(k => toestellen[k])
    .sort((a, b) => b.aantal - a.aantal || a.toestel.localeCompare(b.toestel));

  const perProduct = {};
  const pakketten = {};
  const smaken = {};
  const soorten = {};
  regels.forEach(r => {
    if (!r || !geldig[r.id] || isGeannuleerd(r.status)) return;
    const sleutel = r.categorie + '|' + r.product;
    if (!perProduct[sleutel]) perProduct[sleutel] = { categorie: r.categorie, product: r.product, aantal: 0, omzet: 0 };
    perProduct[sleutel].aantal += r.aantal;
    perProduct[sleutel].omzet += r.regeltotaal;
    if (r.jenevers > 0) {
      res.jenever.totaal += r.jenevers;
      if (!pakketten[r.product]) pakketten[r.product] = { product: r.product, aantal: 0, jenevers: 0 };
      pakketten[r.product].aantal += r.aantal;
      pakketten[r.product].jenevers += r.jenevers;
      smaakVerdeling(r.smaak, r.aantal, r.jenevers).forEach(v => { smaken[v.smaak] = (smaken[v.smaak] || 0) + v.jenevers; });
    }
    const p = PRODUCTEN.filter(x => x.naam === r.product)[0];
    if (p && p.soort) {
      if (!soorten[p.soort]) soorten[p.soort] = { aantal: 0, omzet: 0 };
      soorten[p.soort].aantal += r.aantal;
      soorten[p.soort].omzet += r.regeltotaal;
    }
  });

  // Per categorie, in de volgorde van de productlijst (ook producten zonder verkoop)
  const gebruikt = {};
  const catNamen = CATEGORIEEN.map(c => c.naam);
  Object.keys(perProduct).forEach(k => {
    if (catNamen.indexOf(perProduct[k].categorie) === -1) catNamen.push(perProduct[k].categorie);
  });
  catNamen.forEach(catNaam => {
    const cat = CATEGORIEEN.filter(c => c.naam === catNaam)[0];
    const lijst = [];
    if (cat) {
      PRODUCTEN.filter(p => p.cat === cat.id).forEach(p => {
        const k = catNaam + '|' + p.naam;
        gebruikt[k] = true;
        lijst.push(perProduct[k] || { categorie: catNaam, product: p.naam, aantal: 0, omzet: 0 });
      });
    }
    Object.keys(perProduct).sort().forEach(k => {
      if (!gebruikt[k] && perProduct[k].categorie === catNaam) { gebruikt[k] = true; lijst.push(perProduct[k]); }
    });
    res.categorieen.push({
      categorie: catNaam,
      aantal: lijst.reduce((s, x) => s + x.aantal, 0),
      omzet: lijst.reduce((s, x) => s + x.omzet, 0),
      producten: lijst.map(x => ({ product: x.product, aantal: x.aantal, omzet: x.omzet }))
    });
  });

  // Jenever per pakket (vaste volgorde) en per smaak (meest naar minst)
  const pakketNamen = PRODUCTEN.filter(p => p.jenevers > 0).map(p => p.naam);
  Object.keys(pakketten).sort().forEach(n => { if (pakketNamen.indexOf(n) === -1) pakketNamen.push(n); });
  res.jenever.pakketten = pakketNamen.map(n => pakketten[n] || { product: n, aantal: 0, jenevers: 0 });
  res.jenever.perSmaak = Object.keys(smaken).map(s => ({ smaak: s, jenevers: smaken[s] }))
    .sort((a, b) => b.jenevers - a.jenevers || volgorde(a.smaak) - volgorde(b.smaak) || a.smaak.localeCompare(b.smaak));
  function volgorde(s) { const i = SMAKEN.indexOf(s); return i === -1 ? 999 : i; }

  res.soorten = SOORTEN.map(s => ({ soort: s, aantal: soorten[s] ? soorten[s].aantal : 0, omzet: soorten[s] ? soorten[s].omzet : 0 }));
  return res;
}
/* ===== GEDEELD EINDE ===== */

/* Nagebootste Google Sheet + Apps Script-omgeving om Code.gs lokaal te testen. */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert/strict");
const gs = fs.readFileSync(path.join(__dirname, "..", "Code.gs"), "utf8");

/* ---------- Nagebootste Google Sheet voor Code.gs ---------- */
class MockBereik {
  constructor(blad, r, c, nr, nc) { Object.assign(this, { blad, r, c, nr, nc }); }
  setValues(v) {
    assert.equal(v.length, this.nr, 'aantal rijen klopt niet');
    if (this.blad.gooiBijSchrijven) { this.blad.gooiBijSchrijven = false; throw new Error('Gesimuleerde storing'); }
    v.forEach((rij, i) => {
      assert.equal(rij.length, this.nc, 'aantal kolommen klopt niet');
      const doel = this.blad.data[this.r - 1 + i] = this.blad.data[this.r - 1 + i] || [];
      rij.forEach((w, j) => { doel[this.c - 1 + j] = typeof w === 'string' && w[0] === "'" ? w.slice(1) : w; });
    });
    return this;
  }
  setValue(w) { return this.setValues([[w]]); }
  getValues() {
    const uit = [];
    for (let i = 0; i < this.nr; i++) {
      const rij = this.blad.data[this.r - 1 + i] || [];
      const o = [];
      for (let j = 0; j < this.nc; j++) o.push(rij[this.c - 1 + j] === undefined ? '' : rij[this.c - 1 + j]);
      uit.push(o);
    }
    return uit;
  }
  setNote(n) { this.blad.notities[this.r + ',' + this.c] = n; return this; }
  clearContent() { for (let i = 0; i < this.nr; i++) if (this.blad.data[this.r - 1 + i]) this.blad.data[this.r - 1 + i] = []; return this; }
  clearNote() { this.blad.notities = {}; return this; }
  setNumberFormat() { return this; }
  setFontWeight() { return this; }
  setBackground() { return this; }
  setFontColor() { return this; }
}
class MockBlad {
  constructor(naam) { this.naam = naam; this.data = []; this.max = 1000; this.notities = {}; this.gooiBijSchrijven = false; }
  getName() { return this.naam; }
  setName(n) { this.naam = n; }
  getLastRow() {
    for (let i = this.data.length - 1; i >= 0; i--) if ((this.data[i] || []).some(w => w !== '' && w !== undefined && w !== null)) return i + 1;
    return 0;
  }
  getMaxRows() { return this.max; }
  getMaxColumns() { return 26; }
  insertRowsAfter(na, n) { this.max += n; }
  deleteRow(r) { this.data.splice(r - 1, 1); this.max--; }
  setFrozenRows() {}
  getRange(r, c, nr, nc) {
    nr = nr || 1; nc = nc || 1;
    if (r < 1 || r + nr - 1 > this.max) throw new Error('Bereik buiten het blad');
    return new MockBereik(this, r, c, nr, nc);
  }
  rijen() { return this.data.slice(1).filter(r => r && r.length && r[0] !== ''); }
}
function nieuweServer(token) {
  const ss = {
    bladen: [new MockBlad('Blad1')], tz: 'Etc/GMT',
    getSheetByName(n) { return this.bladen.filter(b => b.naam === n)[0] || null; },
    insertSheet(n) { const b = new MockBlad(n); this.bladen.push(b); return b; },
    getSheets() { return this.bladen.slice(); },
    getSpreadsheetTimeZone() { return this.tz; },
    setSpreadsheetTimeZone(t) { this.tz = t; }
  };
  const props = { TOKEN: token };
  const ctx = vm.createContext({
    console,
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, flush() {} },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] === undefined ? null : props[k] }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: s => ({ inhoud: s, setMimeType() { return this; } }) },
    Utilities: { formatDate: d => d.toISOString() },
    Logger: { log() {} }
  });
  vm.runInContext(gs, ctx);
  return {
    ss, props, ctx,
    post: body => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(body) } }).inhoud),
    get: params => JSON.parse(ctx.doGet({ parameter: params }).inhoud),
    blad: n => ss.getSheetByName(n)
  };
}

module.exports = { nieuweServer };

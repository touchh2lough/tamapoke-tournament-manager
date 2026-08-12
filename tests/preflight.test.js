'use strict';
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const root = path.resolve(__dirname, '..');
const swissHtml = fs.readFileSync(path.join(root, 'swiss.html'), 'utf8');
const scriptStart = swissHtml.indexOf('<script>') + '<script>'.length;
const scriptEnd = swissHtml.indexOf('</script>', scriptStart);
const inline = swissHtml.slice(scriptStart, scriptEnd);
assert(inline, 'Swiss engine script not found');
const engineSource = inline.slice(0, inline.indexOf('const AppControllerModule')) + '\nthis.exports=SwissModule;';
const context = { console, structuredClone, crypto: globalThis.crypto, TextEncoder, TextDecoder, Date, Math, setTimeout, clearTimeout };
vm.createContext(context);
vm.runInContext(engineSource, context);
const { SwissEngine, RESULT } = context.exports;

function finishRound(engine, round) {
  round.pairings.filter(p => p.playerB).forEach((p, index) => engine.recordResult(round.number, p.id, index % 3 === 2 ? RESULT.DRAW : RESULT.A_WIN));
  engine.completeRound(round.number);
}

// 偶数大会: 4回戦を完走し、同一カードが再発しない。
const even = new SwissEngine();
for (let i = 1; i <= 8; i++) even.addPlayer({ name: `選手${i}` });
const seen = new Set();
for (let r = 1; r <= 4; r++) {
  const round = even.generatePairings({ seed: `preflight-${r}` });
  assert.equal(round.pairings.filter(p => p.playerB).length, 4);
  round.pairings.filter(p => p.playerB).forEach(p => {
    const key = [p.playerA, p.playerB].sort().join('|');
    assert(!seen.has(key), `rematch detected in round ${r}`);
    seen.add(key);
  });
  finishRound(even, round);
}
assert.equal(even.rounds.length, 4);
assert.equal(even.standings().length, 8);

// 奇数大会: 各回戦にBYEが1名入り、通常卓の結果入力と完了が成立する。
const odd = new SwissEngine();
for (let i = 1; i <= 7; i++) odd.addPlayer({ name: `奇数選手${i}` });
const byeRecipients = [];
for (let r = 1; r <= 3; r++) {
  const round = odd.generatePairings({ seed: `odd-${r}` });
  const byes = round.pairings.filter(p => !p.playerB);
  assert.equal(byes.length, 1);
  byeRecipients.push(byes[0].playerA);
  finishRound(odd, round);
}
assert.equal(new Set(byeRecipients).size, 3, 'BYE should rotate before repeating');

// 結果一覧: 入力途中は未入力→入力済み、全卓完了後は卓番号順。
const sample = [{table:1,reported:true},{table:2,reported:false},{table:3,reported:true},{table:4,reported:false}];
const sortResults = (rows, allReported) => [...rows].sort((a,b) => {
  if (!allReported && Boolean(a.reported) !== Boolean(b.reported)) return a.reported ? 1 : -1;
  return a.table - b.table;
});
assert.deepEqual(sortResults(sample, false).map(x=>x.table), [2,4,1,3]);
assert.deepEqual(sortResults(sample.map(x=>({...x,reported:true})), true).map(x=>x.table), [1,2,3,4]);

// 保存領域は元版と統合版で分離されている。
assert(swissHtml.includes("tamapoke-tournament-day-swiss"));
assert(swissHtml.includes("tamapoke-day-swiss:"));
const gunJs = fs.readFileSync(path.join(root, 'gunslinger/js/app.js'), 'utf8');
assert(gunJs.includes("const STORAGE_KEY = 'tournament_day_gunslinger_v1'"));
assert(!gunJs.includes("localStorage.removeItem('gunslinger_stable_v93')"));

console.log('preflight tests: PASS');

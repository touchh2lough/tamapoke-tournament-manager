'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');

for (const relative of ['index.html', 'swiss.html', 'gunslinger/index.html']) {
  const file = path.join(root, relative), html = fs.readFileSync(file, 'utf8');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(x => x[1]);
  const duplicates = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
  assert.deepEqual(duplicates, [], `${relative}: duplicate IDs: ${duplicates.join(', ')}`);
  for (const match of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
    const ref = match[1];
    if (/^(?:https?:|data:|mailto:|javascript:)/.test(ref)) continue;
    assert(fs.existsSync(path.resolve(path.dirname(file), ref)), `${relative}: missing ${ref}`);
  }
}

const gunHtml = fs.readFileSync(path.join(root, 'gunslinger/index.html'), 'utf8');
const gunJs = fs.readFileSync(path.join(root, 'gunslinger/js/app.js'), 'utf8');
const exposed = new Set((gunJs.match(/Object\.assign\(window,\s*\{([\s\S]*?)\}\);/)?.[1] || '').match(/[A-Za-z_$][\w$]*/g) || []);
for (const match of gunHtml.matchAll(/onclick="([A-Za-z_$][\w$]*)\s*\(/g)) {
  const fn = match[1];
  assert(exposed.has(fn), `gunslinger/index.html: onclick function not exposed: ${fn}`);
}
console.log('static checks: PASS');

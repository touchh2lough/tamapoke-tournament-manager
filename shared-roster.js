(function () {
  'use strict';
  const KEY = 'tamapoke_tournament_day_roster_v1';
  const clean = value => String(value || '').replace(/[<>]/g, '').trim();
  function load() {
    try {
      const value = JSON.parse(localStorage.getItem(KEY));
      return value && Array.isArray(value.players) ? value : { version: 1, updatedAt: null, players: [] };
    } catch (_) { return { version: 1, updatedAt: null, players: [] }; }
  }
  function save(players) {
    const seen = new Set();
    const normalized = players.map((p, index) => ({
      id: clean(p.id) || `shared-${Date.now()}-${index}`,
      name: clean(p.name), reading: clean(p.reading),
      type: p.type === 'adult' ? 'adult' : 'student',
      familyTag: clean(p.familyTag) || null
    })).filter(p => p.name && !seen.has(p.name.toLocaleLowerCase()) && seen.add(p.name.toLocaleLowerCase()));
    const data = { version: 1, updatedAt: new Date().toISOString(), players: normalized };
    localStorage.setItem(KEY, JSON.stringify(data));
    return data;
  }
  function toHash(data = load()) {
    const bytes = new TextEncoder().encode(JSON.stringify(data));
    let binary = ''; bytes.forEach(b => binary += String.fromCharCode(b));
    return '#roster=' + btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function fromLocation() {
    const match = location.hash.match(/(?:^#|&)roster=([^&]+)/);
    if (!match) return null;
    try {
      let encoded = match[1].replace(/-/g, '+').replace(/_/g, '/');
      while (encoded.length % 4) encoded += '=';
      const binary = atob(encoded), bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
      const data = JSON.parse(new TextDecoder().decode(bytes));
      return data && Array.isArray(data.players) ? data : null;
    } catch (_) { return null; }
  }
  window.TamapokeSharedRoster = { KEY, load, save, toHash, fromLocation };
})();

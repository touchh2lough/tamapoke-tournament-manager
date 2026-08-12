(function () {
  'use strict';
  let syncing = false;
  function sharedData() {
    return TamapokeSharedRoster.fromLocation() || TamapokeSharedRoster.load();
  }
  async function importRoster() {
    if (!window.TamapokeSharedRoster || typeof app === 'undefined' || !app.engine) return;
    if (app.engine.rounds.length || syncing) return;
    const shared = sharedData().players;
    if (!shared.length) return;
    syncing = true;
    [...app.players].forEach(p => app.removePlayer(p.id));
    shared.forEach(p => app.addPlayer(p.name, p.reading || ''));
    await Promise.resolve(autosave('shared-roster-import'));
    if (typeof renderRegistration === 'function') renderRegistration();
    if (typeof updateChrome === 'function') updateChrome();
    if (typeof showView === 'function') showView('registration');
    if (typeof notify === 'function') notify(`ガンスリンガーの参加者${shared.length}名を読み込みました。`);
    syncing = false;
  }
  window.addEventListener('load', () => {
    if (!new URLSearchParams(location.search).has('mode')) return;
    document.body.classList.add('shared-mode');
    const actions = document.querySelector('.header-actions');
    if (actions) {
      const back = document.createElement('button');
      back.className = 'mode-back'; back.textContent = '← ガンスリンガー';
      back.onclick = () => { location.href = 'gunslinger/index.html'; };
      actions.prepend(back);
    }
    const registration = document.getElementById('registrationView');
    if (registration) {
      const note = document.createElement('div');
      note.className = 'shared-roster-notice';
      note.textContent = '参加者はガンスリンガーモードの登録内容を共有しています。';
      registration.prepend(note);
    }
    setTimeout(() => {
      if (typeof app !== 'undefined' && !app.engine) {
        const data = sharedData();
        document.getElementById('tName').value = data.eventName || 'たまぽけ';
        document.getElementById('createTournamentBtn').click();
      } else importRoster();
    }, 500);
    const create = document.getElementById('createTournamentBtn');
    if (create) create.addEventListener('click', () => setTimeout(importRoster, 250));
  });
})();

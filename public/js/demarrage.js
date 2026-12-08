/* ---------- démarrage ---------- */

async function startApp() {
  document.getElementById('login-screen').hidden = true;
  document.getElementById('app').hidden = false;
  document.getElementById('shuffle').classList.toggle('on', shuffleOn);
  document.getElementById('repeat').classList.toggle('on', repeatMode !== 'off');
  if (repeatMode === 'one') document.getElementById('repeat').textContent = 'Boucle 1';
  updatePlayButton();
  updateNow(null);
  await loadOfflineIds();
  await reloadLibrary();
  pollJobs();

  if ('mediaSession' in navigator) {
    navigator.mediaSession.setActionHandler('play', () => audio.play().catch(() => {}));
    navigator.mediaSession.setActionHandler('pause', () => audio.pause());
    navigator.mediaSession.setActionHandler('nexttrack', () => next(false));
    navigator.mediaSession.setActionHandler('previoustrack', prev);

    // chaque gestionnaire est pose a part : un navigateur qui ignore l'un doit garder les autres
    for (const [action, handler] of [
      ['seekto', (details) => {
        if (details.fastSeek && typeof audio.fastSeek === 'function') audio.fastSeek(details.seekTime);
        else audio.currentTime = details.seekTime;
        pushPositionState();
      }],
      ['seekbackward', (details) => {
        audio.currentTime = Math.max(0, audio.currentTime - (details.seekOffset || 10));
        pushPositionState();
      }],
      ['seekforward', (details) => {
        const limite = Number(audio.duration) || 0;
        audio.currentTime = Math.min(limite, audio.currentTime + (details.seekOffset || 10));
        pushPositionState();
      }],
      ['stop', () => {
        audio.pause();
        audio.currentTime = 0;
      }],
    ]) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        // action inconnue de ce navigateur, les autres restent en place
      }
    }
  }
}

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: document.getElementById('password').value }),
  });
  // apres la connexion il reste a dire qui on est, c'est boot qui en decide
  if (res.ok) {
    document.getElementById('login-screen').hidden = true;
    boot();
  } else {
    document.getElementById('login-error').textContent = 'Mot de passe incorrect';
  }
});

async function boot() {
  let session;
  try {
    session = await (await fetch('/api/session')).json();
  } catch {
    document.getElementById('login-screen').hidden = false;
    return;
  }

  passwordRequired = !!session.required;
  users = session.users || [];
  currentUserId = session.userId || '';

  if (session.required && !session.ok) {
    document.getElementById('login-screen').hidden = false;
    return;
  }
  if (!currentUserId) {
    showUserScreen();
    return;
  }
  startApp();
}

boot();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

/* ---------- paramètres ---------- */

document.getElementById('open-settings').addEventListener('click', async () => {
  document.querySelector('input[name="default-format"][value="' + defaultFormat + '"]').checked = true;
  document.getElementById('normalize').checked = normalizeOn;
  settingsDialog.showModal();

  const res = await api('/health');
  const health = await res.json();
  document.getElementById('settings-health').textContent = [
    health.ytdlp ? 'yt-dlp ' + health.ytdlp : 'yt-dlp manquant',
    health.ffmpeg ? 'ffmpeg présent' : 'ffmpeg manquant',
  ].join(', ') + '. Fichiers audio dans ' + health.audioDir;
  renderYtdlpUpdate(health);
  const orphans = await (await api('/orphans', { quiet: true })).json().catch(() => ({ count: 0 }));
  const zone = document.getElementById('settings-orphans');
  zone.innerHTML = '';
  if (orphans.count) {
    const text = document.createElement('span');
    text.textContent = orphans.count + ' fichier(s) audio sans piste en bibliothèque, '
      + Math.round(orphans.bytes / 1048576) + ' Mo.';
    zone.appendChild(text);
    zone.appendChild(makeButton('Supprimer', 'danger', async () => {
      if (!await ask('Supprimer ' + orphans.count + ' fichier(s) orphelin(s) ? Cette action est définitive.')) return;
      const res = await api('/orphans/delete', { method: 'POST' });
      if (!res.ok) return;
      zone.textContent = 'Dossier audio propre.';
    }));
  } else {
    zone.textContent = 'Aucun fichier orphelin.';
  }
  renderMaintenance();

  // une session se ferme maintenant cote serveur, ce que l'ancien cookie ne permettait pas
  const session = document.getElementById('settings-session');
  session.innerHTML = '';

  const moi = users.find(u => u.id === currentUserId);
  if (moi) {
    const nom = document.createElement('span');
    nom.id = 'settings-user';
    nom.textContent = 'Connecté comme ' + moi.name;
    session.appendChild(nom);
    session.appendChild(makeButton('Changer d\'utilisateur', '', async () => {
      const res = await api('/session/user', { method: 'POST', body: JSON.stringify({ userId: '' }) });
      if (res.ok) location.reload();
    }));
  }
  if (passwordRequired) {
    session.appendChild(makeButton('Se déconnecter', '', async () => {
      await api('/logout', { method: 'POST' });
      location.reload();
    }));
  }

  document.getElementById('settings-import').textContent = health.spotify
    ? 'Spotify configuré. Deezer ne demande aucune clé.'
    : 'Deezer fonctionne sans clé. Pour Spotify, crée une application sur developer.spotify.com, puis renseigne SPOTIFY_CLIENT_ID et SPOTIFY_CLIENT_SECRET dans le .env et relance le serveur.';
});

document.getElementById('normalize').addEventListener('change', (e) => {
  normalizeOn = e.target.checked;
  localStorage.setItem('ziq-normalize', normalizeOn ? '1' : '0');
  applyVolume();
});

for (const radio of document.querySelectorAll('input[name="default-format"]')) {
  radio.addEventListener('change', (e) => {
    defaultFormat = e.target.value;
    localStorage.setItem('ziq-format', defaultFormat);
  });
}

document.getElementById('settings-back').addEventListener('click', () => settingsDialog.close());

// shown only when GitHub says a newer yt-dlp exists: an out of date yt-dlp is the usual reason
// why every download starts failing at once.
function renderYtdlpUpdate(health) {
  const zone = document.getElementById('settings-ytdlp');
  zone.innerHTML = '';
  if (!health.ytdlp || !health.latest || health.latest === health.ytdlp) return;
  const text = document.createElement('span');
  text.textContent = 'yt-dlp ' + health.latest + ' est disponible. ';
  zone.appendChild(text);
  const button = makeButton('Mettre à jour yt-dlp', '', async () => {
    button.disabled = true;
    button.textContent = 'Mise à jour…';
    const res = await api('/ytdlp/update', { method: 'POST' });
    if (res.ok) {
      notify((await res.json()).message || 'yt-dlp est à jour.');
      zone.innerHTML = '';
    } else {
      button.disabled = false;
      button.textContent = 'Mettre à jour yt-dlp';
    }
  });
  zone.appendChild(button);
}

function megabytes(bytes) {
  return bytes >= 1073741824 ? (bytes / 1073741824).toFixed(1).replace('.', ',') + ' Go' : Math.round(bytes / 1048576) + ' Mo';
}

async function renderMaintenance() {
  const zone = document.getElementById('settings-maintenance');
  zone.innerHTML = '';
  const res = await api('/maintenance', { quiet: true });
  if (!res.ok) return;
  const info = await res.json();

  const size = document.createElement('p');
  size.className = 'muted';
  size.textContent = info.tracks + ' piste(s), ' + megabytes(info.bytes)
    + (info.wavBytes ? ', dont ' + megabytes(info.wavBytes) + ' en WAV' : '') + '.';
  zone.appendChild(size);

  if (info.missing.length) {
    const line = document.createElement('p');
    line.className = 'muted';
    line.textContent = info.missing.length + ' piste(s) dont le fichier a disparu : '
      + info.missing.slice(0, 3).map(t => t.title).join(', ') + (info.missing.length > 3 ? '…' : '') + ' ';
    line.appendChild(makeButton('Retirer ces fiches', 'danger', async () => {
      if (!await ask('Retirer ' + info.missing.length + ' fiche(s) sans fichier de la bibliothèque ?')) return;
      await deleteTracks(info.missing.map(t => t.id));
      renderMaintenance();
    }));
    zone.appendChild(line);
  }

  const tidy = document.createElement('p');
  tidy.className = 'muted';
  tidy.appendChild(makeButton('Nettoyer les titres existants', '', async () => {
    const preview = await (await api('/tracks/tidy', { method: 'POST', body: JSON.stringify({ dryRun: true }) })).json();
    if (!preview.changed) return notify('Tous les titres sont déjà propres.');
    const example = preview.sample[0];
    if (!await ask(preview.changed + ' titre(s) seront modifiés, par exemple : ' + example.artist + ' / ' + example.title
      + '. Les mentions comme (Official Video) partent, et Artiste - Titre est coupé en deux. Continuer ?')) return;
    const done = await (await api('/tracks/tidy', { method: 'POST', body: '{}' })).json();
    notify(done.changed + ' titre(s) nettoyé(s).');
    await reloadLibrary();
  }));
  zone.appendChild(tidy);
}

/* ---------- qui es-tu ---------- */

// le choix est enregistre dans la session cote serveur, pas dans le navigateur : le filtrage des
// donnees ne doit pas dependre d'une valeur que la page pourrait changer elle meme.
function showUserScreen() {
  document.getElementById('app').hidden = true;
  document.getElementById('login-screen').hidden = true;

  const options = document.getElementById('user-options');
  options.innerHTML = '';
  for (const user of users) {
    options.appendChild(makeButton(user.name, 'user-option', () => chooseUser(user.id)));
  }
  document.getElementById('user-screen').hidden = false;
}

async function chooseUser(userId) {
  const res = await api('/session/user', { method: 'POST', body: JSON.stringify({ userId }) });
  if (!res.ok) return;
  currentUserId = userId;
  document.getElementById('user-screen').hidden = true;
  startApp();
}

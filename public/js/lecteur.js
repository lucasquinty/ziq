/* ---------- lecteur ---------- */

function updateNow(track) {
  const cover = document.getElementById('now-cover');
  document.getElementById('now-title').textContent = track ? track.title : 'Rien en lecture';
  document.getElementById('now-artist').textContent = track
    ? [track.artist, trackCollections(track).join(', ')].filter(Boolean).join(' · ')
    : '';
  cover.style.backgroundImage = track && track.thumbnail ? 'url("/api/thumb/' + track.videoId + '?s=320")' : '';
  player.classList.toggle('idle', !track);
  document.title = track ? track.title + " - 'ziq" : "'ziq";

  // lets the phone lockscreen and the headset buttons drive the player.
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = track
      ? new MediaMetadata({
          title: track.title,
          artist: track.artist || 'inconnu',
          album: trackCollections(track)[0] || "'ziq",
          artwork: track.thumbnail
            ? [{ src: '/api/thumb/' + track.videoId + '?s=320', sizes: '320x180', type: 'image/jpeg' }]
            : [],
        })
      : null;
  }
}

// on ne reprend que le contenu long : relancer une chanson en son milieu agace, relancer un podcast
// depuis zero est bien pire.
function isLong(track) {
  return !!track && (track.kind === 'podcast' || Number(track.duration || 0) >= 600);
}

function shouldResume(track) {
  const at = Number(track.resumeAt || 0);
  const duration = Number(track.duration || 0);
  return isLong(track) && at > 15 && (!duration || at < duration - 15);
}

async function saveProgress(id, seconds) {
  const track = trackById(id);
  if (!track) return;
  const duration = Number(track.duration || 0);
  // seul le contenu long est suivi, sinon c'est une requete toutes les cinq secondes pour rien
  if (track.kind !== 'podcast' && duration < 600) return;

  track.resumeAt = seconds;
  await api('/tracks/' + id + '/progress', {
    method: 'POST',
    quiet: true,
    body: JSON.stringify({ seconds }),
  }).catch(() => {});
}

// sans setPositionState, la barre de progression de l'ecran verrouille reste figee a zero et le
// deplacement par cette barre n'arrive jamais jusqu'a l'element audio.
function pushPositionState() {
  if (!('mediaSession' in navigator) || !('setPositionState' in navigator.mediaSession)) return;
  const duration = Number(audio.duration);
  if (!duration || !isFinite(duration)) return;
  try {
    navigator.mediaSession.setPositionState({
      duration,
      playbackRate: audio.playbackRate || 1,
      position: Math.min(Math.max(0, audio.currentTime), duration),
    });
  } catch {
    // position hors bornes pendant un changement de piste : sans consequence
  }
}

function playTrack(id) {
  const track = trackById(id);
  if (!track) return;
  currentId = id;
  applyVolume();
  resumeTarget = shouldResume(track) ? Number(track.resumeAt) : 0;
  audio.src = '/api/stream/' + id;
  audio.play().catch(() => {});
  updateNow(track);
  highlight();
}

// La file est un ordre fige au lancement, parcouru par un index. Changer de section ne change donc
// pas ce qui suit, et Lire ensuite peut s'inserer juste apres la piste en cours.
function saveQueue() {
  localStorage.setItem('ziq-queue', JSON.stringify({ ids: playQueue, index: queueIndex }));
}

// Fisher-Yates : un ordre melange une fois puis parcouru. Tirer au hasard a chaque piste rejouait
// certains titres trois fois avant d'en avoir joue d'autres une seule, et Precedent n'y revenait pas.
function shuffled(ids) {
  const copy = [...ids];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function startQueue(id) {
  const ids = visible.map(t => t.id);
  playQueue = shuffleOn ? [id, ...shuffled(ids.filter(other => other !== id))] : ids;
  queueIndex = Math.max(0, playQueue.indexOf(id));
  saveQueue();
  playTrack(id);
  renderQueue();
}

function playNext(ids) {
  const fresh = ids.filter(id => trackById(id));
  if (!fresh.length) return;

  if (!playQueue.length) {
    playQueue = fresh;
    queueIndex = 0;
    saveQueue();
    playTrack(playQueue[0]);
  } else {
    playQueue.splice(queueIndex + 1, 0, ...fresh);
    saveQueue();
  }
  selected.clear();
  syncSelection();
  renderQueue();
}

function appendQueue(ids) {
  const fresh = ids.filter(id => trackById(id));
  if (!fresh.length) return;

  const demarrage = !playQueue.length;
  playQueue = playQueue.concat(fresh);
  if (demarrage) {
    queueIndex = 0;
    saveQueue();
    playTrack(playQueue[0]);
  } else {
    saveQueue();
  }
  selected.clear();
  syncSelection();
  renderQueue();
}

function renderQueue() {
  const list = document.getElementById('queue-list');
  const info = document.getElementById('queue-info');
  list.innerHTML = '';

  if (!playQueue.length) {
    info.textContent = 'La file est vide. Lance une piste, ou utilise Lire ensuite depuis une sélection.';
    return;
  }
  const restantes = Math.max(0, playQueue.length - queueIndex - 1);
  info.textContent = playQueue.length + ' pistes, ' + restantes + ' après celle en cours';

  playQueue.forEach((id, index) => {
    const track = trackById(id);
    if (!track) return;

    const li = document.createElement('li');
    if (index === queueIndex) li.className = 'now';
    else if (index < queueIndex) li.className = 'queue-done';

    const pick = makeButton('', 'queue-pick', () => {
      queueIndex = index;
      saveQueue();
      playTrack(id);
      renderQueue();
    });
    pick.textContent = (index === queueIndex ? '\u25B6 ' : '') + track.title
      + (track.artist ? ' . ' + track.artist : '');

    const drop = makeButton('\u2715', 'queue-drop', () => {
      playQueue.splice(index, 1);
      if (index < queueIndex) queueIndex--;
      else if (index === queueIndex) queueIndex = Math.min(queueIndex, playQueue.length - 1);
      saveQueue();
      renderQueue();
    });
    drop.title = 'Retirer de la file';

    li.appendChild(pick);
    li.appendChild(drop);
    list.appendChild(li);
  });
}

document.getElementById('open-queue').addEventListener('click', () => {
  renderQueue();
  queueDialog.showModal();
});
document.getElementById('queue-back').addEventListener('click', () => queueDialog.close());
document.getElementById('queue-clear').addEventListener('click', () => {
  playQueue = [];
  queueIndex = -1;
  saveQueue();
  renderQueue();
});

function next(auto) {
  if (!playQueue.length) {
    if (visible.length) startQueue(visible[0].id);
    return;
  }
  if (queueIndex + 1 < playQueue.length) {
    queueIndex++;
    saveQueue();
    playTrack(playQueue[queueIndex]);
    renderQueue();
    return;
  }
  // fin de file : on reprend au debut si la repetition le demande, ou si c'est un clic volontaire
  if (repeatMode === 'all' || !auto) {
    queueIndex = 0;
    saveQueue();
    playTrack(playQueue[0]);
    renderQueue();
    return;
  }
  audio.pause();
  updatePlayButton();
}

function prev() {
  if (audio.currentTime > 4) { audio.currentTime = 0; return; }
  if (!playQueue.length) return;
  queueIndex = queueIndex > 0 ? queueIndex - 1 : playQueue.length - 1;
  saveQueue();
  playTrack(playQueue[queueIndex]);
  renderQueue();
}

function updatePlayButton() {
  const playing = !audio.paused && !!audio.src;
  // drawn, not typed: iOS turns the play and pause characters into colour emoji.
  document.getElementById('play').innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
  document.getElementById('play').title = playing ? 'Pause' : 'Lecture';
}

document.getElementById('play').addEventListener('click', () => {
  if (!audio.src) {
    if (playQueue.length && trackById(playQueue[Math.max(0, queueIndex)])) {
      playTrack(playQueue[Math.max(0, queueIndex)]);
    } else if (visible.length) {
      startQueue(visible[0].id);
    }
    return;
  }
  if (audio.paused) audio.play().catch(() => {}); else audio.pause();
});
document.getElementById('next').addEventListener('click', () => next(false));
document.getElementById('prev').addEventListener('click', prev);

document.getElementById('shuffle').addEventListener('click', (e) => {
  shuffleOn = !shuffleOn;
  localStorage.setItem('ziq-shuffle', shuffleOn ? '1' : '0');
  e.currentTarget.classList.toggle('on', shuffleOn);
  if (!playQueue.length) return;

  // la piste en cours reste en place, c'est la suite qui est remelangee ou remise en ordre
  const current = playQueue[queueIndex];
  const ordered = visible.map(t => t.id);
  playQueue = shuffleOn
    ? [current, ...shuffled(playQueue.filter(id => id !== current))]
    : (ordered.includes(current) ? ordered : playQueue);
  queueIndex = Math.max(0, playQueue.indexOf(current));
  saveQueue();
  renderQueue();
});

document.getElementById('repeat').addEventListener('click', (e) => {
  repeatMode = repeatMode === 'off' ? 'all' : repeatMode === 'all' ? 'one' : 'off';
  localStorage.setItem('ziq-repeat', repeatMode);
  e.currentTarget.classList.toggle('on', repeatMode !== 'off');
  e.currentTarget.textContent = repeatMode === 'one' ? 'Boucle 1' : 'Boucle';
  e.currentTarget.title = repeatMode === 'off' ? 'Répétition' : repeatMode === 'all' ? 'Répéter la liste' : 'Répéter la piste';
});

audio.addEventListener('play', () => {
  updatePlayButton();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
  pushPositionState();
});
audio.addEventListener('pause', () => {
  updatePlayButton();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
  pushPositionState();
  if (currentId && audio.currentTime > 10) saveProgress(currentId, Math.floor(audio.currentTime));
});
audio.addEventListener('ended', () => {
  // arrive au bout, il n'y a plus rien a reprendre
  if (currentId) saveProgress(currentId, 0);
  if (repeatMode === 'one') { audio.currentTime = 0; audio.play().catch(() => {}); return; }
  next(true);
});
audio.addEventListener('timeupdate', () => {
  if (seeking) return;
  document.getElementById('cur-time').textContent = formatTime(audio.currentTime);
  if (audio.duration) seek.value = Math.round((audio.currentTime / audio.duration) * 1000);

  const now = Date.now();
  if (now - lastPositionPush > 1000) {
    lastPositionPush = now;
    pushPositionState();
  }
  // only where it will be used: a song is never resumed, so saving its position was a request every
  // 5 s for nothing, battery and data included.
  if (currentId && audio.currentTime > 10 && now - lastProgressSave > 5000 && isLong(trackById(currentId))) {
    lastProgressSave = now;
    saveProgress(currentId, Math.floor(audio.currentTime));
  }
});
audio.addEventListener('loadedmetadata', () => {
  document.getElementById('dur-time').textContent = formatTime(audio.duration);
  if (resumeTarget && resumeTarget < audio.duration - 5) audio.currentTime = resumeTarget;
  resumeTarget = 0;
  pushPositionState();
});
audio.addEventListener('error', () => {
  if (audio.src) notify('Lecture impossible, le fichier a peut-être été déplacé.', true);
});

seek.addEventListener('pointerdown', () => { seeking = true; });
seek.addEventListener('change', () => {
  if (audio.duration) audio.currentTime = (Number(seek.value) / 1000) * audio.duration;
  seeking = false;
});
seek.addEventListener('input', () => {
  if (audio.duration) document.getElementById('cur-time').textContent = formatTime((Number(seek.value) / 1000) * audio.duration);
});

volume.addEventListener('input', () => {
  userVolume = Number(volume.value) / 100;
  localStorage.setItem('ziq-volume', String(userVolume));
  applyVolume();
  document.getElementById('volume-icon').textContent = userVolume === 0 ? 'Muet' : 'Vol';
});

document.addEventListener('keydown', (e) => {
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
  // a focused button already reacts to Space natively: pressing play on top of it made two actions.
  if (e.code === 'Space' && e.target.closest && e.target.closest('button')) return;
  if (downloadDialog.open || playlistDialog.open || settingsDialog.open || listDialog.open) return;
  if (queueDialog.open || askDialog.open || editDialog.open) return;
  if (e.code === 'Space') { e.preventDefault(); document.getElementById('play').click(); }
  if (e.code === 'Escape' && selected.size) { selected.clear(); syncSelection(); }
  if (e.code === 'ArrowRight' && e.ctrlKey) next(false);
  if (e.code === 'ArrowLeft' && e.ctrlKey) prev();
});

// anti-rebond : chaque frappe reconstruit la liste entiere, ce qui se sent passe quelques centaines
// de pistes. 150 ms suffisent a ne plus le sentir sans donner l'impression d'un retard.
const sortSelect = document.getElementById('sort');
sortSelect.value = sortBy;
sortSelect.addEventListener('change', () => {
  sortBy = sortSelect.value;
  localStorage.setItem('ziq-sort', sortBy);
  renderTracks();
});

search.addEventListener('input', () => {
  lastCheckedId = '';
  clearTimeout(searchTimer);
  searchTimer = setTimeout(renderTracks, 150);
});

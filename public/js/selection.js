/* ---------- sélection ---------- */

function syncSelection() {
  for (const li of tracksList.children) {
    const on = selected.has(li.dataset.id);
    li.classList.toggle('selected', on);
    const box = li.querySelector('.track-check');
    if (box) box.checked = on;
  }
  renderSelectionBar();
}

// shift extends the previous click into a range, like any file list. The anchor is kept as an id and not
// as a row number: a download finishing between two clicks reorders the list and would shift the range.
function toggleSelection(index, shift) {
  const track = visible[index];
  if (!track) return;
  const turningOn = !selected.has(track.id);
  const anchor = visible.findIndex(t => t.id === lastCheckedId);

  if (shift && anchor >= 0) {
    const from = Math.min(index, anchor);
    const to = Math.max(index, anchor);
    for (let i = from; i <= to; i++) {
      if (turningOn) selected.add(visible[i].id);
      else selected.delete(visible[i].id);
    }
  } else if (turningOn) {
    selected.add(track.id);
  } else {
    selected.delete(track.id);
  }

  lastCheckedId = track.id;
  syncSelection();
}

document.getElementById('toggle-select').addEventListener('click', (e) => {
  selectMode = !selectMode;
  if (!selectMode) selected.clear();
  lastCheckedId = '';
  e.currentTarget.textContent = selectMode ? 'Terminer' : 'Sélectionner';
  e.currentTarget.classList.toggle('on', selectMode);
  renderTracks();
});

function renderSelectionBar() {
  selectionBar.innerHTML = '';
  selectionBar.hidden = selected.size === 0;
  if (!selected.size) return;

  const count = document.createElement('span');
  count.className = 'selection-count';
  count.textContent = selected.size + (selected.size > 1 ? ' pistes sélectionnées' : ' piste sélectionnée');
  selectionBar.appendChild(count);

  const actions = document.createElement('div');
  actions.className = 'selection-actions';

  if (selected.size < visible.length) {
    actions.appendChild(makeButton('Tout sélectionner', '', () => {
      for (const track of visible) selected.add(track.id);
      syncSelection();
    }));
  }

  if (view.type === 'liked') {
    actions.appendChild(makeButton('Retirer des coups de cœur', '', () => setLiked([...selected], false)));
  } else {
    actions.appendChild(makeButton('Coup de cœur', '', () => setLiked([...selected], true)));
  }

  actions.appendChild(makeButton('Ajouter à une playlist', '', openPlaylistDialog));
  actions.appendChild(makeButton('Lire ensuite', '', () => playNext([...selected])));
  actions.appendChild(makeButton('Ajouter à la file', '', () => appendQueue([...selected])));
  if ([...selected].every(id => offlineIds.has(id))) {
    actions.appendChild(makeButton('Retirer du hors ligne', '', async () => {
      const ids = [...selected];
      await dropOffline(ids);
      selected.clear();
      syncSelection();
      renderTracks();
      notify(ids.length > 1 ? ids.length + ' pistes retirées du hors ligne.' : 'Piste retirée du hors ligne.');
    }));
  } else {
    actions.appendChild(makeButton('Garder hors ligne', '', () => keepOffline([...selected])));
  }

  if (view.type === 'podcasts') {
    actions.appendChild(makeButton('Remettre en titres', '', () => setKind([...selected], 'music')));
  } else {
    actions.appendChild(makeButton('Marquer comme podcast', '', () => setKind([...selected], 'podcast')));
  }

  if (view.type === 'playlist') {
    actions.appendChild(makeButton('Retirer de la playlist', '', async () => {
      const ids = [...selected];
      const res = await api('/playlists/' + view.value + '/tracks/remove', { method: 'POST', body: JSON.stringify({ ids }) });
      if (!res.ok) return;
      selected.clear();
      await reloadLibrary();
    }));
  }

  actions.appendChild(makeButton('Supprimer', 'danger', async () => {
    const ids = [...selected];
    const what = ids.length > 1 ? 'ces ' + ids.length + ' pistes' : 'cette piste';
    if (!await ask('Supprimer ' + what + ' ? Les fichiers audio seront effacés.')) return;
    await deleteTracks(ids);
  }));

  actions.appendChild(makeButton('Annuler', '', () => {
    selected.clear();
    syncSelection();
  }));

  selectionBar.appendChild(actions);
}

const AUDIO_CACHE = 'ziq-audio-v1';
const offlineIds = new Set();

// cache.add issues a plain GET with no Range header, so the server answers with the whole file,
// which is what the service worker needs to be able to serve it offline.
async function keepOffline(ids) {
  if (!('caches' in window)) {
    notify('Ce navigateur ne sait pas garder de fichiers hors ligne.', true);
    return;
  }
  // persist asks the browser not to evict the cache under storage pressure. Refusal is fine, just weaker.
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  const cache = await caches.open(AUDIO_CACHE);
  let done = 0;
  let full = false;
  let failed = 0;
  for (const id of ids) {
    if (offlineIds.has(id)) { done++; continue; }
    try {
      await cache.add('/api/stream/' + id);
      offlineIds.add(id);
      done++;
    } catch (err) {
      // the quota is the one failure worth stopping for: every following track would hit it too.
      if (err && err.name === 'QuotaExceededError') { full = true; break; }
      failed++;
    }
  }
  selected.clear();
  syncSelection();
  renderTracks();
  if (full) {
    notify('Plus de place pour le hors ligne : ' + done + ' piste(s) gardée(s). Retire en d\'autres pour faire de la place.', true);
  } else if (failed) {
    notify(done + ' piste(s) gardée(s) hors ligne, ' + failed + ' en échec.', true);
  } else {
    notify(done > 1 ? done + ' pistes gardées hors ligne.' : done + ' piste gardée hors ligne.');
  }
}

async function dropOffline(ids) {
  if (!('caches' in window)) return;
  const cache = await caches.open(AUDIO_CACHE);
  for (const id of ids) {
    await cache.delete('/api/stream/' + id).catch(() => {});
    offlineIds.delete(id);
  }
}

// read once at startup from the cache itself, which is the only source of truth for what is kept.
async function loadOfflineIds() {
  if (!('caches' in window)) return;
  try {
    const cache = await caches.open(AUDIO_CACHE);
    const stale = [];
    for (const request of await cache.keys()) {
      const match = /\/api\/stream\/([^/?]+)/.exec(request.url);
      if (!match) continue;
      offlineIds.add(decodeURIComponent(match[1]));
      // kept while the track was still a WAV: ten times the space for the same sound. Replaced in the
      // background by the Source file the server now holds under the same address.
      const hit = await cache.match(request);
      if (hit && /wav/i.test(hit.headers.get('Content-Type') || '')) stale.push(request);
    }
    for (const request of stale) cache.add(request.url).catch(() => {});
  } catch {}
}

async function setLiked(ids, liked) {
  const res = await api('/tracks/liked', { method: 'POST', body: JSON.stringify({ ids, liked }) });
  if (!res.ok) return;
  await reloadLibrary();
}

async function setKind(ids, kind) {
  const res = await api('/tracks/kind', { method: 'POST', body: JSON.stringify({ ids, kind }) });
  if (!res.ok) return;
  selected.clear();
  await reloadLibrary();
}

async function deleteTracks(ids) {
  const res = await api('/tracks/delete', { method: 'POST', body: JSON.stringify({ ids }) });
  if (!res.ok) return;
  if (ids.includes(currentId)) {
    audio.pause();
    audio.removeAttribute('src');
    currentId = '';
    updateNow(null);
  }
  for (const id of ids) selected.delete(id);
  // a deleted track must not keep occupying the offline quota.
  await dropOffline(ids.filter(id => offlineIds.has(id)));
  await reloadLibrary();
}

async function reloadLibrary() {
  await refreshLibrary();
  // une piste supprimee doit quitter la file sans decaler ce qui joue
  const encours = playQueue[queueIndex];
  playQueue = playQueue.filter(id => trackById(id));
  queueIndex = Math.max(0, playQueue.indexOf(encours));
  saveQueue();
  renderNav();
  renderTracks();
}

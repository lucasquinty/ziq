/* ---------- playlists ---------- */

function openPlaylistDialog() {
  document.getElementById('playlist-count').textContent = selected.size > 1
    ? selected.size + ' pistes à ajouter'
    : '1 piste à ajouter';
  document.getElementById('playlist-error').textContent = '';
  renderPlaylistChoices();
  playlistDialog.showModal();
}

function renderPlaylistChoices() {
  const list = document.getElementById('playlist-choices');
  list.innerHTML = '';
  if (!playlists.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'Aucune playlist pour le moment.';
    list.appendChild(li);
    return;
  }

  for (const playlist of playlists) {
    const li = document.createElement('li');
    const pick = makeButton('', 'playlist-choice', () => addSelectionTo(playlist.id));
    const name = document.createElement('span');
    name.textContent = playlist.name;
    const size = document.createElement('span');
    size.className = 'playlist-size';
    size.textContent = playlist.trackIds.length + ' pistes';
    pick.appendChild(name);
    pick.appendChild(size);

    const del = makeButton('✕', 'playlist-del', async () => {
      if (!await ask('Supprimer la playlist "' + playlist.name + '" ? Les pistes restent dans la bibliothèque.')) return;
      await api('/playlists/' + playlist.id, { method: 'DELETE' });
      await refreshLibrary();
      renderNav();
      renderTracks();
      renderPlaylistChoices();
    });
    del.title = 'Supprimer la playlist';

    li.appendChild(pick);
    li.appendChild(del);
    list.appendChild(li);
  }
}

async function addSelectionTo(playlistId) {
  const ids = [...selected];
  if (!ids.length) return;
  const res = await api('/playlists/' + playlistId + '/tracks', { method: 'POST', body: JSON.stringify({ ids }) });
  if (!res.ok) return;
  playlistDialog.close();
  selected.clear();
  await reloadLibrary();
}

document.getElementById('playlist-back').addEventListener('click', () => playlistDialog.close());

document.getElementById('playlist-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = document.getElementById('playlist-error');
  error.textContent = '';
  const field = document.getElementById('playlist-name');

  const res = await api('/playlists', { method: 'POST', quiet: true, body: JSON.stringify({ name: field.value.trim() }) });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    error.textContent = body.error || 'Création refusée.';
    return;
  }
  const created = await res.json();
  field.value = '';
  await addSelectionTo(created.id);
});

/* ---------- modifier une piste ---------- */

const editDialog = document.getElementById('edit-dialog');
let editTarget = null;

function openEditDialog(track) {
  editTarget = track;
  document.getElementById('edit-title').value = track.title;
  document.getElementById('edit-artist').value = track.artist || '';
  document.getElementById('edit-error').textContent = '';
  // the two stored columns nothing showed so far: where it came from and what it weighs.
  document.getElementById('edit-source').textContent = [
    track.filesize ? Math.round(Number(track.filesize) / 104857.6) / 10 + ' Mo' : '',
    track.format,
    track.sourceUrl || '',
  ].filter(Boolean).join(' · ');
  editDialog.showModal();
}

document.getElementById('edit-back').addEventListener('click', () => editDialog.close());

document.getElementById('edit-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!editTarget) return;
  const res = await api('/tracks/' + editTarget.id + '/meta', {
    method: 'POST', quiet: true,
    body: JSON.stringify({ title: document.getElementById('edit-title').value, artist: document.getElementById('edit-artist').value }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    document.getElementById('edit-error').textContent = body.error || 'Modification refusée.';
    return;
  }
  editDialog.close();
  await reloadLibrary();
  if (editTarget.id === currentId) updateNow(trackById(currentId));
});

/* ---------- renommer ou supprimer une liste ---------- */

function openListDialog(target) {
  listTarget = target;
  document.getElementById('list-title').textContent = target.kind === 'playlist' ? 'Playlist' : 'Collection';
  document.getElementById('list-name').value = target.name;
  document.getElementById('list-error').textContent = '';
  listDialog.showModal();
  document.getElementById('list-name').focus();
}

document.getElementById('list-back').addEventListener('click', () => listDialog.close());

document.getElementById('list-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = document.getElementById('list-error');
  error.textContent = '';
  const name = document.getElementById('list-name').value.trim();
  if (!name || !listTarget) {
    error.textContent = 'Donne un nom.';
    return;
  }
  if (name === listTarget.name) {
    listDialog.close();
    return;
  }

  const res = listTarget.kind === 'playlist'
    ? await api('/playlists/' + listTarget.id + '/rename', { method: 'POST', quiet: true, body: JSON.stringify({ name }) })
    : await api('/collections/rename', { method: 'POST', quiet: true, body: JSON.stringify({ name: listTarget.name, newName: name }) });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    error.textContent = body.error || 'Renommage refusé.';
    return;
  }

  // une collection est designee par son nom : la vue ouverte doit suivre le changement
  if (listTarget.kind === 'collection' && view.type === 'collection' && view.value === listTarget.name) {
    view = { type: 'collection', value: name };
    localStorage.setItem('ziq-view', JSON.stringify(view));
  }
  listDialog.close();
  await reloadLibrary();
});

document.getElementById('list-delete').addEventListener('click', async () => {
  if (!listTarget) return;
  const quoi = listTarget.kind === 'playlist' ? 'la playlist' : 'la collection';
  if (!await ask('Supprimer ' + quoi + ' "' + listTarget.name + '" ? Les pistes restent dans la bibliothèque.')) return;

  const res = listTarget.kind === 'playlist'
    ? await api('/playlists/' + listTarget.id, { method: 'DELETE' })
    : await api('/collections/delete', { method: 'POST', body: JSON.stringify({ name: listTarget.name }) });
  if (!res.ok) return;

  listDialog.close();
  await reloadLibrary();
});

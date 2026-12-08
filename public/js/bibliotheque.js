/* ---------- bibliothèque ---------- */

async function refreshLibrary() {
  const [tracksRes, playlistsRes] = await Promise.all([api('/tracks'), api('/playlists')]);
  tracks = await tracksRes.json();
  playlists = await playlistsRes.json();
}

function setView(type, value) {
  view = { type, value: value || '' };
  localStorage.setItem('ziq-view', JSON.stringify(view));
  selected.clear();
  lastCheckedId = '';
  renderNav();
  renderTracks();
}

function navItem(type, value, label, count, menu) {
  const row = document.createElement('div');
  row.className = 'nav-row';

  const item = document.createElement('button');
  item.type = 'button';
  item.className = 'nav-item' + (view.type === type && view.value === (value || '') ? ' active' : '');

  const text = document.createElement('span');
  text.className = 'nav-label';
  text.textContent = label;
  item.appendChild(text);

  // les trois points prennent la place du compteur sur les listes : rien dans cette interface ne doit
  // dependre du survol, qui n'existe pas au doigt.
  if (!menu) {
    const badge = document.createElement('span');
    badge.className = 'nav-count';
    badge.textContent = count;
    item.appendChild(badge);
  }

  item.addEventListener('click', () => setView(type, value));
  row.appendChild(item);

  // renommer et supprimer ne concernent que les listes, pas les trois sections fixes
  if (menu) {
    const dots = document.createElement('button');
    dots.type = 'button';
    dots.className = 'nav-menu';
    dots.textContent = '\u22EF';
    dots.title = 'Renommer ou supprimer';
    dots.addEventListener('click', (e) => {
      e.stopPropagation();
      openListDialog(menu);
    });
    row.appendChild(dots);
  }

  libraryNav.appendChild(row);
}

function navTitle(label) {
  const title = document.createElement('span');
  title.className = 'nav-title';
  title.textContent = label;
  libraryNav.appendChild(title);
}

// three fixed sections, then the lists: the ones composed here, then the ones a download brought in.
function renderNav() {
  const podcasts = tracks.filter(t => t.kind === 'podcast').length;
  const collections = [...new Set(tracks.flatMap(trackCollections))].sort();
  libraryNav.innerHTML = '';

  navItem('music', '', 'Titres', tracks.length - podcasts);
  navItem('liked', '', 'Coups de cœur', tracks.filter(t => t.liked).length);
  navItem('podcasts', '', 'Podcasts', podcasts);

  // un seul groupe : une collection qui porte le nom d'une playlist existante apparaitrait deux fois,
  // elle laisse donc la place a la playlist, et reparait si celle ci est supprimee.
  const noms = new Set(playlists.map(p => p.name));
  const orphelines = collections.filter(name => !noms.has(name));

  if (playlists.length || orphelines.length) {
    navTitle('Playlists');
    for (const playlist of playlists) {
      navItem('playlist', playlist.id, playlist.name, playlist.trackIds.length,
        { kind: 'playlist', id: playlist.id, name: playlist.name });
    }
    for (const name of orphelines) {
      navItem('collection', name, name, tracks.filter(t => trackCollections(t).includes(name)).length,
        { kind: 'collection', id: '', name });
    }
  }

  // a list that no longer exists would leave an empty screen with nothing selected.
  const stillThere = view.type === 'playlist'
    ? playlists.some(p => p.id === view.value)
    : (view.type === 'collection' ? orphelines.includes(view.value) : true);
  if (!stillThere) setView('music', '');
}

function trackCollections(track) {
  return track.collections || [];
}

// NFD sépare la lettre de son accent, et on jette les accents : françoise et francoise deviennent
// la même chaîne, dans la recherche comme dans la bibliothèque.
function normalizeText(text) {
  return String(text || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

// vrai si a et b sont a une correction pres : une lettre changee, ajoutee ou oubliee.
// Suffit pour une faute de frappe, sans le cout d'un vrai index approximatif.
function withinOneEdit(a, b) {
  if (a === b) return true;
  const gap = a.length - b.length;
  if (gap > 1 || gap < -1) return false;

  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    edits++;
    if (edits > 1) return false;
    if (a.length > b.length) i++;
    else if (a.length < b.length) j++;
    else { i++; j++; }
  }
  return true;
}

// la sous chaine exacte d'abord, puis mot a mot avec une faute toleree au dela de quatre lettres :
// une recherche courte doit rester precise, sinon tout correspond a tout.
function looseMatch(haystack, needle) {
  const hay = normalizeText(haystack);
  const query = normalizeText(needle).trim();
  if (!query) return true;
  if (hay.includes(query)) return true;

  const words = hay.split(/[^a-z0-9]+/).filter(Boolean);
  return query.split(/\s+/).every((term) => {
    if (hay.includes(term)) return true;
    if (term.length < 4) return false;
    return words.some(word => withinOneEdit(word, term));
  });
}

function matchesSearch(track, needle) {
  if (!needle) return true;
  return looseMatch(track.title + ' ' + track.artist + ' ' + trackCollections(track).join(' '), needle);
}

// the list on screen is also the play queue: filtering the library filters what comes next.
// pure. A copy, never the library itself: the manual order stays what it was underneath. Artist
// then title, so an artist's tracks stay together, and accents or case never split a name in two.
function sortedTracks(list, by) {
  const text = (value) => String(value || '');
  const compare = (a, b) => text(a).localeCompare(text(b), 'fr', { sensitivity: 'base', numeric: true });
  const rules = {
    title: (a, b) => compare(a.title, b.title),
    artist: (a, b) => compare(a.artist, b.artist) || compare(a.title, b.title),
    duration: (a, b) => (Number(a.duration) || 0) - (Number(b.duration) || 0),
    added: (a, b) => text(b.addedAt).localeCompare(text(a.addedAt)),
  };
  return rules[by] ? [...list].sort(rules[by]) : list;
}

function renderTracks() {
  const needle = search.value.trim();

  if (view.type === 'playlist') {
    // a playlist keeps the order its tracks were added in, so it is read from the link list, not from the library.
    const playlist = playlists.find(p => p.id === view.value);
    visible = (playlist ? playlist.trackIds : [])
      .map(id => trackById(id))
      .filter(track => track && matchesSearch(track, needle));
  } else {
    visible = tracks.filter((track) => {
      if (view.type === 'music' && track.kind === 'podcast') return false;
      if (view.type === 'podcasts' && track.kind !== 'podcast') return false;
      if (view.type === 'liked' && !track.liked) return false;
      if (view.type === 'collection' && !trackCollections(track).includes(view.value)) return false;
      return matchesSearch(track, needle);
    });
  }

  if (sortBy !== 'manual') visible = sortedTracks(visible, sortBy);

  // a selection only means something on what is on screen: searching or switching playlist drops the rest.
  for (const id of [...selected]) {
    if (!visible.some(t => t.id === id)) selected.delete(id);
  }

  tracksList.innerHTML = '';
  visible.forEach((track, index) => {
    const li = document.createElement('li');
    li.className = 'track' + (track.id === currentId ? ' playing' : '') + (selected.has(track.id) ? ' selected' : '');
    li.dataset.id = track.id;

    if (selectMode) {
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.className = 'track-check';
      check.checked = selected.has(track.id);
      check.title = 'Sélectionner';
      check.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleSelection(index, e.shiftKey);
      });
      li.appendChild(check);
    } else {
      const grip = document.createElement('button');
      grip.type = 'button';
      grip.className = 'track-grip';
      grip.title = 'Maintenir et déplacer pour changer l\'ordre';
      for (let bar = 0; bar < 3; bar++) grip.appendChild(document.createElement('span'));
      // dragging a sorted list would save an order nobody sees once the sort is lifted: the handle keeps
      // its place in the row but does nothing until the manual order is back.
      if (sortBy !== 'manual') {
        grip.className += ' off';
        grip.disabled = true;
        grip.title = "Repasse en ordre manuel pour déplacer";
      }
      // le clic sur la ligne lance la lecture : la poignee ne doit pas le declencher
      grip.addEventListener('click', (e) => e.stopPropagation());
      grip.addEventListener('pointerdown', (e) => startDrag(e, li, index));
      grip.addEventListener('pointermove', moveDrag);
      grip.addEventListener('pointerup', endDrag);
      grip.addEventListener('pointercancel', endDrag);
      li.appendChild(grip);
    }

    if (track.thumbnail) {
      const img = document.createElement('img');
      img.className = 'track-cover';
      img.src = '/api/thumb/' + track.videoId + '?s=320';
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      li.appendChild(img);
    } else {
      const cover = document.createElement('div');
      cover.className = 'track-cover';
      li.appendChild(cover);
    }

    const text = document.createElement('div');
    text.className = 'track-text';
    const title = document.createElement('span');
    title.className = 'track-title';
    title.textContent = track.title;
    const sub = document.createElement('span');
    sub.className = 'track-sub';
    // the format said nothing useful once everything is Source: only "kept offline" earns its place here.
    sub.textContent = [offlineIds.has(track.id) ? '✓ hors ligne' : '', track.artist,
      trackCollections(track).join(', '), formatTime(track.duration)]
      .filter(Boolean).join(' · ');
    text.appendChild(title);
    text.appendChild(sub);
    li.appendChild(text);

    const actions = document.createElement('div');
    actions.className = 'track-actions';
    const like = makeButton(track.liked ? '♥\uFE0E' : '♡\uFE0E', 'like' + (track.liked ? ' on' : ''), async (e) => {
      e.stopPropagation();
      await setLiked([track.id], !track.liked);
    });
    like.title = track.liked ? 'Retirer des coups de cœur' : 'Coup de cœur';
    actions.appendChild(like);
    const more = makeButton('⋯', 'track-more', (e) => {
      e.stopPropagation();
      openRowMenu(more, track);
    });
    more.title = 'Lire ensuite, file, modifier, enregistrer ou supprimer';
    more.setAttribute('aria-haspopup', 'menu');
    actions.appendChild(more);
    li.appendChild(actions);

    li.addEventListener('click', () => startQueue(track.id));
    tracksList.appendChild(li);
  });

  document.getElementById('library-info').textContent = tracks.length
    ? visible.length + ' / ' + tracks.length + ' pistes'
    : '';
  document.getElementById('empty-state').hidden = tracks.length > 0;
  renderSelectionBar();
}

// one menu for every row, moved next to the button that opened it. Tapping anywhere else, scrolling
// or Escape closes it: nothing here waits on a hover.
const rowMenu = document.getElementById('row-menu');

function openRowMenu(anchor, track) {
  rowMenu.innerHTML = '';
  const item = (label, className, action) => {
    const button = makeButton(label, className, () => { closeRowMenu(); action(); });
    button.setAttribute('role', 'menuitem');
    rowMenu.appendChild(button);
  };
  item('Lire ensuite', '', () => { playNext([track.id]); notify('Lue juste après la piste en cours.'); });
  item('Ajouter à la file', '', () => { appendQueue([track.id]); notify('Ajoutée à la fin de la file.'); });
  item('Modifier le titre', '', () => openEditDialog(track));
  item('Enregistrer le fichier', '', () => { window.location.href = '/api/tracks/' + track.id + '/file'; });
  item('Supprimer', 'danger', async () => {
    if (!await ask('Supprimer "' + track.title + '" ? Le fichier audio sera effacé.')) return;
    await deleteTracks([track.id]);
  });
  rowMenu.hidden = false;
  const box = anchor.getBoundingClientRect();
  const width = rowMenu.offsetWidth;
  const height = rowMenu.offsetHeight;
  rowMenu.style.left = Math.max(8, Math.min(box.right - width, window.innerWidth - width - 8)) + 'px';
  // opens upwards when the row sits too low, the player bar would otherwise cover it.
  const below = box.bottom + 4;
  rowMenu.style.top = (below + height > window.innerHeight - 160 ? box.top - height - 4 : below) + 'px';
  rowMenu.querySelector('button').focus();
}

function closeRowMenu() {
  rowMenu.hidden = true;
}

document.addEventListener('click', (e) => {
  if (!rowMenu.hidden && !rowMenu.contains(e.target)) closeRowMenu();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeRowMenu(); });
window.addEventListener('scroll', closeRowMenu, true);

function highlight() {
  for (const li of tracksList.children) {
    li.classList.toggle('playing', li.dataset.id === currentId);
  }
}

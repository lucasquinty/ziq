/* ---------- téléchargements ---------- */

function jobRunning(job) {
  return !JOB_FINISHED.includes(job.status);
}

function jobPercent(job) {
  return Math.min(100, Math.round(job.total ? ((job.done + job.percent / 100) / job.total) * 100 : job.percent));
}

async function cancelJob(id, button) {
  button.disabled = true;
  button.textContent = 'arrêt...';
  await api('/jobs/' + id + '/cancel', { method: 'POST' });
  pollJobs();
}

function progressBar(job) {
  const bar = document.createElement('div');
  bar.className = 'job-bar';
  const fill = document.createElement('span');
  fill.style.width = jobPercent(job) + '%';
  bar.appendChild(fill);
  return bar;
}

// the running downloads also sit in the main screen: stopping one must not require opening the dialog.
function renderActiveJobs(list) {
  const running = list.filter(jobRunning);
  activeJobs.innerHTML = '';
  activeJobs.hidden = !running.length;

  for (const job of running) {
    const row = document.createElement('div');
    row.className = 'active-job';

    const text = document.createElement('div');
    text.className = 'active-text';
    const label = document.createElement('span');
    label.className = 'active-label';
    label.textContent = job.label || job.url;
    const sub = document.createElement('span');
    sub.className = 'active-sub';
    const state = JOB_LABEL[job.status] || job.status;
    sub.textContent = [
      job.total > 1 ? state + ' ' + (job.done + 1) + '/' + job.total : state,
      job.current,
      jobPercent(job) + '%',
    ].filter(Boolean).join(' · ');
    text.appendChild(label);
    text.appendChild(sub);
    row.appendChild(text);

    const stop = makeButton('Arrêter', 'stop', () => cancelJob(job.id, stop));
    row.appendChild(stop);
    row.appendChild(progressBar(job));
    activeJobs.appendChild(row);
  }
}

const openLogs = new Set();

function renderJobs(list) {
  jobsList.innerHTML = '';
  if (!list.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'Rien en cours.';
    jobsList.appendChild(li);
    return;
  }

  for (const job of list) {
    const li = document.createElement('li');
    const running = jobRunning(job);
    li.className = 'job' + (job.status === 'done' ? ' done' : (job.status === 'error' ? ' failed' : ''));

    const head = document.createElement('div');
    head.className = 'job-head';
    const label = document.createElement('span');
    label.className = 'job-label';
    label.textContent = job.label || job.url;
    const state = document.createElement('span');
    state.className = 'job-state';
    const stateText = JOB_LABEL[job.status] || job.status;
    state.textContent = job.total > 1 ? stateText + ' ' + job.done + '/' + job.total : stateText;
    head.appendChild(label);
    head.appendChild(state);
    li.appendChild(head);

    const detail = document.createElement('div');
    detail.className = 'job-current';
    if (job.status === 'error') {
      detail.textContent = job.error;
    } else if (!running) {
      const parts = [];
      if (job.added) parts.push(job.added + (job.added > 1 ? ' ajoutées' : ' ajoutée'));
      if (job.skipped) parts.push(job.skipped + ' déjà présente' + (job.skipped > 1 ? 's' : ''));
      if (job.loose) parts.push(job.loose + ' incertaine' + (job.loose > 1 ? 's' : ''));
      if (job.failed) parts.push(job.failed + ' en échec');
      detail.textContent = parts.join(', ');
    } else {
      detail.textContent = [job.current, job.phase].filter(Boolean).join(' · ');
    }
    li.appendChild(detail);
    li.appendChild(progressBar(job));

    // what yt-dlp actually said, folded away. The list is rebuilt on every poll, so the open state
    // is remembered per job or the panel would snap shut every 1.5 s.
    const failures = job.failures || [];
    if (job.log || failures.length) {
      const more = document.createElement('details');
      more.className = 'job-log';
      more.open = openLogs.has(job.id);
      more.addEventListener('toggle', () => { if (more.open) openLogs.add(job.id); else openLogs.delete(job.id); });
      const summary = document.createElement('summary');
      summary.textContent = 'Détails';
      more.appendChild(summary);
      // which tracks failed first, by name: a count of seven failures out of sixty says nothing useful.
      if (failures.length) {
        const list = document.createElement('ul');
        list.className = 'job-failures';
        for (const failure of failures) {
          const item = document.createElement('li');
          item.textContent = (failure.title || 'sans titre') + ' : ' + failure.error;
          list.appendChild(item);
        }
        more.appendChild(list);
      }
      if (job.log) {
        const pre = document.createElement('pre');
        pre.textContent = job.log.trim();
        more.appendChild(pre);
      }
      li.appendChild(more);
    }
    if (!running && failures.length) {
      const retry = makeButton('Relancer les ' + failures.length + ' échec' + (failures.length > 1 ? 's' : ''), 'job-cancel', async () => {
        retry.disabled = true;
        const res = await api('/jobs/' + job.id + '/retry', { method: 'POST' });
        if (res.ok) pollJobs();
        else retry.disabled = false;
      });
      li.appendChild(retry);
    }

    if (running) {
      const cancel = makeButton('Arrêter', 'job-cancel', () => cancelJob(job.id, cancel));
      li.appendChild(cancel);
    }

    jobsList.appendChild(li);
  }
}

async function pollJobs() {
  // quiet: a failing poll every 1.5 s would otherwise stack up alerts without end.
  const res = await api('/jobs', { quiet: true });
  if (!res.ok) return;
  const list = await res.json();
  renderActiveJobs(list);
  if (downloadDialog.open) renderJobs(list);

  // a job that just produced a track means the library on screen is out of date.
  const addedTotal = list.reduce((n, job) => n + job.added, 0);
  if (addedTotal !== lastAddedTotal) {
    lastAddedTotal = addedTotal;
    await reloadLibrary();
  }

  clearTimeout(jobTimer);
  if (list.some(jobRunning) || downloadDialog.open) jobTimer = setTimeout(pollJobs, 1500);
}

// the destination list is rebuilt on each opening, so a playlist created meanwhile is there.
function renderDestinations() {
  const group = document.getElementById('destination-playlists');
  group.innerHTML = '';
  group.hidden = !playlists.length;
  for (const playlist of playlists) {
    const option = document.createElement('option');
    option.value = 'playlist:' + playlist.id;
    option.textContent = playlist.name;
    group.appendChild(option);
  }
}

function currentDestination() {
  const raw = document.getElementById('destination').value;
  if (raw.startsWith('playlist:')) return { type: 'playlist', playlistId: raw.slice(9) };
  if (raw === 'new') return { type: 'new', name: document.getElementById('new-playlist-name').value.trim() };
  if (raw === 'liked' || raw === 'podcast') return { type: raw };
  return { type: 'none' };
}

document.getElementById('destination').addEventListener('change', (e) => {
  const label = document.getElementById('new-playlist-label');
  label.hidden = e.target.value !== 'new';
  if (!label.hidden) document.getElementById('new-playlist-name').focus();
});

document.getElementById('open-download').addEventListener('click', async () => {
  renderDestinations();
  document.getElementById('format-note').textContent = 'Format : ' + (FORMAT_LABELS[defaultFormat] || defaultFormat);
  downloadDialog.showModal();
  document.getElementById('url').focus();
  pollJobs();

  const res = await api('/health');
  const health = await res.json();
  const missing = [];
  if (!health.ytdlp) missing.push('yt-dlp');
  if (!health.ffmpeg) missing.push('ffmpeg');
  document.getElementById('health').textContent = missing.length
    ? 'Manquant : ' + missing.join(' et ') + '. Installe puis relance le serveur.'
    : '';
});

// un lien de playlist propose la playlist correspondante, sans rien ecraser si une destination a deja
// ete choisie a la main. Le nom est lu avant tout telechargement, par une route volontairement legere.
async function fillDestinationFromSource(url) {
  const select = document.getElementById('destination');
  if (select.value !== 'none' || sourceChecked === url) return;
  sourceChecked = url;

  let res;
  try {
    res = await api('/source?url=' + encodeURIComponent(url), { quiet: true });
  } catch {
    return;
  }
  if (!res.ok) return;
  const info = await res.json().catch(() => ({}));
  if (!info.name || info.kind === 'video') return;
  // un autre lien a pu etre colle pendant l'aller retour
  if (document.getElementById('url').value.trim() !== url || select.value !== 'none') return;

  const existante = playlists.find(p => p.name === info.name);
  if (existante) {
    select.value = 'playlist:' + existante.id;
    document.getElementById('new-playlist-label').hidden = true;
    return;
  }
  select.value = 'new';
  document.getElementById('new-playlist-name').value = info.name;
  document.getElementById('new-playlist-label').hidden = false;
}

document.getElementById('url').addEventListener('input', () => {
  const raw = document.getElementById('url').value.trim();
  clearTimeout(sourceTimer);
  if (!raw) return;
  // anti-rebond : taper une adresse a la main ne doit pas lancer une lecture par caractere
  sourceTimer = setTimeout(() => fillDestinationFromSource(raw), 600);
});

document.getElementById('download-back').addEventListener('click', () => downloadDialog.close());

document.getElementById('download-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = document.getElementById('download-error');
  error.textContent = '';

  const url = document.getElementById('url').value.trim();
  const destination = currentDestination();
  if (destination.type === 'new' && !destination.name) {
    error.textContent = 'Donne un nom à la nouvelle playlist.';
    return;
  }

  // the format is a setting now, not a choice to make again at every link.
  const res = await api('/jobs', {
    method: 'POST',
    quiet: true,
    body: JSON.stringify({ url, format: defaultFormat, destination }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    error.textContent = body.error || 'Téléchargement refusé.';
    return;
  }

  document.getElementById('url').value = '';
  sourceChecked = '';
  document.getElementById('destination').value = 'none';
  document.getElementById('new-playlist-name').value = '';
  document.getElementById('new-playlist-label').hidden = true;
  pollJobs();
});

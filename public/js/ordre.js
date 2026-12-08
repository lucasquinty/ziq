/* ---------- réordonnancement ---------- */

// Pointer events plutôt que glisser déposer HTML, qui ne fonctionne pas au doigt. La poignée capture
// le pointeur, donc les déplacements continuent d'arriver même quand il sort de la ligne.
//
// Rien n'est déplacé dans le DOM pendant le geste : la ligne tenue suit le pointeur en translation,
// et les autres glissent d'un cran avec une transition CSS. Déplacer les noeuds à chaque mouvement
// provoquait des sauts, parce que chaque insertion recalcule la mise en page sous le pointeur.
function startDrag(event, li, index) {
  event.preventDefault();
  const rows = [...tracksList.children];
  // un cran vaut la hauteur d'une ligne plus l'espace entre deux, mesuré et non supposé
  const step = rows.length > 1 ? rows[1].offsetTop - rows[0].offsetTop : li.offsetHeight + 6;

  drag = {
    row: li,
    from: index,
    to: index,
    step,
    pointerY: event.clientY,
    startY: event.clientY,
    startScroll: libraryMain.scrollTop,
    frame: 0,
  };

  li.classList.add('dragging');
  document.body.classList.add('reordering');
  event.currentTarget.setPointerCapture(event.pointerId);
  drag.frame = requestAnimationFrame(autoScroll);
}

function applyDrag() {
  if (!drag) return;
  // le conteneur peut défiler pendant le geste, il faut donc rattraper ce décalage
  const delta = (drag.pointerY - drag.startY) + (libraryMain.scrollTop - drag.startScroll);
  drag.row.style.transform = 'translateY(' + delta + 'px)';

  const target = Math.max(0, Math.min(visible.length - 1, drag.from + Math.round(delta / drag.step)));
  if (target === drag.to) return;
  drag.to = target;

  [...tracksList.children].forEach((row, index) => {
    if (index === drag.from) return;
    let shift = 0;
    if (drag.to > drag.from && index > drag.from && index <= drag.to) shift = -drag.step;
    if (drag.to < drag.from && index >= drag.to && index < drag.from) shift = drag.step;
    row.style.transform = shift ? 'translateY(' + shift + 'px)' : '';
  });
}

function moveDrag(event) {
  if (!drag) return;
  drag.pointerY = event.clientY;
  applyDrag();
}

// tenir la ligne près d'un bord fait défiler la liste, sans lâcher et sans toucher la molette.
// La vitesse croît avec la proximité du bord, ce qui permet de viser une ligne précise.
function autoScroll() {
  if (!drag) return;
  const box = libraryMain.getBoundingClientRect();
  const zone = 70;
  let speed = 0;
  if (drag.pointerY < box.top + zone) speed = -Math.ceil((box.top + zone - drag.pointerY) / 5);
  else if (drag.pointerY > box.bottom - zone) speed = Math.ceil((drag.pointerY - (box.bottom - zone)) / 5);

  if (speed) {
    const before = libraryMain.scrollTop;
    const limit = libraryMain.scrollHeight - libraryMain.clientHeight;
    libraryMain.scrollTop = Math.max(0, Math.min(limit, before + speed));
    if (libraryMain.scrollTop !== before) applyDrag();
  }
  drag.frame = requestAnimationFrame(autoScroll);
}

// l'ordre envoyé est celui des lignes affichées : le serveur ne redistribue que les places que ces
// pistes occupaient déjà, donc réordonner une section filtrée ne touche pas au reste.
async function endDrag() {
  if (!drag) return;
  const { row, from, to, frame } = drag;
  drag = null;
  cancelAnimationFrame(frame);

  row.classList.remove('dragging');
  document.body.classList.remove('reordering');
  for (const other of tracksList.children) other.style.transform = '';

  if (from === to) return;
  const ids = visible.map(t => t.id);
  ids.splice(to, 0, ids.splice(from, 1)[0]);

  const route = view.type === 'playlist' ? '/playlists/' + view.value + '/order' : '/tracks/order';
  const res = await api(route, { method: 'POST', body: JSON.stringify({ ids }) });
  if (!res.ok) {
    renderTracks();
    return;
  }
  await reloadLibrary();
}

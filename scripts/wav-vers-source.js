// Turns every WAV of the library into Source, the stream YouTube serves, copied without re-encoding.
// A WAV here is only that same stream decoded: it holds nothing more, it is just ten times bigger.
// So the stream is fetched again rather than the WAV encoded, which would add a lossy pass.
// A video that is gone from YouTube keeps its WAV: nothing is deleted before its replacement exists.
//
//   npm run wav-vers-source -- --apercu   lists what would change, touches nothing
//   npm run wav-vers-source               converts
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { AUDIO_DIR, resolveFormat } = require('../lib/config');
const { db, migrate } = require('../lib/db');
const { insideAudioDir } = require('../lib/util');
const { runDownload } = require('../lib/ytdlp');

const dryRun = process.argv.includes('--apercu');
const STORED = resolveFormat('source');

function mo(bytes) {
  return Math.round(bytes / 1048576) + ' Mo';
}

async function main() {
  await migrate();
  const { rows } = await db.execute("SELECT * FROM tracks WHERE format = 'wav' ORDER BY filename");
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.filename)) groups.set(row.filename, []);
    groups.get(row.filename).push(row);
  }
  console.log(groups.size + ' fichier(s) WAV, ' + rows.length + ' fiche(s).');

  let before = 0;
  let after = 0;
  const kept = [];
  for (const [filename, group] of groups) {
    const first = group[0];
    const wav = path.join(AUDIO_DIR, filename);
    if (!insideAudioDir(filename) || !fs.existsSync(wav)) { kept.push(first.title + ' : fichier WAV absent'); continue; }

    // the unique index is per person, video and format: someone who already has the Source version
    // of this video would end up with two rows for one track. Left alone, said in the summary.
    const owners = group.map(r => r.userId);
    const clash = await db.execute({
      sql: `SELECT COUNT(*) AS n FROM tracks WHERE videoId = ? AND format = ? AND userId IN (${owners.map(() => '?').join(', ')})`,
      args: [first.videoId, STORED, ...owners],
    });
    if (Number(clash.rows[0].n)) { kept.push(first.title + ' : version Source déjà présente, à supprimer à la main'); continue; }

    const size = fs.statSync(wav).size;
    if (dryRun) { console.log('  ' + first.title + ' (' + mo(size) + ')'); before += size; continue; }

    const target = path.join(AUDIO_DIR, first.videoId + '.' + STORED);
    process.stdout.write('  ' + first.title + ' ... ');
    if (!fs.existsSync(target)) {
      const job = { id: crypto.randomUUID(), format: 'source', stored: STORED, cancelled: false, percent: 0, phase: '' };
      const url = first.sourceUrl || 'https://www.youtube.com/watch?v=' + first.videoId;
      try {
        await runDownload(url, first.videoId, job);
      } catch (err) {
        console.log('gardé en WAV, ' + err.message);
        kept.push(first.title + ' : ' + err.message);
        continue;
      }
    }
    const newSize = fs.statSync(target).size;
    // loudness back to null: a different decode, measured again by the server at its next start.
    await db.execute({
      sql: "UPDATE tracks SET format = ?, filename = ?, filesize = ?, loudness = NULL WHERE filename = ? AND format = 'wav'",
      args: [STORED, path.basename(target), newSize, filename],
    });
    try {
      fs.unlinkSync(wav);
    } catch {
      // open in the player right now on Windows: the row already points at the new file, so the WAV
      // is an orphan and the cleaning in the settings will take it.
      kept.push(first.title + ' : WAV encore ouvert, à effacer depuis les paramètres (fichiers orphelins)');
    }
    before += size;
    after += newSize;
    console.log(mo(size) + ' -> ' + mo(newSize));
  }

  if (dryRun) {
    console.log('Aperçu : ' + mo(before) + ' en WAV, environ ' + mo(before / 10) + ' une fois en Source. Rien n\'a été modifié.');
  } else {
    console.log('Fait : ' + mo(before) + ' -> ' + mo(after) + ', ' + mo(before - after) + ' libérés.');
  }
  if (kept.length) {
    console.log('Non converti :');
    for (const line of kept) console.log('  ' + line);
  }
}

main().catch((err) => {
  console.error('[ziq] conversion interrompue :', err.message);
  process.exit(1);
});

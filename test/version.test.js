const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { assetVersion } = require('../lib/util');

test('la version du front change dès qu\'un fichier de public/ change', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ziq-v-'));
  fs.mkdirSync(path.join(dir, 'js'));
  fs.writeFileSync(path.join(dir, 'js', 'a.js'), 'un');
  const before = assetVersion(dir);
  assert.strictEqual(assetVersion(dir), before);
  fs.writeFileSync(path.join(dir, 'js', 'a.js'), 'deux');
  assert.notStrictEqual(assetVersion(dir), before);
  fs.rmSync(dir, { recursive: true });
});

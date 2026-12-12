// The store package and coverage report must agree on which files ship.
import fs from 'node:fs';
import path from 'node:path';

const INCLUDE_DIRS = ['core', 'features', 'sidepanel', 'offscreen', 'search', 'ui', 'icons'];
const INCLUDE_FILES = ['manifest.json', 'background.js', 'LICENSE'];
const EXCLUDE = [/(^|\/)\./, /^features\/_template\.js$/, /\.test\.js$/];

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

export function runtimeFiles(root) {
  const files = [...INCLUDE_FILES];
  for (const dir of INCLUDE_DIRS) {
    for (const file of walk(path.join(root, dir))) {
      const name = path.relative(root, file).split(path.sep).join('/');
      if (!EXCLUDE.some((re) => re.test(name))) files.push(name);
    }
  }
  return files;
}

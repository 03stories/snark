// Instrument a disposable copy so both runtimes count exactly the same source locations.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import instrumentLib from 'istanbul-lib-instrument';
import coverageLib from 'istanbul-lib-coverage';
import reportLib from 'istanbul-lib-report';
import reports from 'istanbul-reports';
import { runtimeFiles } from './runtime-files.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const selected = process.argv.slice(2);
for (const file of selected) {
  if (!/^tests\/(browser\/)?[^/]+\.test\.js$/.test(file) || !fs.existsSync(file)) {
    throw new Error(`Expected a test file under tests/ or tests/browser/, got ${file}`);
  }
}
const output = path.resolve('coverage', selected.length ? 'partial' : 'full');
fs.mkdirSync(output, { recursive: true });
const work = fs.mkdtempSync(path.join(output, 'run-'));
const extension = path.join(work, 'extension');
const raw = path.join(work, 'raw');
const coverage = coverageLib.createCoverageMap({});
const instrument = instrumentLib.createInstrumenter({
  esModules: true, coverageGlobalScope: 'globalThis', coverageGlobalScopeFunc: false,
});

function prepare() {
  fs.mkdirSync(raw);
  for (const file of runtimeFiles(root)) {
    const dest = path.join(extension, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (!/\.m?js$/.test(file)) {
      fs.copyFileSync(file, dest);
      continue;
    }
    const code = instrument.instrumentSync(fs.readFileSync(file, 'utf8'), file);
    coverage.addFileCoverage(instrument.lastFileCoverage()); // Includes never-imported modules at zero.
    fs.writeFileSync(dest, code);
  }
  fs.cpSync('tests', path.join(extension, 'tests'), { recursive: true });
}

function run(browser) {
  const dir = browser ? 'tests/browser' : 'tests';
  const files = selected.length ? selected.filter(f => path.dirname(f) === dir)
    : fs.readdirSync(dir).filter(f => f.endsWith('.test.js')).map(f => path.join(dir, f));
  if (!files.length) return;
  // Browser tests import standalone functions to serialize into web pages. Keep their
  // Node-side imports pristine and load the instrumented extension in Chromium.
  const flags = browser ? ['--test-concurrency=1'] : ['--import', path.resolve('tools/collect-unit.mjs')];
  const result = spawnSync(process.execPath, [...flags, '--test', ...files], {
    cwd: browser ? root : extension, stdio: 'inherit',
    env: { ...process.env, SNARK_EXTENSION: extension, SNARK_COVERAGE: raw },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = 1;
}

function checkCoverage() {
  // Check exact counts per module. A rounded percentage can hide a missed path.
  for (const file of coverage.files()) {
    const summary = coverage.fileCoverageFor(file).toSummary();
    for (const metric of ['lines', 'statements', 'functions', 'branches']) {
      const { total, covered } = summary[metric];
      if (covered < total) {
        console.error(`${file}: ${total - covered} of ${total} ${metric} uncovered`);
        process.exitCode = 1;
      }
    }
  }
}

try {
  prepare();
  run(false);
  run(true);
  for (const file of fs.readdirSync(raw)) {
    coverage.merge(JSON.parse(fs.readFileSync(path.join(raw, file), 'utf8')));
  }
  const context = reportLib.createContext({ dir: output, coverageMap: coverage });
  for (const type of ['text', 'html', 'lcovonly', 'json', 'json-summary']) reports.create(type).execute(context);
  console.log('Report:', path.relative(root, path.join(output, 'index.html')));
  if (selected.length) console.log('Partial run. Only the full suite enforces coverage.');
  else checkCoverage();
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}

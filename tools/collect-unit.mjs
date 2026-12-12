import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Node runs each test file in its own process.
process.on('exit', () => {
  if (globalThis.__coverage__) {
    writeFileSync(join(process.env.SNARK_COVERAGE, `unit-${process.pid}.json`), JSON.stringify(globalThis.__coverage__));
  }
});

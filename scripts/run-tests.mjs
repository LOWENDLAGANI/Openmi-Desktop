import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';

const testsDir = path.resolve('tests');
const outDir = path.resolve('.test-dist');

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const testFiles = fs
  .readdirSync(testsDir)
  .filter((f) => f.endsWith('.test.ts'))
  .map((f) => path.join(testsDir, f));

if (testFiles.length === 0) {
  console.error('No test files found in tests/');
  process.exit(1);
}

const builtFiles = [];
for (const entry of testFiles) {
  const outFile = path.join(outDir, `${path.basename(entry, '.ts')}.cjs`);
  await esbuild.build({
    entryPoints: [entry],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    external: ['electron', 'playwright-core'],
    sourcemap: true,
  });
  builtFiles.push(outFile);
}

const res = spawnSync(process.execPath, ['--test', ...builtFiles], {
  stdio: 'inherit',
});

fs.rmSync(outDir, { recursive: true, force: true });
process.exit(res.status ?? 1);

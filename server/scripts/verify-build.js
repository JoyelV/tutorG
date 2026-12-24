// Fails fast if the compiled entry point is missing.
//
// The compiled output is intentionally NOT committed to git (see .gitignore). A fresh
// checkout therefore has no dist/ until `npm run build` runs. Without this guard,
// `npm start` would fail with a raw "Cannot find module" stack — or, worse on a host
// that still had an old build lying around, silently run stale code. This turns a
// missing build into a single, explicit, actionable error.
const { existsSync } = require('fs');
const { join } = require('path');

const entry = join(__dirname, '..', 'dist', 'server.js');

if (!existsSync(entry)) {
  console.error('');
  console.error('[start] Build artifacts are missing: dist/server.js was not found.');
  console.error('[start] The compiled output is generated from source and is not committed.');
  console.error('[start] Build from source first:');
  console.error('[start]     npm ci && npm run build');
  console.error('[start] then start the server with `npm start`.');
  console.error('');
  process.exit(1);
}

console.log('[start] verified compiled entry point dist/server.js is present');

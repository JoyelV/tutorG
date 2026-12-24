// Removes the compiled output directory before every build.
//
// Without this, `tsc` leaves behind stale .js files for sources that were since
// renamed or deleted, so a build could silently ship code that no longer exists in
// source. Plain Node (no extra dependency, cross-platform) so it runs identically on
// the Windows dev machine and the Linux CI/host.
const { rmSync } = require('fs');
const { join } = require('path');

const dist = join(__dirname, '..', 'dist');
rmSync(dist, { recursive: true, force: true });
console.log('[build] cleaned dist/ before compile');

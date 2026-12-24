/**
 * Runs before every build. A library reads all of `process.env`, so the build writes every REACT_APP_
 * variable into the JavaScript that visitors download, used or not. Only values that may be public
 * are allowed. Add a name here only if that is true of it.
 */
const PUBLIC = [
  'REACT_APP_SOCKET_URL',
  'REACT_APP_API_URL',
  'REACT_APP_GOOGLE_CLIENT_ID',
  'REACT_APP_STRIPE_PUBLISHABLE_KEY',
];

process.env.NODE_ENV = process.env.NODE_ENV || 'production';
require('react-scripts/config/env'); // reads the same .env files as the build

const others = Object.keys(process.env).filter((name) => /^REACT_APP_/i.test(name) && !PUBLIC.includes(name));
if (others.length > 0) {
  console.error(`Not building, because these variables would be public: ${others.join(', ')}.`);
  console.error('Remove them. Secrets belong in the settings of the server.');
  process.exit(1);
}

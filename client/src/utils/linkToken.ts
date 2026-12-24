import { useEffect, useState } from 'react';

/**
 * The token of a link from an email (`…#token=…`). It is taken out of the address bar, so it does
 * not stay in the browser history.
 */
export const useLinkToken = (): string => {
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '');
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(window.history.state, '', window.location.pathname);
  }, []);
  return token;
};

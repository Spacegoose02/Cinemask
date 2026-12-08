import { lazy, type ComponentType } from 'react';

const RELOADED = 'cinemask-chunk-reload';

/**
 * A page loaded only when it's first opened, so the first visit downloads the shell and the page
 * in front of the person instead of the whole app. After an update the old build's files are
 * gone from the server, so a tab left open asks for a file that no longer exists: reload once to
 * pick up the new build instead of showing an error.
 */
export function lazyPage<M, K extends keyof M>(load: () => Promise<M>, name: K) {
  return lazy(async () => {
    try {
      const mod = await load();
      sessionStorage.removeItem(RELOADED);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { default: mod[name] as ComponentType<any> };
    } catch (err) {
      if (!sessionStorage.getItem(RELOADED)) {
        sessionStorage.setItem(RELOADED, '1');
        window.location.reload();
        return new Promise<never>(() => undefined);
      }
      throw err;
    }
  }) as unknown as M[K];
}

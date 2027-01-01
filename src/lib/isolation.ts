import { mobile } from './memory';

/**
 * Threads need a page whose headers isolate it. GitHub Pages cannot send them,
 * so the service worker adds them, which takes one reload on the first visit.
 */
export async function isolate(): Promise<void> {
  const workers = navigator.serviceWorker;
  if (!workers) return;
  if (crossOriginIsolated) sessionStorage.removeItem('reloaded');
  await workers.register('/sw.js');
  await workers.ready;
  // Phones have too little memory for threads, but old videos pass through shared memory there too.
  const useful = !mobile || location.pathname.startsWith('/video');
  if (!crossOriginIsolated && useful && !touched()) reloadOnce();
  else workers.controller?.postMessage('precache');
}

let dropped = false;
/** Whether the visitor has started doing something that a reload would lose. */
const touched = () => dropped || navigator.userActivation?.hasBeenActive;

/** Reloads unless that was tried already, so an unsupported browser does not loop. */
export function reloadOnce(): boolean {
  if (sessionStorage.getItem('reloaded')) return false;
  sessionStorage.setItem('reloaded', '1');
  location.reload();
  return true;
}

if (typeof addEventListener === 'function') addEventListener('drop', () => (dropped = true), { capture: true });

// Invitation opened in Safari although the app is installed: iOS never hands links to a home-screen app. This shows
// the way in and copies the link for it. Only in the browser on iPhone/iPad (elsewhere links reach the app).
import { html } from './html.js';
import { icon } from './icons.js';
import { isInstalled } from './install.js';
import { openSheet } from './sheet.js';
import { toast } from './toast.js';

const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export const needsAppHint = () => IOS && !isInstalled();

/** A quiet link for that; it opens the steps. `link`: the full invitation link to copy. */
export function appHint(link) {
  return needsAppHint() ? html`<button class="link quiet" type="button" data-app-link="${link}">Lieber in der App beitreten</button>` : '';
}

/** Wires the `appHint` inside `root`. */
export function wireAppHint(root) {
  const button = root.querySelector('[data-app-link]');
  button?.addEventListener('click', () =>
    openSheet({
      title: 'In der App beitreten',
      cancel: true,
      body: html`
        <ol class="app-steps">
          <li>Link kopieren</li>
          <li>Splittable-App öffnen</li>
          <li>Auf ${icon('plus', 'inline')} tippen, dann „Gruppe beitreten“</li>
          <li>Link einfügen</li>
        </ol>
        <button class="btn primary block" type="button" data-copy-link>Link kopieren</button>`,
      mount: (node, close) =>
        node.querySelector('[data-copy-link]').addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(button.dataset.appLink);
            close();
            toast('Link kopiert');
          } catch {
            toast('Kopieren nicht möglich', { error: true });
          }
        }),
    }),
  );
}

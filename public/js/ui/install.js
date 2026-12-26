// "Install as app" in the browser: a hint card, and a sheet with the steps for this device.
// Android/desktop Chrome and Edge offer a real install prompt (beforeinstallprompt); iOS and Safari only have
// the share or file menu, so there we show the steps.
import { html } from './html.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';

const DISMISSED = 'sf-install-hint';
let deferred = null; // the browser's install prompt, if it offered one

addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferred = e;
});
addEventListener('appinstalled', () => {
  deferred = null;
  hideBanner();
});

export const isInstalled = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

/** Device, OS version and browser from the user agent. */
function detect() {
  const ua = navigator.userAgent;
  const num = (re) => Number((ua.match(re) || [])[1] || 0);
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  if (ios) {
    const device = /iPad|Macintosh/.test(ua) ? 'iPad' : 'iPhone';
    // Since iOS 26 the OS number in the UA is frozen at 18; Safari's own version (Version/26) is still current.
    const m = ua.match(/OS (\d+)_(\d+)/);
    const os = Math.max(m ? Number(m[1]) + Number(m[2]) / 10 : 0, num(/Version\/(\d+)/));
    const browser = /CriOS/.test(ua) ? 'Chrome' : /FxiOS/.test(ua) ? 'Firefox' : /EdgiOS/.test(ua) ? 'Edge'
      : /Safari\//.test(ua) ? 'Safari' : 'App';
    return { os: 'ios', device, version: os, browser };
  }
  if (/Android/.test(ua)) {
    const browser = /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox/.test(ua) ? 'Firefox'
      : /EdgA/.test(ua) ? 'Edge' : 'Chrome';
    return { os: 'android', device: 'Android', version: num(/Android (\d+)/), browser };
  }
  const mac = /Macintosh/.test(ua);
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox/.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return { os: mac ? 'mac' : 'desktop', device: mac ? 'Mac' : 'Computer', version: num(/Version\/(\d+)/), browser };
}

/**
 * Slim banner at the very top in the browser (not in the installed app); tap opens the steps, × hides it for good.
 * Its height is added to --safe-t, so every bar and header simply moves below it.
 */
export function installBanner() {
  if (isInstalled() || localStorage.getItem(DISMISSED) || document.getElementById('install-banner')) return;
  const node = document.createElement('div');
  node.id = 'install-banner';
  node.innerHTML = html`
    <button class="install-banner-main" data-install>
      <img src="/icons/icon-192.png" alt="" width="22" height="22">
      <span>Als App installieren</span>
      <b>Anleitung ${icon('chevron', 'inline')}</b>
    </button>
    <button class="install-banner-x" data-install-dismiss aria-label="Ausblenden">${icon('close')}</button>`;
  node.querySelector('[data-install]').addEventListener('click', openInstall);
  node.querySelector('[data-install-dismiss]').addEventListener('click', hideBanner);
  document.body.prepend(node);
  document.documentElement.classList.add('has-install-banner');
}

function hideBanner() {
  localStorage.setItem(DISMISSED, '1');
  document.documentElement.classList.remove('has-install-banner');
  document.getElementById('install-banner')?.remove();
}

// One step: what to do (verb), the button's name (bold, with its icon if it has one), where to find it (muted).
const st = (verb, label, ic = null, hint = '') => ({ verb, label, ic, hint });
const glyph = (ic) => html`<span class="install-glyph">${ic.length === 1 ? ic : icon(ic)}</span>`;
const step = (n, { verb, label, ic, hint }) => html`
  <li class="install-step">
    <span class="install-n">${n}</span>
    <span class="install-label">${verb}
      ${ic ? glyph(ic) : ''}<b>${label}</b>${hint ? html` <span>${hint}</span>` : ''}</span>
  </li>`;

/**
 * Short steps for this system and browser; null = not possible here. On phones they name the buttons by symbol and
 * label, not by place: where the browser's bar has them changes with its version and with the user's own settings,
 * which a page cannot see.
 */
function steps({ os, version, browser }) {
  if (os === 'ios') {
    if (browser === 'App') return null; // in-app browser (WhatsApp, Instagram …)
    if (browser !== 'Safari' && version && version < 16.4) return null; // others can add to the home screen only since iOS 16.4
    return [
      st('Tippe auf', 'Teilen', 'share', html`<br>Nicht da? Erst auf ${glyph('more')} oder ${glyph('☰')}`),
      st('Wähle', '„Zum Home-Bildschirm“', null, 'weiter unten in der Liste'),
      st('Tippe auf', '„Hinzufügen“'),
    ];
  }
  if (os === 'android') {
    if (browser === 'Samsung Internet') return [st('Tippe auf', 'Menü', '☰'), st('Wähle', '„Seite hinzufügen zu“'), st('Wähle', '„Startbildschirm“')];
    if (browser === 'Firefox') return [st('Tippe auf', 'Menü', '⋮'), st('Wähle', '„Installieren“'), st('Bestätige mit', '„Hinzufügen“')];
    if (browser === 'Edge') return [st('Tippe auf', 'Menü', '☰'), st('Wähle', '„Zum Telefon hinzufügen“'), st('Bestätige mit', '„Installieren“')];
    return [st('Tippe auf', 'Menü', '⋮'), st('Wähle', '„Zum Startbildschirm hinzufügen“'), st('Bestätige mit', '„Installieren“')];
  }
  if (browser === 'Safari') return version >= 17 ? [st('Klicke in der Menüleiste auf', '„Ablage“'), st('Wähle', '„Zum Dock hinzufügen“'), st('Bestätige mit', '„Hinzufügen“')] : null;
  if (browser === 'Edge') return [st('Klicke auf', 'Menü', '…'), st('Wähle', '„Apps“ › „Diese Website als App installieren“'), st('Bestätige mit', '„Installieren“')];
  if (browser === 'Chrome') return [st('Klicke rechts in der Adressleiste auf', 'Installieren'), st('Bestätige mit', '„Installieren“')];
  return null; // Firefox desktop and others cannot install web apps
}

export { detect, steps };

/** The steps for this device; with a browser prompt available, the browser's own install dialog. */
export async function openInstall() {
  if (deferred) {
    const prompt = deferred;
    deferred = null;
    prompt.prompt();
    const { outcome } = await prompt.userChoice.catch(() => ({}));
    if (outcome === 'accepted') hideBanner();
    return;
  }
  const d = detect();
  const list = steps(d);
  const other = d.os === 'ios' ? 'Safari' : 'Chrome, Edge oder Safari';
  await openSheet({
    title: 'App installieren',
    done: 'Fertig',
    body: html`
      ${list
        ? html`<ol class="install-steps">${list.map((s, i) => step(i + 1, s))}</ol>`
        : html`<p class="install-none">Hier nicht möglich. Öffne die Seite in <b>${other}</b>.</p>`}`,
  });
}

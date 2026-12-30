// Entry: routes, live refresh, edge-swipe back for the installed app.
import { route, start, refresh, back, guard, navigate, onRender } from './router.js';
import { store } from './store.js';
import { registerUpdates } from './update.js';
import { claimPush, startPush } from './push.js';
import welcome from './views/welcome.js';
import profile from './views/profile.js';
import { namePage, passwordPage, payPage } from './views/account.js';
import join from './views/join.js';
import home from './views/home.js';
import { groupView, balancesView, statsView } from './views/group.js';
import expenseForm from './views/expense-form.js';
import expenseDetail from './views/expense-detail.js';
import payment from './views/payment.js';
import activity, { allActivity } from './views/activity.js';
import { TAB_ROOTS, updateDock } from './ui/bits.js';
import { swipeToClose } from './ui/swipe-close.js';
import { pullToRefresh } from './ui/pull-refresh.js';
import { toast, toastNavigated } from './ui/toast.js';
import { installBanner } from './ui/install.js'; // also catches the browser's install prompt from the start
import settings from './views/settings.js';
import newGroup from './views/new-group.js';
import rateHistory from './views/history.js';
import converter from './views/converter.js';
import search from './views/search.js';
import joinLink from './views/join-link.js';

route('/', home);
route('/willkommen', welcome);
route('/profil', profile);
route('/profil/name', namePage);
route('/profil/passwort', passwordPage);
route('/profil/zahlungsdaten', payPage);
route('/umrechner', converter);
route('/aktivitaet', allActivity);
route('/einladung/:token', join);
route('/neu', newGroup);
route('/beitreten', joinLink);
route('/g/:id', groupView);
route('/g/:id/salden', balancesView);
route('/g/:id/statistik', statsView);
route('/g/:id/verlauf', activity);
route('/g/:id/kurse', rateHistory);
route('/g/:id/suche', search);
route('/g/:id/einstellungen', settings);
route('/g/:id/neu', expenseForm);
route('/g/:id/zahlung', payment);
route('/g/:id/a/:eid', expenseDetail);
route('/g/:id/a/:eid/edit', expenseForm);

// Signed out: everything leads to the login, which then continues where the user wanted to go.
guard((path) => {
  const signedIn = !!store.user();
  if (!signedIn && !path.startsWith('/willkommen')) return `/willkommen${path === '/' ? '' : `?weiter=${encodeURIComponent(path)}`}`;
  if (signedIn && path.startsWith('/willkommen')) return '/';
  return null;
});

/** Red dot on "Gruppen" while invitations wait. */
const badge = () => document.querySelector('#dock [data-tab=gruppen]')?.classList.toggle('badge', store.invitations().length > 0);

onRender((path, { swiped }) => {
  updateDock(path, store.user(), (id) => !!store.group(id), swiped);
  badge();
  toastNavigated(path);
  document.documentElement.classList.toggle('signed-in', !!store.user());
});

// Red X in search fields: empties the field and keeps typing possible.
document.addEventListener('click', (e) => {
  const x = e.target.closest('.search-clear');
  if (!x) return;
  e.preventDefault();
  const input = x.parentElement.querySelector('input');
  input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus({ preventScroll: true });
});

// iOS ignores user-scalable=no; its own pinch gesture is blocked here (the receipt viewer zooms by pointer events).
for (const t of ['gesturestart', 'gesturechange']) document.addEventListener(t, (e) => e.preventDefault(), { passive: false });

swipeToClose();
pullToRefresh();
installBanner();


registerUpdates();
await store.init().catch((err) => console.error(err)); // the app starts all the same
startPush();
let account = store.user()?.id;
if (account) claimPush();
store.subscribe(() => {
  if (!store.user() && !location.pathname.startsWith('/willkommen')) navigate('/willkommen', { replace: true, dir: 'down' });
  else refresh();
  badge();
  if (store.user()?.id !== account) {
    account = store.user()?.id;
    if (account) claimPush(); // signed in (maybe as someone else on this device)
  }
});
store.onSynced(() => toast('Synchronisiert', { polite: true }));
start();

// The installed app may have no back gesture of its own: swipe from the left edge goes back (unless iOS did).
if (navigator.standalone || matchMedia('(display-mode: standalone)').matches) {
  let x0 = null;
  let y0 = 0;
  addEventListener('popstate', () => (x0 = null)); // the system's own back swipe went back already
  addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    x0 = t.clientX < 24 && !TAB_ROOTS.includes(location.pathname) && !document.querySelector('.sheet-wrap') ? t.clientX : null;
    y0 = t.clientY;
  }, { passive: true });
  addEventListener('touchend', (e) => {
    if (x0 === null) return;
    const t = e.changedTouches[0];
    if (t.clientX - x0 > 80 && Math.abs(t.clientY - y0) < 60) back('/');
    x0 = null;
  });
}

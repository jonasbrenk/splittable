// Small shared UI pieces: avatars, group tiles, amounts, dates.
import { html } from './html.js';
import { hash } from '../core/split.js';
import { formatMoney } from '../core/money.js';
import { category } from '../core/categories.js';
import { icon } from './icons.js';

/** Group colours: [light accent, dark-mode accent]. Also used for the status bar. */
export const GROUP_COLORS = {
  terracotta: ['#D9653B', '#F08A5D'],
  ocean: ['#2F6FD0', '#5B95F0'],
  forest: ['#2E8B57', '#4CC17E'],
  plum: ['#8E44AD', '#B57BD6'],
  sun: ['#D99A1E', '#F2BE4B'],
  rose: ['#D24C78', '#F07DA2'],
  teal: ['#14877A', '#35C2B0'],
  slate: ['#4B5563', '#9CA3AF'],
};

const HUES = [12, 32, 150, 190, 215, 255, 285, 330];

export function initials(name) {
  const parts = name.replace(/\./g, '').trim().split(/\s+/);
  return (parts[0][0] + (parts[1]?.[0] ?? '')).toUpperCase();
}

export function avatar(member, size = '') {
  const h = HUES[hash(member.name) % HUES.length];
  return html`<span class="av ${size}" style="--h:${h}" aria-hidden="true">${initials(member.name)}</span>`;
}

export function groupTile(g, cls = '') {
  const style = `--g:${GROUP_COLORS[g.color]?.[0]};--g-dark:${GROUP_COLORS[g.color]?.[1]}`;
  return g.photo
    ? html`<span class="tile ${cls}" style="${style}"><img src="${g.photo}" alt=""></span>`
    : html`<span class="tile ${cls}" style="${style}">${g.emoji}</span>`;
}

export function catTile(id, cls = '') {
  if (id === null) return html`<span class="cat cat-payment ${cls}">${icon('cash')}</span>`;
  const c = category(id);
  return html`<span class="cat cat-${c.id} ${cls}">${icon(c.icon)}</span>`;
}

const money = (cents, currency) => formatMoney(Math.abs(cents), currency);

/** "du bekommst" / "du schuldest" (or "bekommt" / "schuldet") for a balance. */
export function owedLabel(cents, you = true) {
  if (you) return cents > 0 ? 'du bekommst' : 'du schuldest';
  return cents > 0 ? 'bekommt' : 'schuldet';
}

/** Stacked label + amount for row ends, coloured, never signed. With `key`: the amount rolls when it changes (countUp). */
export function owed(cents, currency, you = true, key = null) {
  if (cents === 0) return html`<span class="sub">ausgeglichen</span>`;
  const tone = cents > 0 ? 'pos' : 'neg';
  const count = key ? html` data-count="${Math.abs(cents)}" data-cur="${currency}" data-key="${key}"` : '';
  return html`<span class="eff-label ${tone}">${owedLabel(cents, you)}</span><span class="amt ${tone}"${count}>${money(cents, currency)}</span>`;
}

/** Inline: "du bekommst 7,50 PEN" with the amount coloured. */
export function owedInline(cents, currency, you = true) {
  const tone = cents > 0 ? 'pos' : 'neg';
  return html`${owedLabel(cents, you)} <span class="amt ${tone}">${money(cents, currency)}</span>`;
}

// "Luis Walentin" → "Luis W.": first name plus the initial of the last name. The full name stays when two members of
// the group would get the same short name.
const abbreviate = (name) => {
  const [first, ...rest] = name.trim().split(/\s+/);
  return rest.length ? `${first} ${[...rest.at(-1)][0].toUpperCase()}.` : first;
};
export function shortName(g, id) {
  const m = g.members.find((x) => x.id === id);
  if (!m) return '?';
  const s = abbreviate(m.name);
  return g.members.some((x) => x.id !== id && abbreviate(x.name) === s) ? m.name : s;
}

export const memberName = (g, id, meId) => (id === meId ? 'Du' : shortName(g, id));

const DAY = 86400000;
const dateOf = (iso) => new Date(`${iso}T12:00:00`);

export function dayLabel(iso) {
  const d = dateOf(iso);
  const now = new Date();
  const diff = Math.round((dateOf(now.toLocaleDateString('sv-SE')) - d) / DAY);
  if (diff === 0) return 'Heute';
  if (diff === 1) return 'Gestern';
  const opts = { weekday: 'long', day: 'numeric', month: 'long' };
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('de-DE', opts);
}

export function shortDate(iso) {
  const d = dateOf(iso);
  const opts = { day: 'numeric', month: 'short' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('de-DE', opts);
}

export function timeLabel(isoTime) {
  const d = new Date(isoTime);
  const day = dayLabel(d.toLocaleDateString('sv-SE'));
  const time = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  return `${day}, ${time}`;
}

/** The three top-level screens; tab roots have no back gesture. */
export const TAB_ROOTS = ['/', '/aktivitaet', '/profil'];

const GROUP_PAGE = /^\/g\/([^/]+)\/?$/;

/**
 * The tab bar lives outside the pages and is only updated after each render, so it stays put while pages change.
 * Shown on the tab roots and on a group's main page. There the bar slides left and a small + appears beside it.
 * Built once and then only updated, so these changes can animate.
 */
// The group last open on the Gruppen tab: switching tabs and back returns to it (like an iOS tab keeps its stack).
let lastGroup = null;

/** `groupExists(id)`: whether a remembered group is still there (it may have been deleted or left). */
/** `instant`: change without animating (the page is already in view, e.g. after a system back swipe). */
export function updateDock(path, user, groupExists = () => true, instant = false) {
  let dock = document.getElementById('dock');
  if (!dock) {
    dock = document.createElement('div');
    dock.id = 'dock';
    dock.className = 'dock';
    const tab = (id, href, label, glyph) => html`
      <a class="tab" data-tab="${id}" href="${href}" data-replace data-top data-dir="none">${glyph}<span>${label}</span></a>`;
    dock.innerHTML = html`
      <nav class="tab-bar" aria-label="Navigation">
        <span class="tab-pill" aria-hidden="true"><span></span></span>
        ${tab('gruppen', '/', 'Gruppen', icon('users'))}
        ${tab('aktivitaet', '/aktivitaet', 'Aktivität', icon('clock'))}
        ${tab('profil', '/profil', 'Profil', html`<span class="tab-av"></span>`)}
      </nav>
      <a class="fab" aria-label="Neue Ausgabe" tabindex="-1">${icon('plus')}</a>`;
    document.getElementById('app').after(dock);
  }
  const group = path.match(GROUP_PAGE)?.[1];
  const active = group ? 'gruppen' : { '/': 'gruppen', '/aktivitaet': 'aktivitaet', '/profil': 'profil' }[path];
  dock.hidden = !active || !user;
  if (!user) lastGroup = null;
  if (dock.hidden) return;
  if (group) lastGroup = group;
  else if (path === '/') lastGroup = null;
  if (lastGroup && !groupExists(lastGroup)) lastGroup = null;
  // Gruppen tab: back to the remembered group from another tab; from inside a group, back to the list (sliding
  // back like the back button); on the list itself it stays.
  const groupsTab = dock.querySelector('[data-tab=gruppen]');
  if (group) {
    groupsTab.setAttribute('href', '/');
    groupsTab.dataset.dir = 'back';
  } else {
    groupsTab.setAttribute('href', active !== 'gruppen' && lastGroup ? `/g/${encodeURIComponent(lastGroup)}` : '/');
    groupsTab.dataset.dir = 'none';
  }
  // The highlight glides to the new tab and squishes like a drop on the way.
  const i = ['gruppen', 'aktivitaet', 'profil'].indexOf(active);
  const bar = dock.querySelector('.tab-bar');
  if (bar.style.getPropertyValue('--i') !== String(i)) {
    const moved = bar.style.getPropertyValue('--i') !== '';
    bar.style.setProperty('--i', i);
    const drop = bar.querySelector('.tab-pill > span');
    drop.classList.remove('drop');
    if (moved) {
      void drop.offsetWidth; // restart the animation
      drop.classList.add('drop');
    }
  }
  for (const t of dock.querySelectorAll('.tab')) {
    const on = t.dataset.tab === active;
    t.classList.toggle('on', on);
    if (on) t.setAttribute('aria-current', 'page');
    else t.removeAttribute('aria-current');
  }
  const av = dock.querySelector('.tab-av');
  const avHtml = String(avatar(user, 'xs'));
  if (av.innerHTML !== avHtml) av.innerHTML = avHtml;
  const fab = dock.querySelector('.fab');
  if (instant && dock.classList.contains('with-action') !== !!group) {
    dock.classList.add('instant');
    dock.classList.toggle('with-action', !!group);
    void dock.offsetWidth; // apply without the transition
    requestAnimationFrame(() => dock.classList.remove('instant'));
  } else dock.classList.toggle('with-action', !!group);
  if (group) {
    fab.href = `/g/${encodeURIComponent(group)}/neu`;
    fab.tabIndex = 0;
  } else {
    fab.removeAttribute('href');
    fab.tabIndex = -1;
  }
}

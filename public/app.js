const grid = document.getElementById('grid');
const search = document.getElementById('search');
const assign = document.getElementById('assign');
const readout = document.getElementById('readout');
const stats = document.getElementById('stats');
const empty = document.getElementById('empty');

const state = {
  names: [],
  query: '',
  picked: null,
};

function matches(entry, query) {
  if (query === '') return true;
  const haystack = `${entry.name} ${entry.slug} ${entry.npcId ?? ''}`.toLowerCase();
  return haystack.includes(query);
}

function card(entry) {
  const article = document.createElement('article');
  article.className = 'card';
  article.dataset.slug = entry.slug;

  const frame = document.createElement('div');
  frame.className = 'card__frame';

  const image = document.createElement('img');
  image.loading = 'lazy';
  image.decoding = 'async';
  image.src = entry.image_url;
  image.alt = entry.imageKind === 'avatar' ? `Monogram for ${entry.name}` : `${entry.name} art`;
  frame.appendChild(image);

  if (entry.boss) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = 'Boss';
    frame.appendChild(badge);
  }

  const body = document.createElement('div');
  body.className = 'card__body';

  const name = document.createElement('h2');
  name.textContent = entry.name;

  const meta = document.createElement('p');
  meta.className = 'card__meta';
  const kind =
    entry.imageKind === 'journal'
      ? 'Journal art'
      : entry.imageKind === 'art'
        ? 'Archive art'
        : 'Monogram';
  meta.textContent = entry.npcId === null ? kind : `NPC #${entry.npcId} · ${kind}`;

  body.append(name, meta);
  article.append(frame, body);

  article.addEventListener('click', () => {
    state.picked = entry;
    paintPicked();
    readout.textContent = `${entry.name} — ${entry.npcId === null ? 'no NPC id' : `NPC #${entry.npcId}`}`;
  });

  return article;
}

function paintPicked() {
  for (const element of grid.querySelectorAll('.card')) {
    element.classList.toggle('is-picked', element.dataset.slug === state.picked?.slug);
  }
}

function render() {
  const query = state.query.trim().toLowerCase();
  const visible = state.names.filter((entry) => matches(entry, query));
  grid.replaceChildren(...visible.map(card));
  paintPicked();
  empty.hidden = visible.length !== 0;
}

async function load() {
  try {
    const response = await fetch('/v1/names');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();
    state.names = Array.isArray(body.names) ? body.names : [];
    const journal = state.names.filter((entry) => entry.imageKind === 'journal').length;
    const art = state.names.filter((entry) => entry.imageKind === 'art').length;
    const monograms = state.names.length - journal - art;
    stats.textContent = `${state.names.length} names · ${journal + art} with art · ${monograms} monograms`;
    render();
  } catch (error) {
    stats.textContent = 'The archive could not be loaded.';
    empty.hidden = false;
    empty.textContent = String(error);
  }
}

async function ask() {
  assign.disabled = true;
  try {
    const response = await fetch('/v1/names/random');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const entry = await response.json();
    state.picked = entry;
    readout.textContent = `${entry.name} — ${entry.npcId === null ? 'no NPC id' : `NPC #${entry.npcId}`}`;
    const found = grid.querySelector(`.card[data-slug="${CSS.escape(entry.slug)}"]`);
    if (found) {
      paintPicked();
      found.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      state.query = '';
      search.value = '';
      render();
      paintPicked();
      grid.querySelector(`.card[data-slug="${CSS.escape(entry.slug)}"]`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }
  } catch (error) {
    readout.textContent = `Could not ask for a name: ${String(error)}`;
  } finally {
    assign.disabled = false;
  }
}

search.addEventListener('input', () => {
  state.query = search.value;
  render();
});
assign.addEventListener('click', () => void ask());

void load();

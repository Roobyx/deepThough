// Builds `data/names.json` and downloads the art it points at.
//
// For every name in `data/source-names.json`:
//   1. ask Wowhead's search suggestions for the exact NPC,
//   2. ask its tooltip for a journal image,
//   3. download that image into `images/`,
//   4. fall back to a generated monogram when no art exists.
//
// The run is resumable: an entry whose image is already on disk is kept unless
// `--refresh` is passed. `--limit=N` is for trying the pipeline quickly and
// `--delay=ms` is the politeness gap between names.
//
//   node scripts/build-catalog.mjs
//   node scripts/build-catalog.mjs --refresh
//   node scripts/build-catalog.mjs --limit=5

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SOURCE = join(ROOT, 'data', 'source-names.json');
const CATALOG = join(ROOT, 'data', 'names.json');
const IMAGES = join(ROOT, 'images');
const FALLBACK = join(IMAGES, 'fallback');

const USER_AGENT =
  'Mozilla/5.0 (compatible; deepThought/1.0; +https://github.com/Roobyx/deepThough)';
const ALLOWED_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

const args = process.argv.slice(2);
const refresh = args.includes('--refresh');
const limitArg = args.find((arg) => arg.startsWith('--limit='));
const delayArg = args.find((arg) => arg.startsWith('--delay='));
const limit = limitArg ? Number(limitArg.slice('--limit='.length)) : Number.POSITIVE_INFINITY;
const delay = delayArg ? Number(delayArg.slice('--delay='.length)) : 120;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function slugify(name) {
  const slug = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug === '' ? 'npc' : slug;
}

function hash(value) {
  let result = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 0x01000193) >>> 0;
  }
  return result >>> 0;
}

function escapeXml(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function initials(name) {
  const words = name.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (words.length === 0) return name.slice(0, 1).toUpperCase() || '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
}

function monogramSvg(name) {
  const seed = hash(name);
  const hue = seed % 360;
  const hue2 = (hue + 38) % 360;
  const label = escapeXml(initials(name));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240" role="img" aria-label="${escapeXml(name)}">
  <defs>
    <radialGradient id="g" cx="50%" cy="18%" r="90%">
      <stop offset="0%" stop-color="hsl(${hue2} 55% 28%)"/>
      <stop offset="100%" stop-color="hsl(${hue} 42% 9%)"/>
    </radialGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="hsl(${hue2} 70% 62%)" stop-opacity="0.9"/>
      <stop offset="100%" stop-color="hsl(${hue} 60% 40%)" stop-opacity="0.2"/>
    </linearGradient>
  </defs>
  <rect width="320" height="240" fill="url(#g)"/>
  <g fill="none" stroke="url(#rim)" stroke-width="1.4" opacity="0.65">
    <circle cx="160" cy="120" r="78"/>
    <circle cx="160" cy="120" r="62" stroke-dasharray="3 9"/>
    <path d="M160 22 L160 48 M160 192 L160 218 M62 120 L88 120 M232 120 L258 120"/>
    <path d="M86 46 L104 64 M234 46 L216 64 M86 194 L104 176 M234 194 L216 176"/>
  </g>
  <text x="160" y="120" text-anchor="middle" dominant-baseline="central"
    font-family="Georgia, 'Times New Roman', serif" font-size="66" font-weight="600"
    fill="hsl(${hue2} 65% 82%)" opacity="0.94">${label}</text>
  <rect x="0.7" y="0.7" width="318.6" height="238.6" fill="none"
    stroke="hsl(${hue2} 60% 55%)" stroke-opacity="0.28" rx="10"/>
</svg>
`;
}

async function fetchWithRetry(url, options = {}, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...options,
        headers: { 'User-Agent': USER_AGENT, Accept: '*/*', ...(options.headers ?? {}) },
        signal: AbortSignal.timeout(25_000),
      });
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        error.status = response.status;
        throw error;
      }
      return response;
    } catch (error) {
      lastError = error;
      // A rate limit is not a transient blip; retrying makes the block longer.
      if (error?.status === 403 || attempt >= attempts) break;
      await sleep(400 * attempt);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

let searchBlockedUntil = 0;

/**
 * Queries that may find an NPC whose name differs in punctuation or title.
 *
 * Wowhead's search is fuzzy but not forgiving: `C'Thun` needs `CThun`,
 * `Skolex, Insatiable Ravener` needs `Skolex`, and `Jin'do Hexxer` may only be
 * found as `Jin'do`. Trying a few spellings is cheaper than a monogram.
 */
function searchQueries(name) {
  const queries = new Set();
  const add = (value) => {
    const trimmed = value.trim();
    if (trimmed !== '') queries.add(trimmed);
  };
  add(name);
  add(name.replace(/['\u2019]/g, ''));
  const beforeComma = name.split(',')[0];
  add(beforeComma);
  add(beforeComma.replace(/['\u2019]/g, ''));
  const words = name.replace(/,/g, ' ').split(/\s+/).filter(Boolean);
  if (words.length > 1) add(words.slice(0, 2).join(' '));
  if (words.length > 0) add(words[0]);
  return [...queries];
}

const STOP_WORDS = new Set(['the', 'of', 'and']);
const TITLE_WORDS = new Set([
  'high',
  'highlord',
  'highmarshal',
  'priest',
  'priestess',
  'lord',
  'lady',
  'prince',
  'princess',
  'king',
  'queen',
  'sir',
  'thane',
  'baron',
  'general',
  'warlord',
  'captain',
  'emperor',
  'empress',
  'marshal',
  'lieutenant',
  'nexus',
  'imperator',
  'bloodlord',
  'majordomo',
]);

function words(value) {
  return value
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((word) => word !== '' && !STOP_WORDS.has(word));
}

function isTitleOnly(parts) {
  return parts.length > 0 && parts.every((word) => TITLE_WORDS.has(word));
}

/**
 * Whether an NPC search result is plausibly the requested name.
 *
 * Wowhead's fuzzy search happily returns `High Priestess` for `High Priestess
 * Mar'li`, and that NPC has journal art while Mar'li's own record does not, so
 * accepting any candidate with a picture would attach the wrong boss to the
 * name. A candidate is accepted when it matches exactly, when it is a
 * distinctive prefix of the requested name, or when the requested name is a
 * prefix of it (the "Golemagg Incinerator" / "Golemagg the Incinerator" case).
 */
function nameMatches(requested, candidate) {
  if (typeof candidate !== 'string') return false;
  const wanted = words(requested.split(',')[0]);
  const found = words(candidate);
  if (wanted.length === 0 || found.length === 0) return false;
  if (wanted.join(' ') === found.join(' ')) return true;

  if (found.length <= wanted.length && found.every((word, index) => word === wanted[index])) {
    return !isTitleOnly(found);
  }
  if (wanted.length <= found.length && wanted.every((word, index) => word === found[index])) {
    return !isTitleOnly(wanted);
  }
  return false;
}

async function resolveNpcs(name) {
  if (Date.now() < searchBlockedUntil) return [];

  const byId = new Map();
  for (const query of searchQueries(name)) {
    try {
      const url = `https://www.wowhead.com/search/suggestions-template?q=${encodeURIComponent(query)}`;
      const response = await fetchWithRetry(url, { headers: { Accept: 'application/json' } });
      const body = await response.json();
      const results = Array.isArray(body?.results) ? body.results : [];
      for (const result of results) {
        if (
          result?.typeName === 'NPC' &&
          Number.isInteger(result.id) &&
          result.id > 0 &&
          !byId.has(result.id)
        ) {
          byId.set(result.id, result);
        }
      }
    } catch (error) {
      if (error?.status === 403) {
        searchBlockedUntil = Date.now() + 5 * 60 * 1000;
        console.warn('  Wowhead search rate limited; using journal paths for five minutes.');
        break;
      }
      console.warn(`  search "${query}" failed: ${error.message}`);
    }
    await sleep(160);
    if (byId.size >= 10) break;
  }

  const exact = name.toLowerCase();
  const pool = [...byId.values()];
  pool.sort((a, b) => {
    const aExact = typeof a.name === 'string' && a.name.toLowerCase() === exact ? 0 : 1;
    const bExact = typeof b.name === 'string' && b.name.toLowerCase() === exact ? 0 : 1;
    return (
      aExact - bExact ||
      Number(b.boss === true) - Number(a.boss === true) ||
      (a.popularity ?? 99) - (b.popularity ?? 99) ||
      a.id - b.id
    );
  });
  return pool.slice(0, 8);
}

/** Spellings the journal image's file name may use for a name. */
function journalSlugs(name) {
  const slugs = new Set();
  const add = (value) => {
    if (value) slugs.add(value);
  };
  const base = slugify(name);
  add(base);
  add(
    name
      .toLowerCase()
      .replace(/['\u2019]/g, '-')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, ''),
  );
  add(base.replace(/-/g, ''));

  const parts = base.split('-');
  for (let index = 0; index <= parts.length; index += 1) {
    add([...parts.slice(0, index), 'the', ...parts.slice(index)].join('-'));
  }

  // "Skolex, Insatiable Ravener" is filed as just `skolex`, and the comma is
  // the only place the real name ends.
  if (name.includes(',')) {
    const [head, tail] = name.split(',').map((part) => part.trim());
    add(slugify(head));
    add(`${slugify(head)}-the-${slugify(tail)}`);
  }
  return [...slugs];
}

/** Some bosses have journal art even when no NPC tooltip carries it. */
async function findJournalImage(name) {
  for (const slug of journalSlugs(name)) {
    const url = `https://wow.zamimg.com/images/wow/journal/ui-ej-boss-${slug}.png`;
    try {
      const response = await fetch(url, {
        method: 'HEAD',
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) return url;
    } catch {
      // A miss is the common case; try the next spelling.
    }
  }
  return null;
}

async function tooltipImage(npcId) {
  const response = await fetchWithRetry(`https://nether.wowhead.com/tooltip/npc/${npcId}`, {
    headers: { Accept: 'application/json' },
  });
  const body = await response.json();
  const tooltip = typeof body?.tooltip === 'string' ? body.tooltip : '';
  const match = /<img[^>]+src="([^"]+)"/i.exec(tooltip);
  if (!match) return null;
  return match[1].replace(/&amp;/g, '&');
}

async function downloadImage(url, destination) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'wow.zamimg.com') {
    throw new Error(`refusing to download from ${parsed.origin}`);
  }
  let extension = extname(parsed.pathname).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(extension)) extension = '.png';

  const response = await fetchWithRetry(url);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length < 128) throw new Error('the image was empty');

  const file = `${destination}${extension}`;
  writeFileSync(file, bytes);
  return { file, extension };
}

function existingCatalog() {
  if (!existsSync(CATALOG)) return null;
  try {
    const parsed = JSON.parse(readFileSync(CATALOG, 'utf8'));
    if (!Array.isArray(parsed?.names)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function imageExists(entry) {
  if (typeof entry?.image !== 'string') return false;
  const relative = entry.image.replace(/^\//, '');
  return existsSync(join(ROOT, relative));
}

async function main() {
  mkdirSync(IMAGES, { recursive: true });
  mkdirSync(FALLBACK, { recursive: true });

  const names = JSON.parse(readFileSync(SOURCE, 'utf8'));
  if (!Array.isArray(names) || names.length === 0) {
    throw new Error('data/source-names.json is empty');
  }

  const previous = existingCatalog();
  const previousByName = new Map(
    (previous?.names ?? [])
      .filter((entry) => typeof entry?.name === 'string')
      .map((entry) => [entry.name, entry]),
  );
  const usedSlugs = new Set();
  const output = [];
  let changed = false;
  let journal = 0;
  let art = 0;
  let avatars = 0;

  const total = Math.min(names.length, limit);
  for (let index = 0; index < total; index += 1) {
    const name = names[index];
    const prefix = `[${index + 1}/${total}] ${name}`;
    const previousEntry = previousByName.get(name);

    // Real art is kept; a monogram is retried on every run so a rerun can
    // upgrade it without re-downloading the other two hundred images.
    if (
      previousEntry &&
      !refresh &&
      previousEntry.imageKind !== 'avatar' &&
      imageExists(previousEntry)
    ) {
      output.push(previousEntry);
      usedSlugs.add(previousEntry.slug);
      if (previousEntry.imageKind === 'journal') journal += 1;
      else art += 1;
      console.log(`${prefix} -> kept ${previousEntry.image}`);
      continue;
    }

    const slug = slugify(name);
    let unique = slug;
    for (let suffix = 2; usedSlugs.has(unique); suffix += 1) unique = `${slug}-${suffix}`;
    usedSlugs.add(unique);

    let npc = null;
    let imageUrl = null;
    let candidates = [];
    try {
      // An entry that already has an NPC id can be checked with one tooltip
      // request, which sidesteps the search endpoint entirely.
      if (previousEntry?.npcId) {
        try {
          const image = await tooltipImage(previousEntry.npcId);
          if (image) {
            npc = { id: previousEntry.npcId, boss: previousEntry.boss };
            imageUrl = image;
          }
        } catch {
          // The tooltip may be gone; fall through to a search.
        }
      }
      if (!imageUrl) candidates = await resolveNpcs(name);
      const matching = candidates.filter((candidate) => nameMatches(name, candidate.name));
      npc = matching[0] ?? null;
      for (const candidate of matching) {
        try {
          const image = await tooltipImage(candidate.id);
          if (image) {
            npc = candidate;
            imageUrl = image;
            break;
          }
        } catch (error) {
          console.warn(`${prefix} -> tooltip ${candidate.id} failed: ${error.message}`);
        }
      }
      if (!imageUrl) imageUrl = await findJournalImage(name);
    } catch (error) {
      console.warn(`${prefix} -> lookup failed: ${error.message}`);
    }

    let entry = null;
    if (imageUrl) {
      try {
        const downloaded = await downloadImage(imageUrl, join(IMAGES, unique));
        const imageKind = imageUrl.includes('/journal/') ? 'journal' : 'art';
        entry = {
          name,
          slug: unique,
          npcId: npc?.id ?? null,
          boss: npc?.boss === true,
          image: `/images/${unique}${downloaded.extension}`,
          imageKind,
          source: npc ? `wowhead:npc/${npc.id}` : 'wowhead:journal',
        };
        if (imageKind === 'journal') journal += 1;
        else art += 1;
        console.log(
          `${prefix} -> ${imageKind} ${downloaded.extension}${npc ? ` (NPC ${npc.id})` : ''}`,
        );
        if (previousEntry?.imageKind === 'avatar') {
          try {
            unlinkSync(join(ROOT, previousEntry.image.replace(/^\//, '')));
          } catch {
            // A stale monogram is harmless if it cannot be removed.
          }
        }
      } catch (error) {
        console.warn(`${prefix} -> download failed: ${error.message}`);
      }
    }

    if (!entry) {
      const svg = monogramSvg(name);
      writeFileSync(join(FALLBACK, `${unique}.svg`), svg, 'utf8');
      entry = {
        name,
        slug: unique,
        npcId: npc?.id ?? null,
        boss: npc?.boss === true,
        image: `/images/fallback/${unique}.svg`,
        imageKind: 'avatar',
        source: npc ? `wowhead:npc/${npc.id}` : 'generated',
      };
      avatars += 1;
      console.log(`${prefix} -> monogram${npc ? ` (NPC ${npc.id})` : ''}`);
    }

    changed = true;
    output.push(entry);
    writeFileSync(
      CATALOG,
      `${JSON.stringify(
        {
          version: 1,
          generatedAt: new Date().toISOString(),
          names: output,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    await sleep(Number.isFinite(delay) ? delay : 120);
  }

  if (previous && output.length === previous.names.length && !changed) {
    writeFileSync(
      CATALOG,
      `${JSON.stringify({ ...previous, generatedAt: previous.generatedAt }, null, 2)}\n`,
      'utf8',
    );
  }

  console.log(
    `\n${output.length} names: ${journal} journal, ${art} other art, ${avatars} monograms.`,
  );
  if (output.length < names.length) {
    console.log(`Partial run (--limit=${total}); rerun without --limit to finish.`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

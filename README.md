# deepThought

A standalone naming service. Ask it for a name and it hands back a World of
Warcraft NPC, with art where the archive has it.

PackPack used to keep this list in its browser bundle. It now lives here, so any
service can ask the same question and get the same kind of answer: a display
name, a stable slug, the NPC id, and a picture.

## Run it

```bash
npm install
npm run build
npm start                 # http://localhost:8787
```

Or with Docker, on its own stack:

```bash
docker compose up -d --build
```

The gallery at `/` shows every name and its art. `GET /health` is the probe.

## API

Every response is JSON and carries `Access-Control-Allow-Origin: *`, so a
browser can call the service directly.

| Route | What it does |
| --- | --- |
| `GET /health` | Service status, catalog size and image counts. |
| `GET /v1/names` | The whole catalog, with absolute `image_url`s. |
| `GET /v1/names/random` | One name. Optional `exclude=a,b` and `current=x`. |
| `POST /v1/names/assign` | The same, with `{ "exclude": ["a"], "current": "b" }`. |
| `GET /v1/names/:slug` | One entry by its stable slug. |
| `GET /images/...` | The art the catalog points at. |

```bash
curl -s http://localhost:8787/v1/names/random
```

```json
{
  "name": "Ragnaros",
  "slug": "ragnaros",
  "npcId": 52409,
  "boss": true,
  "image": "/images/ragnaros.png",
  "imageKind": "journal",
  "source": "wowhead:npc/52409",
  "image_url": "http://localhost:8787/images/ragnaros.png"
}
```

`exclude` is advisory. When every name is excluded the picker still avoids
`current`, and then the whole pool: a caller that keeps its own hidden tag can
distinguish two sessions with the same name, so refusing to answer would be
worse than repeating one.

### Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8787` | Listen port. |
| `HOST` | `0.0.0.0` | Listen address. |
| `PUBLIC_ORIGIN` | request host | Origin used for absolute `image_url`s behind a proxy. |
| `DEEPTHOUGHT_CATALOG` | `data/names.json` | An alternate catalog file. |

## The catalog

- `data/source-names.json` is the canonical list, in the order names are shown.
- `data/names.json` is the generated catalog the server reads.
- `images/` holds the art; `images/fallback/` holds generated monograms.

Regenerate with:

```bash
npm run catalog           # fills gaps, keeps real art
npm run catalog:refresh   # re-resolves and re-downloads everything
```

The script asks Wowhead's public search for the exact NPC, asks its tooltip for
journal art, and downloads the image. It falls back to a predictable
`ui-ej-boss-*` journal path for bosses whose tooltip carries no picture, and
then to a deterministic monogram. A monogram is retried on the next run, so a
second pass upgrades it without re-downloading the rest.

Wowhead rate-limits the search endpoint. The script backs off for five minutes
when it sees a `403` and keeps going on journal paths; rerun later to fill the
rest. A full first pass is a few minutes.

## Art

The journal art is Blizzard Entertainment's. It is included to identify the NPC
and is **not** covered by the MIT license; see [NOTICE](NOTICE). The monograms
under `images/fallback/` are generated here and are MIT.

## License

MIT for the code and the generated JSON catalog. See [LICENSE](LICENSE).

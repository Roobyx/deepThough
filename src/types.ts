/** How an entry's picture was obtained. */
export type ImageKind = 'journal' | 'art' | 'avatar';

/** One name the service can hand out. */
export interface NameEntry {
  /** The display name, exactly as it is shown to a person. */
  name: string;
  /** A stable URL-safe id, also the image's file stem. */
  slug: string;
  /** The Wowhead NPC id, or `null` when no exact NPC was found. */
  npcId: number | null;
  /** Whether the NPC is a dungeon or raid boss. */
  boss: boolean;
  /** A path this service serves, for example `/images/ragnaros.png`. */
  image: string;
  imageKind: ImageKind;
  /** Where the entry came from, for auditing. */
  source: string;
}

/** The on-disk catalog written by `scripts/build-catalog.mjs`. */
export interface CatalogFile {
  version: number;
  generatedAt: string;
  names: NameEntry[];
}

/** A catalog entry as the API returns it, with an absolute image URL. */
export interface NameResponse extends NameEntry {
  image_url: string;
}

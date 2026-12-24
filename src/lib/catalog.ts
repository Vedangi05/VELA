// Starter catalog: downloads ~200 popular US grocery products from Open Food Facts
// (name, brand, size, barcode, front photo) and learns how each looks, on the phone.
// Runs in the background, only on Wi-Fi, about once a month. Photos are deleted
// after learning; only the 4 KB "look" of each product is kept.
//
// Data: Open Food Facts (ODbL), product photos CC BY-SA. Credited in Settings.

import { File, Paths } from 'expo-file-system';
import * as Network from 'expo-network';
import type { SQLiteDatabase } from 'expo-sqlite';
import { CATALOG_CATEGORIES, catalogDue, parseSearch, searchUrl } from './catalogCore';
import { getPreference, setPreference } from './db';
import { lookOf, looksAvailable } from './look';
import { addLook, catalogHasLook, catalogStats, forgetKnownCache, saveCatalogProduct, type CatalogProduct } from './looksDb';

export type CatalogStatus = {
  state: 'idle' | 'running' | 'done' | 'waiting_wifi' | 'unavailable' | 'error';
  learned: number;
  message: string;
};

const HEADERS = { 'User-Agent': 'Vela/0.1 (accessible shopping assistant prototype)' };
const SEARCH_GAP_MS = 6500; // Open Food Facts allows ~10 searches a minute
const PHOTO_GAP_MS = 250;

let status: CatalogStatus = { state: 'idle', learned: 0, message: 'Not started yet.' };
let running = false;
const listeners = new Set<(s: CatalogStatus) => void>();

function setStatus(s: CatalogStatus) {
  status = s;
  listeners.forEach((l) => l(s));
}

export function getCatalogStatus(): CatalogStatus {
  return status;
}

export function onCatalogStatus(listener: (s: CatalogStatus) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function onWifi(): Promise<boolean> {
  try {
    const net = await Network.getNetworkStateAsync();
    return net.type === Network.NetworkStateType.WIFI && net.isInternetReachable !== false;
  } catch {
    return false;
  }
}

/** Learns one product's look from its catalog photo. */
async function learnPhoto(db: SQLiteDatabase, code: string, url: string): Promise<boolean> {
  const file = new File(Paths.cache, `catalog-${code}.jpg`);
  try {
    if (file.exists) file.delete();
    const downloaded = await File.downloadFileAsync(url, file);
    const look = await lookOf(downloaded.uri, null);
    if (!look) return false;
    await addLook(db, { catalogCode: code }, look);
    return true;
  } catch {
    return false;
  } finally {
    try {
      if (file.exists) file.delete();
    } catch {
      // ignore
    }
  }
}

/**
 * Downloads and learns the starter catalog if it's due. Safe to call often:
 * it returns at once if already running, not on Wi-Fi, or recently done.
 * `force` (from Settings) runs it now on any connection.
 */
export async function syncCatalog(db: SQLiteDatabase, force = false): Promise<void> {
  if (running) return;
  running = true;
  try {
    const stats = await catalogStats(db);
    if (!(await looksAvailable())) {
      setStatus({ state: 'unavailable', learned: stats.learned, message: 'Needs the newest Vela build.' });
      return;
    }
    const last = Number(await getPreference(db, 'catalog_synced_at')) || null;
    if (!force && !catalogDue(last, stats.learned)) {
      setStatus({ state: 'done', learned: stats.learned, message: `${stats.learned} products learned.` });
      return;
    }
    if (!force && !(await onWifi())) {
      setStatus({ state: 'waiting_wifi', learned: stats.learned, message: 'Waiting for Wi-Fi to download.' });
      return;
    }

    let learned = stats.learned;
    for (let i = 0; i < CATALOG_CATEGORIES.length; i++) {
      const cat = CATALOG_CATEGORIES[i];
      if (!force && !(await onWifi())) {
        setStatus({ state: 'waiting_wifi', learned, message: 'Paused: waiting for Wi-Fi.' });
        return;
      }
      setStatus({ state: 'running', learned, message: `Learning ${cat.name}…` });
      let products: CatalogProduct[];
      try {
        const res = await fetch(searchUrl(cat.tag), { headers: HEADERS });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        products = parseSearch(await res.json(), cat.name);
      } catch {
        products = [];
      }
      for (const p of products) {
        await saveCatalogProduct(db, p);
        if (p.image_url && !(await catalogHasLook(db, p.code))) {
          if (await learnPhoto(db, p.code, p.image_url)) learned++;
          setStatus({ state: 'running', learned, message: `Learning ${cat.name}…` });
          await sleep(PHOTO_GAP_MS);
        }
      }
      if (i < CATALOG_CATEGORIES.length - 1) await sleep(SEARCH_GAP_MS);
    }
    await setPreference(db, 'catalog_synced_at', String(Date.now()));
    forgetKnownCache();
    setStatus({ state: 'done', learned, message: `${learned} products learned.` });
  } catch {
    setStatus({ state: 'error', learned: status.learned, message: 'Download stopped. I’ll try again later.' });
  } finally {
    running = false;
  }
}

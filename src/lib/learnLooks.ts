// Teaches Vela how one of the shopper's usual products looks: a few photos of the
// package held toward the camera, each turned into a "look" and stored on the phone.

import type { CameraView } from 'expo-camera';
import type { SQLiteDatabase } from 'expo-sqlite';
import { heldLook } from './look';
import { addLook } from './looksDb';
import { snapPhoto } from './photo';

export const LEARN_PHOTOS = 3;

/** Takes a few photos about a second apart; returns how many looks were stored. */
export async function learnLooks(camera: CameraView, db: SQLiteDatabase, usualId: number, photos = LEARN_PHOTOS): Promise<number> {
  let stored = 0;
  for (let i = 0; i < photos; i++) {
    try {
      const snap = await snapPhoto(camera, 640);
      const look = snap ? await heldLook(snap) : null;
      if (look) {
        await addLook(db, { usualId }, look);
        stored++;
      }
    } catch {
      // skip this photo
    }
    if (i < photos - 1) await new Promise((r) => setTimeout(r, 700));
  }
  return stored;
}

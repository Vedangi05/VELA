// On-device "look" of a product: runs the bundled MobileNetV3 model (LiteRT / TFLite)
// on a photo, or on parts of it, and returns 1,024 numbers describing how it looks.
//
// The native engine is loaded lazily and optionally: an older Vela build without it
// (or Expo Go) simply reports "not available" and the app carries on without looks.

import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { decode } from 'jpeg-js';
import type { TfliteModel } from 'react-native-fast-tflite';
import { centerTile, MODEL_SIZE, normalize, shelfTiles, toInputTensor, type Tile, type TilePosition } from './lookCore';
import type { Snap } from './photo';
import { base64ToBytes } from './qualityCore';

export * from './lookCore';

let modelPromise: Promise<TfliteModel | null> | null = null;

function loadModel(): Promise<TfliteModel | null> {
  if (!modelPromise) {
    modelPromise = (async () => {
      try {
        // Both requires throw if this build has no native AI engine.
        const { NitroModules } = require('react-native-nitro-modules');
        if (!NitroModules.hasHybridObject('TfliteModule')) return null;
        const { loadTensorflowModel } = require('react-native-fast-tflite');
        return (await loadTensorflowModel(require('../../assets/models/mobilenet_v3_small_embedder.tflite'), [])) as TfliteModel;
      } catch {
        return null;
      }
    })();
  }
  return modelPromise;
}

/** True when this build of Vela can recognise products by how they look. */
export async function looksAvailable(): Promise<boolean> {
  return (await loadModel()) !== null;
}

/** Start loading the model early (e.g. when the app opens), so the first look is fast. */
export function warmUpLooks(): void {
  void loadModel();
}

/** Runs the model on a 224×224 JPEG given as base64. */
async function lookOfJpeg(model: TfliteModel, b64: string): Promise<Float32Array> {
  const img = decode(base64ToBytes(b64), { useTArray: true, formatAsRGBA: true });
  const input = toInputTensor(img.data as Uint8Array, img.width, img.height);
  const [out] = await model.run([input.buffer as ArrayBuffer]);
  return normalize(new Float32Array(out));
}

/** The look of one part of a photo (or the whole photo when `tile` is null). */
export async function lookOf(uri: string, tile: Tile | null): Promise<Float32Array | null> {
  const model = await loadModel();
  if (!model) return null;
  try {
    let ctx = ImageManipulator.manipulate(uri);
    if (tile) ctx = ctx.crop({ originX: tile.originX, originY: tile.originY, width: tile.width, height: tile.height });
    const ref = await ctx.resize({ width: MODEL_SIZE, height: MODEL_SIZE }).renderAsync();
    const small = await ref.saveAsync({ format: SaveFormat.JPEG, compress: 0.9, base64: true });
    return small.base64 ? await lookOfJpeg(model, small.base64) : null;
  } catch {
    return null;
  }
}

/** Looks of the left / center / right parts of a shelf photo. */
export async function shelfLooks(snap: Snap): Promise<{ position: TilePosition; look: Float32Array }[]> {
  const out: { position: TilePosition; look: Float32Array }[] = [];
  for (const tile of shelfTiles(snap.width, snap.height)) {
    const look = await lookOf(snap.uri, tile);
    if (look) out.push({ position: tile.position, look });
  }
  return out;
}

/** Look of whatever fills the middle of the photo (a held package or a close-up). */
export async function heldLook(snap: Snap): Promise<Float32Array | null> {
  return lookOf(snap.uri, centerTile(snap.width, snap.height));
}

// On-device text reading (OCR): Apple Vision on iPhone, Google ML Kit on Android.
// Runs without internet and costs nothing per use.
//
// The native part comes from `expo-text-extractor`. We load it "optionally" so
// that an older Vela build without it (or Expo Go) keeps working: reading then
// simply reports "not available" and the app falls back to Gemini.

import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { cleanLines, toNativePath } from './ocrCore';

export { cleanLines, toNativePath };

type TextExtractorModule = {
  isSupported?: boolean;
  extractTextFromImage(uri: string): Promise<string[]>;
};

const native = requireOptionalNativeModule<TextExtractorModule>('ExpoTextExtractor');

/** True when this build of Vela can read text on the phone. */
export const ocrAvailable = !!native && native.isSupported !== false && Platform.OS !== 'web';

/**
 * Reads the text in a photo on the phone. Returns the lines found
 * (possibly empty), or null if on-device reading isn't available or failed.
 */
export async function readTextOnDevice(uri: string): Promise<string[] | null> {
  if (!ocrAvailable || !native) return null;
  try {
    const raw = await native.extractTextFromImage(toNativePath(uri, Platform.OS));
    return cleanLines(Array.isArray(raw) ? raw : []);
  } catch {
    return null;
  }
}

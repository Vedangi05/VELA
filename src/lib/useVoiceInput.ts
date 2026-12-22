import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Platform } from 'react-native';
import {
  AudioQuality,
  IOSOutputFormat,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  type RecordingOptions,
} from 'expo-audio';
import { File } from 'expo-file-system';
import { transcribe } from './gemini';
import { createSilenceDetector, type SilenceVerdict } from './silence';
import { clearHeldMessage, setListeningGate, stopSpeaking } from './speech';

// Small, speech-friendly recordings in formats Gemini accepts:
// iPhone → WAV, Android → AAC.
const VOICE_OPTIONS: RecordingOptions = {
  extension: Platform.OS === 'ios' ? '.wav' : '.aac',
  sampleRate: 16000,
  numberOfChannels: 1,
  bitRate: 64000,
  isMeteringEnabled: true, // loudness readings, used to notice when the shopper stops talking
  android: {
    extension: '.aac',
    outputFormat: 'aac_adts',
    audioEncoder: 'aac',
  },
  ios: {
    extension: '.wav',
    outputFormat: IOSOutputFormat.LINEARPCM,
    audioQuality: AudioQuality.HIGH,
    linearPCMBitDepth: 16,
    linearPCMIsBigEndian: false,
    linearPCMIsFloat: false,
  },
  web: { mimeType: 'audio/webm' },
};

const MIME_TYPE = Platform.OS === 'ios' ? 'audio/wav' : 'audio/aac';

/**
 * Tap-to-talk voice input.
 * start() begins recording; stop() ends it and returns what was said as text.
 * (Phase 1 uses Gemini for transcription so it works in Expo Go. A later phase
 * can switch to fully on-device speech recognition.)
 */
export function useVoiceInput() {
  const recorder = useAudioRecorder(VOICE_OPTIONS);
  const recording = useRef(false);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = () => {
    if (poll.current) clearInterval(poll.current);
    poll.current = null;
  };
  useEffect(() => stopPolling, []);

  /**
   * Starts recording. With `onAutoEnd`, Vela listens for the end of speech and calls it
   * ('end' = finished talking, 'no_speech' = nobody spoke).
   */
  const start = useCallback(async (onAutoEnd?: (v: Exclude<SilenceVerdict, 'continue'>) => void) => {
    const perm = await requestRecordingPermissionsAsync();
    if (!perm.granted) throw new Error('mic_denied');
    await stopSpeaking();
    clearHeldMessage();
    setListeningGate(true);
    try {
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
    } catch (e) {
      setListeningGate(false); // never leave Vela silenced
      throw e;
    }
    recording.current = true;

    stopPolling();
    if (onAutoEnd) {
      const detector = createSilenceDetector();
      const startedAt = Date.now();
      poll.current = setInterval(() => {
        if (!recording.current) return stopPolling();
        let level: number | undefined;
        try {
          level = recorder.getStatus().metering;
        } catch {
          level = undefined;
        }
        const verdict = detector.feed(level, Date.now() - startedAt);
        if (verdict !== 'continue') {
          stopPolling();
          onAutoEnd(verdict);
        }
      }, 150);
    }
  }, [recorder]);

  const stop = useCallback(async (): Promise<string> => {
    stopPolling();
    if (!recording.current) return '';
    recording.current = false;
    try {
      await recorder.stop();
      // Switch the audio session back to playback so replies come out of the
      // main speaker on iPhone (not the quiet earpiece).
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
    } finally {
      setListeningGate(false);
    }
    const uri = recorder.uri;
    if (!uri) return '';
    const file = new File(uri);
    try {
      const base64 = await file.base64();
      return await transcribe(base64, MIME_TYPE);
    } finally {
      try {
        file.delete();
      } catch {
        // ignore cleanup errors
      }
    }
  }, [recorder]);

  /** Stops recording and throws the audio away (nobody spoke). */
  const cancel = useCallback(async () => {
    stopPolling();
    if (!recording.current) return;
    recording.current = false;
    try {
      await recorder.stop();
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
      if (recorder.uri) new File(recorder.uri).delete();
    } catch {
      // ignore
    } finally {
      setListeningGate(false);
    }
  }, [recorder]);

  // Stable object, so screens can safely use it in effects.
  return useMemo(() => ({ start, stop, cancel, isRecording: () => recording.current }), [start, stop, cancel]);
}

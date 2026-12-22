import { useCallback, useEffect, useRef, useState } from 'react';
import { hasGeminiKey } from './config';
import { GeminiError } from './gemini';
import { feel, say, stopSpeaking } from './speech';
import { useVoiceInput } from './useVoiceInput';
import { usePrefs } from '../store/prefs';

const MAX_RECORDING_MS = 12000;

/**
 * Voice input for any screen: start() listens, and (with auto-stop on) finishes by
 * itself when the shopper stops talking. The recognized words go to `onText`.
 */
export function useTalk(onText: (text: string) => void | Promise<void>) {
  const voice = useVoiceInput();
  const [listening, setListening] = useState(false);
  const [thinking, setThinking] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const clearTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  const finish = useCallback(async () => {
    clearTimer();
    if (!voice.isRecording()) return;
    setListening(false);
    setThinking(true);
    feel.heard();
    try {
      const text = await voice.stop();
      setThinking(false);
      if (!text.trim()) {
        void say("I didn't catch that. Tap anywhere and try again.");
        return;
      }
      await onTextRef.current(text);
    } catch (e) {
      setThinking(false);
      feel.error();
      void say(e instanceof GeminiError ? e.message : "Sorry, I couldn't hear that.");
    }
  }, [voice]);

  const start = useCallback(async () => {
    if (voice.isRecording()) return;
    if (!hasGeminiKey) {
      void say('Voice needs a Gemini key.');
      return;
    }
    await stopSpeaking();
    try {
      await voice.start(
        usePrefs.getState().prefs.autoStop
          ? (verdict) => {
              if (verdict === 'end') {
                void finish();
                return;
              }
              clearTimer();
              void voice.cancel();
              setListening(false);
              void say("I didn't hear anything. Tap anywhere to try again.");
            }
          : undefined,
      );
      feel.listening();
      setListening(true);
      timer.current = setTimeout(() => void finish(), MAX_RECORDING_MS);
    } catch (e) {
      setListening(false);
      void say(
        e instanceof Error && e.message === 'mic_denied'
          ? 'I need microphone permission. You can turn it on in your phone’s Settings.'
          : "I couldn't start listening. Please try again.",
      );
    }
  }, [finish, voice]);

  /** Tap: start listening, or finish if already listening. */
  const toggle = useCallback(() => {
    if (thinking) return;
    if (voice.isRecording()) void finish();
    else void start();
  }, [finish, start, thinking, voice]);

  // Never leave the microphone on when leaving a screen.
  useEffect(
    () => () => {
      clearTimer();
      void voice.cancel();
    },
    [voice],
  );

  return { listening, thinking, start, toggle };
}

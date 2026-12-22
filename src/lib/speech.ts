import { AccessibilityInfo } from 'react-native';
import * as Speech from 'expo-speech';
import * as Haptics from 'expo-haptics';
import type { VoiceMode } from '../store/prefs';

let speechRate = 1.0;
let voiceMode: VoiceMode = 'auto';
let screenReaderOn = false;
let srSpeakingUntil = 0; // estimated end of the current screen-reader announcement

// While the shopper is talking, Vela must not talk over them (and the microphone
// would hear it). Messages that arrive meanwhile are held, and the latest one is
// spoken as soon as the shopper finishes (the last two, so "Found it!" isn't lost
// behind a later hint).
let listeningGate = false;
let heldMessages: string[] = [];

export function setListeningGate(on: boolean) {
  listeningGate = on;
  if (!on && heldMessages.length) {
    const text = heldMessages.join(' ');
    heldMessages = [];
    setTimeout(() => void say(text), 250);
  }
}

/** Drop held messages (e.g. the shopper's new request makes them outdated). */
export function clearHeldMessage() {
  heldMessages = [];
}

// Track VoiceOver / TalkBack so Vela doesn't talk over it.
AccessibilityInfo.isScreenReaderEnabled()
  .then((on) => {
    screenReaderOn = on;
  })
  .catch(() => {});
AccessibilityInfo.addEventListener('screenReaderChanged', (on) => {
  screenReaderOn = on;
});

export function setSpeechRate(rate: number) {
  speechRate = Math.min(2, Math.max(0.5, rate));
}

export function setVoiceMode(mode: VoiceMode) {
  voiceMode = mode;
}

/** true → speak through VoiceOver/TalkBack instead of Vela's own voice. */
function useScreenReader() {
  return voiceMode === 'screenreader' || (voiceMode === 'auto' && screenReaderOn);
}

/** Rough speaking time, so callers can wait for screen-reader announcements too. */
function estimateMs(text: string) {
  const words = text.trim().split(/\s+/).length;
  return Math.max(800, (words * 380) / speechRate);
}

/** Speaks text out loud, interrupting anything already being said. */
export async function say(text: string): Promise<void> {
  if (listeningGate) {
    if (heldMessages[heldMessages.length - 1] !== text) heldMessages = [...heldMessages, text].slice(-2);
    return;
  }
  if (useScreenReader()) {
    await Speech.stop();
    AccessibilityInfo.announceForAccessibility(text);
    const ms = estimateMs(text);
    srSpeakingUntil = Date.now() + ms;
    await new Promise((r) => setTimeout(r, ms));
    return;
  }
  await Speech.stop();
  return new Promise((resolve) => {
    Speech.speak(text, {
      rate: speechRate,
      onDone: () => resolve(),
      onStopped: () => resolve(),
      onError: () => resolve(),
    });
  });
}

export function stopSpeaking() {
  srSpeakingUntil = 0;
  return Speech.stop();
}

export async function isSpeaking(): Promise<boolean> {
  if (Date.now() < srSpeakingUntil) return true;
  return Speech.isSpeakingAsync();
}

/** Short vibration patterns so the shopper can feel what's happening. */
export const feel = {
  listening: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium),
  heard: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light),
  success: () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success),
  warning: () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning),
  error: () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error),
};

/** Speaks only if Vela isn't already talking — for routine hints that shouldn't interrupt. */
export async function sayIfQuiet(text: string): Promise<boolean> {
  if (listeningGate) return false; // routine hints are simply skipped while the shopper talks
  if (await isSpeaking()) return false;
  void say(text);
  return true;
}

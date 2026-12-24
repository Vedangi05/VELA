import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useNetworkState } from 'expo-network';
import { useIsFocused, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, sizes } from '../components/theme';
import { deleteUsual, describeItem, findUsuals, listUsuals } from '../lib/db';
import { TalkLayer } from '../components/TalkLayer';
import { setSpeechRate } from '../lib/speech';
import type { PrefCommand } from '../lib/prefCommands';
import { askAboutComparison, describeScene, GeminiError, parsePrice } from '../lib/gemini';
import { cheapestIndex, describeOption, optionTitle, summarizeComparison } from '../lib/optionsSpeech';
import { hasGeminiKey } from '../lib/config';
import { HELP_TEXT, optionsQuery, parseIntent } from '../lib/intents';
import { readOnDevice } from '../lib/onDevice';
import { snapPhoto } from '../lib/photo';
import { feel, say, stopSpeaking } from '../lib/speech';
import { useVoiceInput } from '../lib/useVoiceInput';
import { describeSeen, targetFromSeen, useSession } from '../store/session';
import { describePrefs, usePrefs } from '../store/prefs';

const MAX_RECORDING_MS = 12000;

export default function MainScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // Only one screen should use the camera at a time.
  const focused = useIsFocused();
  const camera = useRef<CameraView>(null);
  const [permission, requestPermission] = useCameraPermissions();
  const voice = useVoiceInput();
  const { status, setStatus, turns, addTurn, lastReply } = useSession();
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState('');
  const autoStop = useRef<ReturnType<typeof setTimeout> | null>(null);
  const greeted = useRef(false);
  const network = useNetworkState();
  const offline = network.isInternetReachable === false || network.isConnected === false;
  const prefsLoaded = usePrefs((s) => s.loaded);
  const handsFree = usePrefs((s) => s.prefs.handsFree);

  // Hands-free conversation: listen again after each answer, until paused.
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  const typingRef = useRef(typing);
  typingRef.current = typing;
  const handsFreePaused = useRef(false);
  const quietRounds = useRef(0); // silent listening rounds in a row (hands-free)
  const startListeningRef = useRef<() => void>(() => {});

  const reply = useCallback(
    async (text: string, listenAfter = true, forceListen = false) => {
      addTurn('vela', text);
      setStatus('speaking');
      await say(text);
      setStatus('idle');
      const p = usePrefs.getState().prefs;
      // forceListen: Vela asked a question (e.g. "say yes or no"), so listen once even without hands-free.
      const wantListen = forceListen || (listenAfter && p.handsFree && !handsFreePaused.current);
      if (wantListen && focusedRef.current && !typingRef.current && hasGeminiKey) {
        // Re-check after a moment: the reply may have been followed by opening another screen.
        setTimeout(() => {
          if (focusedRef.current && (forceListen || !handsFreePaused.current)) startListeningRef.current();
        }, 350);
      }
    },
    [addTurn, setStatus],
  );

  // Greet once the camera is ready and preferences are loaded.
  useEffect(() => {
    if (permission?.granted && prefsLoaded && !greeted.current) {
      greeted.current = true;
      const p = usePrefs.getState().prefs;
      let greeting = hasGeminiKey
        ? p.handsFree
          ? 'Vela is ready, and listening. What do you need?'
          : 'Vela is ready. Tap anywhere on the screen and talk to me. Say help to hear what I can do.'
        : 'Vela is ready. Voice needs a Gemini key, so for now, use Type instead.';
      if (!p.onboarded) {
        greeting += ' Tip: tell me about your diet, for example say: I am vegetarian, or I am allergic to nuts. I’ll remember it.';
        void usePrefs.getState().update(db, { onboarded: true });
      }
      void reply(greeting);
    }
  }, [db, permission?.granted, prefsLoaded, reply]);

  // Ask for the camera automatically: the phone's own permission dialog works with
  // VoiceOver/TalkBack, so there's no button to find first.
  const askedCamera = useRef(false);
  useEffect(() => {
    if (!permission || permission.granted || askedCamera.current) return;
    askedCamera.current = true;
    if (permission.canAskAgain) {
      void say('Welcome to Vela. I need your camera to read products for you. Please allow camera access.');
      void requestPermission();
    } else {
      void say(
        'Camera access is turned off for this app. To turn it on, open your phone’s Settings app, find this app, and allow Camera.',
      );
    }
  }, [permission, requestPermission]);

  // Spoken yes/no confirmations (e.g. before deleting), since a blind shopper can't see a dialog.
  const pendingConfirm = useRef<{ action: () => Promise<void> } | null>(null);

  // Tell the shopper once when the connection drops or returns.
  const wasOffline = useRef(false);
  useEffect(() => {
    if (offline && !wasOffline.current) {
      wasOffline.current = true;
      void say('No internet connection. Barcode scanning still works. Voice and label reading will come back when you’re online.');
    } else if (!offline && wasOffline.current) {
      wasOffline.current = false;
      void say('Back online.');
    }
  }, [offline]);

  /** Phase 4: opens the shelf comparison for a request like "vegetarian pizzas under $6". */
  const openOptions = useCallback(
    (raw: string) => {
      const q = optionsQuery(raw);
      addTurn('vela', q ? `Looking at options for: ${q}` : 'Looking at the options on this shelf.');
      setStatus('idle');
      router.push({ pathname: '/options', params: { q } });
    },
    [addTurn, router, setStatus],
  );

  /** Changes preferences by voice ("I'm vegetarian", "speak faster", …) and confirms out loud. */
  const applyPref = useCallback(
    async (cmd: PrefCommand) => {
      const { prefs, update } = usePrefs.getState();
      switch (cmd.type) {
        case 'diet': {
          const has = prefs.diets.includes(cmd.diet);
          const diets = cmd.on ? (has ? prefs.diets : [...prefs.diets, cmd.diet]) : prefs.diets.filter((d) => d !== cmd.diet);
          await update(db, { diets });
          await reply(
            cmd.on
              ? `Got it. I’ll keep ${cmd.diet} in mind for alternatives and options.`
              : `Okay, I removed ${cmd.diet} from your preferences.`,
          );
          return;
        }
        case 'avoid': {
          const list = prefs.avoid ? prefs.avoid.split(',').map((x) => x.trim()).filter(Boolean) : [];
          if (!list.some((x) => x.toLowerCase() === cmd.text.toLowerCase())) list.push(cmd.text);
          await update(db, { avoid: list.join(', ') });
          await reply(`Okay, I’ll avoid ${cmd.text}.`);
          return;
        }
        case 'clear':
          await update(db, { diets: [], avoid: '', budget: 'balanced' });
          await reply('Your food preferences are cleared.');
          return;
        case 'speed':
          await update(db, { speechRate: cmd.rate });
          setSpeechRate(cmd.rate);
          await reply(cmd.rate > 1 ? 'Okay, I’ll speak faster. Is this better?' : cmd.rate < 1 ? 'Okay, I’ll speak slower. Is this better?' : 'Back to normal speed.');
          return;
        case 'handsFree':
          handsFreePaused.current = false;
          await update(db, { handsFree: cmd.on, ...(cmd.on ? { autoStop: true } : {}) });
          await reply(
            cmd.on
              ? 'Hands-free is on. After I answer, I’ll listen again. Say stop listening to pause.'
              : 'Hands-free is off. Tap anywhere when you want to talk.',
          );
          return;
        case 'budget':
          await update(db, { budget: cmd.budget });
          await reply(cmd.budget === 'value' ? 'Okay, I’ll put the best value first.' : 'Okay, price won’t matter.');
          return;
      }
    },
    [db, reply],
  );

  /** Decides what to do with what the shopper said. */
  const handle = useCallback(
    async (said: string) => {
      const text = said.trim();
      if (!text) {
        await reply("I didn't hear anything. Tap anywhere and try again.");
        return;
      }
      addTurn('shopper', text);
      const intent = parseIntent(text);
      setStatus('thinking');

      // Answering a yes/no question Vela just asked?
      const pending = pendingConfirm.current;
      pendingConfirm.current = null;
      if (pending && (intent.type === 'yes' || intent.type === 'no')) {
        if (intent.type === 'yes') await pending.action();
        else await reply('Okay, I’ve kept it.');
        return;
      }

      try {
        switch (intent.type) {
          case 'stop':
            handsFreePaused.current = true;
            await stopSpeaking();
            setStatus('idle');
            return;

          case 'stop_listening':
            handsFreePaused.current = true;
            await reply('Okay. Tap anywhere when you need me.', false);
            return;

          case 'my_prefs': {
            const p = usePrefs.getState().prefs;
            await reply(`Your preferences: ${describePrefs(p)}. You can change them in Settings.`);
            return;
          }

          case 'open_settings':
            addTurn('vela', 'Opening settings.');
            setStatus('idle');
            router.push('/settings');
            return;

          case 'repeat':
            await reply(lastReply || "I haven't said anything yet.");
            return;

          case 'help':
            await reply(HELP_TEXT);
            return;

          case 'list_usuals': {
            const items = await listUsuals(db);
            if (items.length === 0) {
              await reply("You haven't saved any usual items yet. Say: save my usual.");
            } else {
              const spoken = items.map((i) => `${i.category}: ${describeItem(i)}`).join('. ');
              await reply(`You have ${items.length} usual ${items.length === 1 ? 'item' : 'items'}. ${spoken}.`);
            }
            return;
          }

          case 'find_usual': {
            if (!intent.query) {
              await reply('Which usual? For example, say: find my usual coffee.');
              return;
            }
            const matches = await findUsuals(db, intent.query);
            if (matches.length === 0) {
              feel.warning();
              await reply(
                `I don't have a usual ${intent.query} saved yet. Say: save my usual, to add it.`,
              );
              return;
            }
            feel.success();
            const top = matches[0];
            addTurn('vela', `Starting the search for your ${describeItem(top)}.`);
            setStatus('idle');
            // The search screen speaks its own instructions.
            router.push({ pathname: '/search', params: { id: String(top.id) } });
            return;
          }

          case 'save_usual':
            addTurn('vela', intent.category ? `Saving your usual ${intent.category}.` : 'Saving a usual item.');
            setStatus('idle');
            // Voice-only flow: show the barcode or label, Vela saves it (the screen speaks its own instructions).
            router.push({ pathname: '/remember', params: { category: intent.category } });
            return;

          case 'learn_look': {
            const match = (await findUsuals(db, intent.query))[0];
            if (!match) {
              await reply(`I don’t have a usual ${intent.query} saved. Say: save my usual ${intent.query}, first.`);
              return;
            }
            addTurn('vela', `Learning how your ${match.name} looks.`);
            setStatus('idle');
            router.push({ pathname: '/remember', params: { learnId: String(match.id) } });
            return;
          }

          case 'forget_usual': {
            if (!intent.query) {
              await reply('Which one? For example, say: forget my usual coffee.');
              return;
            }
            const match = (await findUsuals(db, intent.query))[0];
            if (!match) {
              await reply(`I don’t have a usual ${intent.query} saved.`);
              return;
            }
            pendingConfirm.current = {
              action: async () => {
                await deleteUsual(db, match.id);
                await reply(`Deleted your usual ${match.category}.`);
              },
            };
            await reply(`Delete your usual ${match.category}, ${describeItem(match)}? Say yes or no.`, false, true);
            return;
          }

          case 'yes':
          case 'no':
            await reply('Okay.');
            return;

          case 'pref':
            await applyPref(intent.cmd);
            return;

          case 'describe': {
            if (!camera.current) {
              await reply('The camera is not ready yet.');
              return;
            }
            const snap = await snapPhoto(camera.current);
            if (!snap) {
              await reply("I couldn't take a picture. Try again.");
              return;
            }
            let answer: string;
            try {
              answer = await describeScene(snap.base64, intent.question);
            } catch (e) {
              // AI unavailable (limit reached, no internet): read the text on the phone instead.
              const read = await readOnDevice(snap);
              if (read.lines && read.lines.length > 0) {
                await reply(`I couldn’t reach the AI, but I can read: ${read.lines.slice(0, 6).join(', ')}.`);
                return;
              }
              throw e;
            }
            await reply(answer);
            return;
          }

          case 'show_options':
            openOptions(intent.query);
            return;

          case 'read_options': {
            const c = useSession.getState().comparison;
            await reply(c ? summarizeComparison(c) : 'I haven’t compared any options yet. Ask me something like: what pasta sauces here are under 5 dollars.');
            return;
          }

          case 'options_cheapest': {
            const c = useSession.getState().comparison;
            if (!c) {
              openOptions(text);
              return;
            }
            const i = cheapestIndex(c.options, parsePrice);
            await reply(
              i < 0
                ? 'I couldn’t read enough prices to tell. Try scanning again, closer to the price tags.'
                : `The cheapest is option ${i + 1}: ${optionTitle(c.options[i])}, at ${c.options[i].price}.`,
            );
            return;
          }

          case 'ask_options': {
            const c = useSession.getState().comparison;
            if (!c) {
              await reply('I haven’t compared any options yet. Ask me something like: what cereals here are under 4 dollars.');
              return;
            }
            await reply(await askAboutComparison(intent.question, c));
            return;
          }

          case 'option_details': {
            const c = useSession.getState().comparison;
            const o = c?.options[intent.index];
            await reply(o ? describeOption(o, intent.index) : `I don’t have an option ${intent.index + 1}.`);
            return;
          }

          case 'help_get': {
            const target = useSession.getState().target;
            if (!target) {
              await reply('Which product? First say, find my usual coffee, or pick one of the options I offer.');
              return;
            }
            addTurn('vela', `Guiding you to ${target.label}.`);
            setStatus('idle');
            router.push('/get');
            return;
          }

          case 'pick_option': {
            const { options, setTarget } = useSession.getState();
            const option = options[intent.index];
            if (!option) {
              await reply(
                options.length
                  ? `I only offered ${options.length} ${options.length === 1 ? 'option' : 'options'}.`
                  : 'I haven’t offered any options yet.',
              );
              return;
            }
            setTarget(targetFromSeen(option));
            addTurn('vela', `Guiding you to option ${intent.index + 1}: ${describeSeen(option)}.`);
            setStatus('idle');
            router.push('/get');
            return;
          }

          default: {
            // A question about the options compared earlier this trip?
            const c = useSession.getState().comparison;
            if (c && hasGeminiKey && Date.now() - c.at < 45 * 60 * 1000) {
              await reply(await askAboutComparison(text, c));
              return;
            }
            await reply(`Sorry, I didn't understand "${text}". Say help to hear what I can do.`);
          }
        }
      } catch (e) {
        feel.error();
        await reply(e instanceof GeminiError ? e.message : 'Something went wrong. Please try again.');
      }
    },
    [addTurn, applyPref, db, lastReply, openOptions, reply, router, setStatus],
  );

  const stopListening = useCallback(async () => {
    quietRounds.current = 0;
    if (autoStop.current) clearTimeout(autoStop.current);
    autoStop.current = null;
    if (!voice.isRecording()) return;
    feel.heard();
    setStatus('thinking');
    try {
      const text = await voice.stop();
      await handle(text);
    } catch (e) {
      feel.error();
      await reply(e instanceof GeminiError ? e.message : "Sorry, I couldn't hear that.");
    }
  }, [handle, reply, setStatus, voice]);

  /** Starts listening; with auto-stop on, Vela ends the turn when you stop talking. */
  const startListening = useCallback(async () => {
    if (voice.isRecording() || useSession.getState().status === 'thinking') return;
    const p = usePrefs.getState().prefs;
    try {
      await voice.start(
        p.autoStop
          ? (verdict) => {
              if (verdict === 'end') {
                void stopListening();
                return;
              }
              // Nobody spoke.
              if (autoStop.current) clearTimeout(autoStop.current);
              void voice.cancel();
              setStatus('idle');
              if (usePrefs.getState().prefs.handsFree) {
                // Quiet moment: keep listening a little longer (no AI is used while it's quiet),
                // then pause so the battery and microphone aren't on forever.
                quietRounds.current += 1;
                if (quietRounds.current < 4 && focusedRef.current && !handsFreePaused.current) {
                  setTimeout(() => startListeningRef.current(), 200);
                } else {
                  quietRounds.current = 0;
                  handsFreePaused.current = true;
                  feel.warning();
                  void reply('I’ll stop listening for now. Tap anywhere on the screen when you need me.', false);
                }
              } else {
                void reply("I didn't hear anything. Tap anywhere and try again.", false);
              }
            }
          : undefined,
      );
      feel.listening();
      setStatus('listening');
      autoStop.current = setTimeout(stopListening, MAX_RECORDING_MS);
    } catch (e) {
      setStatus('idle');
      await reply(
        e instanceof Error && e.message === 'mic_denied'
          ? 'I need microphone permission to hear you. You can turn it on in your phone’s Settings.'
          : "I couldn't start listening. Please try again.",
        false,
      );
    }
  }, [reply, setStatus, stopListening, voice]);
  startListeningRef.current = () => void startListening();

  const onTalkPress = useCallback(async () => {
    if (status === 'listening') {
      await stopListening();
      return;
    }
    if (status === 'thinking') return;
    if (!hasGeminiKey) {
      await reply('Voice needs a Gemini key. Add it to the .env file, or use Type instead.', false);
      return;
    }
    if (offline) {
      await reply('I’m offline, so I can’t understand speech right now. Barcode scanning in My usuals still works.', false);
      return;
    }
    handsFreePaused.current = false; // a tap resumes hands-free mode
    quietRounds.current = 0;
    await stopSpeaking();
    await startListening();
  }, [offline, reply, startListening, status, stopListening]);

  const submitTyped = useCallback(() => {
    const t = typed;
    setTyped('');
    if (t.trim()) handle(t);
  }, [handle, typed]);

  // ---- Permission screens ----
  if (!permission) {
    return <View style={styles.center}><ActivityIndicator color={colors.accent} size="large" /></View>;
  }
  if (!permission.granted) {
    return (
      // The whole screen is the button, so there's nothing to search for.
      <Pressable
        style={[styles.center, { padding: 24 }]}
        onPress={requestPermission}
        accessibilityRole="button"
        accessibilityLabel="Allow camera. Vela needs your camera to read products for you."
        accessibilityHint="Double tap to allow camera access."
      >
        <Text style={styles.title} accessibilityRole="header">Welcome to Vela</Text>
        <Text style={styles.body}>
          Vela needs your camera to read products and shelves for you.
        </Text>
        <View style={styles.primaryButton}>
          <Text style={styles.primaryButtonText}>Tap anywhere to allow camera</Text>
        </View>
      </Pressable>
    );
  }

  const label =
    status === 'listening' ? (handsFree || usePrefs.getState().prefs.autoStop ? 'Listening…' : 'Listening… tap to stop')
    : status === 'thinking' ? 'Thinking…'
    : status === 'speaking' ? 'Tap to talk (interrupts)'
    : 'Tap to talk';

  const buttonColor =
    status === 'listening' ? colors.listening : status === 'thinking' ? colors.thinking : colors.accent;

  const recent = turns.slice(-4);

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      onMagicTap={() => void onTalkPress()}
    >
      <CameraView ref={camera} style={StyleSheet.absoluteFill} facing="back" animateShutter={false} active={focused} />
      <TalkLayer
        onPress={() => void onTalkPress()}
        listening={status === 'listening'}
        thinking={status === 'thinking'}
        hint='Say "find my usual coffee", "show me my options", or "help".'
      />

      {/* Top bar */}
      <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
        <Text style={styles.brand} accessibilityRole="header">Vela</Text>
        <View style={styles.topActions}>
          <Pressable
            style={styles.chip}
            onPress={() => router.push('/usuals')}
            accessibilityRole="button"
            accessibilityLabel="My usual items"
          >
            <Text style={styles.chipText}>My usuals</Text>
          </Pressable>
          <Pressable
            style={styles.chip}
            onPress={() => router.push('/settings')}
            accessibilityRole="button"
            accessibilityLabel="Settings"
          >
            <Text style={styles.chipText}>Settings</Text>
          </Pressable>
        </View>
      </View>
      {offline && (
        <View style={[styles.offline, { top: insets.top + 70 }]} accessible accessibilityLabel="Offline. Barcode scanning still works.">
          <Text style={styles.offlineText}>Offline · barcode scanning still works</Text>
        </View>
      )}

      {/* Conversation + controls */}
      <View style={[styles.bottom, { paddingBottom: insets.bottom + 12 }]}>
        <ScrollView style={styles.transcript} contentContainerStyle={{ gap: 6 }}>
          {recent.length === 0 ? (
            <Text style={styles.hint}>Try: “find my usual coffee” or “what is in front of me”.</Text>
          ) : (
            recent.map((t) => (
              <Text key={t.id} style={t.role === 'vela' ? styles.velaText : styles.shopperText}>
                {t.role === 'vela' ? '' : 'You: '}
                {t.text}
              </Text>
            ))
          )}
        </ScrollView>

        {typing && (
          <View style={styles.typeRow}>
            <TextInput
              style={styles.input}
              value={typed}
              onChangeText={setTyped}
              onSubmitEditing={submitTyped}
              placeholder="Type a request…"
              placeholderTextColor={colors.muted}
              returnKeyType="send"
              autoFocus
              accessibilityLabel="Type a request"
            />
            <Pressable style={styles.sendButton} onPress={submitTyped} accessibilityRole="button" accessibilityLabel="Send">
              <Text style={styles.primaryButtonText}>Send</Text>
            </Pressable>
          </View>
        )}

        <Pressable
          style={[styles.talkButton, { backgroundColor: buttonColor }]}
          onPress={onTalkPress}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={
            usePrefs.getState().prefs.autoStop
              ? 'Talk to Vela. It stops listening when you finish speaking.'
              : 'Talk to Vela. Tap again when you finish speaking.'
          }
        >
          {status === 'thinking' ? (
            <ActivityIndicator color={colors.accentText} size="large" />
          ) : (
            <Text style={styles.talkText}>{label}</Text>
          )}
        </Pressable>

        <Pressable
          onPress={() => setTyping((v) => !v)}
          style={styles.linkButton}
          accessibilityRole="button"
          accessibilityLabel={typing ? 'Hide keyboard input' : 'Type instead'}
        >
          <Text style={styles.linkText}>{typing ? 'Hide typing' : 'Type instead'}</Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg, gap: 16 },
  title: { color: colors.text, fontSize: 32, fontWeight: '800' },
  body: { color: colors.muted, fontSize: sizes.text, textAlign: 'center', lineHeight: 28 },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 16,
    paddingBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.panel,
  },
  brand: { color: colors.accent, fontSize: 28, fontWeight: '900', letterSpacing: 1 },
  topActions: { flexDirection: 'row', gap: 8 },
  offline: { position: 'absolute', left: 16, right: 16, backgroundColor: colors.danger, borderRadius: 12, padding: 10 },
  offlineText: { color: colors.accentText, fontSize: sizes.small, fontWeight: '800', textAlign: 'center' },
  chip: {
    minHeight: 48,
    paddingHorizontal: 14,
    borderRadius: 24,
    borderWidth: 2,
    borderColor: colors.accent,
    justifyContent: 'center',
  },
  chipText: { color: colors.accent, fontSize: sizes.small + 2, fontWeight: '700' },
  bottom: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 16,
    paddingTop: 12,
    backgroundColor: colors.panel,
    gap: 10,
  },
  transcript: { maxHeight: 180 },
  hint: { color: colors.muted, fontSize: sizes.small + 1 },
  velaText: { color: colors.text, fontSize: sizes.text, lineHeight: 27, fontWeight: '600' },
  shopperText: { color: colors.muted, fontSize: sizes.small + 1 },
  typeRow: { flexDirection: 'row', gap: 8 },
  input: {
    flex: 1,
    minHeight: 52,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: colors.border,
    backgroundColor: colors.panelSolid,
    color: colors.text,
    fontSize: sizes.text,
    paddingHorizontal: 14,
  },
  sendButton: {
    minHeight: 52,
    paddingHorizontal: 18,
    borderRadius: 12,
    backgroundColor: colors.accent,
    justifyContent: 'center',
  },
  talkButton: {
    height: 96,
    borderRadius: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  talkText: { color: colors.accentText, fontSize: sizes.big, fontWeight: '900' },
  linkButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  linkText: { color: colors.accent, fontSize: sizes.small + 1, fontWeight: '700', textDecorationLine: 'underline' },
  primaryButton: {
    minHeight: sizes.touch,
    paddingHorizontal: 32,
    borderRadius: 32,
    backgroundColor: colors.accent,
    justifyContent: 'center',
  },
  primaryButtonText: { color: colors.accentText, fontSize: sizes.text, fontWeight: '800' },
});

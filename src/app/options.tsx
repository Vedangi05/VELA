import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, sizes } from '../components/theme';
import { hasGeminiKey } from '../lib/config';
import { askAboutComparison, compareShelf, GeminiError, type ShelfComparison } from '../lib/gemini';
import { parseScreenCommand } from '../lib/screenCommands';
import { useTalk } from '../lib/useTalk';
import { TalkLayer } from '../components/TalkLayer';
import { describeOption, optionFacts, optionTitle, optionWhere, summarizeComparison } from '../lib/optionsSpeech';
import { snapForAI } from '../lib/photo';
import { feel, say, stopSpeaking } from '../lib/speech';
import { targetFromSeen, useSession } from '../store/session';

const SHOTS = 3; // photos per scan (sent together in ONE Gemini call)
const SHOT_GAP_MS = 2000; // time to move the phone between photos

type Phase = 'intro' | 'capturing' | 'thinking' | 'results' | 'error';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default function OptionsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { q } = useLocalSearchParams<{ q?: string }>();
  const query = (q ?? '').trim();
  const [permission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const { setComparison, setOptions, setTarget, addSeen } = useSession();

  const [phase, setPhase] = useState<Phase>('intro');
  const [status, setStatus] = useState('Getting ready…');
  const [shot, setShot] = useState(0);
  const [result, setResult] = useState<ShelfComparison | null>(null);
  const ready = useRef(false);
  const run = useRef(0); // increments to cancel an in-progress scan

  const announce = useCallback(async (text: string) => {
    setStatus(text);
    await say(text);
  }, []);

  const scan = useCallback(async () => {
    const myRun = ++run.current;
    const alive = () => run.current === myRun;
    setResult(null);
    setShot(0);

    if (!hasGeminiKey) {
      setPhase('error');
      void announce('Comparing options needs a Gemini key. Add it to the .env file.');
      return;
    }

    setPhase('intro');
    await announce(
      (query ? `Let’s look at: ${query}. ` : 'Let’s see your options. ') +
        `Point the camera at the shelf. I’ll take ${SHOTS} pictures while you move slowly from left to right.`,
    );
    // Wait for the camera if it isn't ready yet.
    for (let i = 0; i < 20 && !ready.current; i++) await sleep(150);
    if (!alive() || !camera.current) return;

    setPhase('capturing');
    const photos: string[] = [];
    for (let i = 0; i < SHOTS; i++) {
      if (!alive() || !camera.current) return;
      setShot(i + 1);
      setStatus(`Picture ${i + 1} of ${SHOTS}${i < SHOTS - 1 ? '… keep moving slowly' : ''}`);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      try {
        const p = await snapForAI(camera.current, 1280);
        if (p) photos.push(p);
      } catch {
        // skip a failed shot
      }
      if (i < SHOTS - 1) await sleep(SHOT_GAP_MS);
    }
    if (!alive()) return;
    if (photos.length === 0) {
      setPhase('error');
      void announce('I couldn’t take any pictures. Please try again.');
      return;
    }

    setPhase('thinking');
    setStatus('Reading the labels and prices…');
    void say('Got it. Reading the labels and prices.');
    try {
      const c = await compareShelf(photos, query);
      if (!alive()) return;
      setResult(c);
      setComparison(c);
      setOptions(c.options.map((o) => ({ ...o, why: o.note ?? '' })));
      addSeen(c.options);
      setPhase('results');
      feel.success();
      void announce(summarizeComparison(c));
    } catch (e) {
      if (!alive()) return;
      setPhase('error');
      feel.error();
      void announce(e instanceof GeminiError ? e.message : 'I couldn’t compare the options. Please try again.');
    }
  }, [addSeen, announce, query, setComparison, setOptions]);

  useEffect(() => {
    void scan();
    return () => {
      run.current++; // cancel
      void stopSpeaking();
    };
  }, [scan]);

  const getOption = (i: number) => {
    const o = result?.options[i];
    if (!o) return;
    void stopSpeaking();
    setTarget(targetFromSeen(o, optionWhere(o)));
    router.replace('/get');
  };

  const readOne = (i: number) => {
    const o = result?.options[i];
    if (o) void announce(describeOption(o, i));
  };

  const done = () => {
    run.current++;
    void stopSpeaking();
    router.back();
  };

  // ---- Voice commands (tap anywhere to talk) ----
  const helpText = () =>
    result?.options.length
      ? `Say: get option 1${result.options.length > 1 ? ` to ${result.options.length}` : ''}. Tell me about option 2. ` +
        'Ask a question like: which is cheapest. Or say scan again, or done.'
      : 'Say scan again, or done.';

  // Plain function on purpose: useTalk always calls the latest version.
  const onCommand = async (text: string) => {
    const c = parseScreenCommand(text);
    switch (c.type) {
      case 'done':
        return done();
      case 'help':
        return void announce(helpText());
      case 'again':
        return void scan();
      case 'repeat':
        return void announce(result ? summarizeComparison(result) : status);
      case 'option':
      case 'get':
        if (!result?.options.length) return void announce('I don’t have any options yet. Say scan again.');
        if (c.type === 'get') return void announce('Which one? Say, get option 1, 2 or 3.');
        if (!result.options[c.index]) return void announce(`There’s no option ${c.index + 1}.`);
        return getOption(c.index);
      case 'details':
        if (!result?.options[c.index]) return void announce(`There’s no option ${c.index + 1}.`);
        return readOne(c.index);
      default:
        // Any other question is answered from what Vela read on the shelf.
        if (result?.options.length) {
          try {
            return void announce(await askAboutComparison(text, result));
          } catch (e) {
            return void announce(e instanceof GeminiError ? e.message : 'I couldn’t answer that. Please try again.');
          }
        }
        return void announce(`Sorry, I didn’t get that. ${helpText()}`);
    }
  };
  const talk = useTalk(onCommand);

  if (!permission?.granted) {
    return (
      <View style={styles.center}>
        <Text style={styles.statusText}>Camera permission is needed.</Text>
        <Big label="Back" onPress={done} kind="secondary" />
      </View>
    );
  }

  const busy = phase === 'intro' || phase === 'capturing' || phase === 'thinking';

  return (
    <View style={styles.root} onMagicTap={talk.toggle} onAccessibilityEscape={done}>
      <CameraView
        ref={camera}
        style={StyleSheet.absoluteFill}
        facing="back"
        animateShutter={false}
        onCameraReady={() => {
          ready.current = true;
        }}
      />
      <TalkLayer
        onPress={talk.toggle}
        listening={talk.listening}
        thinking={talk.thinking}
        hint='Say "get option 2", "which is cheapest", "scan again", or "done".'
      />

      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <Text style={styles.headerLabel}>
          {phase === 'results' ? 'YOUR OPTIONS' : phase === 'capturing' ? `SCANNING · ${shot}/${SHOTS}` : 'SHOW ME MY OPTIONS'}
        </Text>
        <Text style={styles.headerTitle} accessibilityRole="header" numberOfLines={2}>
          {result?.understood ?? (query || 'What’s on this shelf')}
        </Text>
      </View>

      <View style={[styles.bottom, { paddingBottom: insets.bottom + 12 }, phase === 'results' && styles.bottomTall]}>
        {phase !== 'results' && (
          <View style={styles.statusRow} accessible accessibilityLabel={status}>
            {busy && <ActivityIndicator color={colors.accent} />}
            <Text style={styles.statusText}>{status}</Text>
          </View>
        )}

        {phase === 'results' && result && (
          <ScrollView contentContainerStyle={{ gap: 10 }}>
            {result.options.length === 0 && <Text style={styles.statusText}>{status}</Text>}
            {result.options.map((o, i) => (
              <Pressable
                key={i}
                style={styles.card}
                onPress={() => getOption(i)}
                onLongPress={() => readOne(i)}
                accessibilityRole="button"
                accessibilityLabel={describeOption(o, i)}
                accessibilityHint="Double tap to be guided to it."
              >
                <View style={styles.cardTop}>
                  <Text style={styles.cardNumber}>{i + 1}</Text>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.cardTitle}>{optionTitle(o)}</Text>
                    <Text style={styles.cardFacts}>{optionFacts(o)}</Text>
                  </View>
                  {o.onSale && <Text style={styles.sale}>SALE</Text>}
                </View>
                {o.note ? <Text style={styles.cardNote}>{o.note}</Text> : null}
                <Text style={styles.cardGet}>
                  {optionWhere(o) ? `${optionWhere(o)} · ` : ''}Get this one ›
                </Text>
              </Pressable>
            ))}
            {(result.differences || result.deals || result.somethingNew) && (
              <View style={styles.summary} accessible>
                {result.differences ? <Text style={styles.summaryText}>• {result.differences}</Text> : null}
                {result.deals ? <Text style={styles.summaryText}>• Deal: {result.deals}</Text> : null}
                {result.somethingNew ? <Text style={styles.summaryText}>• Also: {result.somethingNew}</Text> : null}
              </View>
            )}
          </ScrollView>
        )}

        {(phase === 'results' || phase === 'error') && (
          <View style={styles.row}>
            <Big label="Scan again" onPress={() => void scan()} kind="secondary" />
            <Big label="Done" onPress={done} kind="primary" />
          </View>
        )}
        {busy && <Big label="Cancel" onPress={done} kind="secondary" />}
      </View>
    </View>
  );
}

function Big(props: { label: string; onPress: () => void; kind: 'primary' | 'secondary' }) {
  const primary = props.kind === 'primary';
  return (
    <Pressable
      style={[styles.bigButton, primary ? styles.primary : styles.secondary]}
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={props.label}
    >
      <Text style={primary ? styles.primaryText : styles.secondaryText}>{props.label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, backgroundColor: colors.bg, padding: 24 },
  header: { position: 'absolute', top: 0, left: 0, right: 0, paddingHorizontal: 16, paddingBottom: 12, backgroundColor: colors.panel },
  headerLabel: { color: colors.accent, fontSize: sizes.small - 2, fontWeight: '900', letterSpacing: 1.5 },
  headerTitle: { color: colors.text, fontSize: sizes.big - 2, fontWeight: '800', marginTop: 2 },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, padding: 16, gap: 12, backgroundColor: colors.panel },
  bottomTall: { top: '42%', backgroundColor: colors.bg },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56 },
  statusText: { flex: 1, color: colors.text, fontSize: sizes.text, lineHeight: 28, fontWeight: '600' },
  card: { backgroundColor: colors.panelSolid, borderRadius: 16, padding: 14, borderWidth: 1, borderColor: colors.border, gap: 6 },
  cardTop: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  cardNumber: { color: colors.accentText, backgroundColor: colors.accent, width: 36, height: 36, borderRadius: 18, textAlign: 'center', lineHeight: 36, fontSize: sizes.text, fontWeight: '900', overflow: 'hidden' },
  cardTitle: { color: colors.text, fontSize: sizes.text, fontWeight: '800' },
  cardFacts: { color: colors.accent, fontSize: sizes.small + 1, fontWeight: '700', marginTop: 2 },
  cardNote: { color: colors.muted, fontSize: sizes.small, lineHeight: 22 },
  cardGet: { color: colors.accent, fontSize: sizes.small, fontWeight: '800' },
  sale: { color: colors.accentText, backgroundColor: colors.success, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, fontWeight: '900', fontSize: sizes.small - 2, overflow: 'hidden' },
  summary: { backgroundColor: colors.panelSolid, borderRadius: 16, padding: 14, gap: 6, borderWidth: 1, borderColor: colors.border },
  summaryText: { color: colors.text, fontSize: sizes.small + 1, lineHeight: 23 },
  row: { flexDirection: 'row', gap: 10 },
  bigButton: { flex: 1, minHeight: 64, borderRadius: 18, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  primary: { backgroundColor: colors.accent },
  primaryText: { color: colors.accentText, fontSize: sizes.text, fontWeight: '900', textAlign: 'center' },
  secondary: { borderWidth: 2, borderColor: colors.accent },
  secondaryText: { color: colors.accent, fontSize: sizes.text, fontWeight: '800', textAlign: 'center' },
});

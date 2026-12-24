import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, sizes } from '../components/theme';
import { hasGeminiKey } from '../lib/config';
import { describeItem, getUsual, setUsualBarcode, type UsualItem } from '../lib/db';
import { checkShelf, GeminiError, suggestAlternatives, type Alternative, type Position } from '../lib/gemini';
import { compareProduct, horizontalCue } from '../lib/matching';
import { lookupBarcode } from '../lib/openFoodFacts';
import { matchLabel } from '../lib/labelMatch';
import { ocrAvailable } from '../lib/ocr';
import { readOnDevice } from '../lib/onDevice';
import { findInTiles, looksAvailable, shelfLooks } from '../lib/look';
import { knownProducts, looksForUsual, othersThan } from '../lib/looksDb';
import { snapForAI, snapPhoto } from '../lib/photo';
import { feel, say, sayIfQuiet, stopSpeaking } from '../lib/speech';
import { parseScreenCommand } from '../lib/screenCommands';
import { useTalk } from '../lib/useTalk';
import { TalkLayer } from '../components/TalkLayer';
import { describeSeen, targetFromSeen, targetFromUsual, useSession } from '../store/session';

// How often to take a shelf photo. With on-device reading (phase 2) the phone reads
// labels itself, so we can look more often; Gemini is only asked when the phone
// can't decide, and at most every GEMINI_GAP_MS to stay within the free limits.
const VISION_INTERVAL_MS = ocrAvailable ? 2500 : 5000;
const GEMINI_GAP_MS = ocrAvailable ? 10000 : 5000;
// After this long without finding it, Vela offers alternatives.
const OFFER_ALTERNATIVES_AFTER_MS = 60000;
// Minimum gap between routine spoken hints.
const HINT_GAP_MS = 12000;
// Ignore the same barcode for this long once handled.
const BARCODE_REPEAT_MS = 4000;

type Phase = 'loading' | 'searching' | 'found' | 'alternatives_loading' | 'alternatives' | 'missing';

const positionWords: Record<Position, string> = {
  left: 'on the left',
  center: 'in the center',
  right: 'on the right',
  top: 'near the top',
  bottom: 'near the bottom',
  'top-left': 'at the top left',
  'top-right': 'at the top right',
  'bottom-left': 'at the bottom left',
  'bottom-right': 'at the bottom right',
};

export default function SearchScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [permission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const { addSeen, setTarget, setOptions } = useSession();

  const [item, setItem] = useState<UsualItem | null>(null);
  const [phase, setPhaseState] = useState<Phase>('loading');
  const [status, setStatus] = useState('Getting ready…');
  const [confirmed, setConfirmed] = useState(false);
  const [alternatives, setAlternatives] = useState<Alternative[]>([]);
  const [altNote, setAltNote] = useState<string | null>(null);

  // Refs: read inside timers/camera callbacks without stale values.
  const phaseRef = useRef<Phase>('loading');
  const itemRef = useRef<UsualItem | null>(null);
  const widthRef = useRef(0);
  const startedAt = useRef(Date.now());
  const lastHintAt = useRef(0);
  const visionBusy = useRef(false);
  const visionPausedUntil = useRef(0);
  const visionFailures = useRef(0);
  const lastGeminiAt = useRef(0);
  // Phase 3: how the target looks, and how other known products look (for comparison).
  const targetLooks = useRef<Float32Array[]>([]);
  const otherLooks = useRef<Float32Array[][]>([]);
  const lastLookAt = useRef(0);
  const lookCost = useRef(0); // how long the last look check took, in ms
  const offeredAlternatives = useRef(false);
  const handledCodes = useRef(new Map<string, number>());
  const warnedCodes = useRef(new Set<string>());
  const lastMismatch = useRef({ text: '', at: 0 });

  const setPhase = (p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
  };

  const label = item ? describeItem(item) : '';

  /** Routine hint: spoken only if quiet and not too soon after the last one. */
  const hint = useCallback(async (text: string, force = false) => {
    setStatus(text);
    const now = Date.now();
    if (!force && now - lastHintAt.current < HINT_GAP_MS) return;
    if (await sayIfQuiet(text)) lastHintAt.current = now;
  }, []);

  /** Important message: interrupts whatever Vela is saying. */
  const announce = useCallback((text: string) => {
    setStatus(text);
    lastHintAt.current = Date.now();
    void say(text);
  }, []);

  // ---- Load the usual item and start ----
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const found = await getUsual(db, Number(id));
      if (cancelled) return;
      if (!found) {
        setPhase('missing');
        announce("I couldn't find that usual item. It may have been deleted.");
        return;
      }
      itemRef.current = found;
      setItem(found);
      void (async () => {
        if (!(await looksAvailable())) return;
        targetLooks.current = await looksForUsual(db, found);
        otherLooks.current = othersThan(await knownProducts(db), found).map((k) => k.looks);
      })();
      setTarget(targetFromUsual(found, describeItem(found)));
      startedAt.current = Date.now();
      setPhase('searching');
      announce(
        `Looking for your usual ${found.category}: ${describeItem(found)}. ` +
          'Hold the phone about an arm’s length from the shelf, and move it slowly from left to right. ' +
          'Tap anywhere on the screen to talk to me.',
      );
    })();
    return () => {
      cancelled = true;
      void stopSpeaking();
    };
  }, [announce, db, id, setTarget]);

  // ---- Found it ----
  const markFound = useCallback(
    (how: 'barcode' | 'vision' | 'label', where: string | null) => {
      const current = itemRef.current;
      if (!current) return;
      const already = phaseRef.current === 'found';
      if (how === 'barcode') setConfirmed(true);
      if (already && how !== 'barcode') return;
      if (already && how === 'barcode') {
        feel.success();
        announce(`Confirmed by barcode. That's your ${current.name}.`);
        return;
      }
      setPhase('found');
      feel.success();
      setTimeout(() => feel.success(), 250);
      setTarget(targetFromUsual(current, describeItem(current), where));
      const place = where ? `It's ${where} of the camera. ` : '';
      announce(
        how === 'barcode'
          ? `Found it! ${place}That's your ${describeItem(current)}, confirmed by barcode.`
          : how === 'label'
            ? `I can read your ${describeItem(current)} right in front of the camera. To double-check, point the camera at its barcode.`
            : `I can see your ${current.name} ${where ?? 'in view'}. To double-check, point the camera at its barcode.`,
      );
    },
    [announce, setTarget],
  );

  // ---- Live barcode scanning (on-device, free, instant) ----
  const onBarcode = useCallback(
    async (result: BarcodeScanningResult) => {
      const current = itemRef.current;
      const p = phaseRef.current;
      if (!current || (p !== 'searching' && p !== 'found')) return;

      const now = Date.now();
      const last = handledCodes.current.get(result.data) ?? 0;
      if (now - last < BARCODE_REPEAT_MS) return;
      handledCodes.current.set(result.data, now);

      // Where is it in the frame?
      let where: string | null = null;
      const b = result.bounds;
      if (b && widthRef.current > 0 && b.size.width > 0) {
        const ratio = (b.origin.x + b.size.width / 2) / widthRef.current;
        if (ratio >= 0 && ratio <= 1) where = positionWords[horizontalCue(ratio)];
      }

      const quick = compareProduct(current, result.data, null);
      if (quick.kind === 'exact') {
        markFound('barcode', where);
        return;
      }

      const info = await lookupBarcode(result.data);
      const verdict = compareProduct(current, result.data, info);
      if (info) {
        addSeen([{ brand: info.brand, name: info.name, variant: null, size: info.size, price: null, position: null }]);
      }

      if (verdict.kind === 'likely') {
        if (!current.barcode) {
          await setUsualBarcode(db, current.id, result.data);
          itemRef.current = { ...current, barcode: result.data };
        }
        markFound('barcode', where);
      } else if (verdict.kind === 'near' && !warnedCodes.current.has(result.data)) {
        warnedCodes.current.add(result.data);
        feel.warning();
        const name = [info?.brand, info?.name].filter(Boolean).join(' ');
        announce(`Careful: that's ${name}, but ${verdict.differences.join(', and ')}. Not your usual.`);
      }
    },
    [addSeen, announce, db, markFound],
  );

  // ---- Periodic shelf photo check: read labels on the phone, Gemini as backup ----
  const runVisionCheck = useCallback(async () => {
    const current = itemRef.current;
    if (!current || !camera.current || visionBusy.current) return;
    if (phaseRef.current !== 'searching') return;
    visionBusy.current = true;
    try {
      const snap = await snapPhoto(camera.current);
      if (!snap || phaseRef.current !== 'searching') return;

      // 1) On the phone: free, instant, works offline.
      const read = await readOnDevice(snap);
      if (phaseRef.current !== 'searching') return;
      if (read.lines) {
        const v = matchLabel(read.lines, current, 'shelf');
        if (v.kind === 'match') {
          markFound('label', null);
          return;
        }
        if (v.kind === 'likely') {
          feel.heard();
          hint(`I can read ${current.name} right in front of the camera. Move a little closer so I can check it's ${v.missing}.`, true);
        } else if (v.kind === 'partial' && v.brandSeen && current.brand) {
          hint(`I can see ${current.brand} products here. Move slowly, and a little closer.`);
        } else if (read.advice) {
          // Bad photo and nothing readable: help fix the picture, don't waste an AI call on it.
          hint(read.advice);
          return;
        }
      }

      // 2) On the phone, by sight: which part of the photo looks like the usual?
      //    A hint for where to point, not proof (lookalikes share packaging).
      //    Scheduled so it uses at most about a third of the time.
      const now = Date.now();
      if (targetLooks.current.length > 0 && now - lastLookAt.current > Math.max(2000, lookCost.current * 3)) {
        lastLookAt.current = now;
        const tiles = await shelfLooks(snap);
        lookCost.current = Date.now() - now;
        if (phaseRef.current !== 'searching') return;
        const hit = findInTiles(tiles, targetLooks.current, otherLooks.current);
        if (hit) {
          const where = positionWords[hit.position];
          setTarget(targetFromUsual(current, describeItem(current), where));
          feel.heard();
          hint(`Something that looks like your ${current.name} is ${where}. Point the camera there and move a little closer.`);
        }
      }

      // 3) Gemini: reads harder labels and says where the product is. Used sparingly.
      if (!hasGeminiKey || Date.now() < visionPausedUntil.current) return;
      if (Date.now() - lastGeminiAt.current < GEMINI_GAP_MS) return;
      lastGeminiAt.current = Date.now();
      const check = await checkShelf(snap.base64, describeItem(current));
      visionFailures.current = 0;
      addSeen(check.seen);
      if (phaseRef.current !== 'searching') return;
      const where = check.position ? positionWords[check.position] : null;

      switch (check.verdict) {
        case 'match':
          markFound('vision', where);
          break;
        case 'possible':
          feel.heard();
          hint(`Something that might be your ${current.name} is ${where ?? 'in view'}. Move a little closer.`, true);
          break;
        case 'mismatch': {
          const msg = `Careful: ${check.difference ?? 'that looks similar but is not your usual'}.`;
          // Don't repeat the same warning every few seconds.
          if (msg !== lastMismatch.current.text || Date.now() - lastMismatch.current.at > 20000) {
            lastMismatch.current = { text: msg, at: Date.now() };
            feel.warning();
            announce(msg);
          }
          break;
        }
        case 'unclear':
          hint(check.advice ?? 'I can’t read the labels. Hold the phone steady, a bit farther from the shelf.');
          break;
        default: {
          const names = check.seen.map((s) => s.brand ?? s.name).filter(Boolean).slice(0, 3);
          hint(
            names.length
              ? `Not here yet. I can see ${[...new Set(names)].join(', ')}. Keep moving slowly.`
              : 'Not here yet. Keep moving slowly along the shelf.',
          );
        }
      }
    } catch (e) {
      if (e instanceof GeminiError && e.kind === 'rate_limited') {
        visionPausedUntil.current = Date.now() + 60000;
        hint('I’ve reached the free AI limit for a minute, so I’ll keep checking barcodes only.', true);
      } else {
        visionFailures.current += 1;
        if (visionFailures.current === 3) {
          hint(e instanceof GeminiError ? e.message : 'I’m having trouble reading labels. I’ll keep checking barcodes.', true);
          visionPausedUntil.current = Date.now() + 30000;
        }
      }
    } finally {
      visionBusy.current = false;
    }
  }, [addSeen, announce, hint, markFound]);

  useEffect(() => {
    if (phase !== 'searching') return;
    const timer = setInterval(() => {
      // Offer alternatives once, after a while.
      if (!offeredAlternatives.current && Date.now() - startedAt.current > OFFER_ALTERNATIVES_AFTER_MS) {
        offeredAlternatives.current = true;
        announce('I haven’t found it yet. You can keep searching, or tap Find alternatives at the bottom.');
        return;
      }
      if (hasGeminiKey || ocrAvailable) void runVisionCheck();
    }, VISION_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [announce, phase, runVisionCheck]);

  // ---- Alternatives ----
  const findAlternatives = useCallback(async () => {
    const current = itemRef.current;
    if (!current) return;
    if (!hasGeminiKey) {
      announce('Finding alternatives needs a Gemini key.');
      return;
    }
    setPhase('alternatives_loading');
    announce('Looking for alternatives. Hold the phone toward the shelf.');
    try {
      const photo = camera.current ? await snapForAI(camera.current) : null;
      const { alternatives: alts, note } = await suggestAlternatives(
        photo,
        describeItem(current),
        current.category,
        useSession.getState().seen,
      );
      setAlternatives(alts);
      setOptions(alts);
      setAltNote(note);
      setPhase('alternatives');
      if (alts.length === 0) {
        announce(note ?? 'I couldn’t see a good alternative here. Try pointing at another part of the shelf, then ask again.');
        return;
      }
      const spoken = alts
        .map((a, i) => {
          const where = a.position ? ` ${positionWords[a.position]}` : '';
          const price = a.price ? `, ${a.price}` : '';
          return `Option ${i + 1}: ${describeSeen(a)}${price}${where}. ${a.why}`;
        })
        .join(' ');
      announce(
        `Here ${alts.length === 1 ? 'is 1 option' : `are ${alts.length} options`}. ${spoken} ` +
          'To be guided to one, tap anywhere and say, for example: get option 1.',
      );
    } catch (e) {
      setPhase('searching');
      feel.error();
      announce(e instanceof GeminiError ? e.message : 'I couldn’t look for alternatives. Please try again.');
    }
  }, [announce]);

  const keepSearching = () => {
    setPhase('searching');
    setConfirmed(false);
    startedAt.current = Date.now();
    offeredAlternatives.current = false;
    announce('Okay, searching again. Move slowly along the shelf.');
  };

  /** Phase 3: guide the shopper's hand to the product. */
  const getIt = () => {
    void stopSpeaking();
    router.replace('/get');
  };

  const getOption = (i: number) => {
    const a = alternatives[i];
    if (!a) return;
    setTarget(targetFromSeen(a, a.position ? positionWords[a.position] : null));
    getIt();
  };

  const done = () => {
    void stopSpeaking();
    router.back();
  };

  const onLayout = (e: LayoutChangeEvent) => {
    widthRef.current = e.nativeEvent.layout.width;
  };

  // ---- Voice commands (tap anywhere to talk) ----
  const statusRef = useRef(status);
  statusRef.current = status;
  const helpText = () =>
    phaseRef.current === 'found'
      ? 'You can say: help me get it. Keep searching. Or done.'
      : phaseRef.current === 'alternatives'
        ? 'You can say: get option 1, 2 or 3. Tell me about option 2. Search again. Or done.'
        : 'Keep moving the phone slowly along the shelf. You can say: find alternatives. Repeat. Or stop.';

  // Plain function on purpose: useTalk always calls the latest version.
  const onCommand = (text: string) => {
    {
      const c = parseScreenCommand(text);
      const p = phaseRef.current;
      switch (c.type) {
        case 'done':
          return done();
        case 'help':
          return announce(helpText());
        case 'repeat':
          return announce(statusRef.current);
        case 'alternatives':
          if (p === 'searching' || p === 'found') return void findAlternatives();
          return announce(helpText());
        case 'get':
        case 'check':
          if (p === 'found') return getIt();
          if (p === 'alternatives') return announce('Which one? Say, get option 1, 2 or 3.');
          return announce('I haven’t found it yet. Keep moving slowly, or say find alternatives.');
        case 'option':
          if (p === 'alternatives' && alternatives[c.index]) return getOption(c.index);
          return announce(p === 'alternatives' ? `There’s no option ${c.index + 1}.` : 'I haven’t suggested any options yet.');
        case 'details': {
          const a = alternatives[c.index];
          if (!a) return announce(`There’s no option ${c.index + 1}.`);
          return announce(`Option ${c.index + 1}: ${describeSeen(a)}${a.price ? `, ${a.price}` : ''}. ${a.why}`);
        }
        case 'again':
          return keepSearching();
        case 'where': {
          const where = useSession.getState().target?.position;
          return announce(where ? `I last saw it ${where} of the camera.` : 'I haven’t seen it yet.');
        }
        default:
          return announce(`Sorry, I didn’t get that. ${helpText()}`);
      }
    }
  };
  const talk = useTalk(onCommand);

  // ---- UI ----
  if (!permission?.granted) {
    return (
      <View style={styles.center}>
        <Text style={styles.statusText}>Camera permission is needed.</Text>
        <Pressable style={styles.secondaryButton} onPress={done} accessibilityRole="button">
          <Text style={styles.secondaryText}>Back</Text>
        </Pressable>
      </View>
    );
  }

  const scanning = phase === 'searching' || phase === 'found';
  const bannerColor = phase === 'found' ? colors.success : phase === 'alternatives' ? colors.thinking : colors.panel;

  return (
    <View style={styles.root} onLayout={onLayout} onMagicTap={talk.toggle} onAccessibilityEscape={done}>
      <CameraView
        ref={camera}
        style={StyleSheet.absoluteFill}
        facing="back"
        animateShutter={false}
        barcodeScannerSettings={{ barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e'] }}
        onBarcodeScanned={scanning ? onBarcode : undefined}
      />
      <TalkLayer
        onPress={talk.toggle}
        listening={talk.listening}
        thinking={talk.thinking}
        hint='Say "find alternatives", "help me get it", or "stop".'
      />

      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 8, backgroundColor: bannerColor }]}>
        <Text style={[styles.headerLabel, phase === 'found' && { color: colors.accentText }]}>
          {phase === 'found' ? (confirmed ? 'FOUND · CONFIRMED' : 'FOUND') : phase === 'alternatives' ? 'ALTERNATIVES' : 'SEARCHING FOR'}
        </Text>
        <Text
          style={[styles.headerTitle, phase === 'found' && { color: colors.accentText }]}
          accessibilityRole="header"
          numberOfLines={2}
        >
          {label || '…'}
        </Text>
      </View>

      {/* Bottom panel */}
      <View style={[styles.bottom, { paddingBottom: insets.bottom + 12 }]}>
        <View style={styles.statusRow} accessible accessibilityLabel={status}>
          {(phase === 'loading' || phase === 'alternatives_loading') && <ActivityIndicator color={colors.accent} />}
          <Text style={styles.statusText}>{status}</Text>
        </View>

        {phase === 'alternatives' && alternatives.length > 0 && (
          <ScrollView style={{ maxHeight: 220 }} contentContainerStyle={{ gap: 8 }}>
            {alternatives.map((a, i) => (
              <Pressable
                key={i}
                style={styles.altCard}
                onPress={() => getOption(i)}
                accessibilityRole="button"
                accessibilityLabel={`Option ${i + 1}: ${describeSeen(a)}. ${a.why}`}
                accessibilityHint="Guides you to this product"
              >
                <Text style={styles.altTitle}>
                  {i + 1}. {describeSeen(a)}
                  {a.price ? `  ·  ${a.price}` : ''}
                </Text>
                <Text style={styles.altWhy}>
                  {a.position ? `${positionWords[a.position]} · ` : ''}
                  {a.why}
                </Text>
                <Text style={styles.altGet}>Get this one ›</Text>
              </Pressable>
            ))}
          </ScrollView>
        )}
        {phase === 'alternatives' && alternatives.length === 0 && altNote ? <Text style={styles.altWhy}>{altNote}</Text> : null}

        {phase === 'searching' && (
          <View style={styles.row}>
            <Big label="Find alternatives" onPress={findAlternatives} kind="secondary" />
            <Big label="Stop" onPress={done} kind="secondary" />
          </View>
        )}
        {phase === 'found' && (
          <>
            <Big label="Help me get it" onPress={getIt} kind="primary" />
            <View style={styles.row}>
              <Big label="Keep searching" onPress={keepSearching} kind="secondary" />
              <Big label="Done" onPress={done} kind="secondary" />
            </View>
          </>
        )}
        {phase === 'alternatives' && (
          <View style={styles.row}>
            <Big label="Search again" onPress={keepSearching} kind="secondary" />
            <Big label="Done" onPress={done} kind="primary" />
          </View>
        )}
        {(phase === 'missing' || phase === 'loading') && <Big label="Back" onPress={done} kind="secondary" />}
      </View>
    </View>
  );
}

function Big(props: { label: string; onPress: () => void; kind: 'primary' | 'secondary' }) {
  const primary = props.kind === 'primary';
  return (
    <Pressable
      style={[styles.bigButton, primary ? styles.primary : styles.secondaryButton]}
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
  header: { position: 'absolute', top: 0, left: 0, right: 0, paddingHorizontal: 16, paddingBottom: 12 },
  headerLabel: { color: colors.accent, fontSize: sizes.small - 2, fontWeight: '900', letterSpacing: 1.5 },
  headerTitle: { color: colors.text, fontSize: sizes.big - 2, fontWeight: '800', marginTop: 2 },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, padding: 16, gap: 12, backgroundColor: colors.panel },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56 },
  statusText: { flex: 1, color: colors.text, fontSize: sizes.text, lineHeight: 27, fontWeight: '600' },
  row: { flexDirection: 'row', gap: 10 },
  bigButton: { flex: 1, minHeight: 72, borderRadius: 18, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  primary: { backgroundColor: colors.accent },
  primaryText: { color: colors.accentText, fontSize: sizes.text, fontWeight: '900', textAlign: 'center' },
  secondaryButton: { borderWidth: 2, borderColor: colors.accent, minHeight: 56, borderRadius: 18, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  secondaryText: { color: colors.accent, fontSize: sizes.text, fontWeight: '800', textAlign: 'center' },
  altCard: { backgroundColor: colors.panelSolid, borderRadius: 14, padding: 12, borderWidth: 1, borderColor: colors.border },
  altTitle: { color: colors.text, fontSize: sizes.text - 1, fontWeight: '800' },
  altGet: { color: colors.accent, fontSize: sizes.small, fontWeight: '800', marginTop: 6 },
  altWhy: { color: colors.muted, fontSize: sizes.small, marginTop: 4, lineHeight: 22 },
});

import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, sizes } from '../components/theme';
import { hasGeminiKey } from '../lib/config';
import { getUsual, setUsualBarcode, type UsualItem } from '../lib/db';
import { GeminiError, locateTarget, type Position } from '../lib/gemini';
import { cueFromFrame, cueFromPosition, HELD_WIDTH, normalizeBounds, pulseIntervalMs, type Cue } from '../lib/guidance';
import { compareProduct, normalizeBarcode } from '../lib/matching';
import { lookupBarcode, type ProductInfo } from '../lib/openFoodFacts';
import { matchLabel, type LabelTarget } from '../lib/labelMatch';
import { ocrAvailable } from '../lib/ocr';
import { readOnDevice } from '../lib/onDevice';
import { bestSimilarity, convincing, findInTiles, heldLook, looksAvailable, nearest, shelfLooks } from '../lib/look';
import { knownProducts, looksForUsual, othersThan, type KnownProduct } from '../lib/looksDb';
import { snapPhoto } from '../lib/photo';
import { feel, say, sayIfQuiet, stopSpeaking } from '../lib/speech';
import { useSession, type Target } from '../store/session';
import { parseScreenCommand } from '../lib/screenCommands';
import { useTalk } from '../lib/useTalk';
import { TalkLayer } from '../components/TalkLayer';

// Photo check when no barcode is guiding us. The phone reads labels itself (phase 2),
// so it can look more often; Gemini (which also says *where* it is) at most every GEMINI_GAP_MS.
const VISION_INTERVAL_MS = ocrAvailable ? 2500 : 4000;
const GEMINI_GAP_MS = ocrAvailable ? 8000 : 4000;
const BARCODE_GUIDES_FOR_MS = 2500; // a barcode sighting counts as "live" this long
const CUE_MIN_GAP_MS = 1300; // never speak directions more often than this
const CUE_REPEAT_MS = 3500; // repeat the same direction after this long
const MISMATCH_REPEAT_MS = 6000;

type Phase = 'loading' | 'guiding' | 'checking' | 'verified' | 'no_target';

type CodeVerdict =
  | { kind: 'match' }
  | { kind: 'wrong'; name: string; reason: string }
  | { kind: 'unknown' };

const positionWords: Record<Position, string> = {
  left: 'on the left', center: 'in the center', right: 'on the right', top: 'near the top', bottom: 'near the bottom',
  'top-left': 'at the top left', 'top-right': 'at the top right', 'bottom-left': 'at the bottom left', 'bottom-right': 'at the bottom right',
};

/** compareProduct() works on usual items, so describe the target the same way. */
function targetAsItem(t: Target): UsualItem {
  return {
    id: t.usualId ?? -1, category: '', brand: t.brand, name: t.name ?? t.label, variant: t.variant,
    size: t.size, barcode: t.barcode, notes: null, created_at: 0,
  };
}

/** The target in the shape the label matcher needs, or null if we don't know its name. */
function labelTarget(t: Target): LabelTarget | null {
  return t.name ? { brand: t.brand, name: t.name, variant: t.variant, size: t.size } : null;
}

function shortName(t: Target) {
  return [t.name ?? t.label, t.variant].filter(Boolean).join(' ');
}

export default function GetScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [permission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const { updateTarget } = useSession();

  const [target, setTargetState] = useState<Target | null>(null);
  const [phase, setPhaseState] = useState<Phase>('loading');
  const [status, setStatus] = useState('Getting ready…');
  const [closenessUi, setClosenessUi] = useState(0);
  const [verifiedHow, setVerifiedHow] = useState<'barcode' | 'label' | null>(null);

  const phaseRef = useRef<Phase>('loading');
  const targetRef = useRef<Target | null>(null);
  const view = useRef({ w: 0, h: 0 });
  const verdicts = useRef(new Map<string, Promise<CodeVerdict>>());
  const lastCue = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  const lastMismatch = useRef(new Map<string, number>());
  const lastSeenAt = useRef(0); // last time we had a live fix on the target
  const closeness = useRef(0);
  const lastPulse = useRef(0);
  const visionBusy = useRef(false);
  const visionPausedUntil = useRef(0);
  const lastGeminiAt = useRef(0);
  // Phase 3: how the target looks, and other known products (to name a wrong one offline).
  const targetLooks = useRef<Float32Array[]>([]);
  const others = useRef<KnownProduct[]>([]);
  const lastHintAt = useRef(0);
  const lastMatchAt = useRef(0); // last time the target's barcode was seen at all

  const setPhase = (p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
  };

  const announce = useCallback((text: string) => {
    setStatus(text);
    lastCue.current = { key: 'announce', at: Date.now() };
    void say(text);
  }, []);

  const hint = useCallback(async (text: string, gapMs = 9000) => {
    setStatus(text);
    if (Date.now() - lastHintAt.current < gapMs) return;
    if (await sayIfQuiet(text)) lastHintAt.current = Date.now();
  }, []);

  /** Speak a direction, without chattering. */
  const speakCue = useCallback((cue: Cue) => {
    setStatus(cue.say);
    const now = Date.now();
    const sameAsLast = cue.key === lastCue.current.key;
    if (now - lastCue.current.at < CUE_MIN_GAP_MS) return;
    if (sameAsLast && now - lastCue.current.at < CUE_REPEAT_MS) return;
    lastCue.current = { key: cue.key, at: now };
    void say(cue.say);
  }, []);

  const noteFix = useCallback((c: number, where: string | null) => {
    lastSeenAt.current = Date.now();
    closeness.current = c;
    setClosenessUi(c);
    if (where) {
      updateTarget({ position: where });
      if (targetRef.current) targetRef.current = { ...targetRef.current, position: where };
    }
  }, [updateTarget]);

  // ---- Load target ----
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let t = useSession.getState().target;
      if (!t) {
        setPhase('no_target');
        announce('Choose a product first. Say find my usual, or pick one of the options.');
        return;
      }
      // Refresh the barcode in case Phase 2 just learned it.
      if (t.usualId) {
        const fresh = await getUsual(db, t.usualId);
        if (fresh?.barcode && !t.barcode) t = { ...t, barcode: fresh.barcode };
      }
      if (cancelled) return;
      targetRef.current = t;
      setTargetState(t);
      setPhase('guiding');
      const owner = { id: t.usualId ?? -1, barcode: t.barcode };
      void (async () => {
        if (!(await looksAvailable())) return;
        targetLooks.current = await looksForUsual(db, owner);
        others.current = othersThan(await knownProducts(db), owner);
      })();
      announce(
        `Let’s get your ${t.label}. ` +
          (t.position ? `I last saw it ${t.position}. ` : '') +
          'Point the camera at the shelf, and follow my directions. Faster vibrations mean you’re getting closer. ' +
          'When you’re holding it, tap anywhere and say: check it.',
      );
    })();
    return () => {
      cancelled = true;
      void stopSpeaking();
    };
  }, [announce, db]);

  // ---- Success ----
  const verify = useCallback((how: 'barcode' | 'label') => {
    const t = targetRef.current;
    if (!t || phaseRef.current === 'verified') return;
    setPhase('verified');
    setVerifiedHow(how);
    feel.success();
    setTimeout(() => feel.success(), 220);
    setTimeout(() => feel.success(), 440);
    announce(
      how === 'barcode'
        ? `Yes! That’s your ${t.label}. Barcode confirmed. You’ve got it.`
        : `Yes, that looks like your ${t.label}. The label matches. If you want to be sure, show me the barcode.`,
    );
  }, [announce]);

  // ---- Wrong product in hand ----
  const wrongProduct = useCallback((key: string, name: string | null, reason: string | null) => {
    const t = targetRef.current;
    if (!t) return;
    const last = lastMismatch.current.get(key) ?? 0;
    if (Date.now() - last < MISMATCH_REPEAT_MS) return;
    lastMismatch.current.set(key, Date.now());
    feel.error();
    const where = t.position ? ` The one you want was ${t.position}.` : '';
    announce(
      name
        ? `Not that one. That’s ${name}${reason ? `, ${reason}` : ''}, not your ${shortName(t)}. Put it back.${where}`
        : `Not that one: ${reason ?? 'it’s a different product'}. It’s not your ${shortName(t)}. Put it back.${where}`,
    );
  }, [announce]);

  // ---- Barcode verdicts (cached per barcode) ----
  const verdictFor = useCallback((code: string): Promise<CodeVerdict> => {
    let v = verdicts.current.get(code);
    if (!v) {
      v = (async (): Promise<CodeVerdict> => {
        const t = targetRef.current;
        if (!t) return { kind: 'unknown' };
        if (t.barcode && normalizeBarcode(t.barcode) === normalizeBarcode(code)) return { kind: 'match' };
        const info: ProductInfo | null = await lookupBarcode(code);
        const m = compareProduct(targetAsItem(t), code, info);
        if (m.kind === 'exact' || m.kind === 'likely') {
          if (t.usualId && !t.barcode) await setUsualBarcode(db, t.usualId, code);
          targetRef.current = { ...t, barcode: code };
          updateTarget({ barcode: code });
          return { kind: 'match' };
        }
        const name = [info?.brand, info?.name].filter(Boolean).join(' ') || 'a different product';
        return { kind: 'wrong', name, reason: m.kind === 'near' ? m.differences.join(', and ') : '' };
      })();
      verdicts.current.set(code, v);
    }
    return v;
  }, [db, updateTarget]);

  // ---- Live barcode guidance ----
  const onBarcode = useCallback(async (result: BarcodeScanningResult) => {
    if (phaseRef.current !== 'guiding') return;
    const frame = normalizeBounds(result.bounds, view.current.w, view.current.h);
    const verdict = await verdictFor(result.data);
    if (phaseRef.current !== 'guiding') return;

    if (verdict.kind === 'match') {
      lastMatchAt.current = Date.now();
      if (!frame) {
        noteFix(0.5, null);
        hint('I can see it right in front of the camera. Reach for it, then hold it up so I can check.', 5000);
        return;
      }
      const cue = cueFromFrame(frame);
      noteFix(cue.closeness, frame.cx < 0.35 ? 'on the left' : frame.cx > 0.65 ? 'on the right' : 'in the center');
      if (frame.w >= HELD_WIDTH) {
        verify('barcode');
        return;
      }
      speakCue(cue);
    } else if (verdict.kind === 'wrong' && frame && frame.w >= HELD_WIDTH) {
      // Something else is being held right up to the camera.
      wrongProduct(result.data, verdict.name, verdict.reason || null);
    }
  }, [hint, noteFix, speakCue, verdictFor, verify, wrongProduct]);

  // ---- Photo check: read the label on the phone first, Gemini as backup ----
  const visionCheck = useCallback(async (manual = false) => {
    const t = targetRef.current;
    if (!t || !camera.current || visionBusy.current) return;
    // The right barcode was just in view: that's the strongest proof.
    if (manual && Date.now() - lastMatchAt.current < 2000) {
      verify('barcode');
      return;
    }
    if (!hasGeminiKey && !ocrAvailable) {
      if (manual) announce('Checking the label needs a Gemini key. Show me the barcode instead.');
      return;
    }
    visionBusy.current = true;
    if (manual) {
      setPhase('checking');
      announce('Checking. Hold the package steady, front toward the camera.');
    }
    try {
      const snap = await snapPhoto(camera.current);
      if (!snap) return;

      // 1) On the phone: free, instant, works offline.
      const lt = labelTarget(t);
      const read = await readOnDevice(snap);
      if (phaseRef.current === 'verified') return;
      if (read.lines && lt) {
        if (manual) {
          // The shopper says they're holding it: one package fills the photo.
          const v = matchLabel(read.lines, lt, 'package');
          if (v.kind === 'match') {
            setPhase('guiding');
            verify('label');
            return;
          }
          if (v.kind === 'conflict') {
            setPhase('guiding');
            wrongProduct(`label:${v.differences.join('|')}`, null, v.differences.join(', and '));
            return;
          }
          if (v.kind === 'likely' && !hasGeminiKey) {
            setPhase('guiding');
            announce(`This looks like ${t.name}, but I can’t read the ${v.missing} yet. Turn the package a little and say check again.`);
            return;
          }
          if ((v.kind === 'no_text' || v.kind === 'partial') && read.advice) {
            setPhase('guiding');
            announce(read.advice);
            return;
          }
        } else {
          // Not holding anything yet: the photo shows the shelf.
          const v = matchLabel(read.lines, lt, 'shelf');
          if (v.kind === 'match' || v.kind === 'likely') {
            noteFix(0.6, 'right in front of the camera');
            void hint(`Your ${shortName(t)} is right in front of the camera. Reach for it, then hold it up and say check.`, 6000);
          } else if (v.kind === 'no_text' && read.advice) {
            void hint(read.advice);
            return;
          }
        }
      }

      // 2) On the phone, by sight (phase 3).
      if (targetLooks.current.length > 0 || others.current.length > 0) {
        if (manual) {
          const look = await heldLook(snap);
          const ocrSawText = !!read.lines && read.lines.length >= 2;
          const ocrVerdict = read.lines && lt ? matchLabel(read.lines, lt, 'package').kind : 'no_text';
          if (look && (ocrVerdict === 'other' || ocrVerdict === 'no_text' || !ocrSawText)) {
            // The label didn't settle it. Does it look like a different known product?
            const otherHit = nearest(look, others.current);
            const targetScore = bestSimilarity(look, targetLooks.current);
            if (otherHit && otherHit.score > targetScore) {
              setPhase('guiding');
              const name = [otherHit.item.brand, otherHit.item.name].filter(Boolean).join(' ');
              wrongProduct(`look:${otherHit.item.key}`, name, 'by the look of the package');
              return;
            }
            const bestOther = others.current.length ? Math.max(...others.current.map((o) => bestSimilarity(look, o.looks))) : null;
            if (targetLooks.current.length > 0 && convincing(targetScore, bestOther) && !hasGeminiKey) {
              setPhase('guiding');
              announce(`It looks like your ${shortName(t)}, but I can’t read the label to be sure. Turn it so the front faces the camera, and say check again.`);
              return;
            }
          }
        } else if (targetLooks.current.length > 0) {
          const hit = findInTiles(await shelfLooks(snap), targetLooks.current, others.current.map((o) => o.looks));
          if (hit) {
            const where = positionWords[hit.position];
            const cue = cueFromPosition(hit.position, 'far');
            noteFix(cue?.closeness ?? 0.2, where);
            void hint(`It may be ${where}. ${cue?.say ?? 'Point the camera there.'}`, 5000);
          }
        }
      }

      // 3) Gemini: reads harder labels and says where the product is.
      if (!hasGeminiKey) {
        if (manual) {
          setPhase('guiding');
          announce('I couldn’t read the label. Turn the package so the front faces the camera, or show me the barcode.');
        }
        return;
      }
      if (!manual && (Date.now() < visionPausedUntil.current || Date.now() - lastGeminiAt.current < GEMINI_GAP_MS)) return;
      lastGeminiAt.current = Date.now();
      const r = await locateTarget(snap.base64, t.label);
      // (The phase can change while we wait for Gemini.)
      if ((phaseRef.current as Phase) === 'verified') return;
      if (manual) setPhase('guiding');

      if (r.holding) {
        if (r.heldMatches === true) {
          verify('label');
        } else if (r.heldMatches === false) {
          const name = [r.held?.brand, r.held?.name, r.held?.variant].filter(Boolean).join(' ') || 'a different product';
          wrongProduct(`vision:${name}`, name, r.difference);
        } else {
          announce(r.advice ?? 'I can’t read the label. Turn the package so the front faces the camera.');
        }
        return;
      }
      if (r.visible) {
        const cue = cueFromPosition(r.position, r.distance);
        if (cue) {
          noteFix(cue.closeness, r.position ? positionWords[r.position] : null);
          if (manual) announce(`You’re not holding it yet. ${cue.say}`);
          else speakCue(cue);
        }
        return;
      }
      const last = targetRef.current?.position;
      const msg = `I can’t see it right now.${last ? ` I last saw it ${last}.` : ''} Move the camera slowly along the shelf.`;
      if (manual) announce(msg);
      else void hint(msg);
    } catch (e) {
      if (manual) setPhase('guiding');
      if (e instanceof GeminiError && e.kind === 'rate_limited') {
        visionPausedUntil.current = Date.now() + 60000;
        void hint('I’ve reached the free AI limit for a minute. Barcode guidance still works: point the camera at barcodes.', 0);
      } else if (manual) {
        announce(e instanceof GeminiError ? e.message : 'I couldn’t check that. Please try again.');
      }
    } finally {
      visionBusy.current = false;
    }
  }, [announce, hint, noteFix, speakCue, verify, wrongProduct]);

  // Run the photo check only while barcodes aren't already guiding us.
  useEffect(() => {
    if (phase !== 'guiding') return;
    const timer = setInterval(() => {
      if (Date.now() - lastSeenAt.current > BARCODE_GUIDES_FOR_MS) void visionCheck(false);
    }, VISION_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [phase, visionCheck]);

  // Parking-sensor vibration while we have a live fix on the target.
  useEffect(() => {
    if (phase !== 'guiding') return;
    const timer = setInterval(() => {
      const now = Date.now();
      if (now - lastSeenAt.current > 1500) {
        if (closeness.current !== 0) setClosenessUi(0);
        return;
      }
      if (now - lastPulse.current >= pulseIntervalMs(closeness.current)) {
        lastPulse.current = now;
        void Haptics.impactAsync(closeness.current > 0.7 ? Haptics.ImpactFeedbackStyle.Heavy : Haptics.ImpactFeedbackStyle.Light);
      }
    }, 60);
    return () => clearInterval(timer);
  }, [phase]);

  const checkAgain = () => {
    setPhase('guiding');
    setVerifiedHow(null);
    announce('Okay. Point the camera at the shelf again.');
  };

  const done = () => {
    void stopSpeaking();
    router.back();
  };

  // ---- Voice commands (tap anywhere to talk) ----
  const statusRef = useRef(status);
  statusRef.current = status;
  const helpText = () =>
    phaseRef.current === 'verified'
      ? 'You’ve got it. Say done to finish, or check again.'
      : 'Follow my directions. When you’re holding the product, say: check it. You can also say: where is it, repeat, or stop.';

  // Plain function on purpose: useTalk always calls the latest version.
  const onCommand = (text: string) => {
    const c = parseScreenCommand(text);
    const p = phaseRef.current;
    switch (c.type) {
      case 'done':
        return done();
      case 'check':
      case 'describe':
        if (p === 'verified') return announce(`Yes, you have your ${targetRef.current?.label ?? 'product'}.`);
        return void visionCheck(true);
      case 'again':
        return p === 'verified' ? checkAgain() : announce('I’m still guiding you. ' + helpText());
      case 'where': {
        const where = targetRef.current?.position;
        return announce(where ? `I last saw it ${where} of the camera.` : 'I haven’t seen it yet. Move the camera slowly along the shelf.');
      }
      case 'repeat':
        return announce(statusRef.current);
      case 'alternatives':
        return announce('To look for alternatives, say done, then ask me again from the main screen.');
      case 'help':
        return announce(helpText());
      default:
        return announce(`Sorry, I didn’t get that. ${helpText()}`);
    }
  };
  const talk = useTalk(onCommand);

  const onLayout = (e: LayoutChangeEvent) => {
    view.current = { w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height };
  };

  // ---- UI ----
  if (!permission?.granted) {
    return (
      <View style={styles.center}>
        <Text style={styles.statusText}>Camera permission is needed.</Text>
        <Big label="Back" onPress={done} kind="secondary" />
      </View>
    );
  }

  const verified = phase === 'verified';
  return (
    <View style={styles.root} onLayout={onLayout} onMagicTap={talk.toggle} onAccessibilityEscape={done}>
      <CameraView
        ref={camera}
        style={StyleSheet.absoluteFill}
        facing="back"
        animateShutter={false}
        barcodeScannerSettings={{ barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e'] }}
        onBarcodeScanned={phase === 'guiding' ? onBarcode : undefined}
      />
      <TalkLayer
        onPress={talk.toggle}
        listening={talk.listening}
        thinking={talk.thinking}
        hint='Say "check it" when you are holding the product, or "stop".'
      />

      <View style={[styles.header, { paddingTop: insets.top + 8 }, verified && { backgroundColor: colors.success }]}>
        <Text style={[styles.headerLabel, verified && { color: colors.accentText }]}>
          {verified ? `GOT IT · ${verifiedHow === 'barcode' ? 'BARCODE CONFIRMED' : 'LABEL MATCHES'}` : 'GETTING'}
        </Text>
        <Text style={[styles.headerTitle, verified && { color: colors.accentText }]} accessibilityRole="header" numberOfLines={2}>
          {target?.label ?? '…'}
        </Text>
        {!verified && phase !== 'no_target' && (
          <View style={styles.meter} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <View style={[styles.meterFill, { width: `${Math.round(closenessUi * 100)}%` }]} />
          </View>
        )}
      </View>

      <View style={[styles.bottom, { paddingBottom: insets.bottom + 12 }]}>
        <View style={styles.statusRow} accessible accessibilityLabel={status}>
          {(phase === 'loading' || phase === 'checking') && <ActivityIndicator color={colors.accent} />}
          <Text style={styles.statusText}>{status}</Text>
        </View>

        {phase === 'guiding' && (
          <>
            <Big
              label="I’m holding it — check it"
              onPress={() => void visionCheck(true)}
              kind="primary"
              hint="Hold the package up to the camera, then tap. Vela checks it is the right one."
            />
            <Big label="Stop" onPress={done} kind="secondary" />
          </>
        )}
        {verified && (
          <View style={styles.row}>
            <Big label="Check again" onPress={checkAgain} kind="secondary" />
            <Big label="Done" onPress={done} kind="primary" />
          </View>
        )}
        {(phase === 'no_target' || phase === 'loading') && <Big label="Back" onPress={done} kind="secondary" />}
      </View>
    </View>
  );
}

function Big(props: { label: string; onPress: () => void; kind: 'primary' | 'secondary'; hint?: string }) {
  const primary = props.kind === 'primary';
  return (
    <Pressable
      style={[styles.bigButton, primary ? styles.primary : styles.secondary]}
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityHint={props.hint}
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
  meter: { height: 10, borderRadius: 5, backgroundColor: colors.border, marginTop: 10, overflow: 'hidden' },
  meterFill: { height: 10, borderRadius: 5, backgroundColor: colors.accent },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, padding: 16, gap: 12, backgroundColor: colors.panel },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56 },
  statusText: { flex: 1, color: colors.text, fontSize: sizes.text + 2, lineHeight: 30, fontWeight: '700' },
  row: { flexDirection: 'row', gap: 10 },
  bigButton: { minHeight: 64, borderRadius: 18, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, flexGrow: 1 },
  primary: { backgroundColor: colors.accent, minHeight: 80 },
  primaryText: { color: colors.accentText, fontSize: sizes.text + 1, fontWeight: '900', textAlign: 'center' },
  secondary: { borderWidth: 2, borderColor: colors.accent },
  secondaryText: { color: colors.accent, fontSize: sizes.text, fontWeight: '800', textAlign: 'center' },
});

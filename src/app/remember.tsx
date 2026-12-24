import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TalkLayer } from '../components/TalkLayer';
import { colors, sizes } from '../components/theme';
import { hasGeminiKey } from '../lib/config';
import { addUsual, deleteUsual, getUsual } from '../lib/db';
import { GeminiError, readProduct } from '../lib/gemini';
import { lookupBarcode } from '../lib/openFoodFacts';
import { productFromLines } from '../lib/labelMatch';
import { ocrAvailable } from '../lib/ocr';
import { FEW_LINES, readOnDevice } from '../lib/onDevice';
import { snapPhoto } from '../lib/photo';
import { learnLooks } from '../lib/learnLooks';
import { looksAvailable } from '../lib/look';
import { parseScreenCommand } from '../lib/screenCommands';
import { feel, say, stopSpeaking } from '../lib/speech';
import { useTalk } from '../lib/useTalk';

// "Remember this as my usual coffee" — save a usual item with voice and camera only.
// 1. Show the barcode (fastest), or the front label (Vela reads it).
// 2. Vela says what it found and saves it. "Undo" removes it again.

const LABEL_FALLBACK_AFTER_MS = 12000; // no barcode by then → read the front label

type Phase = 'scanning' | 'working' | 'ask_category' | 'saved';
type Product = { brand: string | null; name: string | null; variant: string | null; size: string | null; barcode: string | null };

const describe = (p: Product) => [[p.brand, p.name].filter(Boolean).join(' '), p.variant, p.size].filter(Boolean).join(', ');

/** "it's coffee" → "coffee" */
function cleanCategory(text: string): string {
  return text
    .toLowerCase()
    .replace(/[.,!?]/g, ' ')
    .replace(/\b(it'?s|it is|this is|that'?s|that is|a|an|the|my|usual|some|category|kind of|type of|of|please|um|uh)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}

export default function RememberScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ category?: string; learnId?: string }>();
  // "Learn how my coffee looks": teach the look of an already saved usual.
  const learnId = params.learnId ? Number(params.learnId) : null;
  const [permission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);

  const [phase, setPhaseState] = useState<Phase>('scanning');
  const [status, setStatus] = useState('Getting ready…');
  const [savedText, setSavedText] = useState('');
  const phaseRef = useRef<Phase>('scanning');
  const product = useRef<Product | null>(null);
  const savedId = useRef<number | null>(null);
  const category = useRef(cleanCategory(params.category ?? ''));
  const startedAt = useRef(Date.now());
  const labelTries = useRef(0);
  const busy = useRef(false);

  const setPhase = (p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
  };

  const announce = useCallback(async (text: string) => {
    setStatus(text);
    await say(text);
  }, []);

  // ---- Save ----
  const save = useCallback(async (p: Product, cat: string) => {
    const id = await addUsual(db, {
      category: cat,
      brand: p.brand,
      name: p.name ?? cat,
      variant: p.variant,
      size: p.size,
      barcode: p.barcode,
      notes: null,
    });
    savedId.current = id;
    setPhase('saved');
    feel.success();
    const text = `Saved. Your usual ${cat} is ${describe(p) || cat}.`;
    setSavedText(text);
    const finish = 'If that’s wrong, tap anywhere and say undo. Otherwise say done.';
    // Phase 3: also learn how it looks, so Vela can spot it on the shelf by sight.
    if (camera.current && (await looksAvailable())) {
      await announce(`${text} Keep holding it toward the camera for a moment, so I can learn how it looks.`);
      const n = await learnLooks(camera.current, db, id);
      await announce(n > 0 ? `Got it, I know how it looks now. ${finish}` : finish);
    } else {
      await announce(`${text} ${finish}`);
    }
  }, [announce, db]);

  // Placeholder; replaced below once useTalk exists (needed to ask for the category).
  const askCategoryRef = useRef<() => void>(() => {});

  const gotProduct = useCallback(async (p: Product) => {
    product.current = p;
    const cat = category.current;
    if (cat) return save(p, cat);
    setPhase('ask_category');
    await announce(`I found ${describe(p) || 'the product'}. What kind of product is it? For example: coffee.`);
    askCategoryRef.current();
  }, [announce, save]);

  // ---- Read the front label: check the photo on the phone, then Gemini (or an offline guess) ----
  const readLabel = useCallback(async () => {
    if (busy.current || !camera.current) return;
    if (!hasGeminiKey && !ocrAvailable) {
      void announce('Reading labels needs a Gemini key. Please show me the barcode instead.');
      return;
    }
    busy.current = true;
    setPhase('working');
    setStatus('Reading the label…');
    const tryAgain = 'Then tap anywhere and say: read it. Or show me the barcode.';
    try {
      const snap = await snapPhoto(camera.current);
      if (!snap) throw new Error('no photo');

      // 1) On the phone: is there readable text at all? If not, say how to fix the photo.
      const read = await readOnDevice(snap);
      if (read.lines && read.lines.length < FEW_LINES) {
        setPhase('scanning');
        labelTries.current += 1;
        await announce(`${read.advice ?? 'I can’t read the label yet. Turn the package so the front faces the camera.'} ${tryAgain}`);
        return;
      }

      // 2) Gemini sorts the text into brand, name and flavor best.
      let geminiProblem: string | null = null;
      if (hasGeminiKey) {
        try {
          const r = await readProduct(snap.base64);
          if (r.found) {
            if (!category.current && r.category) category.current = r.category;
            await gotProduct({ brand: r.brand, name: r.name, variant: r.variant, size: r.size, barcode: product.current?.barcode ?? null });
            return;
          }
          setPhase('scanning');
          labelTries.current += 1;
          await announce(`${r.advice ?? 'I can’t read the label yet.'} ${tryAgain}`);
          return;
        } catch (e) {
          // No internet, or the free limit: fall back to what the phone read.
          geminiProblem = e instanceof GeminiError ? e.message : 'I couldn’t reach the AI.';
        }
      }

      // 3) Offline: best guess from the text the phone read.
      const guess = read.lines ? productFromLines(read.lines) : null;
      if (guess?.name) {
        await gotProduct({ ...guess, barcode: product.current?.barcode ?? null });
        return;
      }
      setPhase('scanning');
      await announce(`${geminiProblem ?? 'I couldn’t read that.'} ${tryAgain}`);
    } catch (e) {
      setPhase('scanning');
      await announce(e instanceof GeminiError ? e.message : 'I couldn’t read that. Tap anywhere and say: read it, to try again.');
    } finally {
      busy.current = false;
    }
  }, [announce, gotProduct]);

  // ---- Barcode ----
  const onBarcode = useCallback(async (result: BarcodeScanningResult) => {
    if (phaseRef.current !== 'scanning' || busy.current) return;
    busy.current = true;
    setPhase('working');
    feel.heard();
    setStatus('Found a barcode. Looking it up…');
    const info = await lookupBarcode(result.data);
    busy.current = false;
    if (info?.name) {
      if (!category.current && info.category && info.category.split(' ').length <= 3) {
        // Database categories can be long and odd; only use short ones.
        category.current = cleanCategory(info.category);
      }
      await gotProduct({ brand: info.brand, name: info.name, variant: null, size: info.size, barcode: result.data });
    } else {
      product.current = { brand: null, name: null, variant: null, size: null, barcode: result.data };
      await announce('I found the barcode, but not the product details. Now hold the front of the package toward the camera.');
      setTimeout(() => void readLabel(), 2500);
    }
  }, [announce, gotProduct, readLabel]);

  // ---- Learn mode: teach the look of an existing usual ----
  useEffect(() => {
    if (learnId === null) return;
    let cancelled = false;
    (async () => {
      setPhase('working');
      const item = await getUsual(db, learnId);
      if (cancelled) return;
      if (!item) {
        await announce('I couldn’t find that usual item. Say done to go back.');
        return;
      }
      if (!(await looksAvailable())) {
        await announce('Learning how products look needs the newest Vela build. Say done to go back.');
        return;
      }
      await announce(`Hold your ${item.name} toward the camera, front first, about a foot away. Keep it still.`);
      await new Promise((r) => setTimeout(r, 1500));
      if (cancelled || !camera.current) return;
      const n = await learnLooks(camera.current, db, learnId, 4);
      if (cancelled) return;
      setPhase('saved');
      const text = n > 0 ? `Got it. I know how your ${item.name} looks now.` : 'I couldn’t take the photos. Say again, to try once more.';
      setSavedText(text);
      if (n > 0) feel.success();
      await announce(`${text} Say done to finish.`);
    })();
    return () => {
      cancelled = true;
    };
  }, [announce, db, learnId]);

  // ---- Start + label fallback timer ----
  useEffect(() => {
    if (learnId !== null) return;
    void announce(
      (category.current ? `Let’s save your usual ${category.current}. ` : 'Let’s save one of your usual products. ') +
        'Hold the package about a foot from the camera and turn it slowly, so I can find the barcode. ' +
        'If there’s no barcode, I’ll read the label.',
    );
    startedAt.current = Date.now();
    const timer = setInterval(() => {
      if (phaseRef.current !== 'scanning' || busy.current || labelTries.current > 0) return;
      if (Date.now() - startedAt.current > LABEL_FALLBACK_AFTER_MS) {
        labelTries.current = 1;
        void (async () => {
          await announce('I can’t see a barcode. Hold the front of the package toward the camera, and keep it still.');
          setTimeout(() => void readLabel(), 1500);
        })();
      }
    }, 1000);
    return () => {
      clearInterval(timer);
      void stopSpeaking();
    };
  }, [announce, learnId, readLabel]);

  const done = () => {
    void stopSpeaking();
    router.back();
  };

  const undo = async () => {
    if (savedId.current !== null) {
      await deleteUsual(db, savedId.current);
      savedId.current = null;
    }
    product.current = null;
    category.current = cleanCategory(params.category ?? '');
    labelTries.current = 0;
    startedAt.current = Date.now();
    setPhase('scanning');
    feel.warning();
    void announce('Removed. Show me the product again: barcode first, or the front label.');
  };

  // ---- Voice ----
  const onCommand = async (text: string) => {
    const t = text.toLowerCase();
    if (learnId !== null) {
      // Learn mode only understands: done, again.
      const c = parseScreenCommand(text);
      if (c.type === 'again' && camera.current) {
        setPhase('working');
        const n = await learnLooks(camera.current, db, learnId, 4);
        setPhase('saved');
        return void announce(n > 0 ? 'Learned a few more photos. Say done to finish.' : 'I couldn’t take the photos. Say again, to try once more.');
      }
      return done();
    }
    if (/\b(undo|wrong|delete|remove|not right|that's not it|no)\b/.test(t) && phaseRef.current === 'saved') return undo();

    if (phaseRef.current === 'ask_category') {
      const c = parseScreenCommand(text);
      if (c.type === 'done') return done();
      const cat = cleanCategory(text);
      if (!cat) return void announce('What kind of product is it? For example: coffee, cereal, or pasta sauce.');
      category.current = cat;
      if (product.current) return void save(product.current, cat);
      return;
    }

    const c = parseScreenCommand(text);
    switch (c.type) {
      case 'done':
        return done();
      case 'describe':
      case 'check':
      case 'again':
        return void readLabel();
      case 'repeat':
        return void announce(status);
      case 'help':
        return void announce(
          phaseRef.current === 'saved'
            ? 'Say undo to remove it, or done to finish.'
            : 'Show me the barcode, or hold the front label to the camera and say: read it. Say done to stop.',
        );
      default:
        if (/\bread\b/.test(t)) return void readLabel();
        return void announce('Say: read it, to read the label. Or say done.');
    }
  };
  const talk = useTalk(onCommand);
  askCategoryRef.current = () => void talk.start();

  if (!permission?.granted) {
    return (
      <View style={styles.center}>
        <Text style={styles.statusText}>Camera permission is needed.</Text>
        <Pressable onPress={done} style={styles.button} accessibilityRole="button">
          <Text style={styles.buttonText}>Back</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.root} onMagicTap={talk.toggle} onAccessibilityEscape={done}>
      <CameraView
        ref={camera}
        style={StyleSheet.absoluteFill}
        facing="back"
        animateShutter={false}
        barcodeScannerSettings={{ barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e'] }}
        onBarcodeScanned={phase === 'scanning' ? onBarcode : undefined}
      />
      <TalkLayer
        onPress={talk.toggle}
        listening={talk.listening}
        thinking={talk.thinking}
        hint='Say "read it" to read the label, "undo", or "done".'
      />
      <View style={[styles.header, { paddingTop: insets.top + 8 }, phase === 'saved' && { backgroundColor: colors.success }]}>
        <Text style={[styles.headerLabel, phase === 'saved' && { color: colors.accentText }]}>
          {phase === 'saved' ? 'SAVED' : 'REMEMBER MY USUAL'}
        </Text>
        <Text style={[styles.headerTitle, phase === 'saved' && { color: colors.accentText }]} accessibilityRole="header">
          {phase === 'saved' ? savedText : category.current ? `Your usual ${category.current}` : 'Show me the product'}
        </Text>
      </View>
      <View style={[styles.bottom, { paddingBottom: insets.bottom + 12 }]}>
        <View style={styles.statusRow} accessible accessibilityLabel={status}>
          {phase === 'working' && <ActivityIndicator color={colors.accent} />}
          <Text style={styles.statusText}>{status}</Text>
        </View>
        <View style={styles.row}>
          {phase === 'saved' ? (
            <Pressable onPress={() => void undo()} style={[styles.button, styles.secondary]} accessibilityRole="button">
              <Text style={styles.secondaryText}>Undo</Text>
            </Pressable>
          ) : (
            <Pressable onPress={() => void readLabel()} style={[styles.button, styles.secondary]} accessibilityRole="button" accessibilityLabel="Read the label">
              <Text style={styles.secondaryText}>Read label</Text>
            </Pressable>
          )}
          <Pressable onPress={done} style={styles.button} accessibilityRole="button">
            <Text style={styles.buttonText}>Done</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, backgroundColor: colors.bg, padding: 24 },
  header: { position: 'absolute', top: 0, left: 0, right: 0, paddingHorizontal: 16, paddingBottom: 12, backgroundColor: colors.panel },
  headerLabel: { color: colors.accent, fontSize: sizes.small - 2, fontWeight: '900', letterSpacing: 1.5 },
  headerTitle: { color: colors.text, fontSize: sizes.big - 2, fontWeight: '800', marginTop: 2 },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, padding: 16, gap: 12, backgroundColor: colors.panel },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56 },
  statusText: { flex: 1, color: colors.text, fontSize: sizes.text, lineHeight: 28, fontWeight: '600' },
  row: { flexDirection: 'row', gap: 10 },
  button: { flex: 1, minHeight: 64, borderRadius: 18, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: colors.accentText, fontSize: sizes.text, fontWeight: '900' },
  secondary: { backgroundColor: 'transparent', borderWidth: 2, borderColor: colors.accent },
  secondaryText: { color: colors.accent, fontSize: sizes.text, fontWeight: '800' },
});

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, sizes } from '../components/theme';
import { addUsual, deleteUsual, describeItem, listUsuals, type NewUsualItem, type UsualItem } from '../lib/db';
import { lookupBarcode } from '../lib/openFoodFacts';
import { feel, say } from '../lib/speech';

const EMPTY: NewUsualItem = { category: '', brand: '', name: '', variant: '', size: '', barcode: '', notes: '' };

export default function UsualsScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ add?: string }>();
  const [items, setItems] = useState<UsualItem[]>([]);
  const [adding, setAdding] = useState(params.add === '1');
  const [form, setForm] = useState<NewUsualItem>(EMPTY);
  const [scanning, setScanning] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const scanLock = useRef(false);

  const refresh = useCallback(async () => setItems(await listUsuals(db)), [db]);
  useEffect(() => {
    refresh();
  }, [refresh]);

  const set = (key: keyof NewUsualItem) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  const startScan = async () => {
    if (!permission?.granted) {
      const res = await requestPermission();
      if (!res.granted) return;
    }
    scanLock.current = false;
    setScanning(true);
    say('Point the camera at the barcode. Move slowly.');
  };

  const onBarcode = async (result: BarcodeScanningResult) => {
    if (scanLock.current) return;
    scanLock.current = true;
    setScanning(false);
    feel.success();
    setLookingUp(true);
    const info = await lookupBarcode(result.data);
    setLookingUp(false);
    if (info) {
      setForm((f) => ({
        ...f,
        barcode: info.barcode,
        brand: info.brand ?? f.brand,
        name: info.name ?? f.name,
        size: info.size ?? f.size,
        category: f.category || info.category || '',
      }));
      say(
        `Found ${[info.brand, info.name, info.size].filter(Boolean).join(', ')}. ` +
          'Check the details, add a category like coffee, then save.',
      );
    } else {
      setForm((f) => ({ ...f, barcode: result.data }));
      feel.warning();
      say('Barcode saved, but I could not find this product online. Please type the details.');
    }
  };

  const save = async () => {
    if (!form.category.trim() || !form.name.trim()) {
      feel.warning();
      say('Please fill in at least a category and a product name.');
      return;
    }
    await addUsual(db, form);
    feel.success();
    say(`Saved. Your usual ${form.category.trim()} is ${[form.brand, form.name, form.variant, form.size].filter((v) => v?.trim()).join(', ')}.`);
    setForm(EMPTY);
    setAdding(false);
    refresh();
  };

  const remove = (item: UsualItem) => {
    Alert.alert('Delete this usual item?', describeItem(item), [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          await deleteUsual(db, item.id);
          refresh();
        },
      },
    ]);
  };

  if (scanning) {
    return (
      <View style={styles.root}>
        <CameraView
          style={StyleSheet.absoluteFill}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e'] }}
          onBarcodeScanned={onBarcode}
        />
        <View style={[styles.scanOverlay, { paddingBottom: insets.bottom + 16 }]}>
          <Text style={styles.scanText}>Point the camera at the barcode</Text>
          <Pressable style={styles.secondaryButton} onPress={() => setScanning(false)} accessibilityRole="button">
            <Text style={styles.secondaryText}>Cancel scan</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <Pressable onPress={() => router.back()} style={styles.back} accessibilityRole="button" accessibilityLabel="Back">
          <Text style={styles.backText}>‹ Back</Text>
        </Pressable>
        <Text style={styles.title} accessibilityRole="header">My usuals</Text>
        <View style={{ width: 80 }} />
      </View>

      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]} keyboardShouldPersistTaps="handled">
        {adding ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Add a usual item</Text>
            <Pressable style={styles.primaryButton} onPress={startScan} accessibilityRole="button" accessibilityLabel="Scan barcode to fill in details">
              <Text style={styles.primaryText}>Scan barcode</Text>
            </Pressable>
            {lookingUp && <ActivityIndicator color={colors.accent} />}
            <Field label="Category (e.g. coffee)" value={form.category} onChange={set('category')} />
            <Field label="Brand (e.g. Lavazza)" value={form.brand ?? ''} onChange={set('brand')} />
            <Field label="Product name (e.g. Classico)" value={form.name} onChange={set('name')} />
            <Field label="Flavor or type (e.g. Medium Roast)" value={form.variant ?? ''} onChange={set('variant')} />
            <Field label="Size (e.g. 12 oz)" value={form.size ?? ''} onChange={set('size')} />
            <Field label="Barcode (optional)" value={form.barcode ?? ''} onChange={set('barcode')} keyboard="number-pad" />
            <View style={styles.row}>
              <Pressable style={[styles.secondaryButton, { flex: 1 }]} onPress={() => { setAdding(false); setForm(EMPTY); }} accessibilityRole="button">
                <Text style={styles.secondaryText}>Cancel</Text>
              </Pressable>
              <Pressable style={[styles.primaryButton, { flex: 1 }]} onPress={save} accessibilityRole="button" accessibilityLabel="Save usual item">
                <Text style={styles.primaryText}>Save</Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <>
            <Pressable
              style={styles.primaryButton}
              onPress={() => router.push('/remember')}
              accessibilityRole="button"
              accessibilityLabel="Add a usual item by showing it to the camera"
              accessibilityHint="No typing needed. Vela reads the barcode or label and saves it."
            >
              <Text style={styles.primaryText}>+ Add by showing it to the camera</Text>
            </Pressable>
            <Pressable style={styles.secondaryButton} onPress={() => setAdding(true)} accessibilityRole="button" accessibilityLabel="Add a usual item by typing">
              <Text style={styles.secondaryText}>Type it in instead</Text>
            </Pressable>
          </>
        )}

        {items.length === 0 && !adding && (
          <Text style={styles.empty}>No usual items yet. Add the products you buy regularly, like your coffee or cereal.</Text>
        )}

        {items.map((item) => (
          <View key={item.id} style={styles.item} accessible accessibilityLabel={`${item.category}: ${describeItem(item)}`}>
            <View style={{ flex: 1 }}>
              <Text style={styles.itemCategory}>{item.category.toUpperCase()}</Text>
              <Text style={styles.itemText}>{describeItem(item)}</Text>
              {item.barcode ? <Text style={styles.itemMeta}>Barcode {item.barcode}</Text> : null}
            </View>
            <Pressable style={styles.deleteButton} onPress={() => remove(item)} accessibilityRole="button" accessibilityLabel={`Delete ${describeItem(item)}`}>
              <Text style={styles.deleteText}>Delete</Text>
            </Pressable>
          </View>
        ))}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Field(props: { label: string; value: string; onChange: (v: string) => void; keyboard?: 'default' | 'number-pad' }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.label}>{props.label}</Text>
      <TextInput
        style={styles.input}
        value={props.value}
        onChangeText={props.onChange}
        keyboardType={props.keyboard ?? 'default'}
        accessibilityLabel={props.label}
        placeholderTextColor={colors.muted}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { minHeight: 48, width: 80, justifyContent: 'center' },
  backText: { color: colors.accent, fontSize: sizes.text, fontWeight: '700' },
  title: { color: colors.text, fontSize: sizes.big, fontWeight: '800' },
  content: { padding: 16, gap: 14 },
  card: { backgroundColor: colors.panelSolid, borderRadius: 16, padding: 16, gap: 14, borderWidth: 1, borderColor: colors.border },
  cardTitle: { color: colors.text, fontSize: sizes.text + 2, fontWeight: '800' },
  label: { color: colors.muted, fontSize: sizes.small },
  input: { minHeight: 52, borderRadius: 12, borderWidth: 2, borderColor: colors.border, backgroundColor: colors.bg, color: colors.text, fontSize: sizes.text, paddingHorizontal: 14 },
  row: { flexDirection: 'row', gap: 10 },
  primaryButton: { minHeight: sizes.touch, borderRadius: 16, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  primaryText: { color: colors.accentText, fontSize: sizes.text, fontWeight: '800' },
  secondaryButton: { minHeight: sizes.touch, borderRadius: 16, borderWidth: 2, borderColor: colors.accent, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  secondaryText: { color: colors.accent, fontSize: sizes.text, fontWeight: '800' },
  empty: { color: colors.muted, fontSize: sizes.text, lineHeight: 28, textAlign: 'center', marginTop: 24 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.panelSolid, borderRadius: 16, padding: 16, borderWidth: 1, borderColor: colors.border },
  itemCategory: { color: colors.accent, fontSize: sizes.small - 2, fontWeight: '800', letterSpacing: 1 },
  itemText: { color: colors.text, fontSize: sizes.text, fontWeight: '700', marginTop: 2 },
  itemMeta: { color: colors.muted, fontSize: sizes.small - 2, marginTop: 4 },
  deleteButton: { minHeight: 48, paddingHorizontal: 14, borderRadius: 12, borderWidth: 2, borderColor: colors.danger, justifyContent: 'center' },
  deleteText: { color: colors.danger, fontSize: sizes.small, fontWeight: '800' },
  scanOverlay: { position: 'absolute', left: 0, right: 0, bottom: 0, padding: 16, gap: 12, backgroundColor: colors.panel },
  scanText: { color: colors.text, fontSize: sizes.big, fontWeight: '800', textAlign: 'center' },
});

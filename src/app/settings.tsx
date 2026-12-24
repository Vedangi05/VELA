import { useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { useNetworkState } from 'expo-network';
import { useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, sizes } from '../components/theme';
import { exportBackup, importBackup } from '../lib/backup';
import { aiConnection } from '../lib/config';
import { ocrAvailable } from '../lib/ocr';
import { getCatalogStatus, onCatalogStatus, syncCatalog, type CatalogStatus } from '../lib/catalog';
import { looksAvailable } from '../lib/look';
import { catalogStats } from '../lib/looksDb';
import { feel, say } from '../lib/speech';
import { DIET_CHOICES, describePrefs, usePrefs, type Budget, type VoiceMode } from '../store/prefs';

export default function SettingsScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const network = useNetworkState();
  const { prefs, update } = usePrefs();
  const [avoid, setAvoid] = useState(prefs.avoid);
  const [busy, setBusy] = useState(false);
  const [looksOn, setLooksOn] = useState<boolean | null>(null);
  const [catalog, setCatalog] = useState<CatalogStatus>(getCatalogStatus());
  useEffect(() => {
    void looksAvailable().then(setLooksOn);
    void catalogStats(db).then(({ learned }) =>
      setCatalog((c) => (c.state === 'idle' ? { ...c, learned, message: learned ? '' : 'Not started yet.' } : c)),
    );
    return onCatalogStatus(setCatalog);
  }, [db]);

  const set = (patch: Parameters<typeof update>[1]) => void update(db, patch);

  const toggleDiet = (d: string) => {
    const diets = prefs.diets.includes(d) ? prefs.diets.filter((x) => x !== d) : [...prefs.diets, d];
    set({ diets });
    feel.heard();
  };

  const saveAvoid = () => {
    if (avoid.trim() !== prefs.avoid) set({ avoid: avoid.trim() });
  };

  const testVoice = () => void say('This is how Vela sounds. Find my usual coffee.');

  const doExport = async () => {
    setBusy(true);
    try {
      const n = await exportBackup(db);
      feel.success();
      void say(`Backup created with ${n} usual ${n === 1 ? 'item' : 'items'}. Save it somewhere safe, like Files or your email.`);
    } catch (e) {
      Alert.alert('Backup failed', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const doImport = async () => {
    setBusy(true);
    try {
      const r = await importBackup(db);
      if (!r) return;
      setAvoid(usePrefs.getState().prefs.avoid);
      feel.success();
      const msg =
        `Restored ${r.added} usual ${r.added === 1 ? 'item' : 'items'}` +
        (r.skipped ? `, skipped ${r.skipped} you already had` : '') +
        (r.prefsRestored ? ', and your preferences' : '') +
        '.';
      void say(msg);
      Alert.alert('Restore complete', msg);
    } catch (e) {
      feel.error();
      Alert.alert('Restore failed', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const online = network.isInternetReachable ?? network.isConnected;

  return (
    <View style={styles.root}>
      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <Pressable onPress={() => { saveAvoid(); router.back(); }} style={styles.back} accessibilityRole="button" accessibilityLabel="Back">
          <Text style={styles.backText}>‹ Back</Text>
        </Pressable>
        <Text style={styles.title} accessibilityRole="header">Settings</Text>
        <View style={{ width: 80 }} />
      </View>

      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 }]} keyboardShouldPersistTaps="handled">
        {/* --- Food preferences --- */}
        <Section title="Food preferences" subtitle="Vela uses these for alternatives and options.">
          <Text style={styles.label}>Diet and allergies</Text>
          <View style={styles.chips}>
            {DIET_CHOICES.map((d) => {
              const on = prefs.diets.includes(d);
              return (
                <Pressable
                  key={d}
                  onPress={() => toggleDiet(d)}
                  style={[styles.chip, on && styles.chipOn]}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={d}
                >
                  <Text style={[styles.chipText, on && styles.chipTextOn]}>{on ? '✓ ' : ''}{d}</Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={styles.label}>Avoid (brands or ingredients)</Text>
          <TextInput
            style={styles.input}
            value={avoid}
            onChangeText={setAvoid}
            onBlur={saveAvoid}
            onSubmitEditing={saveAvoid}
            placeholder="e.g. palm oil, artificial sweeteners"
            placeholderTextColor={colors.muted}
            returnKeyType="done"
            accessibilityLabel="Brands or ingredients to avoid"
          />

          <Text style={styles.label}>Budget</Text>
          <Segmented<Budget>
            value={prefs.budget}
            onChange={(budget) => set({ budget })}
            options={[
              { value: 'value', label: 'Best value' },
              { value: 'balanced', label: 'Balanced' },
              { value: 'any', label: 'Don’t mind' },
            ]}
          />
          <Text style={styles.summary} accessibilityLiveRegion="polite">Now: {describePrefs({ ...prefs, avoid })}</Text>
        </Section>

        {/* --- Voice --- */}
        <Section title="Voice">
          <Text style={styles.label}>Speaking speed</Text>
          <Segmented<number>
            value={prefs.speechRate}
            onChange={(speechRate) => set({ speechRate })}
            options={[
              { value: 0.8, label: 'Slower' },
              { value: 1.0, label: 'Normal' },
              { value: 1.25, label: 'Faster' },
            ]}
          />
          <Pressable onPress={testVoice} style={styles.linkButton} accessibilityRole="button">
            <Text style={styles.linkText}>Test voice</Text>
          </Pressable>

          <Toggle
            label="Stop listening automatically"
            hint="Vela notices when you stop talking, so you don’t need to tap again."
            value={prefs.autoStop}
            onChange={(autoStop) => set({ autoStop })}
          />
          <Toggle
            label="Hands-free conversation"
            hint="After Vela answers, it listens again automatically. Say “stop listening” to pause."
            value={prefs.handsFree}
            onChange={(handsFree) => set({ handsFree, autoStop: handsFree ? true : prefs.autoStop })}
          />

          <Text style={styles.label}>Who speaks</Text>
          <Segmented<VoiceMode>
            value={prefs.voiceMode}
            onChange={(voiceMode) => set({ voiceMode })}
            options={[
              { value: 'auto', label: 'Automatic' },
              { value: 'vela', label: 'Vela voice' },
              { value: 'screenreader', label: 'Screen reader' },
            ]}
          />
          <Text style={styles.help}>
            Vela voice works on its own — no VoiceOver or TalkBack needed. Automatic switches to the screen reader
            only if you happen to have it on.
          </Text>
        </Section>

        {/* --- Backup --- */}
        <Section title="Backup" subtitle="Keep your usual items and preferences when you change phones.">
          <Big label="Save a backup file" onPress={doExport} disabled={busy} />
          <Big label="Restore from a backup" onPress={doImport} disabled={busy} secondary />
        </Section>

        {/* --- Status --- */}
        <Section title="Connection">
          <Text style={styles.statusLine}>Internet: {online === false ? 'offline' : online ? 'connected' : 'checking…'}</Text>
          <Text style={styles.statusLine}>AI: {aiConnection}</Text>
          <Text style={styles.statusLine}>
            Label reading on the phone: {ocrAvailable ? 'on' : 'off (needs the newest Vela build)'}
          </Text>
          {aiConnection === 'direct key' && (
            <Text style={styles.help}>
              Fine for testing. Before sharing Vela with others, switch to the secure server (see SECURE_SETUP.md).
            </Text>
          )}
          <Text style={styles.statusLine}>
            Recognising products by look: {looksOn === null ? 'checking…' : looksOn ? 'on' : 'off (needs the newest Vela build)'}
          </Text>
          <Text style={styles.help}>
            Barcodes, label reading and recognising by look work offline. Voice and comparing options need internet.
          </Text>
        </Section>

        {/* --- Starter catalog (phase 3) --- */}
        <Section title="Starter catalog">
          <Text style={styles.statusLine}>
            {catalog.learned} products learned. {catalog.message}
          </Text>
          <Text style={styles.help}>
            On Wi-Fi, Vela downloads about 200 popular grocery products and learns how they look, so it can tell what you’re
            holding without internet. Product data and photos: Open Food Facts (openfoodfacts.org), shared under the Open
            Database License and CC BY-SA.
          </Text>
          {catalog.state !== 'running' && looksOn && (
            <Pressable
              onPress={() => {
                feel.heard();
                void say('Downloading the starter catalog now. This takes a few minutes.');
                void syncCatalog(db, true);
              }}
              style={styles.linkButton}
              accessibilityRole="button"
            >
              <Text style={styles.linkText}>Download catalog now</Text>
            </Pressable>
          )}
        </Section>
      </ScrollView>
    </View>
  );
}

function Section(props: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle} accessibilityRole="header">{props.title}</Text>
      {props.subtitle ? <Text style={styles.help}>{props.subtitle}</Text> : null}
      {props.children}
    </View>
  );
}

function Segmented<T extends string | number>(props: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[] }) {
  return (
    <View style={styles.segmented} accessibilityRole="radiogroup">
      {props.options.map((o) => {
        const on = o.value === props.value;
        return (
          <Pressable
            key={String(o.value)}
            onPress={() => props.onChange(o.value)}
            style={[styles.segment, on && styles.segmentOn]}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={o.label}
          >
            <Text style={[styles.segmentText, on && styles.segmentTextOn]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Toggle(props: { label: string; hint: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <View style={styles.toggleRow}>
      <View style={{ flex: 1 }}>
        <Text style={styles.toggleLabel}>{props.label}</Text>
        <Text style={styles.help}>{props.hint}</Text>
      </View>
      <Switch
        value={props.value}
        onValueChange={props.onChange}
        trackColor={{ true: colors.accent, false: colors.border }}
        thumbColor={colors.text}
        accessibilityLabel={props.label}
        accessibilityHint={props.hint}
      />
    </View>
  );
}

function Big(props: { label: string; onPress: () => void; disabled?: boolean; secondary?: boolean }) {
  return (
    <Pressable
      onPress={props.onPress}
      disabled={props.disabled}
      style={[styles.big, props.secondary ? styles.bigSecondary : styles.bigPrimary, props.disabled && { opacity: 0.5 }]}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!props.disabled }}
    >
      <Text style={props.secondary ? styles.bigSecondaryText : styles.bigPrimaryText}>{props.label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { minHeight: 48, width: 80, justifyContent: 'center' },
  backText: { color: colors.accent, fontSize: sizes.text, fontWeight: '700' },
  title: { color: colors.text, fontSize: sizes.big, fontWeight: '800' },
  content: { padding: 16, gap: 16 },
  section: { backgroundColor: colors.panelSolid, borderRadius: 16, padding: 16, gap: 12, borderWidth: 1, borderColor: colors.border },
  sectionTitle: { color: colors.text, fontSize: sizes.text + 2, fontWeight: '800' },
  label: { color: colors.text, fontSize: sizes.small + 1, fontWeight: '700', marginTop: 4 },
  help: { color: colors.muted, fontSize: sizes.small - 1, lineHeight: 21 },
  summary: { color: colors.accent, fontSize: sizes.small, fontWeight: '700' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, paddingHorizontal: 14, borderRadius: 22, borderWidth: 2, borderColor: colors.border, justifyContent: 'center' },
  chipOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  chipText: { color: colors.text, fontSize: sizes.small, fontWeight: '700' },
  chipTextOn: { color: colors.accentText },
  input: { minHeight: 52, borderRadius: 12, borderWidth: 2, borderColor: colors.border, backgroundColor: colors.bg, color: colors.text, fontSize: sizes.small + 2, paddingHorizontal: 14 },
  segmented: { flexDirection: 'row', gap: 6 },
  segment: { flex: 1, minHeight: 48, borderRadius: 12, borderWidth: 2, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  segmentOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  segmentText: { color: colors.text, fontSize: sizes.small - 1, fontWeight: '700', textAlign: 'center' },
  segmentTextOn: { color: colors.accentText },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 4 },
  toggleLabel: { color: colors.text, fontSize: sizes.small + 2, fontWeight: '700' },
  linkButton: { minHeight: 44, justifyContent: 'center' },
  linkText: { color: colors.accent, fontSize: sizes.small + 1, fontWeight: '800', textDecorationLine: 'underline' },
  big: { minHeight: 60, borderRadius: 16, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  bigPrimary: { backgroundColor: colors.accent },
  bigSecondary: { borderWidth: 2, borderColor: colors.accent },
  bigPrimaryText: { color: colors.accentText, fontSize: sizes.text, fontWeight: '800' },
  bigSecondaryText: { color: colors.accent, fontSize: sizes.text, fontWeight: '800' },
  statusLine: { color: colors.text, fontSize: sizes.small + 2, fontWeight: '600' },
});

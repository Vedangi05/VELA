import { useEffect } from 'react';
import { Stack } from 'expo-router';
import { SQLiteProvider, useSQLiteContext } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { syncCatalog } from '../lib/catalog';
import { DB_NAME, migrate } from '../lib/db';
import { warmUpLooks } from '../lib/look';
import { setSpeechRate, setVoiceMode } from '../lib/speech';
import { colors } from '../components/theme';
import { usePrefs } from '../store/prefs';

/** Loads saved preferences once and keeps speech settings in sync with them. */
function PrefsLoader() {
  const db = useSQLiteContext();
  const load = usePrefs((s) => s.load);
  const speechRate = usePrefs((s) => s.prefs.speechRate);
  const voiceMode = usePrefs((s) => s.prefs.voiceMode);
  useEffect(() => {
    void load(db);
  }, [db, load]);
  useEffect(() => setSpeechRate(speechRate), [speechRate]);
  useEffect(() => setVoiceMode(voiceMode), [voiceMode]);
  return null;
}

/** Phase 3: load the on-device AI model and, on Wi-Fi, learn the starter catalog in the background. */
function LooksLoader() {
  const db = useSQLiteContext();
  useEffect(() => {
    warmUpLooks();
    // Give the app a few seconds to settle, then check every 10 minutes (it returns at once when not due).
    const first = setTimeout(() => void syncCatalog(db), 8000);
    const timer = setInterval(() => void syncCatalog(db), 10 * 60 * 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [db]);
  return null;
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <SQLiteProvider databaseName={DB_NAME} onInit={migrate}>
        <PrefsLoader />
        <LooksLoader />
        <StatusBar style="light" />
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: colors.bg },
          }}
        />
      </SQLiteProvider>
    </SafeAreaProvider>
  );
}

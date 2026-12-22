import { useEffect } from 'react';
import { Stack } from 'expo-router';
import { SQLiteProvider, useSQLiteContext } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { DB_NAME, migrate } from '../lib/db';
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

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <SQLiteProvider databaseName={DB_NAME} onInit={migrate}>
        <PrefsLoader />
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

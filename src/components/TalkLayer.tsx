import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, sizes } from './theme';

/**
 * The whole camera area is one giant "talk" button, so a blind shopper never has to
 * find a specific spot: tap anywhere (or with VoiceOver: double-tap anywhere it's focused).
 * Place it right after <CameraView>, before the header and bottom panels.
 */
export function TalkLayer(props: {
  onPress: () => void;
  listening: boolean;
  thinking: boolean;
  /** Spoken hint for screen-reader users, e.g. 'Say "stop", or "find alternatives".' */
  hint: string;
}) {
  const label = props.listening ? 'Listening. Speak now.' : props.thinking ? 'Thinking.' : 'Talk to Vela';
  return (
    <Pressable
      style={StyleSheet.absoluteFill}
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={`Tap anywhere on the camera view to talk. ${props.hint}`}
    >
      {(props.listening || props.thinking) && (
        <View style={styles.center} pointerEvents="none">
          <View style={[styles.pill, props.listening ? styles.listening : styles.thinking]}>
            {props.thinking ? <ActivityIndicator color={colors.accentText} /> : <View style={styles.dot} />}
            <Text style={styles.pillText}>{props.listening ? 'Listening…' : 'Thinking…'}</Text>
          </View>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  center: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 22, paddingVertical: 14, borderRadius: 40 },
  listening: { backgroundColor: colors.listening },
  thinking: { backgroundColor: colors.thinking },
  dot: { width: 14, height: 14, borderRadius: 7, backgroundColor: colors.text },
  pillText: { color: colors.accentText, fontSize: sizes.big, fontWeight: '900' },
});

// Learn more https://docs.expo.dev/guides/customizing-metro
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// Phase 3: bundle the on-device AI model (.tflite) with the app.
config.resolver.assetExts.push('tflite');

module.exports = config;

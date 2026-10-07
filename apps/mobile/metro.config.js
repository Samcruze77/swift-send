const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');
const config = getDefaultConfig(__dirname);
// packages/shared is plain TypeScript with no React imports, so it cannot pull the web app's React into this bundle.
config.watchFolders = [...(config.watchFolders ?? []), path.resolve(__dirname, '../../packages/shared')];
module.exports = config;

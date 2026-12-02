// Lets Metro resolve the SDK from the parent folder (file:.. dependency) while forcing a single
// copy of react / react-native: the SDK's own devDependencies must never be bundled twice.
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const sdkRoot = path.resolve(projectRoot, '..');
const config = getDefaultConfig(projectRoot);

config.watchFolders = [sdkRoot];
config.resolver.nodeModulesPaths = [path.resolve(projectRoot, 'node_modules')];
config.resolver.disableHierarchicalLookup = true;
config.resolver.blockList = [new RegExp(`${path.resolve(sdkRoot, 'node_modules').replace(/[\\^$*+?.()|[\]{}]/g, '\\$&')}/.*`)];

module.exports = config;

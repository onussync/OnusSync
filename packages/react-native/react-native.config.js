// Lets the React Native CLI (and Expo prebuild) autolink the Android module. No manual
// MainApplication edits are needed.
module.exports = {
  dependency: {
    platforms: {
      android: {
        sourceDir: './android',
        packageImportPath: 'import com.onussync.reactnative.OnusSyncSecurityPackage;',
        packageInstance: 'new OnusSyncSecurityPackage()',
      },
    },
  },
};

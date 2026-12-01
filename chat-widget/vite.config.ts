import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * The bundle runs on customer pages and is decoded with the host page's charset, which may not
 * be UTF-8. Escape every non-ASCII UTF-16 code unit as \uXXXX (valid in JS strings, template
 * literals, regular expressions, and identifiers) so text such as "…" renders correctly anywhere.
 */
function asciiOnly(): Plugin {
  const escape = (code: string) =>
    code.replace(/[\u0080-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return {
    name: 'onussync-ascii-only',
    enforce: 'post',
    // After minification (the minifier would turn escapes back into characters).
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk') output.code = escape(output.code);
      }
    },
  };
}

// Library build: one self-contained IIFE (`dist/onussync-widget.js`) that a customer website
// embeds with a <script> tag. React is bundled in; widget CSS is imported as a string
// (`?inline`) and injected into the widget's shadow root, so nothing is added to the host page.
export default defineConfig(({ command }) => ({
  plugins: [react(), asciiOnly()],
  // Library mode does not replace process.env.NODE_ENV; React needs it for the production build.
  define: command === 'build' ? { 'process.env.NODE_ENV': JSON.stringify('production') } : {},
  server: {
    fs: {
      // Allow importing the single-source branding config from ../packages/branding.
      allow: ['.', '../packages/branding'],
    },
  },
  build: {
    target: 'es2022',
    lib: {
      entry: 'src/embed.tsx',
      name: 'OnusSyncWidget',
      formats: ['iife'],
      fileName: () => 'onussync-widget.js',
    },
  },
}));

import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { publicBranding } from '../packages/branding/index.js';

/** Fills %BRAND_PRODUCT_NAME% in index.html from the shared branding package. */
function brandingHtml(): Plugin {
  return {
    name: 'onussync-branding-html',
    transformIndexHtml: (html) =>
      html.replaceAll('%BRAND_PRODUCT_NAME%', escapeHtml(publicBranding.productName)),
  };
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const apiProxyTarget = env.VITE_DEV_API_PROXY_TARGET || 'http://127.0.0.1:3000';

  return {
    plugins: [react(), brandingHtml()],
    server: {
      fs: {
        // Allow importing the single-source branding config from ../packages/branding.
        allow: ['.', '../packages/branding'],
      },
      proxy: {
        // Forward /api requests in dev so HttpOnly session and CSRF cookies stay same-origin.
        '/api': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
      },
    },
  };
});

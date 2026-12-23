/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  // Load env file based on `mode` in the current working directory.
  const env = loadEnv(mode, process.cwd(), '');

  return {
    server: {
      host: "::",
      port: 8080,
      proxy: {
        // Proxy WhatsApp API requests to avoid CORS issues in development
        '/api/whatsapp': {
          target: env.WHATSAPP_API_URL,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/whatsapp/, '/api'),
          configure: (proxy, options) => {
            proxy.on('proxyReq', (proxyReq, req, res) => {
              // Add basic auth header from environment variables
              const username = env.WHATSAPP_API_USERNAME || 'admin';
              const password = env.WHATSAPP_API_PASSWORD || '';
              const auth = Buffer.from(`${username}:${password}`).toString('base64');
              proxyReq.setHeader('Authorization', `Basic ${auth}`);
              // Cloudflare Access service token, when WhatsPoints is behind
              // a Cloudflare Tunnel (see docs/WHATSPOINTS_DEPLOYMENT.md)
              if (env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET) {
                proxyReq.setHeader('CF-Access-Client-Id', env.CF_ACCESS_CLIENT_ID);
                proxyReq.setHeader('CF-Access-Client-Secret', env.CF_ACCESS_CLIENT_SECRET);
              }
            });
          }
        }
      }
    },
  plugins: [
    react(),
    mode === 'development' &&
    componentTagger(),
  ].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    minify: 'terser',
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom'],
          ui: ['@radix-ui/react-dialog', '@radix-ui/react-select', '@radix-ui/react-popover'],
          supabase: ['@supabase/supabase-js'],
          query: ['@tanstack/react-query'],
          utils: ['date-fns', 'clsx', 'tailwind-merge']
        }
      }
    },
    chunkSizeWarningLimit: 1000,
  },
  optimizeDeps: {
    include: ['react', 'react-dom', '@supabase/supabase-js', '@tanstack/react-query']
  },
  // PWA Configuration
  define: {
    __PWA_VERSION__: JSON.stringify(process.env.npm_package_version || '1.0.0'),
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'api/**/*.test.js'],
    setupFiles: ['src/test/setup.ts'],
  },
}});

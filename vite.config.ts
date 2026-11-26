import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss()
  ],
  server: {
    host: '0.0.0.0',
    port: 3000,
    strictPort: true,
    hmr: process.env.DISABLE_HMR !== 'true',
    watch: {
      ignored: [
        '**/functions/**',
        '**/scripts/**',
        '**/src/tests/**',
        '**/public/**',
        '**/dist/**',
        '**/.git/**'
      ]
    }
  },
  optimizeDeps: {
    entries: ['index.html'],
    noDiscovery: true,
    holdUntilCrawlEnd: false,
    include: [
      'react',
      'react-dom',
      'react-dom/client',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'lucide-react',
      'firebase/app',
      'firebase/auth',
      'firebase/firestore',
      'firebase/functions',
      'firebase/messaging',
      'canvas-confetti'
    ],
    exclude: ['firebase-admin', 'firebase-functions', 'jsdom'],
    esbuildOptions: {
      sourcemap: false
    }
  }
});


import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { PRODUCT, TAGLINE } from '../server/brand.ts';

const api = { target: 'http://127.0.0.1:8080' };
/** Puts the product's name into the page and the phone's home-screen entry, so it is written down once. */
const brand = {
  name: 'brand',
  transformIndexHtml: (html: string) => html.replaceAll('%PRODUCT%', PRODUCT).replaceAll('%TAGLINE%', TAGLINE),
  generateBundle(this: any) {
    const icon = (src: string, sizes: string, purpose = 'any') => ({ src, sizes, type: 'image/png', purpose });
    this.emitFile({ type: 'asset', fileName: 'manifest.webmanifest', source: JSON.stringify({
      name: PRODUCT, short_name: PRODUCT, description: TAGLINE, start_url: '/', id: '/', display: 'standalone', background_color: '#f6f7f4', theme_color: '#0c4a39', lang: 'en-IN',
      icons: [icon('/icon-192.png', '192x192'), icon('/icon-512.png', '512x512'), icon('/icon-maskable.png', '512x512', 'maskable')],
      share_target: { action: '/share', method: 'POST', enctype: 'multipart/form-data', params: { text: 'text', files: [{ name: 'files', accept: ['application/pdf', 'image/*', '.xlsx', '.xls', '.csv', '.zip', '.docx'] }] } },
    }) });
  },
};
export default defineConfig({ plugins: [react(), brand], server: { proxy: { '/api': api, '/print': api } }, build: { outDir: 'dist', emptyOutDir: true } });

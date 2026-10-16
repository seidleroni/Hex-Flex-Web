import { mount } from 'svelte';
import './ui/app.css';
import './ui/grid/grid.css';
import App from './ui/App.svelte';

const app = mount(App, { target: document.getElementById('app')! });

// Offline support: register the service worker in production builds only.
if (import.meta.env.PROD && 'serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

export default app;

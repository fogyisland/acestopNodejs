import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import './index.css';
import { App } from './App';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('找不到 #root 容器，页面无法挂载');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

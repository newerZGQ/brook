import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import { queryClient } from './queryClient';
import { initTheme } from './shell/theme';
import { installViewportHeightSync } from './shell/viewportHeight';
import './styles.css';
import 'reactflow/dist/style.css';

// Size the shell to the visible area (soft keyboard) before the first paint.
installViewportHeightSync();
// Apply the stored / system theme before the first React render.
initTheme();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);

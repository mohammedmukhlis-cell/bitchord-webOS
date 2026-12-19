import './utils/webosPolyfills';

void import('./startApp');
import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, createHashRouter, RouterProvider } from 'react-router';
import { queryClient } from '@/lib/queryClient';
import { routes } from '@/routes';
import '@/styles/global.css';
import { isWebOS } from '@/utils/webosNav';

const router = isWebOS ? createHashRouter(routes) : createBrowserRouter(routes);
if (isWebOS) document.documentElement.classList.add('webos');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);

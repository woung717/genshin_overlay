import React from 'react';
import { createRoot } from 'react-dom/client';
import OverlayApp from './overlay/OverlayApp';
import ControlApp from './control/ControlApp';

const params = new URLSearchParams(window.location.search);
const win = params.get('window') === 'overlay' ? 'overlay' : 'control';
const root = createRoot(document.getElementById('root')!);
root.render(
  <React.StrictMode>{win === 'overlay' ? <OverlayApp /> : <ControlApp />}</React.StrictMode>,
);

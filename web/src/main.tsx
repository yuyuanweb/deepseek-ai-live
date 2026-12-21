import '@fontsource/zcool-kuaile';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/700.css';
import './styles/theme.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AdminPage } from './admin/AdminPage';
import { StagePage } from './stage/StagePage';

const isAdmin = window.location.pathname.startsWith('/admin');

createRoot(document.getElementById('root')!).render(<StrictMode>{isAdmin ? <AdminPage /> : <StagePage />}</StrictMode>);

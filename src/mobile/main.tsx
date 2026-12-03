import { createRoot } from 'react-dom/client';
import { MobileApp } from './MobileApp';
import '../assets/fonts/noto-sans-sc.css';
import '../assets/fonts/misans.css';
import './mobile.css';
import './mobile-birthdays.css';
import './compact.css';
createRoot(document.getElementById('root')!).render(<MobileApp />);

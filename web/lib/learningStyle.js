import { useEffect, useState } from 'react';
import { apiFetch } from './api';

// Every Explain view is open to everyone; a saved preference only picks the first tab.
export const AID_TABS = [
  { id: 'visual', label: 'Diagram' },
  { id: 'aural', label: 'Listen' },
  { id: 'read_write', label: 'Notes' },
  { id: 'kinesthetic', label: 'Real life' },
];

export function defaultAidTab(style) {
  return AID_TABS.some(tab => tab.id === style) ? style : 'visual';
}

export function useLearningStyle() {
  const [state, setState] = useState(null);
  useEffect(() => {
    let active = true;
    apiFetch('/learning-style').then(data => {
      if (active) setState(data && typeof data.enabled === 'boolean' ? data : { enabled: false, style: null, prompted: true });
    });
    return () => { active = false; };
  }, []);

  async function saveStyle(style) {
    const data = await apiFetch('/learning-style', { method: 'PUT', body: JSON.stringify({ style }) });
    if (data && typeof data.enabled === 'boolean') setState(data);
    return data;
  }

  return { learningStyle: state, saveStyle };
}

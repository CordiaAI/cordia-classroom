import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

export const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

// A component's own moving part (engine.mjs), made the first time it is asked for and stopped when the component goes.
export default function useMover(make) {
  const ref = useRef(null);
  const maker = useRef(make);
  maker.current = make;
  useEffect(() => () => { ref.current?.stop(); ref.current = null; }, []);
  return useCallback(() => (ref.current ||= maker.current()), []);
}

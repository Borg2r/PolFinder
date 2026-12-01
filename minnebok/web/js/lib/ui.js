// Den ene døra inn til Preact og htm. Alle moduler henter herfra, så den innkjøpte
// fila i vendor/ kan byttes ut ett sted.
//
// Merk hva som IKKE finnes: Fragment, memo, createPortal, forwardRef. En htm-mal kan
// returnere flere røtter, og ark/dialoger tegnes av OverlayHost i stedet for portaler.

export {
  h,
  html,
  render,
  Component,
  createContext,
  useState,
  useReducer,
  useEffect,
  useLayoutEffect,
  useRef,
  useImperativeHandle,
  useMemo,
  useCallback,
  useContext,
  useErrorBoundary,
} from '../../vendor/htm-preact.js';

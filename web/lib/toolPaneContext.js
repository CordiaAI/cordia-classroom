import { createContext, useContext, useEffect, useSyncExternalStore } from 'react';

// How a study tool knows it is in the chat's tool pane (components/ToolPane.js) and not on its own page.
// The tool pages (Learn, Flashcards, Quiz, Practice, a guide's Outline, Plan my week) are the same
// components in both places: in the pane they read their guide and query from here instead of the address,
// leave the address alone, give their progress to the pane's header, and their own back or exit closes
// the pane. Outside the pane every hook here does nothing.

// { tool, guideId, query, title, close(), open(pane), setQuery(query), setProgress(progress), onFullScreen(handler) }
// or null. onFullScreen: what to do as "Open full screen" is clicked, before the page opens (null to stop).
export const ToolPaneContext = createContext(null);

export function useToolPane() {
  return useContext(ToolPaneContext);
}

// A tool's progress for the pane's header: { label: 'Problem 2 of 10', done, current, total } or
// { label, segments: ['done', 'current', 'rest', ...] }; null when it has none right now.
export function usePaneProgress(progress) {
  const pane = useToolPane();
  const signature = progress ? JSON.stringify(progress) : '';
  useEffect(() => {
    if (!pane) return undefined;
    pane.setProgress(progress || null);
    return () => pane.setProgress(null);
  }, [pane, signature]);
}

// Which tool's pane is open beside the chat, for the rail's current button (DESIGN-SPEC 3.4), and the chat
// page that opens rail tools as panes while a chat is open (pages/home.js registers it).
let openTool = '';
let host = null;
let root = null;
const listeners = new Set();
const emit = () => listeners.forEach(listener => listener());

export function setOpenPaneTool(tool) {
  if (openTool === (tool || '')) return;
  openTool = tool || '';
  emit();
}

export function setPaneHost(next) {
  host = next || null;
  emit();
}

// The open pane's tool for Cordia's cursor (lib/agentCursor.js), read outside React.
export function getOpenPaneTool() {
  return { tool: openTool, guideId: '' };
}

export function paneHost() {
  return host;
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useOpenPaneTool() {
  return useSyncExternalStore(subscribe, () => openTool, () => '');
}

export function usePaneHost() {
  return useSyncExternalStore(subscribe, () => host, () => null);
}

// The sidebar folded for a pane (lib/toolPane.mjs foldsSidebar): data-pane-fold on <html> folds it in CSS
// (styles/system.css), and the sidebar reads it here to act folded (its names as tooltips, no fold toggle).
let paneFold = false;
export function setPaneFold(on) {
  if (paneFold === Boolean(on) || typeof document === 'undefined') return;
  paneFold = Boolean(on);
  if (paneFold) document.documentElement.dataset.paneFold = '';
  else delete document.documentElement.dataset.paneFold;
  emit();
}

export function usePaneFold() {
  return useSyncExternalStore(subscribe, () => paneFold, () => false);
}

// The student opened the sidebar while a pane is open (components/Sidebar.js): it stays open, and the pane
// covers the chat until it closes, when the chat page clears this (pages/home.js).
let sideKept = false;
export function keepSideOpen(on) {
  if (sideKept === Boolean(on)) return;
  sideKept = Boolean(on);
  emit();
}

export function useSideKeptOpen() {
  return useSyncExternalStore(subscribe, () => sideKept, () => false);
}

// The open pane's element. A tool's keyboard shortcuts (Space flips a card, 1 and 2 mark it) listen on the
// window; while it sits beside the chat they answer only to keys pressed inside the pane, so Space on a
// chat button or Enter on a sidebar link still does what it says.
export function setPaneRoot(element) {
  root = element || null;
}

export function keyOutsidePane(event) {
  if (!root || typeof document === 'undefined') return false;
  const target = event?.target;
  return Boolean(target) && target !== document.body && !root.contains(target);
}

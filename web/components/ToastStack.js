// The toasts of a page that has an Undo, as one stack: the message on top, the Undo toast below it (see
// toastStack in lib/guideActions.mjs, which is the one rule for what shows). stack: its result.
// onUndo: the delete's Undo; onUndoMove: the Undo of a move that made a guide private. top: a toast the page
// draws itself, above the rest.
export default function ToastStack({ stack, onUndo, onUndoMove, top = null }) {
  if (!stack.length && !top) return null;
  return (
    <div className="c-toast-stack">
      {top}
      {stack.map(item => (
        <div key={item.kind} className="c-toast" role="status" data-toast={item.kind}>
          <span>{item.text}</span>
          {item.kind === 'undo' && <button type="button" className="c-btn c-btn--quiet" onClick={onUndo}>Undo</button>}
          {item.kind === 'undo-move' && <button type="button" className="c-btn c-btn--quiet" onClick={onUndoMove}>Undo</button>}
        </div>
      ))}
    </div>
  );
}

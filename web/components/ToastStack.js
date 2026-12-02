// The toasts of a page that has an Undo, as one stack: the message on top, the Undo toast below it (see
// toastStack in lib/guideActions.mjs, which is the one rule for what shows). stack: its result.
export default function ToastStack({ stack, onUndo }) {
  if (!stack.length) return null;
  return (
    <div className="c-toast-stack">
      {stack.map(item => (
        <div key={item.kind} className="c-toast" role="status" data-toast={item.kind}>
          <span>{item.text}</span>
          {item.kind === 'undo' && <button type="button" className="c-btn c-btn--quiet" onClick={onUndo}>Undo</button>}
        </div>
      ))}
    </div>
  );
}

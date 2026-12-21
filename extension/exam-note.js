// exam-note.js: the side panel's calm note on a quiz or exam page (the rules are in examGuard.js).
// watch() returns a function that asks the worker whether the open tab is one, shows or hides the note, and tells the panel.
window.CordiaExamNote = {
  watch(note, runtime, apply) {
    return async () => {
      const blocked = Boolean((await runtime({ action: 'examCheck' }))?.blocked);
      note.hidden = !blocked;
      apply(blocked);
    };
  },
};

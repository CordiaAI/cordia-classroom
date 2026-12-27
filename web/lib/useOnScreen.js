import { useEffect } from 'react';
import { showing } from './onScreen.mjs';

// The question on screen in a quiz, Learn, Practice or a flashcard round, so the Tutor can be asked about "this one".
export default function useOnScreen(question, answered = false) {
  useEffect(() => (question ? showing({ question, answered }) : undefined), [question, answered]);
}

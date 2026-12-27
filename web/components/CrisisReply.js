import { useEffect } from 'react';
import AcademicInfinityMark from './AcademicInfinityMark';
import { crisisShown } from '../lib/crisisStay.mjs';

// The supportive reply a grading or check page shows when the student's typed answer was a crisis message (hotfix C2:
// POST /practice/grade, /quiz/{id}/grade, /study-aids/check answer { crisis: true, reply } instead of a grade; Learn's
// typed cards ask POST /tutor/crisis-screen). It reads as a message from the Tutor (DESIGN-SPEC 4.3: the 32px glass
// mark, then 17/1.55 text), never as a wrong answer: no red, no "Not quite", no grade. The text is the server's
// (lib/tutorCrisis.mjs crisisReply); this component only shows it. Styles: .crisis-reply in styles/system.css.
export default function CrisisReply({ text }) {
  // Nothing asked for before it takes the student away from it (lib/crisisStay.mjs).
  useEffect(() => { if (text) crisisShown(); }, [text]);
  if (!text) return null;
  return (
    <div className="crisis-reply" role="status">
      <span className="cordia-tutor-avatar" aria-hidden="true"><AcademicInfinityMark title="" /></span>
      <p>{text}</p>
    </div>
  );
}

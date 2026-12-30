import { useEffect, useRef } from 'react';
import AcademicInfinityMark from './AcademicInfinityMark';
import { crisisParts } from '../lib/tutorFormat.mjs';
import { crisisShown } from '../lib/crisisStay.mjs';

// The crisis reply (lib/tutorCrisis.mjs) with its numbers one tap away. The words are the server's, letter for letter: the
// phrases it already uses open the phone or a text, and any other reply shows as it came.
export function CrisisText({ text }) {
  return (
    <p className="tutor-crisis-text">
      {crisisParts(text).map((part, index) => (part.href
        ? <a key={index} href={part.href} className="tutor-crisis-link" aria-label={part.label}>{part.text}</a>
        : part.text))}
    </p>
  );
}

// The supportive reply a grading or check page shows when the student's typed answer was a crisis message (hotfix C2:
// POST /practice/grade, /quiz/{id}/grade, /study-aids/check answer { crisis: true, reply } instead of a grade; Learn's
// typed cards ask POST /tutor/crisis-screen). It reads as a message from the Tutor (DESIGN-SPEC 4.3: the 32px glass
// mark, then 17/1.55 text), never as a wrong answer: no red, no "Not quite", no grade. The text is the server's
// (lib/tutorCrisis.mjs crisisReply); this component only shows it. Styles: .crisis-reply in styles/system.css.
export default function CrisisReply({ text }) {
  // Nothing asked for before it takes the student away from it (lib/crisisStay.mjs).
  useEffect(() => { if (text) crisisShown(); }, [text]);
  // On a phone a guide's tools lie over the end of the page: the reply comes clear of them, so its numbers can be tapped
  // (scroll-margin in styles/phone.css).
  const reply = useRef(null);
  useEffect(() => { if (text && document.querySelector('.guide-dock')) reply.current?.scrollIntoView({ block: 'nearest' }); }, [text]);
  if (!text) return null;
  return (
    <div ref={reply} className="crisis-reply" role="status">
      <span className="cordia-tutor-avatar" aria-hidden="true"><AcademicInfinityMark title="" /></span>
      <CrisisText text={text} />
    </div>
  );
}

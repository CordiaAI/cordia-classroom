// Practice has one answer box: the board's typed page. What is typed there (or read from handwriting by Tidy) is the
// answer Check sends to POST /practice/grade.

// The grader reads the first 3000 characters of a field (backend services/llm.py), so the rest of a long answer goes
// as `work`: all of it is read, its last line included.
const GRADER_READS = 3000;
// The longest answer POST /practice/grade accepts (backend schemas.py PracticeGradeRequest.student_answer).
export const ANSWER_MAX = 4000;

export const typedAnswer = (answers, index) => String(answers?.[index] || '').trim();

export function gradeRequest(problem, studentAnswer) {
  return {
    prompt: problem.prompt,
    reference: problem.answer,
    worked_solution: problem.worked_solution || '',
    student_answer: studentAnswer,
    work: studentAnswer.slice(GRADER_READS),
  };
}

// Progress saved when there were two boxes: typed work first, then the answer.
export function savedAnswers(answers = {}, workText = {}) {
  const merged = { ...answers };
  for (const [index, work] of Object.entries(workText)) {
    if (work) merged[index] = [work, answers[index]].filter(Boolean).join('\n');
  }
  return merged;
}

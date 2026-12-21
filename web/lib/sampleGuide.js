// One sample guide every student can try, written to work for any subject.
const pairs = [
  ['What is retrieval practice?', 'Retrieval practice is recalling information from memory instead of rereading it. Each successful recall strengthens the memory and makes it easier to reach next time.'],
  ['Why does spacing out study sessions help?', 'Spacing lets a little forgetting happen between sessions. Recalling something you have partly forgotten takes more effort, and that effort makes the memory last longer than cramming does.'],
  ['What is the forgetting curve?', 'The forgetting curve describes how quickly new information fades without review. Most loss happens in the first days, and each well-timed review flattens the curve.'],
  ['What is interleaving?', 'Interleaving mixes different topics or problem types in one session instead of practicing one type at a time. It helps you learn to choose the right approach, not just repeat one.'],
  ['How does explaining an idea in your own words help?', 'Explaining forces you to connect the idea to what you already know and exposes gaps. If you cannot explain it simply, you have found what to study next.'],
  ['Why do mistakes help learning?', 'A wrong answer followed by the right explanation is remembered better than a right guess. Mistakes show exactly where understanding breaks down.'],
];

// The sample's questions, written ahead of time so its quiz opens at once instead of waiting for the
// model. Each one's wrong choices are about as long as the right one and use the question's own words as
// much as it does; the right one sits at a different position in each (tests/test_item_giveaways.py checks).
const wrongChoices = [
  [
    'Retrieval practice is rereading notes several times until they feel familiar. Each pass through the notes strengthens the memory and makes it easier to find later.',
    'Retrieval practice is studying a topic right before a test so it stays fresh. The closer the review is to the exam, the stronger the memory becomes afterward.',
    'Retrieval practice is copying out a summary of the material word for word. Writing it out slowly builds the memory and makes it easier to reach in time.',
  ],
  [
    'Spacing gives the brain more total hours to absorb new material across sessions. Every extra hour of exposure adds the same amount of memory, so more sessions always means more learning.',
    'Spacing keeps each study session short enough that attention never drifts. Short sessions feel easy, and that ease makes the memory last longer than cramming does.',
    'Spacing means the material is reviewed in the same order at every session. Seeing that order each time is what makes the memory last longer than cramming does.',
  ],
  [
    'The forgetting curve describes how quickly a student learns new information. Most gains happen in the first days, and each extra review steepens the curve.',
    'The forgetting curve describes how information fades at the same steady rate. Loss is equal every day, and reviewing has no effect on the curve.',
    'The forgetting curve describes how much a student forgets between one test and the next. Most loss happens right after the test, and the curve resets with each new exam.',
  ],
  [
    'Interleaving means practicing one topic or problem type at a time until it is mastered. It helps you repeat the approach quickly, but not choose between approaches.',
    'Interleaving splits a long session into several short breaks between topics. It helps you rest your attention, but not learn which approach fits a problem.',
    'Interleaving adds easier problems between harder ones within a single session. It helps you stay confident, but not choose the right approach for each problem.',
  ],
  [
    'Explaining lets you repeat the idea exactly as written, which locks the wording in. If you can recite it word for word, you can be sure you understand what it means.',
    'Explaining an idea out loud makes you feel more confident about it right away. If you feel confident, you have found the part you can stop studying for good.',
    'Explaining shows your teacher which idea you understand best. If your explanation is long enough, you have already covered everything you need to study next.',
  ],
  [
    'A wrong answer is forgotten faster than a right guess because it feels unpleasant. Mistakes show mostly that a student should have studied the material longer.',
    'A wrong answer is best ignored so the right explanation is not confused with it. Mistakes show exactly which parts of the text are written badly.',
    'A wrong answer repeated several times is remembered better than a right guess. Mistakes show how often the same fact has to be reread before it sticks.',
  ],
];
const rightAt = [2, 0, 3, 1, 0, 2];

export const SAMPLE_QUIZ = pairs.map(([question, answer], index) => {
  const options = [...wrongChoices[index]];
  options.splice(rightAt[index], 0, answer.replace(/\.$/, ''));
  return { question, options, correct_index: rightAt[index], choices_v: 2 };
});

export const SAMPLE_GUIDE = {
  title: 'How Memory Works',
  study_guide: pairs.map(([question, answer], index) => `Q${index + 1}: ${question}\nA${index + 1}: ${answer}`).join('\n'),
  notes: [
    '- Recall beats rereading.',
    '- Space reviews over days, not hours.',
    '- Mix topics in one session.',
    '- Explain ideas in your own words.',
    '- Treat mistakes as a map of what to study.',
  ].join('\n'),
  flashcards: [
    { front: 'Retrieval practice', back: 'Recalling information from memory instead of rereading it.' },
    { front: 'Spacing', back: 'Spreading study sessions out over time so some forgetting happens between them.' },
    { front: 'Forgetting curve', back: 'How quickly new information fades without review.' },
    { front: 'Interleaving', back: 'Mixing different topics or problem types in one session.' },
    { front: 'Self-explanation', back: 'Explaining an idea in your own words to find gaps.' },
    { front: 'Errorful learning', back: 'Learning from a wrong answer followed by the right explanation.' },
  ],
  // Saved with the guide so its first quiz is instant (the server accepts this for the sample only).
  quiz_questions: SAMPLE_QUIZ,
  source_type: 'sample',
  source_title: 'Cordia sample',
};

export const SAMPLE_HEADINGS = pairs.map(([question]) => question.replace(/\?$/, ''));

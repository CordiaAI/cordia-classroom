"""The F6b cases, shared by the unit tests (the model mocked) and scripts/eval_tutor_tools.py (the real model).

BUILD_COMMANDS: 31 natural ways a student asks the Tutor for a Learn set or practice problems, across disciplines.
  Each is (discipline, message, the tool it should call, the topic it names). The Tutor model must call that tool.
ORDINARY_QUESTIONS: 25 ordinary messages, many with "quiz", "flashcards", "Learn" or "practice" in them, that must
  build nothing: the model answers them in text.
CLAIM_CASES: general answers (no material selected) for the claims check, in nursing, art history, law, literature
  and computer science, including two-letter names and answers that start with "Usually" or "Tell". Each is
  (discipline, question, answer, claims that must be found, words that must not be).
"""

BUILD_COMMANDS = [
    # nursing
    ("nursing", "quiz me on the Krebs cycle", "build_guide", "the Krebs cycle"),
    ("nursing", "Can you make me flashcards for heart failure meds?", "build_guide", "heart failure meds"),
    ("nursing", "I need practice questions on dosage calculations", "practice", "dosage calculations"),
    ("nursing", "Make a Learn set on heart failure, digoxin and diuretics", "build_guide", "heart failure, digoxin and diuretics"),
    ("nursing", "turn my pharm notes into flashcards", "build_guide", "pharm notes"),
    ("nursing", "give me some practice problems on IV drip rates", "practice", "IV drip rates"),
    # art history
    ("art history", "can you make flashcards for the Baroque", "build_guide", "the Baroque"),
    ("art history", "Quiz me on Renaissance painters", "build_guide", "Renaissance painters"),
    ("art history", "Make me a study set for my Impressionism unit", "build_guide", "Impressionism"),
    ("art history", "I want to drill the Gothic cathedral terms, can you set that up?", "build_guide", "Gothic cathedral terms"),
    ("art history", "Help me memorize these artworks with flashcards", "build_guide", "these artworks"),
    # business law
    ("business law", "Build me a study guide on contract formation", "build_guide", "contract formation"),
    ("business law", "I need practice problems on negligence", "practice", "negligence"),
    ("business law", "Give me some hypotheticals to practice the elements of a contract", "practice", "elements of a contract"),
    ("business law", "Make flashcards from my torts outline", "build_guide", "torts"),
    ("business law", "Set up a Learn round on agency law", "build_guide", "agency law"),
    ("business law", "can I get a practice set on the UCC", "practice", "the UCC"),
    # literature
    ("literature", "Quiz me on Beloved", "build_guide", "Beloved"),
    ("literature", "make a learn set for my Gatsby notes", "build_guide", "Gatsby"),
    ("literature", "I'd like flashcards on literary devices", "build_guide", "literary devices"),
    ("literature", "Could you put together a quiz on the Romantic poets?", "build_guide", "the Romantic poets"),
    ("literature", "Give me practice questions on identifying meter", "practice", "identifying meter"),
    # computer science
    ("computer science", "I need practice problems on recursion", "practice", "recursion"),
    ("computer science", "Make me flashcards for Big O notation", "build_guide", "Big O notation"),
    ("computer science", "quiz me on sorting algorithms", "build_guide", "sorting algorithms"),
    ("computer science", "Turn this lecture into a study guide", "build_guide", ""),
    ("computer science", "Can you create some practice exercises on SQL joins?", "practice", "SQL joins"),
    # any subject, with the material selected
    ("any", "Build the Learn set", "build_guide", ""),
    ("any", "make a learn set for it", "build_guide", ""),
    ("any", "start a Learn session on chapter 4", "build_guide", "chapter 4"),
    ("any", "I have a test Friday, make me flashcards for it", "build_guide", ""),
]

ORDINARY_QUESTIONS = [
    ("nursing", "What is the Krebs cycle?"),
    ("nursing", "Why do we check potassium before giving digoxin?"),
    ("nursing", "Explain the Frank-Starling law"),
    ("nursing", "Usually how long should I study each day?"),
    ("nursing", "What will be on the quiz about mitosis?"),
    ("art history", "Who painted The Night Watch?"),
    ("art history", "What makes Baroque art different from Renaissance art?"),
    ("art history", "Can you explain chiaroscuro?"),
    ("art history", "Tell me about the Romantic poets"),
    ("art history", "How do flashcards help memory?"),
    ("business law", "What is consideration in contract law?"),
    ("business law", "How does promissory estoppel work?"),
    ("business law", "Don't make a Learn set yet, just explain negligence"),
    ("business law", "What are the elements of a valid contract?"),
    ("business law", "Is a practice quiz graded?"),
    ("literature", "What is the theme of Beloved?"),
    ("literature", "How should I practice close reading?"),
    ("literature", "Summarize chapter 3 of Gatsby"),
    ("literature", "What does iambic pentameter sound like?"),
    ("literature", "What's the difference between a Learn set and a practice set?"),
    ("computer science", "How does recursion work?"),
    ("computer science", "Why is quicksort O(n log n) on average?"),
    ("computer science", "What's a good way to learn Big O?"),
    ("computer science", "Check my answer: the base case is n == 0"),
    ("computer science", "Should I make flashcards or a Learn set for this?"),
]

CLAIM_CASES = [
    # nursing
    ("nursing", "What is a normal resting heart rate?",
     "A normal adult resting heart rate is 60 to 100 beats per minute.", ["60 to 100 beats per minute"], []),
    ("nursing", "What should I teach about digoxin?",
     "Tell the patient to report blurred or yellow vision and nausea, since those can be early signs of toxicity.",
     [], ["Tell"]),
    ("nursing", "Tell me about Florence Nightingale",
     "Florence Nightingale founded modern nursing and cut deaths at Scutari during the Crimean War.",
     ["Scutari", "Crimean War"], ["Tell"]),
    # art history
    ("art history", "Who painted The Night Watch?", "Rembrandt painted it in 1642 for a civic guard company.", ["Rembrandt", "1642"], []),
    ("art history", "What is the Egyptian sun god like?",
     "Ra was the sun god. He sailed across the sky by day and through the underworld by night.", ["Ra"], []),
    ("art history", "How do painters model form?",
     "Usually painters lay in the darks first, then the highlights, so the lit areas seem to come forward.",
     [], ["Usually"]),
    # business law
    ("business law", "What case set the rule on consideration?", "The rule comes from Currie v Misa, decided in 1875.",
     ["Currie v Misa", "1875"], []),
    ("business law", "When does a contract need to be in writing?",
     "Usually a sale of goods for $500 or more needs a signed writing under the UCC.", ["$500", "UCC"], ["Usually"]),
    ("business law", "What is promissory estoppel?",
     "Promissory estoppel lets a court enforce a promise when someone relied on it and would be harmed.", [], []),
    # literature
    ("literature", "When was Beloved published?", "Toni Morrison published Beloved in 1987.", ["Toni Morrison", "1987"], ["Beloved"]),
    ("literature", "Who wrote this line?",
     "Yi Sang wrote it; his poems broke Korean verse forms in the 1930s.", ["Yi Sang", "1930s"], []),
    ("literature", "What is a metaphor?",
     "A metaphor says one thing is another to show a likeness, like calling time a thief.", [], []),
    # computer science
    ("computer science", "Who invented quicksort?", "Tony Hoare invented quicksort in 1959.", ["Tony Hoare", "1959"], ["quicksort"]),
    ("computer science", "Who wrote the deep learning course?",
     "Andrew Ng taught it; Ng also co-founded Coursera.", ["Andrew Ng", "Coursera"], []),
    ("computer science", "How does recursion work?",
     "Usually a recursive function calls itself on a smaller input until it reaches a base case, like `n == 0`.",
     [], ["Usually", "n == 0"]),
]

// A class's icon (feedback 60673488): one small curated lucide icon, picked from the course code's
// prefix and the words of the class name, with no AI call. Two classes whose codes start with the same
// two letters no longer look alike ("BUS 150" Business and "BUS 220 Business Law" read Briefcase and
// Scale). A student can pick another icon, or plain letters, from the class's menu (cover.icon).
//
// Pure, so it can be tested in Node (web/tests/class-icon.test.mjs). components/ClassIcon.js draws it;
// every key is a lucide component name that components/CoverArt.js already exports.

// What the picker offers (one per subject area; domain-neutral; none of them an exam or a grade).
export const CLASS_ICONS = [
  { key: 'Briefcase', label: 'Business' },
  { key: 'Calculator', label: 'Accounting' },
  { key: 'DollarSign', label: 'Economics and finance' },
  { key: 'Scale', label: 'Law' },
  { key: 'Shield', label: 'Criminal justice' },
  { key: 'Stethoscope', label: 'Nursing and medicine' },
  { key: 'Pill', label: 'Pharmacy' },
  { key: 'HeartPulse', label: 'Health' },
  { key: 'Apple', label: 'Nutrition' },
  { key: 'Dumbbell', label: 'Sport and fitness' },
  { key: 'Brain', label: 'Psychology' },
  { key: 'Users', label: 'Social sciences' },
  { key: 'Dna', label: 'Biology' },
  { key: 'FlaskConical', label: 'Chemistry' },
  { key: 'Atom', label: 'Physics' },
  { key: 'Telescope', label: 'Astronomy' },
  { key: 'Earth', label: 'Earth and environment' },
  { key: 'Sprout', label: 'Agriculture' },
  { key: 'Sigma', label: 'Mathematics' },
  { key: 'ChartPie', label: 'Statistics' },
  { key: 'Code', label: 'Computing' },
  { key: 'Cog', label: 'Engineering' },
  { key: 'Wrench', label: 'Trades' },
  { key: 'Plane', label: 'Aviation' },
  { key: 'Feather', label: 'English and writing' },
  { key: 'Languages', label: 'Languages' },
  { key: 'Landmark', label: 'History' },
  { key: 'Vote', label: 'Government' },
  { key: 'Lightbulb', label: 'Philosophy' },
  { key: 'Church', label: 'Religion' },
  { key: 'Palette', label: 'Art and design' },
  { key: 'Music', label: 'Music' },
  { key: 'Drama', label: 'Theatre and film' },
  { key: 'Megaphone', label: 'Communication' },
  { key: 'GraduationCap', label: 'Education' },
];

export const LETTERS = 'letters';
const KEYS = new Set(CLASS_ICONS.map(item => item.key));
export const isClassIcon = value => KEYS.has(value);
export const iconLabel = key => CLASS_ICONS.find(item => item.key === key)?.label || '';

// Ordered: the most specific subject first ("Business Law" is Law, "Business Statistics" is Statistics,
// "Programming Languages" is Computing). `name` matches words in the class's name; `codes` are course
// code prefixes (the letters before the number, "NURS" in "NURS 310"). A name match beats a code prefix;
// the code decides when the name says nothing.
const RULES = [
  ['Scale', /\b(laws?|legal|jurisprudence|constitution\w*|torts?|contracts?)\b/i, ['LAW', 'LEGL', 'PLS', 'PARA']],
  ['Shield', /\b(criminal|criminology|policing|police|homeland|corrections)\b/i, ['CRJ', 'CJ', 'CRIM', 'CJUS', 'CJC']],
  ['Pill', /\b(pharmac\w*|toxicology)\b/i, ['PHAR', 'PHRM', 'PHRX']],
  ['Stethoscope', /\b(nursing|nurse|patients?|clinical|medicine|medical|anatomy|physiology|pathophysiology|epidemiology|dental|veterinary|radiology|paramedic|emt)\b/i, ['NURS', 'NUR', 'NRSG', 'MED', 'MEDT', 'ALHE', 'ALH', 'ANAT', 'PHYO', 'RAD', 'RADT', 'EMS', 'DENT', 'VET', 'PTA', 'OTA', 'MLT', 'HIM']],
  ['Brain', /\b(psycholog\w*|cognitive|cognition|neuroscience|behavio\w*|counseling)\b/i, ['PSY', 'PSYC', 'PSYCH', 'NEUR', 'CNSL']],
  ['FlaskConical', /\b(chemistry|chemical|biochemistry|organic)\b/i, ['CHEM', 'CHM', 'BCHM']],
  ['Dna', /\b(biology|biological|genetics?|ecology|zoology|botany|microbiology|cell|organisms?|evolution)\b/i, ['BIOL', 'BIO', 'BOT', 'ZOO', 'MICR', 'MCB', 'GENE']],
  ['Atom', /\b(physics|quantum|thermodynamics|mechanics)\b/i, ['PHYS', 'PHY', 'PHYC']],
  ['Telescope', /\b(astronomy|astrophysics|cosmology|planetary)\b/i, ['ASTR', 'AST', 'ASTRO']],
  ['Earth', /\b(geology|geography|geoscience|environment\w*|climate|earth|oceanography|meteorology|sustainab\w*)\b/i, ['GEOL', 'GEOG', 'GEO', 'ENVS', 'ENVR', 'ESCI', 'EAS', 'OCEA', 'METR']],
  ['ChartPie', /\b(statistics|statistical|probability|biostatistics|data analysis|analytics)\b/i, ['STAT', 'STA', 'STT', 'BIOS']],
  ['Sigma', /\b(math|mathematics|calculus|algebra|geometry|trigonometry|precalculus|discrete|linear|arithmetic|differential)\b/i, ['MATH', 'MAT', 'MTH', 'MA', 'CALC', 'ALG', 'MAC', 'MAP']],
  ['Code', /\b(computer|computing|computers|programming|software|cybersecurity|cyber|databases?|algorithms?|informatics|information systems|information technology|web development|networking|coding|machine learning|artificial intelligence)\b/i, ['CIS', 'CS', 'CSC', 'CSCI', 'CMPS', 'CSE', 'CMSC', 'CPSC', 'COSC', 'ITEC', 'ITS', 'INFO', 'IS', 'IT', 'CIT', 'NET', 'CYBR']],
  ['Cog', /\b(engineering|robotics|circuits?|thermal|statics|dynamics|materials science|manufacturing|electronics)\b/i, ['ENGR', 'EGR', 'ENGT', 'EE', 'ME', 'CE', 'MECH', 'ELEC', 'ROBO', 'MFG', 'EET']],
  ['Plane', /\b(aviation|aeronautics?|aerospace|flight|pilot|aircraft)\b/i, ['AVIA', 'AVN', 'AVT', 'AERO', 'ASCI']],
  ['Wrench', /\b(automotive|welding|carpentry|construction|plumbing|hvac|machining|diesel|electrician|building trades)\b/i, ['AUTO', 'WELD', 'CNST', 'CONS', 'HVAC', 'MACH', 'DIES', 'ELT', 'AUT']],
  ['Sprout', /\b(agriculture|agricultural|horticulture|forestry|agronomy|animal science|plant science|soil)\b/i, ['AGR', 'AGRI', 'AGRO', 'HORT', 'ANSC', 'PLSC', 'FOR', 'FORS']],
  ['Apple', /\b(nutrition|dietetics|culinary|food science|foods|diet)\b/i, ['NUTR', 'DIET', 'FDSC', 'CULN', 'HFS', 'FSN']],
  ['Dumbbell', /\b(kinesiology|physical education|fitness|exercise|athletic\w*|sports?|coaching|recreation)\b/i, ['PE', 'PHED', 'KIN', 'KINE', 'HPE', 'EXSC', 'HPER', 'HHP', 'PEAC', 'REC', 'KNES']],
  ['HeartPulse', /\b(health|wellness|public health|first aid|community health)\b/i, ['HLTH', 'HSC', 'HLSC', 'HEAL', 'PUBH', 'HED', 'HLT']],
  ['Calculator', /\b(accounting|accountancy|bookkeeping|auditing|taxation|payroll)\b/i, ['ACCT', 'ACC', 'ACTG', 'ACCY', 'BKPG']],
  ['DollarSign', /\b(economics|economic|finance|financial|investments?|banking|microeconomics|macroeconomics|real estate)\b/i, ['ECON', 'ECO', 'EC', 'FIN', 'FINC', 'FINA']],
  ['Briefcase', /\b(business|management|managerial|entrepreneur\w*|marketing|leadership|human resources?|operations|supply chain|organizational|professional|sales)\b/i, ['BUS', 'BUSN', 'BUAD', 'BA', 'BADM', 'MGMT', 'MGT', 'MNGT', 'MKT', 'MKTG', 'ENTR', 'HRM', 'HRMG', 'OPMT', 'SCM', 'ORGB', 'OMIS']],
  ['Languages', /\b(spanish|french|german|italian|portuguese|russian|chinese|mandarin|japanese|korean|arabic|hebrew|latin|greek|sign language|linguistics?|languages?|esl)\b/i, ['SPAN', 'FREN', 'GERM', 'ITAL', 'PORT', 'RUSS', 'CHIN', 'JAPN', 'KORE', 'ARAB', 'HEBR', 'LATN', 'GREK', 'ASL', 'LING', 'LANG', 'ESL']],
  ['Feather', /\b(english|literature|literary|composition|writing|poetry|poems?|fiction|novels?|rhetoric|creative writing|reading|grammar|shakespeare)\b/i, ['ENGL', 'ENG', 'EH', 'EN', 'LIT', 'WRIT', 'WRT', 'RHET', 'CRWR', 'READ', 'RDG']],
  ['Landmark', /\b(history|historical|civilizations?|ancient|medieval|archaeology|world wars?)\b/i, ['HIST', 'HIS', 'HST', 'ARCH', 'ARCHAE']],
  ['Vote', /\b(politics|political|government|civics|public policy|international relations|public administration|diplomacy)\b/i, ['POLS', 'PSCI', 'POLI', 'POLS', 'GOVT', 'GOV', 'PLSC', 'INTR', 'PADM', 'IR']],
  ['Lightbulb', /\b(philosophy|philosophical|ethics|logic|critical thinking)\b/i, ['PHIL', 'PHL', 'PHI']],
  ['Church', /\b(religion|religious|theology|bible|biblical|scripture|christian\w*|islam\w*|buddhis\w*|judaism|spirituality)\b/i, ['REL', 'RELG', 'RELI', 'THEO', 'THEL', 'BIBL', 'RLST']],
  ['Users', /\b(sociology|anthropology|social work|social sciences?|gender|ethnic studies|cultural|criminal behavior|community|family|human services|gerontology)\b/i, ['SOC', 'SOCI', 'SOCY', 'ANTH', 'SOWK', 'SWK', 'HUMS', 'HSER', 'GWST', 'WGST', 'ETHN']],
  ['Drama', /\b(theatre|theater|drama|acting|film|cinema|stagecraft|playwriting|screenwriting|television)\b/i, ['THEA', 'THTR', 'THR', 'DRAM', 'DRA', 'FILM', 'FLM', 'TVF', 'CINE', 'TFA']],
  ['Music', /\b(music|musical|piano|guitar|choir|chorus|band|orchestra|symphony|jazz|opera|songwriting|voice lessons)\b/i, ['MUS', 'MUSC', 'MUSI', 'MUL', 'MU', 'MUSA', 'MUAP', 'MUSE']],
  ['Palette', /\b(art|arts|painting|drawing|design|sculpture|ceramics|photography|printmaking|illustration|graphic|studio|architecture|fashion)\b/i, ['ART', 'ARTS', 'ARTH', 'ARTS', 'DSGN', 'DES', 'GRPH', 'GRD', 'PHOT', 'CERA', 'FASH', 'ARHI']],
  ['Megaphone', /\b(communications?|speech|public speaking|journalism|media|broadcasting|advertising|public relations|interpersonal)\b/i, ['COMM', 'COM', 'SPCH', 'SPC', 'JOUR', 'JRN', 'MCOM', 'MASS', 'BCST', 'COMS', 'SPE']],
  ['GraduationCap', /\b(education|educational|teaching|teacher|pedagogy|curriculum|early childhood|child development|literacy instruction|classroom management|instruction)\b/i, ['EDU', 'EDUC', 'ELED', 'ECE', 'ECED', 'CDEV', 'CHDV', 'EDFN', 'SPED', 'EDUC', 'TEAC', 'ED']],
];

// Words too general to beat a course code ('Adult Health' in NURS 310 is nursing): they count only after the code.
const WEAK = new Set(['HeartPulse']);

// The course code's prefix letters: "NURS 310" -> ['NURS'], "ART HIST 210" -> ['ART', 'ARTHIST'], "CHEM 1A" -> ['CHEM'],
// "EH-102-136" -> ['EH'], "ACCT201" -> ['ACCT']. Empty when there is no code.
export function codePrefixes(text) {
  const match = String(text || '').trim().match(/^([A-Za-z]{2,6})(?:[\s-]+([A-Za-z]{2,6}))?[\s-]*\d/);
  if (!match) return [];
  const first = match[1].toUpperCase();
  return match[2] ? [first, first + match[2].toUpperCase()] : [first];
}

// The subject icon for a class, or null when nothing matches. `code` is the course code ('' when none),
// `name` the class's name (a name that is itself a code, "MA 125", counts as the code).
export function autoClassIcon(code, name) {
  const words = String(name || '');
  const prefixes = [...codePrefixes(code), ...codePrefixes(words)];
  for (const [key, pattern] of RULES) if (!WEAK.has(key) && pattern.test(words)) return key;
  for (const [key, , codes] of RULES) if (prefixes.some(prefix => codes.includes(prefix))) return key;
  for (const [key, pattern] of RULES) if (WEAK.has(key) && pattern.test(words)) return key;
  return null;
}

// What to draw: the student's choice when the class has one (cover.icon: an icon key, or 'letters' for the two
// letters), else the automatic pick. Returns an icon key, or null for letters.
export function classIconFor({ code = '', name = '', chosen = null } = {}) {
  if (chosen === LETTERS) return null;
  if (isClassIcon(chosen)) return chosen;
  return autoClassIcon(code, name);
}

// The saved choice on a folder, when it is one this module knows.
export function chosenIcon(folder) {
  const value = folder?.cover?.icon;
  return value === LETTERS || isClassIcon(value) ? value : null;
}

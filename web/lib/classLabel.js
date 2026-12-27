// Canvas names classes like "MUL 101 MUL-101-102: Introduction to Music". In menus the name
// reads first and the course code sits under it: { title: 'Introduction to Music', code: 'MUL 101' }.
export function classLabel(name) {
  const text = String(name || '').trim();
  const colon = text.indexOf(': ');
  if (colon < 0) return { title: text, code: '' };
  const before = text.slice(0, colon);
  // A dashed Canvas code with its section ("BUS-101-101") reads "BUS 101".
  const dashed = before.match(/^([A-Z]{2,5})-(\d{2,4}[A-Z]?)-[A-Z0-9]{1,4}(?=\s|$)/);
  const code = dashed ? `${dashed[1]} ${dashed[2]}` : before.match(/^[A-Z]{2,5}\s?\d{2,4}[A-Z]?/)?.[0] || before;
  return { title: text.slice(colon + 2).trim() || text, code };
}

// Where a course code and a class name share one line: "BUS 101 · Prof Experience I".
export function classDisplay(code, name) {
  const [short, full] = [code, name].map(part => String(part || '').trim());
  // A name that already starts with the code stands alone.
  if (short && full.startsWith(short) && !/^[A-Za-z0-9]/.test(full.slice(short.length))) return full;
  return [short, full].filter(Boolean).join(' · ');
}

// The same for a saved class name ("BUS 101 BUS-101-01: Prof Experience I"). A name with no course code stays as written.
export function classNameDisplay(name) {
  const { title, code } = classLabel(name);
  return /^[A-Z]{2,5}\s?\d{2,4}[A-Z]?$/.test(code) ? classDisplay(code, title) : String(name || '').trim();
}

// What the web server's logs may say about a failure. An error's message can quote anything (a database row, an address
// with an id, the model's answer, which is made from the student's notes), so a log line gets its class and codes only.
const SAFE_CODE = /^(?:[A-Za-z0-9]{1,12}|[A-Za-z]{1,20}(?:_[A-Za-z]{1,20}){1,5})$/;

export function errorLabel(error) {
  if (!error || typeof error !== 'object') return 'Error';
  const parts = [/^\w{1,60}$/.test(error.name) ? error.name : 'Error'];
  if (Number.isInteger(error.status)) parts.push(`status=${error.status}`);
  for (const code of new Set([error.code, error.cause?.code])) if (typeof code === 'string' && SAFE_CODE.test(code)) parts.push(`code=${code}`);
  return parts.join(' ');
}

// The fixed start of one of our own reasons ("not JSON: <the answer>", "no set can be copied (<names>)").
export const reasonLabel = why => String(why || '').split(/[:(]/)[0].trim().slice(0, 80);

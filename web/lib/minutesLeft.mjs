// Recording time left, as a person says it: "45 min left", "20 hours left", "1 hr 30 min left".
export function minutesLeftLabel(minutes) {
  const total = Math.max(0, Math.floor(Number(minutes) || 0));
  if (total < 60) return `${total} min left`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (!rest) return `${hours} ${hours === 1 ? 'hour' : 'hours'} left`;
  return `${hours} hr ${rest} min left`;
}

// Dashboard course work: Upcoming is work with a future due date, soonest first. Open work with
// no due date is listed apart (older servers still send it inside `upcoming`).
const time = iso => (iso ? new Date(iso).getTime() : NaN);

export function splitUpcoming(data, extra = [], now = Date.now()) {
  const open = [...(data?.upcoming || []), ...(data?.undated || []), ...extra];
  const dated = open.filter(item => Number.isFinite(time(item?.due_at)) && time(item.due_at) >= now - 86400000);
  const undated = open.filter(item => item && !Number.isFinite(time(item.due_at)));
  return { upcoming: dated.sort((a, b) => time(a.due_at) - time(b.due_at)), undated };
}

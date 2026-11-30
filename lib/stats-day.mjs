// The stats page speaks in the owner's own days: Switzerland rolls over at
// midnight even while the function that writes the counter runs somewhere else.
const TIME_ZONE = 'Europe/Zurich';
const DAY_MS = 86400000;

// en-CA formats as YYYY-MM-DD, which sorts and reads well as a key.
export function dayKey(when = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(when);
}

// Oldest first, so the last entry is always today.
export function recentDays(count = 7, now = new Date()) {
  const days = [];
  for (let i = count - 1; i >= 0; i--) days.push(dayKey(new Date(now.getTime() - i * DAY_MS)));
  return days;
}

/** When this browser last opened each spreadsheet, by id (Sheets' "Last opened by me"). */
const STORAGE_KEY = 'spreedsheet-ai:opened';

export function openedTimes(): Record<string, number> {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as unknown;
    return value && typeof value === 'object' ? (value as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function write(times: Record<string, number>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(times));
  } catch {
    // Storage blocked: the home page sorts by when spreadsheets were changed instead.
  }
}

export function markOpened(id: string) {
  write({ ...openedTimes(), [id]: Date.now() });
}

export function forgetOpened(id: string) {
  const { [id]: _removed, ...rest } = openedTimes();
  write(rest);
}

export function pageRange(start: number, end: number): string {
  if (start === end) {
    return `${start}`;
  }
  return `${start}\u2013${end}`;
}

export function pagePhrase(start: number, end: number): string {
  if (start === end) {
    return `page ${start}`;
  }
  return `pages ${start}\u2013${end}`;
}


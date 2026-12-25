/** Today in India, wherever the reader is. */
export const todayIST = (): string => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

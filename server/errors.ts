export class AppError extends Error {
  status: number;
  detail?: unknown;
  constructor(status: number, message: string, detail?: unknown) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}
export const fail = (status: number, message: string, detail?: unknown): never => {
  throw new AppError(status, message, detail);
};
/** Rows hidden by row-level security and rows that do not exist are the same thing to the caller. */
export function found<T>(row: T, what = 'Not found'): NonNullable<T> {
  if (row === undefined || row === null) throw new AppError(404, what);
  return row;
}

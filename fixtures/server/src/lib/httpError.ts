/** An error the http trigger answers with `status` and `description`. */
export class HttpError extends Error {
  readonly status: number;
  readonly description: string;

  constructor(status: number, description: string) {
    super(description);
    this.name = 'HttpError';
    this.status = status;
    this.description = description;
  }
}

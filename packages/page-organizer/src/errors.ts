export class CannotDeleteLastPageError extends Error {
  constructor(message = 'Cannot delete the last remaining page in a document.') {
    super(message);
    this.name = 'CannotDeleteLastPageError';
  }
}

export class InvalidPageSelectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidPageSelectionError';
  }
}

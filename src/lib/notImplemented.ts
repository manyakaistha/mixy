export class NotImplementedError extends Error {
  constructor(what: string) {
    super(`${what} is not implemented yet`);
    this.name = 'NotImplementedError';
  }
}

export interface TaskOptions {
  onProgress?: (p: import('../core/types').ExportProgress) => void;
  signal?: AbortSignal;
}

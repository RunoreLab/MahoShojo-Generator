export interface RpgStorage {
  read(): Promise<{ revision: number; document: string | null }>;
  write(expectedRevision: number, document: string): Promise<number>;
}

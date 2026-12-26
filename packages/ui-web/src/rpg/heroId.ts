/** getRandomValues is available on local HTTP pages as well as in secure contexts. */
export function createHeroId(taken: ReadonlySet<string> = new Set()): string {
  for (let attempt = 0; attempt < 8; attempt++) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const id = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    if (!taken.has(id)) return id;
  }
  throw new Error('无法生成独立的角色编号，请重试。');
}

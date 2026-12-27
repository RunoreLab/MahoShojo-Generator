import { z } from 'zod/v3';

// Only the changeable slots and the player's choices are saved. All card values come from the rules.
const key = z.string().regex(/^[a-zA-Z0-9_-]{1,32}$/);
export const deckStateSchema = z.object({
  slots: z.tuple([key, key, key, key, key]),
  learned: z.array(z.object({ id: key, paid: z.boolean() }).strict()).max(100),
}).strict();
export type DeckState = z.infer<typeof deckStateSchema>;

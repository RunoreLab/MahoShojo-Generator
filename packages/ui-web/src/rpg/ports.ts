import type { RpgDraft, RpgSource } from '@mahoshojo/contracts/rpg';

export interface RpgProvider {
  label: string;
  hosted: boolean;
  unavailable?: string;
  generate(source: RpgSource, signal: AbortSignal): Promise<RpgDraft>;
}

export interface RpgSourcePanelProps {
  onSelectCard: (data: unknown) => void;
  onProvider: (provider: RpgProvider | null) => void;
  busy: boolean;
}

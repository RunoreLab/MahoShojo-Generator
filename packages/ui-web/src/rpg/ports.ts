import type { ReactNode } from 'react';
import type { CardLibraryModalProps } from '../card-library/CardLibraryModal';
import type { RpgDraft, RpgSource } from '@mahoshojo/contracts/rpg';

export interface RpgProvider {
  label: string;
  hosted: boolean;
  unavailable?: string;
  generate(source: RpgSource, signal: AbortSignal): Promise<RpgDraft>;
}

export interface RpgSourcePanelProps {
  showAvailability: boolean;
  onProvider: (provider: RpgProvider | null) => void;
}

export type RandomCharacterReader = (signal: AbortSignal) => Promise<unknown>;

export interface RpgLibraryProps {
  modal: Omit<CardLibraryModalProps, 'host'>;
  children: (readRandom: RandomCharacterReader) => ReactNode;
}

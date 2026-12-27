import type { Metadata } from 'next';
import { WebRpg } from '@/components/rpg/WebRpg';

export const metadata: Metadata = {
  title: '角色历练 - MahoShojo Generator',
  description: '从一张角色卡开始，读懂两路敌招，分配手牌迎击或直击。战后学招、调整牌组、挑战首领。进度保存在本机。',
};

export default function RpgRoute() {
  return <WebRpg />;
}

import type { Metadata } from 'next';
import { WebRpg } from '@/components/rpg/WebRpg';

export const metadata: Metadata = {
  title: '角色历练 - MahoShojo Generator',
  description: '从一张角色卡开始，手动回合战斗，解锁招式，挑战首领。进度保存在本机。',
};

export default function RpgRoute() {
  return <WebRpg />;
}

import {
  createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode,
} from 'react';
import { ImagePlus } from 'lucide-react';
import { LocalImageIdSchema } from '@mahoshojo/contracts/local-image-assets';
import type { LocalImagesHost } from '../local-images';
import { Action } from './bits';
import { ArtScene } from './ArtScene';
import { ArtDialog, positions, type ArtServices, type Position } from './ArtPicker';

export type { RpgArtGeneratorProps } from './ArtPicker';

// Two copies of one technique share the same illustration. A different blueprint has its own.
export function artId(hero: { card: { id: string } }, card: { id: string }) {
  return hero.card.id + ':' + card.id;
}

type Reference = { image: string; position: Position };
type Picture = { users: number; url: Promise<string> };
type Scope = ArtServices & { pictures: Map<string, Picture> };
const Context = createContext<Scope | null>(null);

export function RpgArtProvider({ host, protection, Generator, children }: ArtServices & { children: ReactNode }) {
  const value = useMemo<Scope>(() => ({ host, protection, Generator, pictures: new Map() }), [host, protection, Generator]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

const changeEvent = 'mahoshojo:rpg-art-change';
function subscribe(update: () => void) {
  window.addEventListener('storage', update);
  window.addEventListener(changeEvent, update);
  return () => {
    window.removeEventListener('storage', update);
    window.removeEventListener(changeEvent, update);
  };
}

// Display preferences contain only a local image id and framing. Never read image URLs from storage.
function useReference(id: string) {
  const key = 'mahoshojo.rpg.art.v1.' + id;
  const raw = useSyncExternalStore(subscribe, () => {
    try { return window.localStorage.getItem(key); } catch { return null; }
  }, () => null);
  const [image, position] = raw && raw.length <= 80 ? raw.split('/') : [];
  const current: Reference | null = LocalImageIdSchema.safeParse(image).success && Object.hasOwn(positions, position)
    ? { image, position: position as Position } : null;
  function set(reference: Reference | null) {
    try {
      if (reference) window.localStorage.setItem(key, reference.image + '/' + reference.position);
      else window.localStorage.removeItem(key);
    } catch { throw new Error('本机显示偏好无法保存，请检查设备存储权限。'); }
    window.dispatchEvent(new Event(changeEvent));
  }
  return { current, set };
}

// IMG-ASSET-002 orders fixed-width ids lexically with an exclusive lower bound. Query a single
// active record, even for artwork deep in a large library. Do not retain titles or read trash.
async function loadPicture(host: LocalImagesHost, image: string) {
  const number = BigInt('0x' + image.slice('image-'.length));
  const cursor = number === BigInt(0) ? null : 'image-' + (number - BigInt(1)).toString(16).padStart(64, '0');
  const page = await host.store.list({ view: 'active', cursor, limit: 1 });
  const asset = page.items[0];
  if (asset?.id !== image || asset.deletedAt !== null) throw new Error('图片不在本机图库中。');
  const bytes = await host.store.read(asset);
  return URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: asset.mimeType }));
}

function LocalArt({ scope, current, kind }: { scope: Scope; current: Reference; kind: string }) {
  const { image, position } = current;
  const [url, setUrl] = useState('');
  useEffect(() => {
    const { pictures, host } = scope;
    const picture = pictures.get(image) ?? { users: 0, url: loadPicture(host, image) };
    pictures.set(image, picture);
    picture.users++;
    let alive = true;
    void picture.url.then(value => { if (alive) setUrl(value); }, () => { if (alive) setUrl(''); });
    return () => {
      alive = false;
      if (--picture.users === 0) {
        pictures.delete(image);
        void picture.url.then(value => URL.revokeObjectURL(value), () => {});
      }
    };
  }, [image, scope]);
  if (!url) return <ArtScene kind={kind} />;
  return <img src={url} alt="" aria-hidden="true" className={'block size-full object-cover ' + positions[position]}
    onError={() => setUrl('')} />;
}

type ArtProps = { id: string; kind: string };
export function CardArt({ id, kind }: ArtProps) {
  const scope = useContext(Context);
  const { current } = useReference(id);
  return scope && current ? <LocalArt key={current.image} scope={scope} current={current} kind={kind} /> : <ArtScene kind={kind} />;
}

export function ArtPicker({ id, kind, name }: ArtProps & { name: string }) {
  const scope = useContext(Context);
  const { current, set } = useReference(id);
  const [open, setOpen] = useState(false);
  return <>
    <Action icon={ImagePlus} size="sm" aria-label={'更换' + name + '的插图'} disabled={!scope}
      onClick={() => setOpen(true)}>换图</Action>
    {scope && open && <ArtDialog key={id} tools={scope} name={name} kind={kind} position={current?.position} apply={set}
      close={() => setOpen(false)}><CardArt id={id} kind={kind} /></ArtDialog>}
  </>;
}

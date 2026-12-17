import manifest from '../../assets/marker-icon-files.json';

const icons = manifest as Record<string, string>;

/** Local URLs only: official images are bundled, never fetched by the renderer. */
export function markerIconPath(labelId: number): string | undefined {
  const file = icons[String(labelId)];
  return file && /^[a-f0-9]{24}\.(png|jpg)$/.test(file) ? `./marker-icons/${file}` : undefined;
}

/** One texture per icon, with ownership independent of individual marker sprites. */
export class IconTextureCache<T> {
  private textures = new Map<string, T>();
  private loading = new Set<string>();
  private failed = new Set<string>();
  private closed = false;

  constructor(
    private load: (url: string) => Promise<T>,
    private destroy: (texture: T) => void,
    private ready: () => void,
  ) {}

  get(url: string): T | undefined {
    if (this.closed) return;
    const texture = this.textures.get(url);
    if (texture !== undefined) return texture;
    if (!this.loading.has(url) && !this.failed.has(url)) {
      this.loading.add(url);
      void Promise.resolve()
        .then(() => this.load(url))
        .then((loaded) => {
          this.loading.delete(url);
          if (this.closed) {
            this.destroy(loaded);
            return;
          }
          this.textures.set(url, loaded);
          this.ready();
        }, () => {
          this.loading.delete(url);
          this.failed.add(url);
        });
    }
    return undefined;
  }

  close(): void {
    this.closed = true;
    for (const texture of this.textures.values()) this.destroy(texture);
    this.textures.clear();
  }
}

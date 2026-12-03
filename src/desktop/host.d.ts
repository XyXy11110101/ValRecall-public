interface Window {
  valRecallDesktop?: {
    focus(value: { key: string; text: string; title: string; image: string } | null): void;
    open(url: string): void;
    next(): void;
    receipt(digest: string, ok: boolean): void;
  };
}

import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import OverlayApp from './overlay/OverlayApp';
import ControlApp from './control/ControlApp';

export type WindowKind = 'overlay' | 'control';

/** URL 쿼리(?window=overlay)로 오버레이/설정 창을 구분한다. */
export function windowKind(search: string): WindowKind {
  return new URLSearchParams(search).get('window') === 'overlay' ? 'overlay' : 'control';
}

/** 창 종류에 맞는 루트 컴포넌트를 만든다. */
export function RootFor({ kind }: { kind: WindowKind }): React.ReactElement {
  return <React.StrictMode>{kind === 'overlay' ? <OverlayApp /> : <ControlApp />}</React.StrictMode>;
}

/** 지정한 문서의 #root에 앱을 마운트한다(테스트에서는 root 팩토리를 주입할 수 있다). */
export function mountApp(
  doc: Pick<Document, 'getElementById'>,
  search: string,
  create: (container: Element) => Root = (container) => createRoot(container),
): Root {
  const root = create(doc.getElementById('root')!);
  root.render(<RootFor kind={windowKind(search)} />);
  return root;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  mountApp(document, window.location.search);
}

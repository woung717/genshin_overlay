import React from 'react';

/** 긴 설명을 물음표 툴팁으로 숨긴다. 올리거나 키보드 포커스를 주면 보인다. */
export default function HelpTip({ text }: { text: string }): React.ReactElement {
  return <span className="help-tip" data-tip={text} aria-label={text} tabIndex={0}>?</span>;
}

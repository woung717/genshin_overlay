#!/bin/zsh
cd -- "${0:A:h}" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v npm >/dev/null 2>&1; then
  print 'Node.js/npm을 찾지 못했습니다. 터미널에서 이 app 폴더로 이동한 뒤 npm start를 실행해 주세요.'
  read '?Enter를 누르면 닫습니다. '
  exit 1
fi
npm start
if [[ $? -ne 0 ]]; then
  read '?위 오류를 확인한 뒤 Enter를 누르면 닫습니다. '
fi

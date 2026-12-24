// 인식 범위 설정(layer) 응답을 액션 결과로 변환한다.
import {
  failureOutcome, responseEnvelopeFailure, successOutcome, type ActionOutcome,
} from './controlActions';

export function interpretRecognitionLayerResponse(response: unknown): ActionOutcome {
  const failure = responseEnvelopeFailure(response, '적용 실패');
  if (failure) return failureOutcome(failure);
  return successOutcome('적용했습니다. 다음 화면부터 새 설정으로 확인합니다.');
}

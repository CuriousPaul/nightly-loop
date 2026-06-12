# nightly-loop 스킬 — 오늘 실험에서 얻은 교훈

## 실제 실험 결과 (2026-06-12)

### EXP-001: 스킬 프롬프트 최적화
- council: 8.0/10 → 현행 최적 (변형 3개 전부 낮음)
- decision-arc: 8.0→8.33 (B_examples) — 하지만 diff 확인 시 예시 잘라먹은 불량
- difficult-conversation: 8.0/10 → 현행 최적
- **교훈:** LLM 생성 변형은 반드시 diff 확인 필요. 점수만으로 신뢰 금지

### EXP-002: AGENTS.md 규칙 검증
- eval-first: 100% 준수, +100% 효과 → ESSENTIAL
- Result Card: 100% 준수 → ESSENTIAL (이미 체화됨)
- 30초 clarify: 67% → WORKING (glm 무시)
- Pre-flight Gate: 33%, +0% → WEAK (규칙 재설계 완료)
- 2회 실패 규칙: 33%, +0% → WEAK (규칙 재설계 완료)
- **교훈:** MiniMax가 규칙 준수율 최고. GLM이 최저. 평가 모델 분리 필수.

### 모델별 특성
| 모델 | 생성 품질 | 평가 신뢰도 | 규칙 준수 | 속도 |
|------|----------|-----------|----------|------|
| gemma3:27b | 중간 | 중간 (self-bias) | 중간 | 빠름 |
| qwen3:30b | 높음 | 높음 | 높음 | 중간 |
| MiniMax M2.7 | 중간 | 높음 | 최고 | 빠름 |
| GLM-4-Plus | 중간 | 낮음 | 낮음 | 빠름 |

### 추천 조합
- 변형 생성: qwen3:30b 또는 gemma3:27b
- 평가/판단: qwen3:30b + MiniMax (교차 검증)
- GLM: 생성용으로만, 평가용은 지양

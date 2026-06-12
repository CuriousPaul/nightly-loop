---
name: nightly-loop
description: |
  Karpathy autoresearch 패러다임 기반 자율 실험 루프. AI 에이전트가 밤새(또는 지정 시간 동안) 자율적으로 가설 생성→실험→평가→기록을 반복한다. 아침에 결과 리포트를 받는 구조.

  다음과 같은 요청 시 반드시 이 스킬을 사용하세요:
  - "nightly-loop 시작", "야간 실험", "자율 실험 루프"
  - "밤새 실험해", "autoresearch 돌려"
  - "스킬/프롬프트/규칙 최적화 자동으로"
  - "A/B 테스트 자동 실행", "keep/discard 실험"
user-invocable: true
---

# Nightly Loop — 자율 실험 루프

> 범용 | 자동화/최적화

## 개요

Karpathy의 autoresearch에서 핵심 패턴을 추출한 범용 자율 실험 스킬이다. 이 repo에는 실제 실행용 `bin/nightly-loop-runner.js`가 포함되어 있다. OpenClaw cron이나 사용자가 이 runner를 호출하면 사람이 자는 동안(또는 지정 시간 동안) 가설을 세우고, 실험하고, 결과를 기록한다.

핵심 원칙:
- **LOOP FOREVER** — 사람이 멈출 때까지 계속 실험
- **Keep/Discard** — 개선되면 유지, 아니면 롤백
- **실험 메모리** — 모든 결과를 구조화 기록 → 다음 루프 컨텍스트로 주입
- **Kill Switch** — 안전장치 필수

## 트리거 키워드

nightly-loop 야간실험 자율실험 autoresearch 밤새실험 keep-discard A/B자동 프롬프트최적화 규칙검증

## 워크플로우

1. **Setup** — 실험 대상·메트릭·예산·Kill Switch 정의
2. **Baseline** — 현재 상태 그대로 메트릭 측정
3. **Runner 실행** — `node bin/nightly-loop-runner.js run ...`
4. **LOOP** — 가설→실험→측정→기록→keep/discard 반복
5. **Briefing** — 결과 리포트 생성

## 실행 규칙

### Phase 0: 셋업 (사람이 입력)

시작 명령어 형식:
```
"nightly-loop 시작. 대상: [실험 대상]. 메트릭: [성공 기준]. 예산: [토큰/시간]."
```

**최소 입력:** 대상만 지정하면 나머지는 기본값 자동 적용.
```
"nightly-loop 시작. 대상: council 스킬 프롬프트."
```

**필수 수집 항목:**

| 항목 | 설명 | 예시 |
|------|------|------|
| 대상 | 무엇을 개선할지 | "스킬 프롬프트 품질", "AGENTS.md 규칙 준수율" |
| 메트릭 | 어떻게 측정할지 | "응답 품질 8점↑", "규칙 준수율 80%↑" |
| 예산 | 토큰 또는 시간 상한 | "토큰 50K", "오전 6시까지" |
| Kill Switch | 중단 조건 | "연속 실패 5회", "예산 초과" |

누락 항목은 기본값 사용:
- 예산 기본값: 50,000 토큰
- Kill Switch 기본값: 연속 실패 5회 OR 예산 초과
- 종료 시각 기본값: 오전 6:00

실제 실행 명령:
```bash
node bin/nightly-loop-runner.js run \
  --workspace "$(pwd)" \
  --target skills/nightly-loop/SKILL.md \
  --metric "clarity and safety" \
  --max-iterations 3 \
  --budget-tokens 30000 \
  --command-timeout-ms 120000
```

LLM/OpenClaw 기반 변형·평가를 붙일 때는 runner adapter hook을 사용한다. 아래 script 이름은 placeholder이므로 실제 배포 환경에 존재하는 adapter로 바꾼다:
```bash
NIGHTLY_LOOP_VARIANT_CMD="./scripts/generate-variant-with-openclaw" \
NIGHTLY_LOOP_EVALUATOR_CMD="./scripts/evaluate-variant-with-openclaw" \
node bin/nightly-loop-runner.js run \
  --workspace "$(pwd)" \
  --target skills/nightly-loop/SKILL.md \
  --command-timeout-ms 120000
```

Adapter가 설정된 경우 기본은 strict mode다. adapter 실패, invalid output, timeout은 성공처럼 fallback하지 않고 실패로 다룬다. 로컬 프로토타입에서만 `--allow-adapter-fallback`을 쓴다.

**토큰 예산 가이드:**
| 실험 규모 | 추천 예산 | 근거 |
|----------|----------|------|
| 단일 스킬 프롬프트 | 20K | 3변형 × 3테스트 × ~2K |
| 규칙 A/B 3개 | 30K | 3규칙 × 3모델 × ~3K |
| 스킬 3개+규칙 5개 | 80K | 전체 풀 스캔 |
| 예산 모를 때 | 50K | 안전한 기본값 |

### Phase 1: 베이스라인 측정

```
현재 상태 그대로 실행 → 메트릭 측정 → `memory/nightly-results.jsonl`에 baseline 행 추가
```

**베이스라인 없이 실험 금지.** 감 튜닝 금지. 반드시 수치로.

### Phase 2: 실험 루프

```
WHILE TRUE:
  1. 이전 실험 결과 참고 → 새 가설/변형 생성
  2. 변형 적용 (원본 수정 금지, 별도 저장)
  3. 동일 조건에서 메트릭 측정
  4. JSONL results 기록
  5. 베이스라인 대비 개선 → KEEP, 미개선 → DISCARD(롤백)
  7. 1로 돌아감

STOP 조건:
  - 사람이 "nightly-loop 중단" 명령
  - Kill Switch 트리거 (연속 실패 5회 / 예산 초과 / 종료 시각)
  - 5회 연속 개선 없음 → 자동 에스컬레이션
```

**평가 모델 분리 원칙 (필수):**
- 변형 생성 모델 ≠ 평가 모델
- 같은 모델이 생성하고 평가하면 self-fulfilling bias 발생
- 예: gemma3:27b로 생성 → qwen3:30b로 평가

### Phase 3: 결과 기록

**results 형식** — JSONL (canonical, 스키마 버전 관리 가능):

```jsonl
{"v":1,"ts":"2025-06-12T02:00:00","exp":"prompt-v1","target":"council","before":7.2,"after":7.8,"delta":+0.6,"status":"keep","desc":"시스템 프롬프트 간결화"}
```

> TSV는 더 이상 canonical이 아니다. runner는 JSONL을 쓴다.
> 스키마 버전(`v` 필드)으로 호환성 관리.

| 컬럼 | 설명 |
|------|------|
| timestamp | ISO 8601 |
| experiment | 실험 ID |
| target | 대상 이름 |
| metric_before | 베이스라인 수치 |
| metric_after | 실험 후 수치 |
| delta | 차이 |
| status | keep / discard / crash |
| description | 1줄 설명 |

### Phase 4: 브리핑

루프 종료 시 자동 생성:

```
=== NIGHTLY LOOP 완료 ===
실험 N회 / KEEP M개 / DISCARD K개 / 총 토큰 사용: X

[결과 요약]
| 대상 | 베이스라인 | 최고 | 변화 | 상태 |
|------|----------|------|------|------|
| ...  | ...      | ...  | ...  | ...  |

[핵심 발견]
- 발견 1
- 발견 2

[다음 제안]
1. ...
2. ...
```

## 안전장치 (필수)

| 안전장치 | 구현 |
|---------|------|
| **원본 보호** | 원본 파일 절대 수정. 변형은 별도 `_nightly-loop/variants/` 폴더에만 저장 |
| **로컬 콘텐츠 예산** | target/variant 텍스트 길이 기반 추정. 다음 variant 작성 전에 초과 여부 확인 |
| **Adapter timeout** | 외부 generator/evaluator 명령은 timeout을 설정해 cron hang 방지 |
| **실패 아카이브** | 폐기된 실험도 기록 (학습 자료) |
| **수렴 체크** | 5회 연속 개선 없으면 에스컬레이션 |
| **Kill Switch** | "nightly-loop 중단" 명령으로 즉시 정지 |
| **샌드박스** | 코드/스크립트 실험 시 git worktree 또는 임시 디렉토리에서만 실행 |
| **결과 백업** | results 파일 루프 시작 시 자동 백업, 손상 시 이전 버전 복구 |

## 실험 대상 유형별 가이드

### 유형 A: 프롬프트/스킬 최적화

```
대상: SKILL.md 파일들
변형 방법: 간결화 / 예시 추가 / 구조 재정렬
평가: 테스트 케이스 3개로 응답 품질 점수 (1~10)
평가모델 분리:
  - 생성: gemma3:27b 또는 qwen3:30b
  - 평가: qwen3:30b + MiniMax (교차 검증)
주의: 보안/절대규칙 섹션 수정 금지
       LLM 생성 변형은 반드시 diff 확인 (점수만 신뢰 금지)
```

### 유형 B: 운영 규칙 검증 (A/B 테스트)

```
대상: AGENTS.md 또는 운영 규칙 파일
실험: 규칙 있을 때 vs 없을 때 준수율 비교
평가: 3개 이상 모델로 교차 검증 (다수결)
분류: ESSENTIAL(80%↑) / WORKING(60~80%) / WEAK(60%↓)
```

### 유형 C: 코드/설정 최적화

```
대상: config 파일, 스크립트, 파라미터
변형: 파라미터 조정, 알고리즘 변경
평가: 실행 시간, 정확도, 메모리 사용량 등
주의: 프로덕션 코드는 git worktree로 격리
```

## 사용 예시

**예시 1: 스킬 프롬프트 최적화 (최소 입력)**
> "nightly-loop 시작. 대상: council 스킬 프롬프트."

**예시 2: 규칙 A/B 테스트 (상세 지정)**
> "nightly-loop 시작. 대상: AGENTS.md Pre-flight Gate 규칙. 메트릭: 준수율 80%↑. 평가모델: qwen3+minimax 교차검증. 예산: 토큰 30K."

**예시 3: 오버나잇 PMF 검증**
> "nightly-loop 시작. 대상: 사업 아이디어 PMF 검증. 메트릭: 가설 검증 5개 이상. 예산: 오전 6시까지."

## 출력 형식

| 산출물 | 위치 | 설명 |
|--------|------|------|
| results.jsonl | `memory/nightly-results.jsonl` | 전체 실험 기록 |
| 변형 파일 | `_nightly-loop/variants/<run-id>/` | keep/discard된 변형들 |
| 브리핑 | `_nightly-loop/briefings/<run-id>.md` | 요약 리포트 |
| 상태 파일 | `_nightly-loop/state/latest.json` | cron health check용 최신 상태 |

## 주의사항

- **원본 파일 절대 덮어쓰지 않음** — 모든 변형은 별도 저장, 최종 채택은 사람 승인 후
- **평가 모델 분리 필수** — 생성자와 평가자가 같으면 bias 발생 (오늘 실험에서 확인)
- **LLM 생성 변형은 품질 검증 필수** — 점수는 높아도 diff 확인 시 불량일 수 있음
- **예산은 보수적으로** — runner의 기본 예산은 provider 청구 토큰이 아니라 로컬 콘텐츠 길이 추정이다. 실제 LLM adapter 비용은 adapter 쪽에서 별도 관리한다.
- GLM 계열 모델은 규칙 준수율이 낮을 수 있음 — 평가용보다는 생성용으로 활용

## 관련 스킬

| 스킬 | 관계 | 설명 |
|------|------|------|
| council | before | 실험 설계 시 위원회로 다각도 검토 |
| skill-tester | after | 스킬 변형의 품질 루브릭 평가 |
| decision-arc | alternative | 실험 방향 결정 시 의사결정 프레임워크 |

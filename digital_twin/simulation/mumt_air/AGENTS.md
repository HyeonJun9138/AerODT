# FighterSim 범위 규칙

루트 `AGENTS.md`를 먼저 따른다. 이 파일은 MUMT의 전투기 유무인 협업(FighterSim)에 속한 모든 파일에 적용한다.
이 폴더뿐 아니라 `digital_twin/runtime/mumt_air`, `digital_twin/contracts/mumt_air.py`,
`data/simulation/examples/mumt_air`, `user_application/solutions/mumt/air_teaming`, FighterSim 화면 코드와 시험도
포함한다.

## 계산 범위

- FighterSim은 보이기 위한 시나리오 수행과 교과서 수준의 전자전 효과(레이더·데이터링크·GNSS 재밍)만
  계산한다(2026-11-20 사용자 요청, `project_support/docs/adr/20261120_mumt_air_teaming.md`).
- 정밀 비행역학과 실제 무장 성능·적 배치는 넣지 않는다.

## 시연 화면으로만 다룬다

FighterSim은 게임처럼 보이는 시연 화면으로만 다룬다(2026-11-20 사용자 요청).

- 새 알고리즘(유도, 표적 선정·추적, 교전 판단, 무장 효과, 전자전 계산)을 더하지 않는다.
- 실존 무기·레이더·무장의 이름과 제원, 실전 전술을 쓰지 않는다. 아군 기체 외형(KF-21 보라매 등)은 사용자가 고른
  기종 그대로 두되, 성능 제원은 넣지 않는다.
- 폭발·피격·재밍은 화면 연출로만 그린다.
- 새로 붙이는 적·무장·시나리오 이름은 가상의 게임식 이름으로 짓는다.
- 요청이 이 범위를 넘으면 만들지 말고 사용자에게 먼저 묻는다.

"""The texts of the program before 26 December 2026 in the form they have now.

Until then a middle dot joined words, names and values. A comma took its place, and here and there something else (WORDS).
Whoever compares the old program with this one puts both sides through `as_now`: a text of today passes unchanged, so
nothing else is let through. Used by compare.py and answers.py of the walk and by tests/native_parity/answers/on_purpose.py.
"""
import json
from pathlib import Path
import re

DOT = '\u00b7'
# Before and now; the sign ~ stands for the dot. Longer ones come before those they contain.
WORDS = [tuple(line.replace('~', DOT).split(' => ')) for line in """
홈~대기 => 홈 대기
드론~AAM => 드론과 AAM
접속~성능 => 접속과 성능
힘~모멘트 => 힘과 모멘트
회전익~활주 고정익 비행과 VDT KP-2A~KP-2C 제어기 설계~계측 => 회전익과 활주 고정익 비행, VDT KP-2A와 KP-2C의 제어기 설계와 계측
채택~지시는 => 채택과 지시는
학습~검증 => 학습과 검증
계산~비교하고 => 계산하고 비교해
계산~비교 => 계산과 비교
시설~항로를 => 시설과 항로를
비행시험~설계용 => 비행시험과 설계용
자세~선회 => 자세와 선회
틸팅~역틸팅 => 틸팅과 역틸팅
고도~위치 => 고도와 위치
촬영~탑재물 => 촬영과 탑재물
단면~개구부는 => 단면과 개구부는
배포 예제 ~ => 배포 예제:
보존 설계 ~ => 보존 설계:
로컬 표면고 ~ 근사 => 로컬 표면고 (근사)
로컬 3D 건물 ~ OpenMapTiles => 로컬 3D 건물 (OpenMapTiles)
건물~수목 잔차와 시각 보정이 => 건물과 수목의 잔차, 시각 보정이
태그~층수 환산이 => 태그와 층수 환산이
공백, . ~ + - _ => 공백, . + - _
한국어~영어 => 한국어와 영어
Front tilt ~ Wheels => Front tilt, wheels
Front tilt ~ Skids => Front tilt, skids
My design ~ Electric => My design, electric
유효 ~ Valid for 15 minutes => 유효 (Valid for 15 minutes)
AerODT ~ => AerODT
이벤트의 기체~분입니다. => 이벤트로 낸 기체별 대기 분의 합입니다.
출발~도착을 => 출발과 도착을
KP-2C와 쿼드~헥사로터 등 => KP-2C, 쿼드로터, 헥사로터 등
수직~전방 추력과 => 수직 추력과 전방 추력,
주익~미익의 압력과 뒤 로터의 유입~추력 변화가 => 주익과 미익의 압력, 뒤 로터의 유입과 추력 변화가
주익~꼬리날개의 => 주익과 꼬리날개의
주익~미익 => 주익과 미익
~ AeroDT => | AeroDT
p95 ~ ms => p95 (ms)
서버 왕복 ~ ms => 서버 왕복 (ms)
구간 ~ ms => 구간 (ms)
디코딩~표시 => 디코딩과 표시
변화와 3D 모델~타일 => 변화, 3D 모델과 타일
일시정지~배속 => 일시정지와 배속
형상~텍스처 => 형상과 텍스처
가상 풍동 ~ 공력, 성능 및 제어기 => 가상 풍동과 공력, 성능, 제어기
직접 조종 ~ 임무 연습 => 직접 조종과 임무 연습
AAM ~ Advanced Air Mobility => AAM (Advanced Air Mobility)
사유 ~ => 사유:
다음 ~ => 다음:
동체 ~ 착륙장치 => 동체와 착륙장치
모멘트 ~ kg~m² => 모멘트 (kg~m²)
AI 최적화 ~ 0.2.0 => AI 최적화 0.2.0
고온~고지대 => 고온 고지대
속도~고도 오차와 기울기, 초과 => 속도와 고도 오차, 기울기, 초과
표면 압력 분포 ~ Cp => 표면 압력 분포 (Cp)
표면 압력 ~ Cp => 표면 압력 (Cp)
단면 ~ Cp => 단면 Cp
양력과 항력 ~ CL / CD => 양력과 항력 (CL / CD)
시험 조건 ~ => 시험 조건:
모터 고장 ~ OEI => 모터 고장 (OEI)
기체~회전면 안전 => 기체와 회전면 안전
박리~실속과 역류, => 박리, 실속, 역류,
주익 ~ 날개 끝 => 주익과 날개 끝
압력계수 ~ Cp => 압력계수 (Cp)
평균 압력차 ~ Δp => 평균 압력차 (Δp)
유입 변화 ~ |ΔV| => 유입 변화 (|ΔV|)
앞 모터 영향 ~ => 앞 모터 영향
Aircraft Analysis ~ HTTP => Aircraft Analysis: HTTP
풍동 ~ 단독 시험 => 풍동 단독 시험
DESAIN ~ Optimizing geometry => Optimizing geometry in DESAIN
DESAIN ~ Generating shapes => Generating shapes in DESAIN
AVL ~ Checking designs => Checking designs in AVL
DESAIN ~ => DESAIN
10자 이상 ~ 영문~숫자~특수기호 포함 => 영문, 숫자, 특수기호 포함 10자 이상
기체명 ~ 동체 표기 => 기체명 (동체 표기)
Name ~ fuselage marking => Name (fuselage marking)
Front tilt ~ 4 => Front tilt, 4 rotors
Front tilt ~ Wheels => Front tilt, wheels
Front tilt ~ Skids => Front tilt, skids
All tilt ~ 4 => All tilt, 4 rotors
All tilt ~ 6 => All tilt, 6 rotors
All tilt ~ 8 => All tilt, 8 rotors
AVL ~ 설계값 => AVL 설계값
유지 ~ 4자리 => 유지. 4자리
단면 양력계수 ~ 정상 => 단면 양력계수 (정상)
틸트별 영향 ~ => 틸트별 영향
조건별 판정 ~ => 조건별 판정
다른 요청 ~ => 다른 요청
왼쪽 ~ M3 => 왼쪽 M3
오른쪽 ~ M1 => 오른쪽 M1
상승~하강률 => 상승률과 하강률
배정 ~ 출발 => 배정: 출발
접지 순서 ~ => 접지 순서:
접지 예측 ~ => 접지 예측:
SimpleFlight ~ 기체마다 => SimpleFlight. 기체마다
AerODT ~ 비행체 => AerODT 비행체
GATE ~ => GATE
FATO ~ => FATO
통과~접속 시간은 => 통과 시간과 접속 시간은
주~야간 => 주야간
'기록 ~ '+time => '기록 '+time
강설량 \u2027 물 환산 => 강설 (물 환산)
""".strip().split('\n')]
SHORT = [  # what a pattern says in one line
    (re.compile(rf'(?:(?<=")|(?<=\n)|(?<=\\n)|^){DOT}(?="|\n|\\n|$)'), '|'),  # alone between two places: a place and its stand
    (re.compile(rf'(?<=\w) {DOT} (?=R\d+\b)'), ' '),                        # the revision of a design: KP-2A R3
    (re.compile(rf'자동 {DOT} (대기|비|눈)'), r'자동 (\1)'),
    (re.compile(rf'(\d) {DOT} ([전후]방 [좌우])'), r'\1 (\2)'),
]
# Units, the names of the districts in the received demand file (keys, no screen shows them) and four signs for four digits stay.
STAYS = re.compile(rf'\b(?:N|kg){DOT}m|(?:영등포{DOT}여의도|상암{DOT}수색|사당{DOT}이수|연신내{DOT}불광|천호{DOT}길동|가산{DOT}대림|수서{DOT}문정)|{DOT}{{3,}}')


def as_now(text):
    if DOT not in text and '\u2027' not in text and '\\u00b7' not in text:
        return text
    text = text.replace('\\u00b7', DOT)
    for before, now in WORDS:
        text = text.replace(before, now)
    for before, now in SHORT:
        text = before.sub(now, text)
    kept = []
    text = STAYS.sub(lambda found: kept.append(found[0]) or f'\0{len(kept) - 1}\0', text)
    text = re.sub(rf'[ \t]*{DOT}[ \t]*', ', ', text)
    return re.sub('\0(\\d+)\0', lambda found: kept[int(found[1])], text)


def either(name):
    """The name of a button or a text in both programs, for a locator: the words as they are now, or with a dot between them."""
    before = [old for old, now in WORDS if now == name]
    if ', ' not in name and not before:
        return name
    return re.compile('^(?:' + '|'.join([re.sub(r',(?:\\ | )', rf'(?:, | ?{DOT} ?)', re.escape(name)), *map(re.escape, before)]) + ')$')


# Received data that carries its own texts; the program reads them with a comma (foundation/recorded_text.py).
STORED = ('data/workspace/terrain/*/package/manifest.json', 'data/workspace/terrain/radio_areas/*.json')


def read(value, use):
    """Every text with a dot in a JSON document."""
    if isinstance(value, str):
        if DOT in value:
            use(value)
    else:
        for part in value.values() if isinstance(value, dict) else value if isinstance(value, list) else ():
            read(part, use)


def digests(old_root, digest):
    """{what the walk wrote down for a long text of the old program: what it writes for the text of today}. The kept answers hold
    a digest of such a text, so the fixed texts are looked up in the files of the old program."""
    found = {}
    old_root = Path(old_root)
    for path in (path for place in STORED for path in old_root.glob(place)):
        read(json.loads(path.read_text(encoding='utf-8')), lambda text: found.setdefault(digest(text), digest(as_now(text))))
    for part in ('platform', 'solutions', 'models', 'engine', 'data', 'configs', 'visualization', 'communication'):
        for path in (old_root / part).rglob('*'):
            if path.suffix not in ('.py', '.json') or {'vendor', 'workspace', 'environment'} & set(path.parts) or path.stat().st_size > 3e6:
                continue
            content = path.read_bytes()
            if DOT.encode() in content or b'\\u00b7' in content:
                for text in re.findall(r'"([^"\n]*)"|\'([^\'\n]*)\'', content.decode('utf-8', 'replace').replace('\\u00b7', DOT)):
                    text = text[0] or text[1]
                    if DOT in text:
                        found[digest(text)] = digest(as_now(text))
    return found

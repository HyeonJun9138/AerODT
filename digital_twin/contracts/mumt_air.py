"""MUMT air (전투기–무인 편대기 유무인 협업): the names and codes an air teaming run is made of.

The second MUMT version beside the LAH helicopter one (contracts/mumt.py): ROKAF KF-21 보라매
leads loyal wingmen (저피탐 무인편대기), an electronic-warfare UAV and a small-drone swarm against
a fictional air-defence network laid out over the central-eastern mountains. The run
(digital_twin/runtime/mumt_air) speaks these codes in its snapshots; people read the Korean
names. Performance numbers are not here: they are the engine's defaults
(digital_twin/simulation/mumt_air) and each scenario may override them.

Threat and weapon names are fictional game names (AGENTS.md: FighterSim is a game-like demo);
every site in the shipped scenarios is fictional.
"""

# role -> Korean name. A red drone is a 'bandit' with the 'swarm_drone' model.
ROLES = {
    'lead': '편대장기',
    'wingman': '무인 편대기',
    'ew': '전자전 무인기',
    'swarm': '군집 소형 무인기',
    'bandit': '적 항공기',
}
SIDES = {'blue': '아군', 'red': '적군'}

# model -> what is drawn and how it is named. 'manned' decides who can lead and approve.
AIRCRAFT_MODELS = {
    'kf21': {'name': 'KF-21 보라매', 'manned': True},
    'lowus': {'name': '저피탐 무인편대기', 'manned': False},
    'ew_uav': {'name': '전자전 무인기', 'manned': False},
    'swarm_drone': {'name': '군집 소형 무인기', 'manned': False},
    'bandit_fighter': {'name': '적 전투기', 'manned': True},
}
MANNED_MODELS = frozenset(model for model, entry in AIRCRAFT_MODELS.items() if entry['manned'])

AIRCRAFT_STATES = ('flying', 'lost', 'rtb', 'done')
LINK_STATES = ('good', 'degraded', 'lost')
GNSS_STATES = ('ok', 'jammed')
THREAT_STATES = ('unknown', 'located', 'jammed', 'suppressed', 'destroyed')
TARGET_STATES = ('unknown', 'found', 'assigned', 'destroyed')
SHOT_STATES = ('flying', 'hit', 'miss')
PHASE_STATES = ('pending', 'active', 'done')
TASK_STATES = ('open', 'assigned', 'approved', 'active', 'done', 'failed')
APPROVAL_STATES = ('waiting', 'approved', 'cancelled')

JAMMER_KINDS = {'radar': '레이더 재밍', 'datalink': '데이터링크 재밍', 'gnss': 'GNSS 재밍'}

# Air-defence threats by fictional game type. 'radar' is the tracking radar that emits (and can
# be found by direction finding and hit by an anti-radiation missile); SAM-P is a shoulder-launched
# infrared missile with no radar.
THREAT_TYPES = {
    'SAM-A': {'name': '방공기지 A형', 'radar': 'A형 추적 레이더', 'missile': 'SAM-A'},
    'SAM-B': {'name': '장거리 방공기지 B형', 'radar': 'B형 추적 레이더', 'missile': 'SAM-B'},
    'SAM-C': {'name': '이동식 방공포대 C형', 'radar': 'C형 다기능 레이더', 'missile': 'SAM-C'},
    'SAM-P': {'name': '휴대용 방공조', 'radar': None, 'missile': 'SAM-P'},
}

# Ground targets that are not air defence.
TARGET_TYPES = {
    'TEL': '이동식 발사 차량',
    'LRA': '산악 포대 기지',
    'CP': '지휘 기지',
}

# The display model each red site, target and ground jammer is drawn with on the map (asset ids in
# digital_twin/model_library/visual_assets/ground/military). A scenario entry may name another with
# 'visual' (a rocket battery instead of a gun battery, say); the run passes it on
# in its snapshots. Display only: the model changes nothing the run computes.
THREAT_VISUALS = {'SAM-A': 'sam_site_a_like', 'SAM-B': 'sam_site_b_like', 'SAM-C': 'sam_battery_c_like', 'SAM-P': 'manpads_team_like'}
TARGET_VISUALS = {'TEL': 'tel_ballistic_like', 'LRA': 'lra_gun_like', 'CP': 'command_post_like'}
JAMMER_VISUALS = {'gnss': 'gnss_jammer_like', 'datalink': 'datalink_jammer_like'}

# Weapon code -> name shown in snapshots (aircraft weapons, shots).
WEAPONS = {
    'BOMB': {'name': '유도폭탄', 'label': '유도폭탄', 'side': 'blue'},
    'STANDOFF': {'name': '원거리 미사일', 'label': '원거리 공대지 미사일', 'side': 'blue'},
    'ARM': {'name': '대레이더 미사일', 'label': '대레이더 미사일(ARM)', 'side': 'blue'},
    'AAM-L': {'name': '장거리 공대공', 'label': '장거리 공대공 미사일', 'side': 'blue'},
    'AAM-S': {'name': '단거리 공대공', 'label': '단거리 공대공 미사일', 'side': 'blue'},
    'SAM-A': {'name': 'A형', 'label': '방공 미사일 A형', 'side': 'red'},
    'SAM-B': {'name': 'B형', 'label': '장거리 방공 미사일 B형', 'side': 'red'},
    'SAM-C': {'name': 'C형', 'label': '방공 미사일 C형', 'side': 'red'},
    'SAM-P': {'name': 'P형', 'label': '휴대용 방공 미사일', 'side': 'red'},
    'AAM-R': {'name': '적 공대공', 'label': '적 공대공 미사일', 'side': 'red'},
}

# Event kinds in snapshot['events'] (the text is what a person reads).
EVENT_KINDS = (
    'phase', 'detect', 'locate', 'jam', 'link', 'gnss', 'auction', 'approve', 'launch',
    'hit', 'miss', 'loss', 'bda', 'replan', 'rtb', 'threat', 'info',
)

# Where the shipped scenarios are laid out (west, south, east, north in degrees): the central-
# eastern mountains the LAH MUMT examples use, covered by the bare-earth terrain (FABDEM).
SCENARIO_BOUNDS = (127.3, 37.7, 128.3, 38.25)

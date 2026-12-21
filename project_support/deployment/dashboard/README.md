# AeroDT 서버 운영 안내

이 폴더는 서버 운영자용이다. 이미지와 `assets`에는 전용 모델, 지형과 영상 DB가 들어 있다.
공개 웹 폴더와 분리해 보관한다. 사용자에게는 접속 주소만 전달한다.

## 첫 실행

Linux x86-64용 Docker Engine과 Compose 플러그인, 설정 도구용 Python 3.11 이상이 필요하다.
압축된 이미지는 이 폴더에서 그대로 읽는다. 명령의 `python`은 환경에 따라 `python3`로 바꾼다.

```sh
python configure.py verify --directory .
docker load -i aerodt-dashboard.tar.gz
python configure.py init owner --directory . --profile integrated --seats 1 --development
docker compose config -q
docker compose up -d --wait
docker compose ps
```

운영자 비밀번호는 입력 프롬프트에서 두 번 입력한다. 비밀번호는 영문·숫자·특수기호를
각각 하나 이상 포함한 10자 이상으로 정한다. 대문자는 선택 사항이다. 기본 시험 주소는
[http://127.0.0.1:8767/](http://127.0.0.1:8767/)이다. 회원가입할 때는 이름, 이메일과 직접 정한
비밀번호를 입력한다. 비밀번호 찾기를 시험할 때는 개발용 메일함의 일회용 임시 비밀번호로
15분 안에 로그인하고 10분 안에 새 비밀번호를 설정한다. 기존 비밀번호는 보내지 않는다.

위 명령에서는 운영자 `owner`, 가입 회원 한 명, 개발자 시험용 한 명이 각각 다른 워커를 받는다.
운영자는 이메일 입력란에 `owner`를 넣는다. 운영자 ID는 소문자와 숫자로 시작하고
이후에는 하이픈과 밑줄도 사용할 수 있다. 회원가입으로 만든 이메일 계정과 구분된다.

서버가 없는 기존 개발 PC에서는 저장소의 `python main.py`로 실행한다.
로컬 개발자 버튼은 원본 파일을 보유한 개발자 PC의 직접 렌더링 화면을 연다.
Docker 개발 모드의 버튼은 전용 화면 전송 워커로 들어간다.
개발자 모드를 외부에 프록시하지 않는다.

## 그래픽 선택

초기화 때 `--graphics wsl` 또는 `--graphics gpu`를 추가한다. 초기화 후에는
`deployment.json`의 `graphics`를 바꾸고 아래의 설정 갱신 절차를 따른다.

| 값 | 실행 환경 | 특징 |
| --- | --- | --- |
| `cpu` | 기본값 | GPU 없이 SwiftShader로 시작한다. 3D 비행에는 느리며 자동 모드에서 지도 화소 수를 제한한다. |
| `wsl` | Windows와 NVIDIA GPU를 쓰는 WSL2 Linux Docker 호스트 | 워커에서만 `/dev/dxg`와 읽기 전용 `/usr/lib/wsl`을 연결해 EGL로 그린다. X 서버 공유가 필요 없다. |
| `gpu` | GPU 사용이 구성된 Linux Docker 호스트 | Compose `gpus: all`과 Vulkan을 사용한다. 호스트의 NVIDIA Container Toolkit과 드라이버가 필요하다. |

WSL2 시험에서는 RTX 4090과 Linux용 Docker 데몬을 사용했다. 네이티브 Linux GPU 호스트는
별도 검증이 필요하다. GPU는 워커들이 공유한다. 장비별 할당이나 VRAM 보장은 인프라 설정으로 한다.
[Microsoft의 WSL 컨테이너 그래픽 예시](https://github.com/microsoft/wslg/blob/main/samples/container/Containers.md)와
[Docker의 GPU 설정](https://docs.docker.com/compose/how-tos/gpu-support/)을 참고한다.

## 운영 서버에서 처음 시작하기

운영 환경은 개발 시험 폴더와 **다른 새 폴더**에서 시작한다. `verify`와 `docker load`를 마치고
실제 공개 주소를 넣는다. 다음 예시의 도메인은 운영할 주소로 바꾼다.

```sh
python configure.py init owner --directory . --origin https://flight.example.com --profile integrated --seats 2
```

이제 아래 비밀 파일을 준비한다. 이미지 빌드 과정에는 넣지 않는다.
운영 환경에는 개발자 버튼과 메일 미리보기가 없다. 회원가입 때 사용자가 비밀번호를 직접 정하며,
SMTP를 설정하면 가입 환영 메일과 비밀번호 찾기 메일을 보낸다. 기존 운영자 계정은 계속 로그인할 수 있다.

| 파일 | 넣을 JSON 키 | 전달 범위 |
| --- | --- | --- |
| `secrets/vworld.json` | `apiKey` | 워커의 국내 지도 |
| `secrets/cesium.json` | `accessToken` | 워커의 3D 건물·지형 |
| `secrets/datago.json` | `serviceKey` | 선택한 공역 자료 |
| `secrets/opensky.json` | `clientId`, `clientSecret` | 선택한 실시간 항공기 수집 |
| `secrets/mail.json` | `host`, `port`, `tls`, `sender`, `username`, `password` | 인증 메일 발송용 포털에만 전달 |

메일에서 `tls`는 `starttls` 또는 `ssl`이고 `port`는 서비스에서 지정한 정수다.
계정 문의 주소와 회신 주소는 발신 주소를 사용한다. 다른 문의처를 사용하려면 같은 파일에 `support_email`을 지정한다.
Windows 개발 PC의 Gmail 설정은 [웹 대시보드 안내](../../../user_application/apps/web_dashboard/README.md)를 따른다.
다른 SMTP 서버를 사용할 때는 `AERODT_MAIL_FILE`에 해당 JSON의 경로를 지정한 뒤
`python main.py`를 실행한다. 그 경우 개발용 메일함에 비밀번호를 표시하지 않는다.
공급자별 외부 통신, 키 사용 도메인과 호출 한도를 확인한다. 실제 지도와 3D 타일은 서비스 연결이 필요하다.
공급자 인증정보나 메일 사서함은 이 묶음으로 전달되지 않는다.

`secrets`의 호스트 상위 디렉터리는 운영자만 열 수 있게 두고, 컨테이너에서 필요한 파일은
실행 UID 10001이 읽을 수 있어야 한다. 운영자가 설정한 ID는 `secrets/accounts.json`에
scrypt 검증값으로 저장하며, 이메일 회원 DB는 포털 볼륨에 둔다.
[Compose의 비밀 파일 작동 방식](https://docs.docker.com/compose/how-tos/use-secrets/)을 참고한다.

```sh
python configure.py render --directory .
docker compose config -q
docker compose up -d --wait
```

외부 서비스는 HTTPS로 종료하고 포털의 `127.0.0.1:8767`에 연결한다. 외부 주소의
`Host`와 브라우저의 `Origin`을 보존하고 `/ws/display`의 WebSocket 업그레이드를 전달한다.
페이지와 API를 캐시하지 않는다. 워커의 포트, Unix 소켓, 도커 소켓, 운영 자료를 공개하지 않는다.
공개 접속에서는 TLS, 접속 빈도 제한, 모니터링, 복구 시험과 디스크 용량 관리가 필요하다.

## 사용자와 자원

| 프로필 | CPU 한도 | 메모리 한도 | 물리 작업 수 | 동시 창 |
| --- | ---: | ---: | ---: | ---: |
| light | 1 | 1.5 GiB | 1 | 2 |
| drone | 2 | 2 GiB | 1 | 2 |
| vdt | 2 | 4 GiB | 1 | 2 |
| integrated | 4 | 8 GiB | 3 | 3 |
| vision | 4 | 8 GiB | 2 | 2 |

프로필은 자원 한도를 정하며 모드 선택을 제한하지 않는다. 등록한 워커가 미리 실행되며 실제 브라우저는
화면 접속 시 시작한다. `--seats N`은 가입할 새 이메일 계정 N개에 배정할 워커 수다.
가입 순서대로 고정 배정하고 중간에 다른 회원에게 재사용하지 않는다.
기본 로그인 시간은 8시간, 연결이 끊긴 작업 공간의 유휴 정리 시간은 30분이다.
`deployment.json`의 `login_hours`, `idle_seconds`로 조절한다.
운영자가 볼 수 있는 한도와 실사용량은 Docker의 cgroup 및
[컨테이너 자원 제한](https://docs.docker.com/engine/containers/resource_constraints/)을 따른다.

```sh
python configure.py add pilot01 --directory . --profile drone
python configure.py profile pilot01 --directory . --profile vdt
python configure.py password pilot01 --directory .
python configure.py seats --directory . --profile integrated --seats 2
```

각 명령은 독립적인 예시다. 이미 있는 계정이나 공개 설정을 변경하면 운항이 없는 시간에 갱신한다.
`render`는 설정과 파일 존재 여부를 다시 읽는다. 이미지·계정·메일 파일 교체 시 포털도 새로 시작한다.
포털 재시작 시 사용자는 다시 로그인해야 한다.

```sh
python configure.py render --directory .
docker compose config -q
docker compose up -d --wait --remove-orphans
docker compose up -d --wait --no-deps --force-recreate portal
docker compose ps
docker stats --no-stream
```

`remove`는 운영자 ID의 구성을 해제한다. 기존 디스크는 자동으로 지우지 않는다.
공용 대시보드 없이 서비스 상태만 확인하려면 `GET /healthz`와 `docker compose ps`를 쓴다.
중지 시에는 `docker compose stop`을 사용한다. `down -v`는 회원과 비행 기록을 잃을 수 있으므로
기존 환경에서는 실행하지 않는다. 재해 복구를 위해 Compose 설정, 비밀 파일, 회원·워커 볼륨,
자산 묶음을 한 세트로 백업한다.

## 다운로드 범위

일반 브라우저는 최대 1920×1080의 화면을 받고 키보드·마우스·터치만 보낸다.
도메인 내부의 파일 저장은 전달하지 않는다. 최근 비행 CSV만 별도 버튼으로 제공한다.
한 로그인에서 가장 최근에 **시작한** 비행이 종료되면 30분간 내려받을 수 있다.
다음 비행을 시작하거나 로그아웃하면 이전 CSV는 제공하지 않는다.
16 MiB가 넘어가면 오래된 구간부터 제외한다. 원본 비행 기록은 서버에 유지한다.
화면에 표시된 정보의 캡처는 가능하며, 서버 관리자와 이 폴더를 가진 사람은 원본 자료를 읽을 수 있다.
화면 스트리밍은 현재 소리, 게임패드, 장치 연결과 파일 업로드를 전달하지 않는다.

기본 자산에는 버티포트·항로와 운항표, 활성 DEM 두 종류, 정사영상, 위성 시각 자료,
착륙 보조 및 카메라 감지 모델을 넣었다. 배포용 기체·3D·추론 모델은 이미지에 있다.
연구용 대용량 생성 모델 캐시와 학습 원본, 기존 계정·로그, 하드웨어 전용 KFDS 연동은 제외한다.

## 소스에서 다시 만들기

소스 저장소 루트에서 비어 있는 새 경로를 사용한다. 대형 작업 폴더 전체를 Docker에 보내지 않는다.

```sh
python project_support/tools/package_dashboard.py data/workspace/exports/context
docker build -f data/workspace/exports/context/project_support/deployment/dashboard/Dockerfile -t aerodt/dashboard:20261216 data/workspace/exports/context
python project_support/tools/package_dashboard.py data/workspace/exports/server/assets --data network terrain sky landing imagery detectors
docker image save aerodt/dashboard:20261216 | gzip -1 > data/workspace/exports/server/aerodt-dashboard.tar.gz
python project_support/tools/package_dashboard.py data/workspace/exports/server --handoff
python data/workspace/exports/server/configure.py verify --directory data/workspace/exports/server
```

위 이미지 저장 명령은 Linux 셸에서 실행한다. SHA-256 목록은 복사 중 누락이나 손상을 확인한다.
배포 출처의 신뢰성은 별도로 확인한다.

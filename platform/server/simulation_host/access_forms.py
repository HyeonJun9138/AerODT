"""The only public pages on the simulation host."""

from html import escape
from pathlib import Path
from starlette.responses import HTMLResponse

from communication.web.script_addresses import SCENES_KEPT

WEB = Path(__file__).resolve().parents[2] / "web"
PAGES = WEB / "hosting"
PRIVATE = {"Cache-Control": "private, no-store", "Referrer-Policy": "same-origin",
           "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
           "Content-Security-Policy": "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"}
ASSETS = {"/account/style.css": PAGES / "account.css", "/account/status.js": PAGES / "status.js",
          "/account/tokens.css": WEB / "design_system/tokens.css",
          "/account/server_notice.js": WEB / "shell/server_notice.js",
          "/account/server_notice.css": WEB / "shell/server_notice.css",
          "/account/theme.js": WEB / "design_system/theme.js",
          "/account/access.js": PAGES / "access.js", "/account/cover.png": PAGES / "seoul_cover.png",
          "/account/wordmark.webp": WEB / "branding/aerodt-on-dark-1520.webp",
          "/favicon.ico": WEB / "branding/aerodt-1520.webp",
          "/account/brand.webp": WEB / "branding/aerodt-1520.webp",
          # 홈 화면에 추가 on the sign-in page (web/hosting/install.js): the control, the shell's own module it
          # runs, and what a home screen or a desktop needs of the app before anyone has signed in.
          "/account/install.js": PAGES / "install.js", "/account/home_install.js": WEB / "shell/home_install.js",
          "/account/install_guide.js": WEB / "shell/install_guide.js",
          "/account/manifest.json": PAGES / "manifest.json",
          "/account/app-icon-180.png": WEB / "branding/app-icon-180.png",
          "/account/app-icon-192.png": WEB / "branding/app-icon-192.png",
          "/account/app-icon-512.png": WEB / "branding/app-icon-512.png",
          "/account/app-icon-maskable-512.png": WEB / "branding/app-icon-maskable-512.png"}
# The scene behind the sign-in is the program's own (web/shell/scenes), at the program's own addresses: the start that
# follows finds its pictures in the browser. Pictures, their style and what moves them, nothing else.
SCENES = {f"/static/shell/scenes/{item.name}": item for item in sorted((WEB / "shell/scenes").iterdir())
          if item.suffix in (".css", ".js", ".webp")}
ASSETS.update(SCENES)
KEPT = {**PRIVATE, "Cache-Control": SCENES_KEPT}


def asset_headers(path):
    return KEPT if path in SCENES and path.endswith(".webp") else PRIVATE


DEVELOPER = """<form action="/account/developer" method="post"><button type="submit" class="developer">
<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16"/></svg>
개발자 버전</button></form>"""
EYE = """<button type="button" class="reveal" aria-label="비밀번호 표시" aria-pressed="false">
<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12Q12-3 22 12Q12 27 2 12Z"/>
<circle cx="12" cy="12" r="3"/><path d="M3 3l18 18"/></svg></button>"""
PASSWORD_GUIDE = "영문, 숫자, 특수기호를 각각 하나 이상 포함해 10자 이상 입력해 주세요. 대문자는 선택 사항입니다."
PASSWORD_ATTRIBUTES = (r'minlength="10" pattern="(?=.*[a-zA-Z])(?=.*[0-9])(?=.*[\p{P}\p{S}])\s*\S.{8,}\S\s*" '
                       f'title="{PASSWORD_GUIDE}"')
PAGESPEC = {
    "login": ("로그인", "", "로그인"),
    # The member chooses the password while joining (2026-12-16); a temporary one is for 비밀번호 찾기 only.
    "join": ("회원가입", "", "가입하기"),
    "forgot": ("비밀번호 찾기", "가입한 이메일로 일회용 임시 비밀번호를 보내드립니다.", "임시 비밀번호 받기"),
    "password": ("새 비밀번호 설정", "임시 비밀번호가 확인됐습니다. 10분 안에 새 비밀번호를 설정해 주세요.", "비밀번호 변경"),
}


def field(key, label, kind, placeholder, autocomplete, maximum=256):
    rules = " " + PASSWORD_ATTRIBUTES if autocomplete == "new-password" else ""
    control = (f'<label for="{key}">{label}</label><input id="{key}" type="{kind}" name="{key}" '
               f'autocomplete="{autocomplete}" placeholder="{placeholder}" maxlength="{maximum}"{rules} required>')
    if kind == "password":
        control = control.replace("<input", '<div class="password"><input') + EYE + "</div>"
    return control


class Forms:
    def __init__(self, development):
        self.monitor = False
        self.shell = (PAGES / "login.html").read_text(encoding="utf-8").replace(
            "<!--developer-->", DEVELOPER if development else "")

    def page(self, title, intro, body, status=200):
        if self.monitor:
            body += ('<div class="measurement"><label><input type="checkbox" id="measure" checked>'
                     '화면 성능과 연결 지연 통계 공유</label>'
                     '<p>개발 서버는 접속 IP와 기기 환경을 기록합니다. 기록과 공유한 통계는 최대 24시간 보관합니다.</p></div>')
        contents = (self.shell.replace("<!--title-->", title)
                    .replace("<!--intro-->", f'<p class="intro">{intro}</p>' if intro else "")
                    .replace("<!--body-->", body))
        return HTMLResponse(contents, status_code=status, headers=PRIVATE)

    def form(self, mode, error="", status=200, *, master_join=False):
        title, intro, submit = PAGESPEC[mode]
        if master_join:
            title, intro = "계정 추가", "마스터 등록 시 이메일 끝에 .master를 붙이세요. 일반 회원은 이메일만 입력하세요."
        body = f'<form action="/account/{mode}" method="post">'
        if mode == "join":
            body += field("name", "이름", "text", "성명", "name", 60)
        if mode == "login":
            body += field("username", "이메일", "text", "이메일 또는 운영자 ID", "username", 254)
            body += field("password", "비밀번호", "password", "비밀번호 입력", "current-password")
        elif mode != "password":
            body += field("email", "이메일", "email", "name@example.com", "email", 254)
        if mode in ("join", "password"):
            label = "비밀번호" if mode == "join" else "새 비밀번호"
            body += field("password", label, "password", "10자 이상", "new-password")
            body += '<p class="password-guide">영문, 숫자, 특수기호 포함 10자 이상<br>대문자는 선택 사항입니다.</p>'
            body += field("confirm", "비밀번호 확인", "password", "다시 입력", "new-password")
        body += f'<p class="error" role="alert">{escape(error)}</p>'
        body += f'<button type="submit" class="primary">{submit}</button></form>'
        if mode == "login":
            body += ('<nav><a href="/account/join">회원가입</a><span></span>'
                     '<a href="/account/forgot">비밀번호 찾기</a></nav>')
        else:
            body += '<nav><a href="/account/login">로그인으로 돌아가기</a></nav>'
        return self.page(title, intro, body, status)

    def joined(self):
        return self.page("가입 완료", "가입한 이메일과 비밀번호로 로그인해 주세요.",
                         '<a class="primary" href="/account/login">로그인</a>')

    def issued(self, preview):
        if preview:
            title = "개발용 메일함"
            intro = "실제 메일은 발송하지 않았습니다. 아래 임시 비밀번호를 15분 안에 로그인 화면에 입력해 주세요."
        else:
            title = "이메일 확인"
            intro = "요청하신 주소가 해당되면 임시 비밀번호가 발송됩니다. 15분 안에 로그인해 주세요."
        body = f'<output>{escape(preview)}</output>' if preview else ""
        return self.page(title, intro, body + '<a class="primary" href="/account/login">로그인으로 이동</a>')

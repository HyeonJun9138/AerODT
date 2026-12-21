"""Bilingual account mail. No registration password or stored verifier enters a message."""

from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid, parseaddr
from functools import lru_cache
from html import escape
import os
import re
from string import Template
from urllib.parse import quote

from user_application.apps.simulation_host.access_forms import PAGES, PASSWORD_GUIDE


@lru_cache(maxsize=1)
def _layout():
    return Template((PAGES / "account_mail.html").read_text(encoding="utf-8"))


# A deployment may publish the two static images on a public HTTPS host.
# Never derive an image URL from a request, recipient or login token.
_IMAGE_BASE = re.compile(
    r"https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}"
    r"(?:/[a-z0-9_-][a-z0-9._-]*)*", re.ASCII | re.IGNORECASE)


_PHOTOS = ("mail_header.jpg", "mail_footer.jpg")


@lru_cache(maxsize=2)
def _photo(path):
    data = path.read_bytes()
    if not data.startswith(b"\xff\xd8") or not data.endswith(b"\xff\xd9"):
        raise ValueError("Incomplete mail photo")
    return data


def _banners(domain):
    base = os.environ.get("AERODT_MAIL_IMAGE_BASE_URL", "").strip().rstrip("/")
    inline = ()
    if not base:
        try:
            inline = tuple((make_msgid(domain=domain), _photo(PAGES / name)) for name in _PHOTOS)
        except (OSError, ValueError):
            # A missing decorative asset must never prevent password recovery.
            pass

    if inline:
        sources = [f"cid:{cid[1:-1]}" for cid, _ in inline]
    elif _IMAGE_BASE.fullmatch(base):
        sources = [f"{base}/{name}" for name in _PHOTOS]
    else:
        return "", "", ()

    # Gmail may strip the src attributes. Empty alt text lets decorative
    # photos collapse while the brand and account instructions remain text.
    def picture(src):
        return (f'<img src="{escape(src)}" width="600" alt="" '
                'style="display:block;width:100%;max-width:600px;height:auto;border:0">')

    return picture(sources[0]), picture(sources[1]), inline


def _letter(sender, email, name, *, support, one_time=None, initial=False):
    sender = parseaddr(sender)[1]
    support = parseaddr(support or sender)[1]
    if not sender or not support:
        raise ValueError("Missing AeroDT sender or support address")
    if one_time is None:
        subject = "AeroDT 가입을 환영합니다"
        category, category_en = "가입 완료", "WELCOME"
        heading = f"{name}님, 가입을 환영합니다."
        heading_en = f"Welcome to AeroDT, {name}."
        credential = "가입할 때 설정한 비밀번호"
        note = "The password you chose at sign-up"
        instruction = "AeroDT 로그인 화면에서 위 이메일 주소와 비밀번호를 입력해 주세요."
        instruction_en = "Sign in to AeroDT with this email address and your password."
        if initial:
            subject = "AeroDT 첫 로그인 방법 안내"
            category, category_en = "첫 로그인", "FIRST SIGN-IN"
            heading = f"{name}님, 계정이 준비되었습니다."
            heading_en = "Your AeroDT account is ready."
            credential = "앞서 안내받은 일회용 비밀번호"
            note = "The one-time password sent separately"
            instruction = ("첫 로그인 후 새 비밀번호를 설정해 주세요. 일회용 비밀번호가 만료되면 "
                           "AeroDT 로그인 화면에서 ‘비밀번호 찾기’를 선택해 주세요.")
            instruction_en = ("Set a new password when you first sign in. If your one-time password has expired, "
                              "select Forgot password on the AeroDT sign-in screen.")
        credential_html = escape(credential)
        warning = ""
        warning_en = ""
    else:
        subject = "AeroDT 비밀번호 재설정 안내"
        category, category_en = "비밀번호 찾기", "PASSWORD RESET"
        heading = f"{name}님, 임시 비밀번호를 보내드립니다."
        heading_en = f"{name}, here is your one-time password."
        credential = one_time
        note = "15분간 유효 · Valid for 15 minutes"
        credential_html = ('<span class="code" dir="ltr" style="font-family:Consolas,monospace;'
                           'font-size:20px;line-height:26px;color:#005f91;word-break:break-all">'
                           + escape(credential) + '</span>')
        instruction = ("15분 안에 위 ID와 임시 비밀번호로 로그인하고 새 비밀번호를 설정하세요. "
                       + PASSWORD_GUIDE)
        instruction_en = ("Sign in within 15 minutes using the ID and one-time password above. "
                          "Choose at least 10 characters including an English letter, a digit and a symbol. "
                          "Uppercase letters are optional.")
        warning = "직접 요청하지 않으셨다면 이 메일을 무시하세요. 기존 비밀번호는 그대로 유지됩니다."
        warning_en = "If you didn’t request this, ignore this email. Your current password will still work."

    message = EmailMessage()
    domain = sender.rsplit("@", 1)[-1]
    message["Date"] = formatdate(localtime=True)
    message["Message-ID"] = make_msgid(domain=domain)
    message["Subject"] = subject
    message["From"] = formataddr(("AeroDT", sender))
    message["To"] = email
    message["Reply-To"] = support
    message["Auto-Submitted"] = "auto-generated"
    text = [heading, heading_en, "", f"ID   {email}", f"PW   {credential}", note, "",
            instruction, instruction_en]
    notice = ""
    if warning:
        text.extend(["", warning, warning_en])
        notice = ('<p style="margin:15px 0 0;font-size:13px;line-height:21px;color:#526980">'
                  + escape(warning) + '<br><span lang="en">' + escape(warning_en) + '</span></p>')
    text.extend(["", "계정 문의 / Account support", support,
                 "문의하실 때는 비밀번호나 인증번호를 보내지 마세요.",
                 "Never send passwords or verification codes to support."])
    message.set_content("\n".join(text))

    header, footer, inline = _banners(domain)
    html = _layout().substitute(
        subject=escape(subject), category=category, category_en=category_en,
        heading=escape(heading), heading_en=escape(heading_en), email=escape(email),
        credential=credential_html, credential_note=escape(note), instruction=escape(instruction),
        instruction_en=escape(instruction_en), notice=notice, support=escape(support),
        recipient=quote(support, safe="@.+-"), header=header, footer=footer)
    message.add_alternative(html, subtype="html", cte="quoted-printable")
    if inline:
        # Keep the plain-text alternative independent. HTML is the first
        # (root) part of the related group and the only part referencing CIDs.
        related = message.get_payload()[-1]
        related.make_related()
        related.set_param("type", "text/html")
        for cid, photo in inline:
            related.add_related(photo, maintype="image", subtype="jpeg", cid=cid, disposition="inline")
    return message


def welcome(sender, email, name, *, support=None, initial=False):
    return _letter(sender, email, name, support=support, initial=initial)


def recovery(sender, email, name, code, *, support=None):
    if not code:
        raise ValueError("Missing one-time password")
    return _letter(sender, email, name, support=support, one_time=code)


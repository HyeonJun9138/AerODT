"""Sign-in, self-enrollment with a chosen password, and mail-based recovery."""

import asyncio
import logging
import re
import secrets
import smtplib

from starlette.background import BackgroundTask
from starlette.responses import RedirectResponse

from communication.web.simulation_host.mail import deliver
from communication.web.simulation_workspace import PROFILE, PROFILE_FORMAT
from user_application.apps.simulation_host.access_forms import Forms, PASSWORD_GUIDE, PRIVATE
from user_application.apps.simulation_host.account_letters import recovery, welcome
from user_application.apps.simulation_host.provision import new_credentials, password_digest, valid_new_password
from user_application.apps.simulation_host.sessions import Busy


def email_address(value):
    value = value.strip().lower()
    if (len(value) > 254 or not re.fullmatch(
            r"[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
            r"(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+", value)):
        raise ValueError("Invalid email")
    return value


class Access:
    def __init__(self, logins, members, *, secure, developer=None, mail=None):
        self.logins, self.members = logins, members
        self.secure, self.developer, self.mail = secure, developer, mail
        self.forms = Forms(bool(developer))
        self.cookie = "__Host-aerodt_login" if secure else "aerodt_login"
        self.change = "__Host-aerodt_change" if secure else "aerodt_change"

    def set_cookie(self, reply, name, token, seconds):
        reply.set_cookie(name, token, max_age=seconds, path="/", httponly=True, secure=self.secure,
                         samesite="strict")

    @staticmethod
    def redirect(path):
        return RedirectResponse(path, 303, headers=PRIVATE)

    def mail_settings(self):
        return self.mail() if callable(self.mail) else self.mail

    def welcome_member(self, email, name):
        """A delivery failure must not undo an already successful registration."""
        try:
            mail = self.mail_settings()
            if mail:
                deliver(mail, welcome(mail["sender"], email, name, support=mail.get("support_email")))
        except (smtplib.SMTPException, OSError, ValueError, TypeError, KeyError, AttributeError):
            logging.getLogger(__name__).warning("Welcome mail failed after enrollment")

    async def recover(self, fields):
        email = email_address(fields["email"])
        self.logins.throttle("mail:" + email)
        try:
            mail = await asyncio.to_thread(self.mail_settings)
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            # An unreadable configured account must never expose a proof in a preview.
            return self.forms.form("forgot", "메일 발송 설정을 확인할 수 없습니다. 운영자에게 문의해 주세요.", 503)
        if not self.developer and not mail:
            return self.forms.form("forgot", "메일 발송이 설정되지 않았습니다. 운영자에게 문의해 주세요.", 503)
        code = secrets.token_urlsafe(16)
        name = await asyncio.to_thread(self.members.issue_recovery, email, code)
        if self.developer and not mail:
            if name is None:
                return self.forms.form("forgot", "가입되지 않은 이메일입니다.", 409)
            return self.forms.issued(code)
        if name is not None:
            try:
                message = recovery(mail["sender"], email, name, code, support=mail.get("support_email"))
                await asyncio.to_thread(deliver, mail, message)
            except (smtplib.SMTPException, OSError, ValueError, TypeError, KeyError, AttributeError):
                return self.forms.form("forgot", "메일을 보내지 못했습니다. 잠시 후 다시 시도해 주세요.", 503)
        return self.forms.issued(None)

    async def join(self, fields, *, administrator=None):
        """Enroll immediately with the chosen password. Welcome mail is informational."""
        address = fields["email"].strip().lower()
        master = address.endswith(".master")
        if master and not administrator:
            return self.forms.form("join", "가입할 이메일 주소를 확인해 주세요.", 403)
        email = email_address(address.removesuffix(".master"))
        if email.endswith(".master"):
            raise ValueError()
        name = fields.get("name", "").strip()
        if not 1 <= len(name) <= 60 or not name.isprintable():
            return self.forms.form("join", "이름을 확인해 주세요.", 400)
        password = fields["password"]
        if not valid_new_password(password):
            return self.forms.form("join", PASSWORD_GUIDE, 400)
        if fields["confirm"] != password:
            return self.forms.form("join", "두 비밀번호가 일치하지 않습니다.", 400)
        self.logins.throttle("mail:" + email)
        async with self.logins.verifiers:
            verifier = await asyncio.to_thread(new_credentials, password)
        try:
            if master and administrator.revoked.is_set():
                return self.forms.form("join", "다시 로그인해 주세요.", 403)
            joined = await asyncio.to_thread(self.members.enroll, email, name, verifier, master=master)
        except OverflowError:
            return self.forms.form("join", "배정할 실행 환경이 부족합니다. 운영자에게 문의해 주세요.", 409)
        if not joined:
            return self.forms.form("join", "이미 가입한 이메일입니다.", 409)
        if master:
            return self.redirect("/account/monitor#members")
        reply = self.forms.joined()
        if self.mail:
            reply.background = BackgroundTask(self.welcome_member, email, name)
        return reply

    async def change_pending(self, cookies, *, local_setup=False):
        proof = cookies.get(self.change)
        return bool(proof) and await asyncio.to_thread(self.members.change_pending, proof, local_setup=local_setup)

    async def change_password(self, fields, cookies, *, local_setup=False):
        if not cookies.get(self.change):
            return self.forms.form("login", "임시 비밀번호로 다시 로그인해 주세요.", 401)
        if not valid_new_password(fields["password"]):
            return self.forms.form("password", PASSWORD_GUIDE, 400)
        if fields["confirm"] != fields["password"]:
            return self.forms.form("password", "두 비밀번호가 일치하지 않습니다.", 400)
        async with self.logins.verifiers:
            verifier = await asyncio.to_thread(new_credentials, fields["password"])
        try:
            email = await asyncio.to_thread(self.members.complete, cookies[self.change], verifier,
                                            local_setup=local_setup)
        except OverflowError:
            return self.forms.form("password", "배정할 실행 환경이 부족합니다. 운영자에게 문의해 주세요.", 409)
        if not email:
            return self.forms.form("login", "인증이 만료되었습니다. 새 임시 비밀번호를 요청해 주세요.", 401)
        self.logins.drop_user(email)
        reply = self.forms.page("설정 완료", "새 비밀번호로 로그인해 주세요.",
                                '<a class="primary" href="/account/login">로그인</a>')
        self.set_cookie(reply, self.change, "", 0)
        return reply

    async def submit(self, mode, fields, cookies, *, on_login=None, local_setup=False,
                     network_master=False, administrator=None):
        previous = cookies.get(self.cookie, "")
        if mode == "logout":
            self.logins.revoke(previous)
            reply = self.redirect("/account/login")
            self.set_cookie(reply, self.cookie, "", 0)
            self.set_cookie(reply, self.change, "", 0)
            return reply
        profile = cookies.get(PROFILE, "")
        if not PROFILE_FORMAT.fullmatch(profile):
            profile = secrets.token_hex(24)
        try:
            if mode == "developer" and self.developer:
                token = self.logins.open("개발자", self.developer, profile, previous)
            elif mode == "join":
                return await self.join(fields, administrator=administrator)
            elif mode == "forgot":
                return await self.recover(fields)
            elif mode == "password":
                return await self.change_password(fields, cookies, local_setup=local_setup)
            elif mode == "login":
                name = fields["username"].strip().lower()
                password = fields["password"]
                if not 1 <= len(name) <= 254 or not 1 <= len(password) <= 256:
                    raise ValueError()
                self.logins.throttle(name)
                member = None
                if "@" in name:
                    proof = await asyncio.to_thread(self.members.exchange, name, password)
                    member = await asyncio.to_thread(self.members.find, name)
                    if member and member["master"]:
                        if not local_setup and (not network_master or member["initial"]):
                            return self.forms.form("login", "이메일과 비밀번호를 확인해 주세요.", 401)
                        initial = member["initial"]
                        if initial:
                            async with self.logins.verifiers:
                                digest = await asyncio.to_thread(password_digest, password, initial["salt"])
                            if secrets.compare_digest(initial["scrypt"], digest):
                                proof = await asyncio.to_thread(self.members.start_setup, name, digest)
                            if not proof:
                                return self.forms.form("login", "이메일과 비밀번호를 확인해 주세요.", 401)
                    if proof:
                        self.logins.revoke(previous)
                        reply = self.redirect("/account/password")
                        self.set_cookie(reply, self.cookie, "", 0)
                        self.set_cookie(reply, self.change, proof, 600)
                        return reply
                token = await self.logins.authenticate(name, password, profile, previous, member=member)
                if token and member:
                    # A deletion or password change may finish while scrypt is running.
                    current = await asyncio.to_thread(self.members.find, name)
                    login = self.logins.find(token)
                    if not login or current != member:
                        self.logins.revoke(token)
                        token = None
                    else:
                        login.master = member["master"]
                        login.network_master = login.master and network_master
                if not token:
                    return self.forms.form("login", "이메일과 비밀번호를 확인해 주세요.", 401)
            else:
                return self.forms.form("login", "지원하지 않는 요청입니다.", 403)
        except Busy:
            return self.forms.form(mode, "시도가 많습니다. 1분 후 다시 시도해 주세요.", 429)
        except (ValueError, KeyError):
            return self.forms.form(mode, "입력한 내용을 확인해 주세요.", 400)
        login = self.logins.find(token)
        reply = self.redirect("/account/monitor" if login and login.master else "/")
        if on_login is not None:
            await on_login(self.logins.find(token))
        self.set_cookie(reply, self.cookie, token, self.logins.lifetime)
        self.set_cookie(reply, PROFILE, profile, 365 * 86400)
        self.set_cookie(reply, self.change, "", 0)
        return reply

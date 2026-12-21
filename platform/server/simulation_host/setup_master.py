"""Owner-run desktop setup for a fresh clone. Never exposed as an HTTP route."""
from getpass import getpass
from pathlib import Path
import sys

from data.settings.members import Members
from data.simulation.storage_layout import operator_workspace
from user_application.apps.simulation_host.access import email_address
from user_application.apps.simulation_host.access_forms import PASSWORD_GUIDE
from user_application.apps.simulation_host.provision import new_credentials, valid_new_password


def main():
    if not sys.stdin.isatty():
        raise SystemExit("서버 PC에서 대화형 터미널을 열어 실행해 주세요.")
    root = Path(__file__).resolve().parents[3]
    members = Members(operator_workspace(root) / "settings/identity/accounts.sqlite3", None)
    if any(row[4] for row in members.directory()):
        raise SystemExit("마스터가 이미 있습니다. 관리자 센터에서 계정을 관리해 주세요.")
    try:
        email = email_address(input("최초 마스터 이메일 > "))
        if email.endswith(".master"):
            raise ValueError()
    except ValueError:
        raise SystemExit("이메일 주소를 확인해 주세요.") from None
    print(PASSWORD_GUIDE)
    password = getpass("비밀번호 > ")
    if not valid_new_password(password) or password != getpass("비밀번호 확인 > "):
        raise SystemExit("두 비밀번호와 입력 조건을 확인해 주세요.")
    if not members.enroll(email, "Master", new_credentials(password), master=True, first_master=True):
        raise SystemExit("이미 등록된 이메일 또는 마스터가 있습니다. 계정을 변경하지 않았습니다.")
    print("마스터를 등록했습니다. 로그인한 뒤 관리자 센터에서 API 관리를 여세요.")


if __name__ == "__main__":
    main()

"""Opt-in Windows sender for the local AeroDT login portal."""

import json
from pathlib import Path
import tempfile

from communication.web.simulation_host.mail import authenticated_smtp
from data.simulation.storage_layout import operator_workspace
from user_application.apps.simulation_host.access import email_address
from user_application.apps.web_dashboard.protected_file import protect as _protect


def settings_path(root):
    return operator_workspace(root) / "settings/identity/gmail.dpapi"


def gmail_settings(address, password):
    address = email_address(address)
    password = "".join(password.split())
    if len(password) != 16 or not password.isascii() or not password.isalnum():
        raise ValueError("Expected a 16-character app password")
    return dict(host="smtp.gmail.com", port=587, tls="starttls",
                sender=address, username=address, password=password)


def read_gmail(path):
    try:
        blob = path.read_bytes()
    except FileNotFoundError:
        return None
    # Only the sender and app password are stored. Never accept another SMTP
    # destination from a saved file.
    values = json.loads(_protect(blob, decrypt=True))
    return gmail_settings(values["sender"], values["password"])


def connect_and_save(path, address, password):
    """Check TLS and authentication, then publish the encrypted file atomically."""
    settings = gmail_settings(address, password)
    with authenticated_smtp(settings):
        pass
    payload = json.dumps({"sender": settings["sender"], "password": settings["password"]}).encode()
    sealed = _protect(payload)
    if _protect(sealed, decrypt=True) != payload:
        raise OSError("Could not verify Windows account protection")
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as temp:
        candidate = Path(temp) / "gmail.dpapi"
        candidate.write_bytes(sealed)
        candidate.replace(path)


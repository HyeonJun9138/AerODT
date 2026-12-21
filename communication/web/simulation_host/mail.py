"""Transport account notifications over authenticated SMTP."""

from contextlib import contextmanager
from email.message import EmailMessage
import smtplib
import ssl


@contextmanager
def authenticated_smtp(settings):
    """Opening and closing this session alone never submits a message."""
    context = ssl.create_default_context()
    address = (settings["host"], int(settings["port"]))
    if settings["tls"] == "starttls":
        smtp = smtplib.SMTP(*address, timeout=12)
    elif settings["tls"] == "ssl":
        smtp = smtplib.SMTP_SSL(*address, timeout=12, context=context)
    else:
        raise ValueError("Mail requires STARTTLS or TLS")
    with smtp:
        if settings["tls"] == "starttls":
            smtp.starttls(context=context)
        smtp.login(settings["username"], settings["password"])
        yield smtp


def deliver(settings, message: EmailMessage):
    with authenticated_smtp(settings) as smtp:
        smtp.send_message(message)
